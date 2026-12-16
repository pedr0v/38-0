// @vitest-environment jsdom
import './dom-setup'
import { useEffect } from 'react'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MatchPitchMode, MULTIPLAYER_VIEW_STORAGE_KEY } from '../src/components/LazyMatchPitchViewer'
import { setLang, type Lang } from '../src/i18n'
import { entryScriptInHtml, viewerLoadCause } from '../src/match3d/viewerLoadCause'

const env = vi.hoisted(() => ({ native: false, track: vi.fn() }))
vi.mock('../src/analytics', () => ({ trackPosthogEvent: env.track }))
vi.mock('../src/native', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/native')>(),
  isNativeApp: () => env.native,
}))

type Reason = Parameters<Parameters<Parameters<typeof MatchPitchMode>[0]['children']>[0]>[0]

// Stands in for the viewer: reports the failure as soon as the match mounts it.
function Failing({ reason, onUnavailable }: { reason: Reason; onUnavailable: (reason: Reason) => void }) {
  useEffect(() => onUnavailable(reason), [reason, onUnavailable])
  return null
}
const playMatch = (reason: Reason) => render(
  <MatchPitchMode mode="multiplayer">{(onUnavailable) => <Failing reason={reason} onUnavailable={onUnavailable} />}</MatchPitchMode>,
)

const RUNNING = '/assets/index-running.js'
const shell = (src: string) => `<!doctype html><html><head><script type="module" crossorigin src="${src}"></script></head></html>`
const reloadHint: Record<Lang, string> = {
  pt: 'Não deu para carregar o 3D. Recarregue a página depois da partida para tentar de novo.',
  en: "Couldn't load the 3D. Reload the page after the match to try again.",
  es: 'No se pudo cargar el 3D. Recarga la página después del partido para intentarlo de nuevo.',
}
const unavailable = '3D unavailable. Continuing on radio.'

let fetchMock: ReturnType<typeof vi.fn>
beforeEach(() => {
  setLang('en')
  env.native = false
  env.track.mockClear()
  localStorage.clear()
  localStorage.setItem(MULTIPLAYER_VIEW_STORAGE_KEY, '3d')
  document.head.innerHTML = `<script type="module" crossorigin src="${RUNNING}"></script>`
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  document.head.innerHTML = ''
})

// The viewer's file, or the scene's file the viewer imports: a tab from before a deploy asks for
// either by its old name.
describe.each(['viewer-load', 'scene-load'] as const)('a 3D file that failed to load on the web (%s)', (failure) => {
  it.each(['pt', 'en', 'es'] as const)('tells the player to reload the page after the match (%s)', async (lang) => {
    setLang(lang)
    fetchMock.mockResolvedValue(new Response(shell(RUNNING)))
    playMatch(failure)
    expect(await screen.findByText(reloadHint[lang])).toBeTruthy()
  })

  it('goes to radio at once, before the check answers, and never reloads by itself', async () => {
    let answer!: (response: Response) => void
    fetchMock.mockReturnValue(new Promise<Response>((resolve) => { answer = resolve }))
    const reload = vi.fn()
    vi.stubGlobal('location', { ...window.location, reload, replace: reload, assign: reload })
    playMatch(failure)

    expect(screen.getByRole('status').textContent).toBe(reloadHint.en)
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith('/', expect.objectContaining({ cache: 'no-store' }))
    expect(env.track).not.toHaveBeenCalled()

    await act(async () => answer(new Response(shell('/assets/index-next.js'))))
    await waitFor(() => expect(env.track).toHaveBeenCalledOnce())
    expect(reload).not.toHaveBeenCalled()
    expect(screen.getByRole('status').textContent).toBe(reloadHint.en)
  })

  it.each([
    ['release_replaced', () => Promise.resolve(new Response(shell('/assets/index-next.js')))],
    ['unknown', () => Promise.resolve(new Response(shell(RUNNING)))],
    ['unknown', () => Promise.resolve(new Response('busy', { status: 503 }))],
    ['network', () => Promise.reject(new TypeError('Failed to fetch'))],
  ] as const)('reports the load cause %s with fixed values only', async (loadCause, answer) => {
    fetchMock.mockImplementation(answer)
    playMatch(failure)
    await waitFor(() => expect(env.track).toHaveBeenCalledExactlyOnceWith('match_3d_fallback', {
      mode: 'multiplayer', reason: failure, load_cause: loadCause,
    }))
  })

  it('keeps the current text and event in the app, where the 3D files are local', async () => {
    env.native = true
    playMatch(failure)
    expect(await screen.findByText(unavailable)).toBeTruthy()
    await waitFor(() => expect(env.track).toHaveBeenCalledExactlyOnceWith('match_3d_fallback', { mode: 'multiplayer', reason: failure }))
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

// `webgl-unavailable` keeps the next match off 3D for the page, so tests/match3d-no-webgl.test.tsx covers it.
it.each([
  'renderer', 'context-lost',
  'presentation-stall', 'scene-frame-unconfirmed', 'shootout-overlay-unconfirmed', 'second-half-kickoff-timeout',
] as const)('keeps the current text and event for %s', async (reason) => {
  playMatch(reason)
  expect(await screen.findByText(unavailable)).toBeTruthy()
  await waitFor(() => expect(env.track).toHaveBeenCalledExactlyOnceWith('match_3d_fallback', { mode: 'multiplayer', reason }))
  expect(fetchMock).not.toHaveBeenCalled()
})

describe('viewerLoadCause', () => {
  it('reads the entry script whatever the attribute order or quoting', () => {
    expect(entryScriptInHtml('<script>var x</script><script type="module" crossorigin src="/assets/a.js"></script>')).toBe('/assets/a.js')
    expect(entryScriptInHtml("<script src='/assets/b.js' type=module></script>")).toBe('/assets/b.js')
    expect(entryScriptInHtml('<script src="/legacy.js"></script><script type="module">inline()</script>')).toBeNull()
  })

  // The published page (scripts/career-dist.mjs) only declares the bootstrap, at the end of the body.
  // The bootstrap then appends the real entry to the head, so the first module script of the running
  // page is never the one in the served HTML.
  it.each([
    ['unknown', 'the same release', '/assets/career-bootstrap-running.js'],
    ['release_replaced', 'another release', '/assets/career-bootstrap-next.js'],
  ] as const)('answers %s on the composed release page when the server has %s', async (loadCause, _case, served) => {
    const bootstrap = document.createElement('script')
    bootstrap.type = 'module'
    bootstrap.setAttribute('src', '/assets/career-bootstrap-running.js')
    document.body.append(bootstrap)
    try {
      expect([...document.querySelectorAll('script')].map((script) => script.getAttribute('src')))
        .toEqual([RUNNING, '/assets/career-bootstrap-running.js'])
      fetchMock.mockResolvedValue(new Response(
        `<!doctype html><html><head></head><body><div id="root"></div><script type="module" crossorigin src="${served}"></script></body></html>`,
      ))
      await expect(viewerLoadCause()).resolves.toBe(loadCause)
    } finally {
      bootstrap.remove()
    }
  })

  it('answers unknown when the check outlasts its deadline', async () => {
    vi.useFakeTimers()
    fetchMock.mockReturnValue(new Promise(() => {}))
    const cause = viewerLoadCause(5000)
    await vi.advanceTimersByTimeAsync(5000)
    await expect(cause).resolves.toBe('unknown')
    expect((fetchMock.mock.calls[0][1] as RequestInit).signal?.aborted).toBe(true)
  })

  it('answers network without fetching when the browser is offline', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    await expect(viewerLoadCause()).resolves.toBe('network')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

// @vitest-environment jsdom
//
// A draft in progress survives a reload through its localStorage snapshot. The drawn squad keeps
// its title and curiosity as references into the language chunks of the squad loader
// (src/data/squads.ts), and only the resolver that the loader registers when its module runs can
// read them. After a reload App renders the restored draft screen at once, and it reaches the loader
// only through an effect that imports gameFlow after that first paint. The album then showed a bare
// "★ " and an empty trivia line, and the late registration re-rendered nothing.
//
// Each case is a real reload. The first module graph starts the draft through gameFlow and saves
// the snapshot. The second one (vi.resetModules) loads only the draft screen and renders the
// snapshot; App's effect runs after the album is checked.
import './dom-setup'
import { act, render, waitFor, type RenderResult } from '@testing-library/react'
import { Suspense } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SQUADS as BRASILEIRAO } from '../src/data/squadsData.brasileirao'
import type { LocalizedText, Squad } from '../src/data/types'
import { LANGS, type Lang } from '../src/i18n'
import type { GameConfig } from '../src/screens/Home'

// Home → Brasileirão → Brasileirão Clássico › Pontos Corridos.
const solo: GameConfig = {
  league: 'brasileirao',
  mode: 'roundRobin',
  formationId: '4-3-3',
  style: 'balanced',
  teamName: 'Meu Esquadrão',
  encyclopedia: false,
  manager: false,
  stars: false,
}
const manager: GameConfig = { ...solo, manager: true }

function sourceText(text: LocalizedText, lang: Lang): string {
  return typeof text === 'string' ? text : text[lang] ?? text.en ?? text.pt
}

function differsByLanguage(text: LocalizedText): boolean {
  const values = LANGS.map((lang) => sourceText(text, lang))
  return !values.includes('') && new Set(values).size === LANGS.length
}

/**
 * The session before the reload: start the draft as App does and keep its snapshot. The seed is
 * the first one whose drawn squad has a different title and curiosity in each language, so every
 * case proves that the album reads its own language.
 */
async function startDraftAndSaveSnapshot(config: GameConfig): Promise<Squad> {
  vi.resetModules()
  const { startDraftFlow } = await import('../src/gameFlow')
  const { saveDraftSnapshot } = await import('../src/persistence')
  for (let seed = 1; seed <= 400; seed++) {
    const { draft, rosterDraft } = await startDraftFlow({ ...config, seed }, false)
    const source = BRASILEIRAO.find((squad) => squad.id === (draft ?? rosterDraft)!.current.id)!
    if (!differsByLanguage(source.title) || !differsByLanguage(source.curiosity)) continue

    expect(saveDraftSnapshot({ config: { ...config, seed }, draft, rosterDraft }, null)).toBe(true)
    // The snapshot keeps the references, not the text.
    expect(JSON.parse(localStorage.getItem('38-0:draft-progress')!)).toMatchObject({
      [config.manager ? 'rosterDraft' : 'draft']: {
        current: {
          id: source.id,
          title: { pt: '', en: '', es: '' },
          curiosity: { pt: '', en: '', es: '' },
        },
      },
    })
    return source
  }
  throw new Error('no seed in 1..400 draws a squad whose title and curiosity differ by language')
}

/** The page after the reload, in the saved language, with only the draft screen loaded. */
async function reloadIntoDraft(lang: Lang): Promise<{ view: RenderResult; config: GameConfig }> {
  vi.resetModules()
  localStorage.setItem('38-0:lang', lang)
  const { loadDraftSnapshot } = await import('../src/persistence')
  const { Draft } = await import('../src/screens/Draft')
  const { RosterDraft } = await import('../src/screens/RosterDraft')
  const restored = loadDraftSnapshot(null)
  expect(restored).not.toBeNull()
  const { config, draft, rosterDraft } = restored!
  let view!: RenderResult
  await act(async () => {
    view = render(
      <Suspense fallback={<p className="loading">…</p>}>
        {draft && <Draft draft={draft} teamName={config.teamName} encyclopedia={config.encyclopedia} onChange={() => {}} onDone={() => {}} />}
        {rosterDraft && <RosterDraft draft={rosterDraft} teamName={config.teamName} encyclopedia={config.encyclopedia} onChange={() => {}} onDone={() => {}} />}
      </Suspense>,
    )
  })
  return { view, config }
}

function albumHeader(view: RenderResult) {
  return {
    stamp: view.container.querySelector('.album-header .title-stamp')?.textContent,
    trivia: view.container.querySelector('.album-header .trivia')?.textContent,
  }
}

beforeEach(() => {
  localStorage.clear()
  // The browser value: the loader registers its resolver only outside SSR.
  vi.stubEnv('SSR', false)
})

afterEach(() => {
  vi.unstubAllEnvs()
  localStorage.clear()
})

describe('draft album after a reload', () => {
  for (const [label, startConfig] of [['solo draft', solo], ['manager draft', manager]] as const) {
    it.each(LANGS)(`shows the title and the curiosity of a restored ${label} (%s)`, async (lang) => {
      const source = await startDraftAndSaveSnapshot(startConfig)
      const expected = { stamp: `★ ${sourceText(source.title, lang)}`, trivia: sourceText(source.curiosity, lang) }

      const { view, config } = await reloadIntoDraft(lang)
      // Nothing in this page has imported gameFlow yet: the album must not wait for it.
      await waitFor(() => expect(albumHeader(view)).toEqual(expected))

      // App's effect after the first paint: import gameFlow, which brings the squad loader, and
      // preload the pool of the restored config.
      await act(async () => {
        const { preloadPoolForConfig } = await import('../src/gameFlow')
        await preloadPoolForConfig(config)
      })
      expect(albumHeader(view)).toEqual(expected)
    })
  }
})

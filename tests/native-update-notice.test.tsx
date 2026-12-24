// @vitest-environment jsdom
import './dom-setup'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { NativeUpdateNotice } from '../src/components/NativeUpdateNotice'

const mocks = vi.hoisted(() => ({
  pending: null as string | null,
  listener: () => {},
  apply: vi.fn(async () => false),
}))
vi.mock('../src/i18n', () => ({ L: (pt: string) => pt }))
vi.mock('../src/ota', () => ({
  subscribeOtaUpdate: (listener: () => void) => { mocks.listener = listener; return () => {} },
  getPendingOtaUpdate: () => mocks.pending,
  applyLatestOtaUpdateNow: mocks.apply,
}))

afterEach(() => { cleanup(); mocks.pending = null; vi.restoreAllMocks(); vi.clearAllMocks() })

it('shows a ready update, waits for Home and offers retry if applying fails', async () => {
  const { rerender } = render(<NativeUpdateNotice onHome={false} />)
  expect(screen.queryByRole('complementary')).toBeNull()
  act(() => { mocks.pending = 'ready'; mocks.listener() })
  expect(screen.getByText('Quando terminar, volte ao início para atualizar.')).toBeTruthy()
  expect(screen.queryByRole('button')).toBeNull()
  rerender(<NativeUpdateNotice onHome />)
  expect(mocks.apply).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Atualizar agora' })) })
  expect(mocks.apply).toHaveBeenCalledTimes(1)
  expect(screen.getByText(/Não foi possível atualizar agora/)).toBeTruthy()
  expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(false)
})

it('tells about the download first, with nothing to tap, then goes back to the ready update', () => {
  const { rerender } = render(<NativeUpdateNotice onHome downloading />)
  expect(screen.getByRole('status').textContent).toMatch(/Atualizando o app.*Quando terminar, toque de novo para jogar/)
  act(() => { mocks.pending = 'ready'; mocks.listener() })
  expect(screen.getByRole('status').textContent).toMatch(/Atualizando o app/)
  expect(screen.queryByRole('button')).toBeNull()
  rerender(<NativeUpdateNotice onHome />)
  expect(screen.getByRole('button', { name: 'Atualizar agora' })).toBeTruthy()
  mocks.pending = null
  act(() => mocks.listener())
  expect(screen.queryByRole('complementary')).toBeNull()
})

// The classic page keeps the focused control clear of the notice with a scroll padding of its height.
it('tells the page the height of the notice of the download, and nothing once it leaves', () => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ height: 87.5 }) as DOMRect)
  const published = () => document.documentElement.style.getPropertyValue('--update-notice-h')
  mocks.pending = 'ready'
  const { rerender } = render(<NativeUpdateNotice onHome />)
  expect(published()).toBe('')
  rerender(<NativeUpdateNotice onHome downloading />)
  expect(published()).toBe('88px')
  rerender(<NativeUpdateNotice onHome />)
  expect(published()).toBe('')
})

it('keeps the top of the page free as far as the notice and the bars over it go, only during a download', () => {
  const rules = (path: string) => [...readFileSync(resolve(__dirname, '../src', path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map(([, selector, body]) => ({ selector: selector.trim(), body }))
  const free = rules('components/NativeUpdateNotice.css').filter(({ body }) => /--under-update-notice:|scroll-padding/.test(body))
  expect(free.map(({ selector }) => selector)).toEqual([
    'html:not(.app-shell):has(.native-update-notice.is-downloading)',
    'html.app-shell:has(.native-update-notice.is-downloading)',
  ])
  const [classic, shell] = free.map(({ body }) => body)
  expect(classic).toContain('scroll-padding-top: var(--under-update-notice)')
  for (const part of ['--safe-top', '--connection-bar-h', '--update-notice-h']) expect(classic).toContain(`var(${part}`)
  // The connection bar by its real height: the 52px of `--shell-offline-h` are two lines, and it can take more.
  for (const part of ['--safe-top', '--shell-header-h', '--connection-bar-h', '--update-notice-h']) expect(shell.split('scroll-padding-top:')[1]).toContain(`var(${part}`)
  // A scroll padding moves nothing that sticks: the side column of the wide Home goes under the notice by itself.
  expect(rules('screens/Home.css').find(({ selector }) => selector === '.h1a-rail')?.body).toContain('top: var(--under-update-notice, 20px)')
})

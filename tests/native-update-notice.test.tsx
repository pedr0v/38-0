// @vitest-environment jsdom
import './dom-setup'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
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

afterEach(() => { cleanup(); mocks.pending = null; vi.clearAllMocks() })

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

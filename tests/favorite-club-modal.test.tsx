// @vitest-environment jsdom
import './dom-setup'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: {} as Record<string, unknown>,
  setFavoriteClub: vi.fn<(clubId: string | null) => Promise<{ ok: boolean }>>(async () => ({ ok: true })),
  rpc: vi.fn<(name: string, args: unknown) => Promise<{ data: boolean | null; error: { message: string } | null }>>(async () => ({ data: true, error: null })),
}))
vi.mock('../src/i18n', () => ({ L: (pt: string) => pt }))
vi.mock('../src/authContext', () => ({ useAuth: () => mocks.auth }))
vi.mock('../src/lib/supabase', () => ({
  cloudEnabled: true,
  getSupabase: async () => ({ rpc: mocks.rpc }),
}))

import { FavoriteClubModal } from '../src/components/FavoriteClubModal'
import { saveFavoriteClub, shouldPromptFavoriteClub } from '../src/favoriteClub'

function setAuth(overrides: Record<string, unknown> = {}) {
  mocks.auth = {
    cloudEnabled: true,
    isRegistered: true,
    userId: 'user-1',
    favoriteClub: null,
    favoriteClubPrompted: false,
    setFavoriteClub: mocks.setFavoriteClub,
    ...overrides,
  }
}

beforeEach(() => setAuth())
afterEach(() => { vi.clearAllMocks() })

describe('FavoriteClubModal', () => {
  it('asks a registered player who never answered', () => {
    render(<FavoriteClubModal />)
    expect(screen.getByRole('dialog', { name: 'Qual é o seu time do coração?' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Escolher' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Passar' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /fechar/i })).toBeNull()
  })

  it('does not ask a guest, an answered player or a provider without the field', () => {
    setAuth({ isRegistered: false, userId: null })
    const { rerender } = render(<FavoriteClubModal />)
    expect(screen.queryByRole('dialog')).toBeNull()
    setAuth({ favoriteClubPrompted: true })
    rerender(<FavoriteClubModal />)
    expect(screen.queryByRole('dialog')).toBeNull()
    setAuth({ favoriteClubPrompted: undefined })
    rerender(<FavoriteClubModal />)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(shouldPromptFavoriteClub({ cloudEnabled: false, isRegistered: true, favoriteClubPrompted: false })).toBe(false)
  })

  it('does not close on Escape or on a backdrop click', () => {
    render(<FavoriteClubModal />)
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' })
    fireEvent.click(screen.getByTestId('favorite-club-overlay'))
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(mocks.setFavoriteClub).not.toHaveBeenCalled()
  })

  it('filters the clubs while the player types', () => {
    render(<FavoriteClubModal />)
    const input = screen.getByRole('combobox')
    fireEvent.change(input, { target: { value: 'atletico' } })
    const options = screen.getAllByRole('option').map((option) => option.textContent)
    expect(options[0]).toBe('Atlético MineiroMG')
    expect(options).toContain('Atlético GoianienseGO')
    expect(options.length).toBeLessThanOrEqual(8)
    fireEvent.change(input, { target: { value: 'zzzzzz' } })
    expect(screen.queryAllByRole('option')).toHaveLength(0)
    expect(screen.getByText('Nenhum time encontrado.')).toBeTruthy()
  })

  it('saves the picked club id with "Escolher"', async () => {
    render(<FavoriteClubModal />)
    const choose = screen.getByRole('button', { name: 'Escolher' }) as HTMLButtonElement
    expect(choose.disabled).toBe(true)
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'flame' } })
    fireEvent.click(screen.getByRole('option', { name: /Flamengo/ }))
    expect((screen.getByRole('combobox') as HTMLInputElement).value).toBe('Flamengo')
    expect(choose.disabled).toBe(false)
    await act(async () => { fireEvent.click(choose) })
    expect(mocks.setFavoriteClub).toHaveBeenCalledWith('flamengo')
  })

  it('picks with the keyboard', async () => {
    render(<FavoriteClubModal />)
    const input = screen.getByRole('combobox')
    fireEvent.change(input, { target: { value: 'atletico' } })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect((input as HTMLInputElement).value).toBe('Atlético Goianiense')
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })
    expect(mocks.setFavoriteClub).toHaveBeenCalledWith('atletico-go')
  })

  it('keeps the prompt open with an error when the save fails', async () => {
    mocks.setFavoriteClub.mockResolvedValueOnce({ ok: false })
    render(<FavoriteClubModal />)
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'remo' } })
    fireEvent.click(screen.getByRole('option', { name: /Remo/ }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Escolher' })) })
    expect(screen.getByRole('alert').textContent).toContain('Não deu para salvar')
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('records a skip with null and closes with "Passar"', async () => {
    render(<FavoriteClubModal />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Passar' })) })
    expect(mocks.setFavoriteClub).toHaveBeenCalledWith(null)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('closes on "Passar" even when the skip RPC fails', async () => {
    mocks.setFavoriteClub.mockResolvedValueOnce({ ok: false })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    render(<FavoriteClubModal />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Passar' })) })
    expect(screen.queryByRole('dialog')).toBeNull()
    warn.mockRestore()
  })
})

describe('saveFavoriteClub', () => {
  it('calls the set_favorite_club RPC with the club id or null', async () => {
    await expect(saveFavoriteClub('flamengo')).resolves.toEqual({ ok: true })
    expect(mocks.rpc).toHaveBeenCalledWith('set_favorite_club', { p_club_id: 'flamengo' })
    await saveFavoriteClub(null)
    expect(mocks.rpc).toHaveBeenLastCalledWith('set_favorite_club', { p_club_id: null })
  })

  it('reports an RPC error', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: 'favorite-club-invalid' } })
    await expect(saveFavoriteClub('x')).resolves.toEqual({ ok: false, error: 'favorite-club-invalid' })
  })
})

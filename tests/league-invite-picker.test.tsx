// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { LeagueInvitePicker } from '../src/components/LeagueInvitePicker'
import { setLang } from '../src/i18n'
const state = vi.hoisted(() => ({ send: vi.fn() }))
vi.mock('../src/leagueInvites', () => ({ sendLeagueInvite: state.send }))
vi.mock('../src/friendsStore', () => ({ refreshFriends: vi.fn(), subscribeFriends: (fn: (value: unknown) => void) => { fn({ friends: [{ userKey: 'friend', displayName: 'Amigo' }] }); return () => {} } }))
vi.mock('../src/friends', () => ({ friendDisplayName: (value: { displayName: string }) => value.displayName }))
beforeEach(() => { setLang('pt'); state.send.mockReset().mockResolvedValue(undefined) })
afterEach(cleanup)
it('sends the selected friend and prevents repeated clicks after success', async () => {
  render(<LeagueInvitePicker leagueKey="ABCDEFGH" />)
  const button = screen.getByRole('button', { name: 'Enviar convite' }) as HTMLButtonElement
  expect(button.disabled).toBe(true)
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'friend' } })
  fireEvent.click(button)
  await screen.findByRole('status')
  expect(state.send).toHaveBeenCalledWith('ABCDEFGH', 'friend')
  expect(button.disabled).toBe(true)
})
it('reports errors and allows retrying', async () => {
  state.send.mockRejectedValue(new Error('network'))
  render(<LeagueInvitePicker leagueKey="ABCDEFGH" />)
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'friend' } })
  fireEvent.click(screen.getByRole('button', { name: 'Enviar convite' }))
  await screen.findByRole('alert')
  await waitFor(() => expect((screen.getByRole('button', { name: 'Enviar convite' }) as HTMLButtonElement).disabled).toBe(false))
})

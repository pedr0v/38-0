// @vitest-environment jsdom
//
// Mobile rework, phase 5: the haptic map of the app shell (src/haptics.ts).
//   light = a tab, a tap, a selection; medium = a signing, a confirmation, someone joining the room;
//   heavy = a goal, a title, an error.
// The plugin and the store app are mocked here; "Vibração" off (src/hapticsPreference.ts) silences
// everything, and with the shell off the wired places tap nothing new.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@capacitor/haptics', () => ({
  Haptics: { impact: vi.fn(async () => {}), notification: vi.fn(async () => {}) },
  ImpactStyle: { Heavy: 'HEAVY', Medium: 'MEDIUM', Light: 'LIGHT' },
  NotificationType: { Success: 'SUCCESS', Warning: 'WARNING', Error: 'ERROR' },
}))
vi.mock('../src/native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/native')>()),
  isNativeApp: vi.fn(() => true),
}))
vi.mock('../src/shellEvents', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/shellEvents')>()),
  trackSheetOpen: () => {},
}))

import { Haptics } from '@capacitor/haptics'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { AppShellProvider } from '../src/appShell'
import { AppChips } from '../src/components/appShell/AppKit'
import { AppSegments } from '../src/components/appShell/AppSegments'
import { AppTabBar } from '../src/components/appShell/AppTabBar'
import { ConfirmSheetHost } from '../src/components/ConfirmSheet'
import { confirmThen } from '../src/confirm'
import { haptic, HAPTIC_MAP, type HapticMoment } from '../src/haptics'
import { hapticsEnabled, setHapticsEnabled } from '../src/hapticsPreference'
import { setLang } from '../src/i18n'
import { isNativeApp } from '../src/native'

const impact = vi.mocked(Haptics.impact)
const notification = vi.mocked(Haptics.notification)
/** Every tap of the phone, in order: an impact by its style, a notification by its type. */
const felt = () => [
  ...impact.mock.calls.map(([options], index) => ({ order: impact.mock.invocationCallOrder[index] ?? 0, what: String(options?.style) })),
  ...notification.mock.calls.map(([options], index) => ({ order: notification.mock.invocationCallOrder[index] ?? 0, what: `notify:${options?.type}` })),
].sort((a, b) => a.order - b.order).map((entry) => entry.what)

beforeEach(() => {
  setLang('pt')
  localStorage.clear()
  vi.mocked(isNativeApp).mockReturnValue(true)
  impact.mockClear()
  notification.mockClear()
})

afterEach(() => {
  cleanup()
})

describe('the haptic map', () => {
  const expected: Record<HapticMoment, string> = {
    tab: 'LIGHT',
    tap: 'LIGHT',
    select: 'LIGHT',
    sign: 'MEDIUM',
    confirm: 'MEDIUM',
    join: 'MEDIUM',
    goal: 'HEAVY',
    title: 'HEAVY',
    error: 'notify:ERROR',
  }

  it('names the nine moments in three weights', () => {
    expect(HAPTIC_MAP).toEqual({
      tab: 'light', tap: 'light', select: 'light',
      sign: 'medium', confirm: 'medium', join: 'medium',
      goal: 'heavy', title: 'heavy', error: 'heavy',
    })
  })

  it.each(Object.keys(expected) as HapticMoment[])('%s is felt once, with its weight', (moment) => {
    haptic(moment)
    expect(felt()).toEqual([expected[moment]])
  })

  it('an error is the error pattern of the system, not an impact', () => {
    haptic('error')
    expect(impact).not.toHaveBeenCalled()
    expect(notification).toHaveBeenCalledExactlyOnceWith({ type: 'ERROR' })
  })

  it('"Vibração" off silences every moment, and on again brings them back', () => {
    expect(hapticsEnabled()).toBe(true)
    setHapticsEnabled(false)
    expect(localStorage.getItem('38-0:haptics')).toBe('off')
    expect(hapticsEnabled()).toBe(false)
    for (const moment of Object.keys(HAPTIC_MAP) as HapticMoment[]) haptic(moment)
    expect(felt()).toEqual([])

    setHapticsEnabled(true)
    expect(localStorage.getItem('38-0:haptics')).toBeNull()
    haptic('goal')
    expect(felt()).toEqual(['HEAVY'])
  })

  it('the site taps nothing: the plugin is reached only in the store app', () => {
    vi.mocked(isNativeApp).mockReturnValue(false)
    for (const moment of Object.keys(HAPTIC_MAP) as HapticMoment[]) haptic(moment)
    expect(felt()).toEqual([])
  })
})

const shellTree = (shell: boolean, ui: ReactNode) => (
  <AppShellProvider value={shell}>
    {ui}
    <ConfirmSheetHost />
  </AppShellProvider>
)

describe('where the map is wired', () => {
  it('a tap on the tab bar is light, and still selects the tab', () => {
    const onSelect = vi.fn()
    render(<AppTabBar tab="play" onSelect={onSelect} />)
    fireEvent.click(screen.getByRole('button', { name: 'Multi' }))
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('multi')
    // The tab on view goes back to its first screen: a tap too.
    fireEvent.click(screen.getByRole('button', { name: 'Jogar' }))
    expect(felt()).toEqual(['LIGHT', 'LIGHT'])
  })

  it('a chip that changes the choice is light; the chosen one taps nothing; the shell off taps nothing', () => {
    const onChange = vi.fn()
    const options = [{ key: 'a', label: 'Copa' }, { key: 'b', label: 'Liga' }] as const
    const view = render(shellTree(true, <AppChips options={options} value="a" onChange={onChange} ariaLabel="Competição" />))
    fireEvent.click(screen.getByRole('button', { name: 'Liga' }))
    fireEvent.click(screen.getByRole('button', { name: 'Copa' }))
    expect(onChange.mock.calls).toEqual([['b'], ['a']])
    expect(felt()).toEqual(['LIGHT'])

    view.unmount()
    impact.mockClear()
    render(shellTree(false, <AppChips options={options} value="a" onChange={onChange} ariaLabel="Competição" />))
    fireEvent.click(screen.getByRole('button', { name: 'Liga' }))
    expect(onChange).toHaveBeenLastCalledWith('b')
    expect(felt()).toEqual([])
  })

  it('a segment that changes is light; the arrows of the keyboard tap nothing; the shell off taps nothing', () => {
    const onChange = vi.fn()
    const segments = [{ key: 'room', label: 'Sala' }, { key: 'roster', label: 'Elenco' }] as const
    const ui = <AppSegments segments={segments} value="room" onChange={onChange} ariaLabel="Sala" idPrefix="t" />
    const view = render(shellTree(true, ui))
    fireEvent.click(screen.getByRole('tab', { name: 'Elenco' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Sala' }))
    fireEvent.keyDown(screen.getByRole('tablist'), { key: 'ArrowRight' })
    expect(onChange.mock.calls).toEqual([['roster'], ['room'], ['roster']])
    expect(felt()).toEqual(['LIGHT'])

    view.unmount()
    impact.mockClear()
    render(shellTree(false, ui))
    fireEvent.click(screen.getByRole('tab', { name: 'Elenco' }))
    expect(felt()).toEqual([])
  })

  it('a yes in the confirmation sheet is medium; a no taps nothing', async () => {
    render(shellTree(true, null))
    const action = vi.fn()
    act(() => confirmThen({ title: 'Sair da sala?', confirmLabel: 'Sair', danger: true }, action))
    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar' }))
    expect(felt()).toEqual([])

    act(() => confirmThen({ title: 'Sair da sala?', confirmLabel: 'Sair', danger: true }, action))
    fireEvent.click(await screen.findByRole('button', { name: 'Sair' }))
    await act(async () => {})
    expect(action).toHaveBeenCalledOnce()
    expect(felt()).toEqual(['MEDIUM'])
  })

  it('with the shell off the browser answers the question and nothing taps', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(shellTree(false, null))
    const action = vi.fn()
    confirmThen({ title: 'Sair da sala?' }, action)
    expect(action).toHaveBeenCalledOnce()
    expect(felt()).toEqual([])
    confirm.mockRestore()
  })
})

// The app shell (mobile rework, phase 1): the tab bar, the app header and one stack per tab, in
// place of the site header, the ≡ menu and the footer. Behind a remote flag (src/remoteFlags.ts):
//   - the store apps: `app_shell`, on without an answer (the flag is the kill switch);
//   - the site on a phone (up to 640px): `mobile_web_shell`;
//   - the site on a desktop (1024px or more): `desktop_shell`. Same tabs and stacks, drawn as a
//     side rail (desktop rework, D1). From 641 to 1023px the site stays as it is.
//   The two of the site are the layout of the site since 24/11: on by default, so a new device and
//   a visitor who opted out of usage statistics get them; PostHog answering `false` (the flag at 0%
//   or disabled) or `control` turns them off, the kill switch.
// The navigation model is src/appShellNav.ts, the transitions src/appShellTransition.ts, the
// components src/components/appShell/. src/App.tsx wires them to the screens.

import { createContext, createElement, useContext, useEffect, useState, type ReactNode } from 'react'
import { L } from './i18n'
import { isNativeExperience } from './native'
import { remoteFlag } from './remoteFlags'
import type { AppTab } from './shellEvents'

const AppShellContext = createContext(false)
const AppShellRailContext = createContext(false)

/** `value`: the shell is on. `rail`: it is the one of a desktop, with the side rail. */
export function AppShellProvider({ value, rail = false, children }: { value: boolean; rail?: boolean; children?: ReactNode }) {
  return createElement(
    AppShellContext.Provider,
    { value },
    createElement(AppShellRailContext.Provider, { value: value && rail }, children),
  )
}

/** True inside the app shell: the screen leaves its back link and its site chrome to the shell. */
export function useAppShell(): boolean {
  return useContext(AppShellContext)
}

/** True inside the app shell of a desktop: the page is the column beside the side rail. */
export function useAppShellRail(): boolean {
  return useContext(AppShellRailContext)
}

/**
 * True inside the app shell of a phone (the tab bar, not the side rail): the four tabs are drawn in
 * the design of the mobile rework (phase 4). The store apps with `app_shell` and the site up to
 * 640px with `mobile_web_shell`; a desktop beside its rail keeps the screens of the site.
 */
export function useAppShellPhone(): boolean {
  const shell = useContext(AppShellContext)
  const rail = useContext(AppShellRailContext)
  return shell && !rail
}

// How long a window must stay on the other side of 1024px before a screen gives up the ad units of
// the page it mounted with (see `useShellPageUnits`). The cut of 640px waits for nothing.
export const RAIL_SWAP_SETTLE_MS = 1000

/**
 * Which sides of the two cuts are another page for a screen, and so mount its units again:
 *   - 'both': the phone shell, the site and the rail are three pages (the Home, the lobby of Multi);
 *   - 'rail': the phone shell keeps the page of the site, units in place (the XI draft, a running room);
 *   - 'shell': the page is the same in both shells and another one on the site (a SeasonDialog: a
 *     sheet in the shell, the dialog of the site outside it).
 */
export type ShellPageCut = 'both' | 'rail' | 'shell'

type ShellPlace = 'app' | 'phone' | 'site' | 'rail'

function shellPageOf(at: ShellPlace, cut: ShellPageCut): string {
  if (cut === 'rail' && at === 'phone') return 'site'
  if (cut === 'shell' && (at === 'phone' || at === 'rail')) return 'shell'
  return at
}

/**
 * For a screen that mounts its ad units again when the shell of the site changes: its page in the
 * phone shell (up to 640px), on the site and beside the rail (from 1024px) are other trees, or
 * its dialog is another component in the shell. Every unit that mounts again is a new request.
 * The units are those of the page that mounted them, and another page shows none:
 *   - across 640px (a phone turned on its side) the units are given up at once, until the screen
 *     mounts them again;
 *   - across 1024px the window can cross for a moment and come back (a full-page capture, the
 *     print preview): only a window that stays `RAIL_SWAP_SETTLE_MS` on the other side takes the
 *     units for good, and one that comes back sooner gets them again.
 * A change of shell that leaves the screen on the same page (`cut`) takes nothing: a unit that
 * does not mount again is no request.
 *
 * `on`: the screen has the page of those units on view. While it is off (Multi inside a room, a
 * closed dialog) no unit of the page is mounted, so the next page that comes on starts over, at
 * the width it has then.
 *
 * The store app decides its shell once, under its boot loader, and no unit of the app is a
 * request: the rule takes nothing there.
 *
 * Returns true while the page on view may show its units.
 */
export function useShellPageUnits(on = true, cut: ShellPageCut = 'both'): boolean {
  const shell = useContext(AppShellContext)
  const rail = useContext(AppShellRailContext)
  // Where the window is, and the page of the screen there.
  const at: ShellPlace = isNativeExperience() ? 'app' : rail ? 'rail' : shell ? 'phone' : 'site'
  const side = shellPageOf(at, cut)
  // The page the units mounted on, where the window was when it last showed that page, and
  // whether the window has left the page for good.
  const [page, setPage] = useState(() => (on ? { side, at, left: false } : null))
  if (!on && page) setPage(null)
  if (on && !page) setPage({ side, at, left: false })
  const away = on && page !== null && !page.left && page.side !== side
  if (on && page && !page.left && !away && page.at !== at) setPage({ ...page, at })
  // The page changed across 640px: the phone shell is where the window came from or where it is.
  if (away && cut !== 'rail' && (page.at === 'phone' || at === 'phone')) setPage({ ...page, left: true })
  useEffect(() => {
    if (!away) return
    const timer = window.setTimeout(() => setPage((now) => now && { ...now, left: true }), RAIL_SWAP_SETTLE_MS)
    return () => window.clearTimeout(timer)
  }, [away])
  return !on || (!away && !page?.left)
}

// How long the store app waits at boot, under its boot loader, for the answer about its flags.
export const APP_SHELL_FLAG_WAIT_MS = 1500

/** The store app: the shell is on with `app_shell`. Read after `remoteFlagsReady`. */
export function nativeAppShellOn(): boolean {
  return remoteFlag('app_shell')
}

/**
 * The site: the shell is on with `mobile_web_shell`, on a phone only. A wide screen never reads the
 * flag, so PostHog counts as exposed only the visitors who could get the shell.
 */
export function webAppShellOn(phone: boolean): boolean {
  return phone && remoteFlag('mobile_web_shell')
}

/** How the shell draws its navigation: the tab bar of a phone, or the side rail of a desktop. */
export type AppShellVariant = 'bar' | 'rail'

/**
 * The site on a desktop: the shell is on with `desktop_shell`, from 1024px. A narrower window never
 * reads the flag, so PostHog counts as exposed only the visitors who could get the rail.
 */
export function desktopAppShellOn(desktop: boolean): boolean {
  return desktop && remoteFlag('desktop_shell')
}

/**
 * The shell of the site at the width it has: the tab bar on a phone, the rail on a desktop, none
 * in between or with the flag of that width off. The boot script of index.html decides the same
 * before the first paint, so the page is drawn once (tests/mobile-shell-first-paint.test.tsx).
 */
export function webAppShell(phone: boolean, desktop: boolean): AppShellVariant | null {
  return webAppShellOn(phone) ? 'bar' : desktopAppShellOn(desktop) ? 'rail' : null
}

/** The name of a tab: on the tab bar and the rail, and on the Back button that returns to its first screen. */
export function appTabLabel(tab: AppTab): string {
  switch (tab) {
    case 'play': return L('Jogar', 'Play', 'Jugar')
    case 'career': return L('Carreira', 'Career', 'Carrera')
    case 'multi': return L('Multi', 'Multi', 'Multi')
    case 'passport': return L('Passaporte', 'Passport', 'Pasaporte')
    case 'profile': return L('Perfil', 'Profile', 'Perfil')
  }
}

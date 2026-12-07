// The navigation model of the app shell (mobile rework, phase 1): one stack per tab.
//
// - The model is pure: it only says which entry is on top after a move. src/App.tsx applies it to
//   the screen state, to the browser history and to the page scroll.
// - An entry is a screen plus the URL that shows it. Everything a screen needs comes from its URL
//   (the room code, the profile, the league), so an entry can be shown again from that alone.
// - A push stays in the tab on view, whatever screen it opens. Opening the root of a tab (the Home,
//   Career, the lobby, the passport, the profile hub) is a tab switch: it never piles a second root.
// - A cold URL lands in the tab that owns its screen, above the root of that tab.
// - Every history entry carries the whole model (`shellHistoryState`), so Back and Forward of the
//   browser restore the tab and the stacks they left.

import type { Screen } from './App'
import { appTabs, type AppTab } from './shellEvents'

export interface ShellEntry {
  /** Stable while the entry is in a stack: the key of its saved scroll position. */
  id: number
  screen: Screen
  /** Path, search and hash. */
  url: string
}

export interface ShellNav {
  tab: AppTab
  stacks: Record<AppTab, ShellEntry[]>
}

/** How the screen on view changes: the animation of the step. */
export type ShellMove = 'push' | 'pop' | 'tab' | 'none'

export interface ShellStep {
  nav: ShellNav
  move: ShellMove
}

const TAB_ROOT: Record<AppTab, { screen: Screen; url: string }> = {
  play: { screen: 'home', url: '/' },
  career: { screen: 'careerHub', url: '/carreira' },
  multi: { screen: 'multiplayer', url: '/multi' },
  passport: { screen: 'passport', url: '/passaporte' },
  profile: { screen: 'playerProfile', url: '/multi/profile' },
}

// The tab a screen lands in when it is opened by its URL (a link, a push, a reload).
const OWNER_TAB: Record<Screen, AppTab> = {
  home: 'play',
  draft: 'play',
  season: 'play',
  careerHub: 'career',
  challenge: 'play',
  squadBank: 'play',
  dailyArchive: 'play',
  dailyRematch: 'play',
  admin: 'play',
  multiplayer: 'multi',
  leagues: 'multi',
  league: 'multi',
  friends: 'multi',
  profile: 'multi',
  passport: 'passport',
  ranking: 'passport',
  trophies: 'passport',
  playerProfile: 'profile',
  medals: 'profile',
  benefits: 'profile',
  subscription: 'profile',
  careerStats: 'profile',
}

let lastId = 0

function newEntry(screen: Screen, url: string): ShellEntry {
  lastId += 1
  return { id: lastId, screen, url }
}

function pathOf(url: string): string {
  const path = url.split(/[?#]/, 1)[0] ?? '/'
  return path.replace(/\/+$/, '') || '/'
}

export function isCareerPath(path: string): boolean {
  return path === '/carreira' || path === '/carreira/jogo'
}

export function shellOwnerTab(screen: Screen, url = ''): AppTab {
  return isCareerPath(pathOf(url)) ? 'career' : OWNER_TAB[screen] ?? 'play'
}

export function shellTabRootScreen(tab: AppTab): Screen {
  return TAB_ROOT[tab].screen
}

/** The address of the first screen of a tab: what a link of the rail opens in a new window. */
export function shellTabRootUrl(tab: AppTab): string {
  return TAB_ROOT[tab].url
}

/**
 * The tab whose root this screen is, or null. The lobby and a room are one screen (the room is
 * /multi/CODE), so both are the root of Multi. The profile tab's root is /multi/profile only: a
 * player page (/multi/user/NAME) is a screen pushed above it.
 */
export function shellRootTabOf(screen: Screen, url: string): AppTab | null {
  const tab = shellOwnerTab(screen)
  if (TAB_ROOT[tab].screen !== screen) return null
  if (screen === 'playerProfile' && pathOf(url) !== '/multi/profile') return null
  return tab
}

export function shellTop(nav: ShellNav): ShellEntry {
  const stack = nav.stacks[nav.tab]
  return stack[stack.length - 1]
}

/** The entry under the one on view, or null at the root of the tab. */
export function shellPrevious(nav: ShellNav): ShellEntry | null {
  const stack = nav.stacks[nav.tab]
  return stack.length > 1 ? stack[stack.length - 2] : null
}

export function shellDepth(nav: ShellNav): number {
  return nav.stacks[nav.tab].length - 1
}

function emptyStacks(): Record<AppTab, ShellEntry[]> {
  return {
    play: [newEntry(TAB_ROOT.play.screen, TAB_ROOT.play.url)],
    career: [newEntry(TAB_ROOT.career.screen, TAB_ROOT.career.url)],
    multi: [newEntry(TAB_ROOT.multi.screen, TAB_ROOT.multi.url)],
    passport: [newEntry(TAB_ROOT.passport.screen, TAB_ROOT.passport.url)],
    profile: [newEntry(TAB_ROOT.profile.screen, TAB_ROOT.profile.url)],
  }
}

function withStack(nav: ShellNav, tab: AppTab, stack: ShellEntry[]): ShellNav {
  return { tab, stacks: { ...nav.stacks, [tab]: stack } }
}

/** The model of an app that opens on `screen` at `url`: the tab roots, plus that screen. */
export function shellColdNav(screen: Screen, url: string): ShellNav {
  return shellPlace({ tab: 'play', stacks: emptyStacks() }, screen, url).nav
}

/**
 * Shows a screen that was not opened by a move of the shell: a cold URL, or a history entry that
 * carries no model. A root replaces the stack of its tab. Any other screen goes to the tab that
 * owns it: back to its entry when that stack already holds it, else above the root.
 */
export function shellPlace(nav: ShellNav, screen: Screen, url: string): ShellStep {
  const rootTab = shellRootTabOf(screen, url)
  if (rootTab) {
    const root = nav.stacks[rootTab][0]
    const next = withStack(nav, rootTab, [{ ...root, screen, url }])
    return { nav: next, move: rootTab === nav.tab ? 'none' : 'tab' }
  }
  const tab = shellOwnerTab(screen, url)
  const stack = nav.stacks[tab]
  const at = stack.findIndex((entry) => entry.screen === screen && entry.url === url)
  const nextStack = at >= 0 ? stack.slice(0, at + 1) : [stack[0], newEntry(screen, url)]
  return { nav: withStack(nav, tab, nextStack), move: tab === nav.tab ? 'none' : 'tab' }
}

/**
 * Opens a screen from the one on view. `replace` swaps the entry on view (a canonical URL, the
 * draft that becomes its season). The root of a tab is never replaced by another screen: that
 * replace is a push.
 */
export function shellOpen(nav: ShellNav, screen: Screen, url: string, options: { replace?: boolean } = {}): ShellStep {
  const stack = nav.stacks[nav.tab]
  const top = stack[stack.length - 1]
  const rootTab = shellRootTabOf(screen, url)
  if (rootTab) {
    const root = nav.stacks[rootTab][0]
    const next = withStack(nav, rootTab, [{ ...root, screen, url }])
    if (rootTab !== nav.tab) return { nav: next, move: 'tab' }
    return { nav: next, move: stack.length > 1 ? 'pop' : 'none' }
  }
  if (options.replace && stack.length > 1) {
    const entry = top.screen === screen ? { ...top, url } : newEntry(screen, url)
    return { nav: withStack(nav, nav.tab, [...stack.slice(0, -1), entry]), move: 'none' }
  }
  return { nav: withStack(nav, nav.tab, [...stack, newEntry(screen, url)]), move: 'push' }
}

/**
 * Back: down the stack of the tab on view, then from the root of another tab to Jogar. Null on
 * the root of Jogar: there is nowhere left to go (the Android app closes).
 */
export function shellBack(nav: ShellNav): ShellStep | null {
  const stack = nav.stacks[nav.tab]
  if (stack.length > 1) return { nav: withStack(nav, nav.tab, stack.slice(0, -1)), move: 'pop' }
  if (nav.tab !== 'play') return { nav: { ...nav, tab: 'play' }, move: 'tab' }
  return null
}

/**
 * A tap on the tab bar. Another tab shows its stack as it was left. The tab on view goes back to
 * its root, and on its root the step is `none`: the page scrolls to its top.
 */
export function shellSelectTab(nav: ShellNav, tab: AppTab): ShellStep {
  if (tab !== nav.tab) return { nav: { ...nav, tab }, move: 'tab' }
  const stack = nav.stacks[tab]
  if (stack.length > 1) return { nav: withStack(nav, tab, [stack[0]]), move: 'pop' }
  return { nav, move: 'none' }
}

/** The entry on view moved to another URL without a navigation (a room joined from the lobby). */
export function shellTopAt(nav: ShellNav, url: string): ShellNav {
  const stack = nav.stacks[nav.tab]
  const top = stack[stack.length - 1]
  if (top.url === url) return nav
  return withStack(nav, nav.tab, [...stack.slice(0, -1), { ...top, url }])
}

/** One line per model: two history entries with the same signature show the same thing. */
export function shellSignature(nav: ShellNav): string {
  return `${nav.tab}|${appTabs(true).map((tab) => nav.stacks[tab].map((entry) => `${entry.id}:${entry.screen}:${entry.url}`).join(',')).join('|')}`
}

export const SHELL_HISTORY_STATE = '__38zeroShell'

/** The history state of an entry: `state` plus the model. */
export function shellHistoryState(state: Record<string, unknown>, nav: ShellNav): Record<string, unknown> {
  return { ...state, [SHELL_HISTORY_STATE]: { v: 1, tab: nav.tab, stacks: nav.stacks } }
}

const MAX_STACK = 40

/**
 * The model a history entry carries, or null (an entry written before the shell, by another
 * screen, or by something that is not this app). `isScreen` says which screens this build knows.
 */
export function shellNavFromHistoryState(state: unknown, isScreen: (value: unknown) => value is Screen, careerEnabled = false): ShellNav | null {
  if (!state || typeof state !== 'object') return null
  const raw = (state as Record<string, unknown>)[SHELL_HISTORY_STATE]
  if (!raw || typeof raw !== 'object') return null
  const { v, tab, stacks } = raw as { v?: unknown; tab?: unknown; stacks?: unknown }
  if (v !== 1 || !appTabs(careerEnabled).includes(tab as AppTab) || !stacks || typeof stacks !== 'object') return null
  const clean = {} as Record<AppTab, ShellEntry[]>
  for (const name of appTabs(true)) {
    const list = (stacks as Record<string, unknown>)[name]
    // Entries from before the Career tab was added have no corresponding stack.
    if (name === 'career' && list === undefined) continue
    if (!Array.isArray(list) || list.length === 0 || list.length > MAX_STACK) return null
    const entries: ShellEntry[] = []
    for (const item of list) {
      if (!item || typeof item !== 'object') return null
      const { id, screen, url } = item as { id?: unknown; screen?: unknown; url?: unknown }
      if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) return null
      if (!isScreen(screen) || typeof url !== 'string' || !url.startsWith('/') || url.startsWith('//')) return null
      if (name !== 'career' && !careerEnabled && isCareerPath(pathOf(url))) return null
      entries.push({ id, screen, url })
      // A model restored after a reload keeps its ids: new entries must not reuse them.
      if (id > lastId) lastId = id
    }
    if (entries[0].screen !== TAB_ROOT[name].screen) return null
    clean[name] = name === 'career' && !careerEnabled ? entries.slice(0, 1) : entries
  }
  clean.career ??= [newEntry(TAB_ROOT.career.screen, TAB_ROOT.career.url)]
  return { tab: tab as AppTab, stacks: clean }
}

// Test helper.
export function resetShellNavForTests(): void {
  lastId = 0
}

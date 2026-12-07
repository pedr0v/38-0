// The navigation model of the app shell (src/appShellNav.ts): one stack per tab.
import { beforeEach, describe, expect, it } from 'vitest'
import type { Screen } from '../src/App'
import {
  resetShellNavForTests,
  shellBack,
  shellColdNav,
  shellDepth,
  shellHistoryState,
  shellNavFromHistoryState,
  shellOpen,
  shellOwnerTab,
  shellPlace,
  shellPrevious,
  shellRootTabOf,
  shellSelectTab,
  shellSignature,
  shellTop,
  shellTopAt,
  type ShellNav,
} from '../src/appShellNav'

const SCREENS: Screen[] = [
  'home', 'draft', 'season', 'careerHub', 'trophies', 'challenge', 'benefits', 'admin', 'multiplayer', 'playerProfile', 'ranking',
  'medals', 'friends', 'profile', 'squadBank', 'leagues', 'league', 'subscription', 'passport', 'careerStats', 'dailyArchive', 'dailyRematch',
]
const isScreen = (value: unknown): value is Screen => SCREENS.includes(value as Screen)
const screens = (nav: ShellNav) => nav.stacks[nav.tab].map((entry) => entry.screen)

beforeEach(() => resetShellNavForTests())

describe('where a screen lands when its URL opens the app', () => {
  // The table of the rework plan: the tab of each route, and the first screen under it.
  it.each([
    ['home', '/', 'play', ['home']],
    ['careerHub', '/carreira', 'career', ['careerHub']],
    ['draft', '/carreira/jogo', 'career', ['careerHub', 'draft']],
    ['draft', '/play', 'play', ['home', 'draft']],
    ['season', '/play', 'play', ['home', 'season']],
    ['challenge', '/challenge', 'play', ['home', 'challenge']],
    ['squadBank', '/squads', 'play', ['home', 'squadBank']],
    ['dailyArchive', '/arquivo', 'play', ['home', 'dailyArchive']],
    ['dailyRematch', '/revanches', 'play', ['home', 'dailyRematch']],
    ['multiplayer', '/multi', 'multi', ['multiplayer']],
    ['multiplayer', '/multi/QALIVE', 'multi', ['multiplayer']],
    ['leagues', '/ligas', 'multi', ['multiplayer', 'leagues']],
    ['league', '/liga/ABCDEFGH', 'multi', ['multiplayer', 'league']],
    ['friends', '/friends', 'multi', ['multiplayer', 'friends']],
    ['profile', '/u/craque-10', 'multi', ['multiplayer', 'profile']],
    ['passport', '/passaporte', 'passport', ['passport']],
    ['ranking', '/ranking', 'passport', ['passport', 'ranking']],
    ['trophies', '/trophies', 'passport', ['passport', 'trophies']],
    ['playerProfile', '/multi/profile', 'profile', ['playerProfile']],
    ['playerProfile', '/multi/user/craque-10', 'profile', ['playerProfile', 'playerProfile']],
    ['medals', '/medals', 'profile', ['playerProfile', 'medals']],
    ['benefits', '/benefits', 'profile', ['playerProfile', 'benefits']],
    ['subscription', '/assinatura', 'profile', ['playerProfile', 'subscription']],
    ['careerStats', '/estatisticas', 'profile', ['playerProfile', 'careerStats']],
  ] as const)('%s at %s opens in the %s tab', (screen, url, tab, stack) => {
    const nav = shellColdNav(screen, url)
    expect(nav.tab).toBe(tab)
    expect(screens(nav)).toEqual(stack)
    expect(shellTop(nav).url).toBe(url)
    expect(shellOwnerTab(screen, url)).toBe(tab)
  })

  it('knows every screen of the app', () => {
    for (const screen of SCREENS) expect(['play', 'career', 'multi', 'passport', 'profile']).toContain(shellOwnerTab(screen))
  })

  it('takes a room for the first screen of Multi, and a player page for a screen above the profile hub', () => {
    expect(shellRootTabOf('multiplayer', '/multi/QALIVE?via=invite')).toBe('multi')
    expect(shellRootTabOf('playerProfile', '/multi/profile')).toBe('profile')
    expect(shellRootTabOf('playerProfile', '/multi/profile/')).toBe('profile')
    expect(shellRootTabOf('playerProfile', '/multi/user/craque-10')).toBeNull()
    expect(shellRootTabOf('ranking', '/ranking')).toBeNull()
  })
})

describe('moves', () => {
  it('pushes in the tab on view, whatever screen it opens', () => {
    const home = shellColdNav('home', '/')
    const step = shellOpen(home, 'ranking', '/ranking')
    expect(step.move).toBe('push')
    expect(step.nav.tab).toBe('play')
    expect(screens(step.nav)).toEqual(['home', 'ranking'])
    expect(shellPrevious(step.nav)?.screen).toBe('home')
    expect(shellDepth(step.nav)).toBe(1)
    // The other tabs keep their first screens.
    expect(step.nav.stacks.passport.map((entry) => entry.screen)).toEqual(['passport'])
  })

  it('switches tab when the screen is the first screen of a tab, and never piles a second one', () => {
    const inRanking = shellOpen(shellColdNav('home', '/'), 'ranking', '/ranking').nav
    const toLobby = shellOpen(inRanking, 'multiplayer', '/multi')
    expect(toLobby.move).toBe('tab')
    expect(toLobby.nav.tab).toBe('multi')
    expect(screens(toLobby.nav)).toEqual(['multiplayer'])
    // Jogar keeps its stack for the way back.
    expect(toLobby.nav.stacks.play.map((entry) => entry.screen)).toEqual(['home', 'ranking'])

    // "Go home" from a screen of Jogar goes down to the Home.
    const home = shellOpen(inRanking, 'home', '/')
    expect(home.move).toBe('pop')
    expect(screens(home.nav)).toEqual(['home'])
    // On the Home itself nothing moves.
    expect(shellOpen(home.nav, 'home', '/').move).toBe('none')
  })

  it('opens a room as the first screen of Multi, with its address', () => {
    const step = shellOpen(shellColdNav('home', '/'), 'multiplayer', '/multi/QALIVE')
    expect(step.move).toBe('tab')
    expect(shellTop(step.nav)).toMatchObject({ screen: 'multiplayer', url: '/multi/QALIVE' })
    expect(shellDepth(step.nav)).toBe(0)
  })

  it('replaces the screen on view: the draft becomes its season, a profile gets its canonical URL', () => {
    const draft = shellOpen(shellColdNav('home', '/'), 'draft', '/play').nav
    const season = shellOpen(draft, 'season', '/play', { replace: true })
    expect(season.move).toBe('none')
    expect(screens(season.nav)).toEqual(['home', 'season'])
    expect(shellTop(season.nav).id).not.toBe(shellTop(draft).id)

    const medals = shellOpen(shellColdNav('playerProfile', '/multi/profile'), 'playerProfile', '/multi/user/a').nav
    const canonical = shellOpen(medals, 'playerProfile', '/multi/user/craque-10', { replace: true })
    expect(shellTop(canonical.nav)).toEqual({ ...shellTop(medals), url: '/multi/user/craque-10' })
  })

  it('never replaces the first screen of a tab by another screen', () => {
    const step = shellOpen(shellColdNav('home', '/'), 'draft', '/play', { replace: true })
    expect(step.move).toBe('push')
    expect(screens(step.nav)).toEqual(['home', 'draft'])
  })

  it('goes Back down the stack, then to Jogar, then nowhere', () => {
    const league = shellOpen(shellColdNav('leagues', '/ligas'), 'league', '/liga/ABCDEFGH').nav
    expect(screens(league)).toEqual(['multiplayer', 'leagues', 'league'])
    const one = shellBack(league)!
    expect(one.move).toBe('pop')
    expect(screens(one.nav)).toEqual(['multiplayer', 'leagues'])
    const two = shellBack(one.nav)!
    expect(screens(two.nav)).toEqual(['multiplayer'])
    const three = shellBack(two.nav)!
    expect(three.move).toBe('tab')
    expect(three.nav.tab).toBe('play')
    expect(shellBack(three.nav)).toBeNull()
  })

  it('shows a tab as it was left, pops the tab on view to its first screen, and then only scrolls', () => {
    const inFriends = shellOpen(shellColdNav('multiplayer', '/multi'), 'friends', '/friends').nav
    const away = shellSelectTab(inFriends, 'passport')
    expect(away.move).toBe('tab')
    expect(away.nav.tab).toBe('passport')
    const back = shellSelectTab(away.nav, 'multi')
    expect(back.move).toBe('tab')
    expect(shellTop(back.nav)).toEqual(shellTop(inFriends))

    const root = shellSelectTab(back.nav, 'multi')
    expect(root.move).toBe('pop')
    expect(screens(root.nav)).toEqual(['multiplayer'])
    const top = shellSelectTab(root.nav, 'multi')
    expect(top.move).toBe('none')
    expect(top.nav).toBe(root.nav)
  })

  it('places a screen no move of the shell opened', () => {
    const inFriends = shellOpen(shellColdNav('multiplayer', '/multi'), 'friends', '/friends').nav
    const inProfile = shellOpen(inFriends, 'profile', '/u/craque-10').nav
    // A history entry of a screen the stack still holds: back to it.
    const known = shellPlace(inProfile, 'friends', '/friends')
    expect(known.move).toBe('none')
    expect(screens(known.nav)).toEqual(['multiplayer', 'friends'])
    expect(shellTop(known.nav).id).toBe(shellTop(inFriends).id)
    // A screen of another tab: above the first screen of that tab.
    const other = shellPlace(inProfile, 'ranking', '/ranking')
    expect(other.move).toBe('tab')
    expect(screens(other.nav)).toEqual(['passport', 'ranking'])
    // The first screen of a tab: that tab, alone.
    const root = shellPlace(inProfile, 'home', '/?play=world-cup')
    expect(root.nav.tab).toBe('play')
    expect(shellTop(root.nav).url).toBe('/?play=world-cup')
  })

  it('follows the address of the screen on view', () => {
    const lobby = shellColdNav('multiplayer', '/multi')
    expect(shellTopAt(lobby, '/multi')).toBe(lobby)
    const room = shellTopAt(lobby, '/multi/QALIVE')
    expect(shellTop(room)).toEqual({ ...shellTop(lobby), url: '/multi/QALIVE' })
  })
})

describe('the model a history entry carries', () => {
  it('comes back as it was written, and keeps other state of the entry', () => {
    const nav = shellOpen(shellOpen(shellColdNav('home', '/'), 'ranking', '/ranking').nav, 'profile', '/u/craque-10').nav
    const state = shellHistoryState({ __38zeroNavigation: { index: 2, screen: 'profile' } }, nav)
    expect(state.__38zeroNavigation).toEqual({ index: 2, screen: 'profile' })
    const read = shellNavFromHistoryState(JSON.parse(JSON.stringify(state)), isScreen)
    expect(read).toEqual(nav)
    expect(shellSignature(read!)).toBe(shellSignature(nav))
  })

  it('gives new entries ids the restored model does not use', () => {
    const nav = shellOpen(shellColdNav('home', '/'), 'ranking', '/ranking').nav
    const state = JSON.parse(JSON.stringify(shellHistoryState({}, nav)))
    resetShellNavForTests() // a page load: the counter starts again
    const restored = shellNavFromHistoryState(state, isScreen)!
    const used = new Set(Object.values(restored.stacks).flat().map((entry) => entry.id))
    const next = shellOpen(restored, 'trophies', '/trophies').nav
    expect(used.has(shellTop(next).id)).toBe(false)
  })

  it('restores a pre-Career model with a fresh Career root and fresh id', () => {
    const nav = shellColdNav('multiplayer', '/multi')
    const state = JSON.parse(JSON.stringify(shellHistoryState({}, nav)))
    delete state.__38zeroShell.stacks.career
    resetShellNavForTests()
    const restored = shellNavFromHistoryState(state, isScreen, true)!
    expect(shellTop(restored)).toEqual(shellTop(nav))
    expect(shellTop(shellSelectTab(restored, 'career').nav)).toMatchObject({ screen: 'careerHub', url: '/carreira' })
    const ids = Object.values(restored.stacks).flat().map((entry) => entry.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('does not restore an active Career history entry with the flag off', () => {
    const state = shellHistoryState({}, shellColdNav('careerHub', '/carreira'))
    expect(shellNavFromHistoryState(state, isScreen)).toBeNull()
    expect(shellNavFromHistoryState(state, isScreen, true)?.tab).toBe('career')
  })

  it('tells two models apart by their signature', () => {
    const home = shellColdNav('home', '/')
    const pushed = shellOpen(home, 'ranking', '/ranking').nav
    expect(shellSignature(pushed)).not.toBe(shellSignature(home))
    expect(shellSignature(shellBack(pushed)!.nav)).toBe(shellSignature(home))
    expect(shellSignature(shellSelectTab(home, 'multi').nav)).not.toBe(shellSignature(home))
  })

  it.each([
    ['nothing', null],
    ['a state without a model', { __38zeroNavigation: { index: 1, screen: 'home' } }],
    ['another version', { __38zeroShell: { v: 2, tab: 'play', stacks: {} } }],
    ['an unknown tab', { __38zeroShell: { v: 1, tab: 'shop', stacks: {} } }],
    ['a missing stack', { __38zeroShell: { v: 1, tab: 'play', stacks: { play: [{ id: 1, screen: 'home', url: '/' }] } } }],
  ])('refuses %s', (_name, state) => {
    expect(shellNavFromHistoryState(state, isScreen)).toBeNull()
  })

  it('refuses a model with an unknown screen, a foreign URL, a wrong first screen or a broken id', () => {
    const good = JSON.parse(JSON.stringify(shellHistoryState({}, shellColdNav('ranking', '/ranking'))))
    expect(shellNavFromHistoryState(good, isScreen)).not.toBeNull()
    const broken = (edit: (model: { stacks: Record<string, { id: unknown; screen: string; url: string }[]> }) => void) => {
      const copy = JSON.parse(JSON.stringify(good))
      edit(copy.__38zeroShell)
      return shellNavFromHistoryState(copy, isScreen)
    }
    expect(broken((model) => { model.stacks.passport[1].screen = 'shop' })).toBeNull()
    expect(broken((model) => { model.stacks.passport[1].url = 'https://example.com/ranking' })).toBeNull()
    expect(broken((model) => { model.stacks.passport[1].url = '//example.com/ranking' })).toBeNull()
    expect(broken((model) => { model.stacks.play[0].screen = 'ranking' })).toBeNull()
    expect(broken((model) => { model.stacks.play[0].id = '1' })).toBeNull()
    expect(broken((model) => { model.stacks.multi = [] })).toBeNull()
    expect(broken((model) => { model.stacks.multi = Array.from({ length: 41 }, (_, id) => ({ id: id + 100, screen: 'multiplayer', url: '/multi' })) })).toBeNull()
  })
})

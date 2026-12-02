// @vitest-environment jsdom
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openSeason7 } from './season7'

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn(), cloudEnabled: false }))

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createElement, useState } from 'react'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { DEFAULT_CLUB_IDENTITY } from '../src/clubIdentity'
import { setLang } from '../src/i18n'
import { getSupabase } from '../src/lib/supabase'
import { MULTIPLAYER_PASSPORT_COMPETITIONS, passportSeasonCompetitionCount } from '../src/multiplayerPassport'
import { League } from '../src/screens/League'
import { MultiplayerProfile } from '../src/screens/MultiplayerProfile'
import { createCssResolver } from './css-computed'

const mockedGetSupabase = vi.mocked(getSupabase)
const ownerKey = 'a'.repeat(64)
const noop = () => {}

const auth = {
  ready: true, paidResolved: true, session: null, userId: 'me', email: null, isRegistered: true, paid: true,
  renewsAt: null, provider: null, subscriptionActive: false, discordId: null, displayName: 'Leão', displayNameChangedAt: null,
  favoriteClub: null, favoriteClubPrompted: true, cloudEnabled: true, wakeAuth: noop,
  signInWithEmail: async () => ({ ok: false }), verifyEmailCode: async () => ({ ok: false }),
  signInWithGoogle: async () => ({ ok: false }), signInWithApple: async () => ({ ok: false }),
  signOut: async () => {}, deleteAccount: async () => ({ ok: false }), refreshProfile: async () => true,
  updateDisplayName: async () => ({ ok: true }), setFavoriteClub: async () => ({ ok: true }),
} as unknown as AuthValue

const season = {
  rank: 1, display_name: 'Leão', is_member: true, total_points: 37, titles: 0, rooms_played: 2,
  families_played: 1, passport_complete: false, season_key: '2026-11-30', season_ends_at: '2026-12-21T03:00:00Z',
}

/** The server as the profile and the league see it: one owner whose link can change. */
function fakeServer(isOwner: boolean, leagueRole: 'owner' | 'member' = 'owner', seasonRow: Record<string, unknown> = season) {
  const state = { slug: 'leao-qa' }
  const profileRow = () => ({
    slug: state.slug, user_key: ownerKey, display_name: 'Leão', bio: null, theme: 'classic', is_owner: isOwner,
    is_member: true, is_patron: false, member_since: null, equipped_frame_key: null, equipped_medal_key: null,
    medals: [], current_season: seasonRow, club_identity: DEFAULT_CLUB_IDENTITY, earned_titles: [],
  })
  const rpc = vi.fn(async (name: string, args: Record<string, unknown> = {}) => {
    switch (name) {
      case 'multiplayer_public_profile': return { data: args.profile_slug === state.slug ? [profileRow()] : [], error: null }
      case 'club_profile': return { data: profileRow(), error: null }
      case 'club_update': state.slug = String(args.p_slug); return { data: profileRow(), error: null }
      case 'multiplayer_my_medals': return { data: [], error: null }
      case 'multiplayer_league_public': return { data: [{ key: 'ABCDEFGH', name: 'Liga QA', owner_display_name: 'Leão', owner_user_key: ownerKey, member_count: 1, created_at: null, is_open: true, viewer_role: leagueRole, member_limit: 100, owner_is_patron: true, is_frozen: false, season_number: 6, season_ends_at: '2026-11-30T03:00:00Z', champions: [] }], error: null }
      case 'multiplayer_league_standings': return { data: [{ rank: 1, user_key: ownerKey, display_name: 'Leão', is_member: true, is_patron: true, equipped_frame_key: null, total_points: 37, rooms_played: 2, titles: 0, goals: 5, families_played: 1, is_owner: true, is_me: true, wins_in_league: 0, games_between: 0 }], error: null }
      default: return { data: null, error: { message: `unexpected ${name}` } }
    }
  })
  mockedGetSupabase.mockResolvedValue({ rpc } as never)
  return { rpc, state }
}

/** The /multi/user/<slug> route: App keeps the screen and swaps the slug it was given. */
function ProfileRoute() {
  const [slug, setSlug] = useState('leao-qa')
  return createElement(MultiplayerProfile, { slug, onBack: noop, onSignIn: noop, onSlugChange: setSlug })
}

beforeEach(() => {
  setLang('pt')
  vi.clearAllMocks()
})
afterEach(cleanup)

// The season 7 competitions are open in this file (tests/season7.ts).
beforeEach(openSeason7)

describe('profile and league visual fixes', () => {
  it('keeps "Tudo salvo!" after a save that changes the profile link', async () => {
    const { rpc, state } = fakeServer(true)
    render(createElement(AuthCtx.Provider, { value: auth }, createElement(ProfileRoute)))

    const link = await screen.findByLabelText('Link do perfil')
    fireEvent.change(link, { target: { value: 'leoes-qa-2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))

    await waitFor(() => expect(rpc).toHaveBeenCalledWith('multiplayer_public_profile', { profile_slug: 'leoes-qa-2' }))
    expect(state.slug).toBe('leoes-qa-2')
    // The screen reloads the profile for the new link and mounts a new editor.
    await waitFor(() => expect((screen.getByLabelText('Link do perfil') as HTMLInputElement).value).toBe('leoes-qa-2'))
    const bar = document.querySelector('.club-savebar') as HTMLElement
    expect(within(bar).getByText('Tudo salvo')).toBeTruthy()
    expect(within(bar).getByRole('status').textContent).toBe('Tudo salvo!')
  })

  it('shows the season competition total from the Passport list on the profile and on the league', async () => {
    // The season of the fixture starts on 30 November 2026, the first with the pages of the Copa
    // Sudamericana and of the six league rooms.
    const total = passportSeasonCompetitionCount(season.season_key)
    expect(total).toBe(MULTIPLAYER_PASSPORT_COMPETITIONS.length)
    expect(total).toBe(20)
    expect(passportSeasonCompetitionCount('2026-11-09')).toBe(13)

    fakeServer(false)
    const profile = render(createElement(MultiplayerProfile, { slug: 'leao-qa', onBack: noop, onSignIn: noop, onSlugChange: noop }))
    const card = (await screen.findByText('competições')).closest('article') as HTMLElement
    expect(within(card).getByText(`1/${total}`)).toBeTruthy()
    profile.unmount()

    render(createElement(AuthCtx.Provider, { value: auth }, createElement(League, { leagueKey: 'ABCDEFGH', onBack: noop })))
    const cell = await waitFor(() => {
      const found = document.querySelector('td[data-col="competitions"]')
      if (!found) throw new Error('no standings yet')
      return found
    })
    expect(cell.textContent).toBe(`1/${total}`)
  })

  describe('the league table above the phone list', () => {
    // The table is fixed: every column but the name has a width, and the table has a floor that
    // leaves the name 180px. A box narrower than the floor scrolls sideways. Before the goals
    // column the floors were 752px (member) and 872px (owner, with the remove column), so the
    // owner's table fitted the 916px desktop panel. The goals column must not move them.
    const FLOOR = { member: 752, owner: 872 }
    const NAME_ROOM = 180
    // Courier Prime is 1228/2048 em a glyph. The league header is 12px with 0.02em after every
    // letter; a number cell is 15px. The trophy is drawn by the system font, about 1.3em.
    const HEAD_GLYPH = 12 * 1228 / 2048 + 12 * 0.02
    const CELL_GLYPH = 15 * 1228 / 2048
    const TROPHY = 16
    // Anton 21px, measured in Chromium: the place of a full league and a six-figure score.
    const ANTON = { pos: 36, score: 64 }
    // The largest value a column has to show whole: the cells cut what does not fit.
    const LARGEST: Record<string, string> = { competitions: '13/13', rooms: '1.234', titles: '999', goals: '12.345', duels: '1.234' }
    const stylesheets = ['index.css', 'components/RankingTable.css'].map((file) => readFileSync(resolve(__dirname, '../src', file), 'utf8'))
    const resolvers = new Map<number, ReturnType<typeof createCssResolver>>()
    const resolverAt = (width: number) => {
      if (!resolvers.has(width)) resolvers.set(width, createCssResolver(stylesheets, { width }))
      return resolvers.get(width) as ReturnType<typeof createCssResolver>
    }
    const px = (value: string | undefined) => {
      const sum = /^calc\((.+)\)$/.exec(value ?? '')?.[1] ?? value ?? ''
      const parts = sum.split('+').map((part) => part.trim())
      if (parts.some((part) => !/^\d+(\.\d+)?px$/.test(part))) throw new Error(`not a sum of px: ${value}`)
      return parts.reduce((total, part) => total + parseFloat(part), 0)
    }
    interface Declared { important: boolean; specificity: number[]; order: number; index: number }
    /** The cascade between two declarations of one element: importance, specificity, then order. */
    function beats(a: Declared, b: Declared): boolean {
      if (a.important !== b.important) return a.important
      for (let i = 0; i < 3; i++) if (a.specificity[i] !== b.specificity[i]) return a.specificity[i] > b.specificity[i]
      return a.order !== b.order ? a.order > b.order : a.index > b.index
    }
    const wordWidth = (word: string) => word === '🏆' ? TROPHY : word.length * HEAD_GLYPH
    /** The lines of a header in a box of this width: a line breaks between words only. */
    function headerLines(words: string[], room: number): number {
      let lines = 1
      let used = 0
      for (const word of words) {
        const next = used === 0 ? wordWidth(word) : used + HEAD_GLYPH + wordWidth(word)
        if (used > 0 && next > room) { lines += 1; used = wordWidth(word) } else used = next
      }
      return lines
    }

    async function leagueTable(role: 'owner' | 'member') {
      fakeServer(false, role)
      render(createElement(AuthCtx.Provider, { value: auth }, createElement(League, { leagueKey: 'ABCDEFGH', onBack: noop })))
      const wrap = await waitFor(() => {
        const found = document.querySelector('.league-board .ranking-table-wrap')
        if (!found) throw new Error('no standings yet')
        return found
      })
      return { wrap, table: wrap.querySelector('table') as HTMLTableElement }
    }

    const cases = (['pt', 'en', 'es'] as const).flatMap((lang) => (['owner', 'member'] as const).flatMap((role) => [641, 1024].map((width) => [lang, role, width] as const)))
    it.each(cases)('%s, %s, %dpx: fits where it fitted before the goals column, with every header and number whole', async (lang, role, width) => {
      setLang(lang)
      const { wrap, table } = await leagueTable(role)
      expect(wrap.classList.contains('league-table')).toBe(true)
      expect(wrap.classList.contains('has-manage')).toBe(role === 'owner')
      const resolver = resolverAt(width)
      const declared = (node: Element, property: string) => resolver.winners(node).get(property)

      const heads = [...table.querySelectorAll('thead th')] as HTMLElement[]
      const cols = [...table.querySelectorAll('col')]
      const keys = heads.map((head, index) => head.dataset.col ?? (index === 0 ? 'pos' : 'name'))
      expect(keys).toEqual(['pos', 'name', 'score', 'competitions', 'rooms', 'titles', 'goals', 'duels', ...(role === 'owner' ? ['manage'] : [])])

      // The name column takes what is left; every other column has a width.
      const widths = new Map(keys.map((key, index) => [key, key === 'name' ? null : px(declared(cols[index], 'width')?.value)]))
      expect(declared(cols[1], 'width')).toBeUndefined()
      const fixed = [...widths.values()].reduce<number>((total, value) => total + (value ?? 0), 0)

      // The floor is the fixed columns plus the room of the name, and it is not above the old one.
      const floor = px(declared(table, 'min-width')?.value)
      expect(floor).toBe(fixed + NAME_ROOM)
      expect(floor).toBeLessThanOrEqual(FLOOR[role])

      // The side padding of the league table wins over the padding of the shared table.
      const firstRow = [...table.querySelectorAll('tbody tr:first-child td')] as HTMLElement[]
      for (const cell of [...heads, ...firstRow]) {
        const side = declared(cell, 'padding-inline')
        const whole = declared(cell, 'padding')
        expect(side?.value).toBe('8px')
        if (whole) expect(beats(side as Declared, whole)).toBe(true)
      }
      const room = (key: string) => (widths.get(key) as number) - 16

      for (const [index, head] of heads.entries()) {
        const key = keys[index]
        if (key === 'name') continue
        const words = (head.textContent ?? '').trim().toUpperCase().split(/\s+/).filter(Boolean)
        // No word of a header is cut, and no header takes a third line.
        for (const word of words) expect(wordWidth(word), `${key}: ${word}`).toBeLessThanOrEqual(room(key))
        expect(headerLines(words, room(key)), `${key}: ${words.join(' ')}`).toBeLessThanOrEqual(2)
      }
      for (const [key, text] of Object.entries(LARGEST)) expect(text.length * CELL_GLYPH, `${key}: ${text}`).toBeLessThanOrEqual(room(key))
      expect(ANTON.pos).toBeLessThanOrEqual(room('pos'))
      expect(ANTON.score).toBeLessThanOrEqual(room('score'))
    })

    it('keeps the phone list free of the floor and of the tighter padding', async () => {
      const { table } = await leagueTable('owner')
      const resolver = resolverAt(640)
      expect(resolver.winners(table).get('min-width')?.value).toBe('0')
      const cell = table.querySelector('tbody td[data-col="score"]') as HTMLElement
      expect(resolver.winners(cell).get('padding-inline')).toBeUndefined()
    })
  })
})

describe('the Passport on the public profile', () => {
  const BANNER = '.multiplayer-profile-passport-complete'
  const LINE = '.multiplayer-profile-pass'

  /** The public profile of a player whose season row carries these keys. */
  async function profileWith(seasonKeys: Record<string, unknown>) {
    fakeServer(false, 'owner', { ...season, ...seasonKeys })
    const view = render(createElement(MultiplayerProfile, { slug: 'leao-qa', onBack: noop, onSignIn: noop, onSlugChange: noop }))
    await screen.findByText('competições')
    return view.container
  }

  afterEach(() => setLang('pt'))

  it('keeps the banner of the 36 stamps in a season before the miles', async () => {
    // No key of the miles: a season of the stamps, an older server or an old cache row.
    const complete = await profileWith({ passport_complete: true })
    expect(complete.querySelector(BANNER)?.textContent).toBe('★ PASSAPORTE COMPLETO ★')
    expect(complete.querySelector(LINE)).toBeNull()
    expect(complete.querySelector('.pass-level-chip')).toBeNull()
    cleanup()

    const open = await profileWith({ passport_complete: false, passport_miles: 0, passport_level: 0, passport_all_competitions: false })
    expect(open.querySelector(BANNER)).toBeNull()
    expect(open.querySelector(LINE)).toBeNull()
  })

  it('shows the level, the tier and the bonus in a season of the miles', async () => {
    const explorer = await profileWith({ passport_miles: 760, passport_level: 23, passport_all_competitions: false })
    expect(explorer.querySelector(LINE)?.textContent).toBe('Passaporte · Nível 23 · Explorador ×1,05')
    expect(explorer.querySelector(BANNER)).toBeNull()
    cleanup()

    // Under level 10 there is no tier and no bonus to name.
    const starter = await profileWith({ passport_miles: 120, passport_level: 7, passport_all_competitions: false })
    expect(starter.querySelector(LINE)?.textContent).toBe('Passaporte · Nível 7')
    expect(starter.querySelector(BANNER)).toBeNull()
  })

  it('gives the banner to the seal of the competitions, not to level 30', async () => {
    // From the miles on passport_complete means level 30, which is not the seal.
    const ambassador = await profileWith({ passport_complete: true, passport_miles: 1300, passport_level: 30, passport_all_competitions: false })
    expect(ambassador.querySelector(LINE)?.textContent).toBe('Passaporte · Nível 30 · Embaixador ×1,10')
    expect(ambassador.querySelector(BANNER)).toBeNull()
    cleanup()

    const traveler = await profileWith({ passport_complete: false, passport_miles: 640, passport_level: 12, passport_all_competitions: true })
    expect(traveler.querySelector(LINE)?.textContent).toBe('Passaporte · Nível 12 · Viajante ×1,02')
    expect(traveler.querySelector(BANNER)?.textContent).toBe('★ PASSAPORTE COMPLETO ★')
  })

  it.each([
    ['en', 'Passport · Level 23 · Explorer ×1.05', '★ PASSPORT COMPLETE ★'],
    ['es', 'Pasaporte · Nivel 23 · Explorador ×1,05', '★ PASAPORTE COMPLETO ★'],
  ] as const)('writes the line and the banner in %s', async (lang, line, banner) => {
    setLang(lang)
    fakeServer(false, 'owner', { ...season, passport_miles: 900, passport_level: 23, passport_all_competitions: true })
    const { container } = render(createElement(MultiplayerProfile, { slug: 'leao-qa', onBack: noop, onSignIn: noop, onSlugChange: noop }))
    await waitFor(() => expect(container.querySelector(LINE)?.textContent).toBe(line))
    expect(container.querySelector(BANNER)?.textContent).toBe(banner)
  })
})

// @vitest-environment jsdom
//
// Patrono season frames (0218): the keys, labels and classes of the frames of each season, the art
// in the stylesheet (the palettes written by scripts/patron-season-frames.mjs, the motion of members,
// the still free look), the rows of the migrations, the profile editor that shows the frames of the
// season in progress locked to an account that does not own them, and the Patrono perk line.
import './dom-setup'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn() }))
vi.mock('../src/clubProfile', () => ({ saveClubProfile: vi.fn() }))

// Where the Patrono tier sells: the real gate of patronOffer.ts reads these answers.
const sale = vi.hoisted(() => ({ configured: true, wooviPix: true, patronCard: false }))
vi.mock('../src/billing', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/billing')>(),
  billingConfigured: () => sale.configured,
  wooviPixAvailable: () => sale.wooviPix,
  patronCardAvailable: () => sale.patronCard,
}))

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createElement } from 'react'
import { OPEN_BENEFITS_EVENT } from '../src/adblock'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { DEFAULT_CLUB_IDENTITY } from '../src/clubIdentity'
import type { ClubProfile } from '../src/clubProfile'
import { ClubCustomizer } from '../src/components/ClubCustomizer'
import { MultiplayerMedalGallery } from '../src/components/MultiplayerMedalGallery'
import { PlayerFrame } from '../src/components/PlayerFrame'
import { playerFrameClasses } from '../src/components/playerFrameClasses'
import { setLang } from '../src/i18n'
import { getSupabase } from '../src/lib/supabase'
import { patronPerks } from '../src/membershipPerks'
import {
  isMultiplayerPatronFrameKey,
  multiplayerFrameClass,
  multiplayerFrameLabel,
  multiplayerMedalDescription,
  multiplayerMedalIcon,
  multiplayerMedalLabel,
  multiplayerPlayerFrameKey,
  type MultiplayerMedalAward,
} from '../src/multiplayerMedals'
import { isPatronCallSurface, PATRON_SEASON_FRAMES_SURFACE } from '../src/patronOffer'
import {
  latestPatronSeasonFrameSet,
  PATRON_SEASON_FRAME_SETS,
  patronSeasonFrameWindowFromRow,
  patronSeasonFramesMissing,
} from '../src/patronSeasonFrames'
import {
  contrastFailures,
  dataErrors,
  END,
  frames as dataFrames,
  generatedCss,
  readData,
  seasonSql,
  START,
} from '../scripts/patron-season-frames.mjs'
import { animationOf } from './css-cascade'
import { contrastRatio, createCssResolver } from './css-computed'
import { declarations, parseRules, selectorsOf } from './css-rules'

const INDEX_CSS = readFileSync(resolve(__dirname, '../src/index.css'), 'utf8')
const DATA = readData()
const SEASON_7 = ['patron_s7_listrada', 'patron_s7_faixa', 'patron_s7_aros']
const ALL_KEYS = PATRON_SEASON_FRAME_SETS.flatMap((set) => set.frames.map((frame) => frame.key))

const award = (medalKey: string, equipped = false): MultiplayerMedalAward => ({
  id: `award-${medalKey}`, medalKey, seasonKey: 'patron-season-7', finalRank: null, awardedAt: '2026-11-30T03:07:00Z', equipped,
})

afterEach(() => {
  cleanup()
  setLang('pt')
  document.body.innerHTML = ''
  delete document.documentElement.dataset.theme
})

describe('the frames of a season', () => {
  it('are the data of src/data/patronSeasonFrames.json: three frames for season 7', () => {
    expect(dataErrors(DATA)).toEqual([])
    expect(PATRON_SEASON_FRAME_SETS.map((set) => set.season)).toEqual([7])
    expect(ALL_KEYS).toEqual(SEASON_7)
    expect(dataFrames(DATA).map((frame: { key: string }) => frame.key)).toEqual(ALL_KEYS)
    expect(latestPatronSeasonFrameSet()?.season).toBe(7)
  })

  it('are rankless medal frames, labelled with their name and season in every language', () => {
    const names = {
      pt: ['Listrada Grená · Temporada 7', 'Faixa Água-Marinha · Temporada 7', 'Aros Coral · Temporada 7'],
      en: ['Garnet Stripes · Season 7', 'Aquamarine Sash · Season 7', 'Coral Hoops · Season 7'],
      es: ['Rayada Granate · Temporada 7', 'Banda Aguamarina · Temporada 7', 'Aros Coral · Temporada 7'],
    } as const
    for (const lang of ['pt', 'en', 'es'] as const) {
      setLang(lang)
      expect(SEASON_7.map((key) => multiplayerMedalLabel(key)), lang).toEqual(names[lang])
      expect(SEASON_7.map((key) => multiplayerFrameLabel(key)), lang).toEqual(names[lang])
      for (const key of SEASON_7) {
        expect(multiplayerMedalDescription(key), `${lang} ${key}`).toMatch(/Patr[oó]n/)
        expect(multiplayerMedalDescription(key), `${lang} ${key}`).toMatch(lang === 'en' ? /Season 7/ : /Temporada 7/)
      }
    }
    expect(SEASON_7.map((key) => multiplayerMedalIcon(key))).toEqual(['7', '7', '7'])
    expect(SEASON_7.map((key) => multiplayerFrameClass(key))).toEqual([
      'is-art-frame is-patron-season-frame is-patron-season-stripes-frame is-patron-s7-listrada-frame',
      'is-art-frame is-patron-season-frame is-patron-season-sash-frame is-patron-s7-faixa-frame',
      'is-art-frame is-patron-season-frame is-patron-season-hoops-frame is-patron-s7-aros-frame',
    ])
  })

  it('stay with the account after the Patrono ends: a medal frame, never one of the six Patrono frames', () => {
    for (const key of SEASON_7) {
      expect(isMultiplayerPatronFrameKey(key)).toBe(false)
      // A free account that wears one keeps it, whatever the row says about the tier.
      expect(multiplayerPlayerFrameKey({ is_member: false, is_patron: false, equipped_frame_key: key })).toBe(key)
      expect(playerFrameClasses(key, { isMember: true })).toContain('is-member-tuned')
      expect(playerFrameClasses(key, { isMember: false, isPatron: true })).toContain('is-member-tuned')
      expect(playerFrameClasses(key, { isMember: false, isPatron: false })).not.toContain('is-member-tuned')
    }
  })

  it('show a card with the 7 seal and no rank line', () => {
    const view = render(<MultiplayerMedalGallery medals={SEASON_7.map((key, index) => award(key, index === 0))} isMember />)
    const cards = [...view.container.querySelectorAll('.multiplayer-medal:not(.is-member-frame-option)')]
    expect(cards).toHaveLength(3)
    for (const card of cards) {
      expect(card.className).toContain('is-art-frame is-patron-season-frame')
      expect(card.querySelector('.multiplayer-medal-icon')?.textContent).toBe('7')
      expect(card.querySelector('.multiplayer-medal-copy small')).toBeNull()
    }
  })

  it('list the frames of the season in progress that an account does not own', () => {
    const window = patronSeasonFrameWindowFromRow({ season_number: 7, medal_keys: SEASON_7 })
    expect(window).toEqual({ seasonNumber: 7, medalKeys: SEASON_7 })
    expect(patronSeasonFramesMissing(window, []).map((frame) => frame.key)).toEqual(SEASON_7)
    expect(patronSeasonFramesMissing(window, ['patron_s7_faixa']).map((frame) => frame.key)).toEqual(['patron_s7_listrada', 'patron_s7_aros'])
    expect(patronSeasonFramesMissing(window, SEASON_7)).toEqual([])
    // Before the season, and when the server cannot answer, nothing is shown.
    expect(patronSeasonFramesMissing(patronSeasonFrameWindowFromRow({ season_number: 6, medal_keys: [] }), [])).toEqual([])
    expect(patronSeasonFramesMissing(patronSeasonFrameWindowFromRow(null), [])).toEqual([])
    // A key the build has no art for (a newer server) is left out.
    expect(patronSeasonFramesMissing({ seasonNumber: 8, medalKeys: ['patron_s8_novo'] }, [])).toEqual([])
  })
})

describe('the migrations and the data', () => {
  // Every row the migrations insert into public.patron_season_frames.
  const migrationRows = () => readdirSync(resolve(__dirname, '../supabase/migrations')).sort().flatMap((file) => {
    const sql = readFileSync(resolve(__dirname, '../supabase/migrations', file), 'utf8')
    return [...sql.matchAll(/insert into public\.patron_season_frames \(medal_key, season_number, position\) values\n([\s\S]*?)\non conflict/g)]
      .flatMap((match) => [...match[1].matchAll(/\('([a-z0-9_]+)', (\d+), (\d+)\)/g)].map((row) => `${row[1]} ${row[2]} ${row[3]}`))
  })

  it('insert the frames of every set of the data, and nothing else', () => {
    const expected = dataFrames(DATA).map((frame: { key: string; season: number; position: number }) => `${frame.key} ${frame.season} ${frame.position}`)
    expect(migrationRows()).toEqual(expected)
  })

  it('write a season with the rows the script prints', () => {
    const migration = readFileSync(resolve(__dirname, '../supabase/migrations/0218_patron_season_frames.sql'), 'utf8')
    expect(migration).toContain(seasonSql(DATA, 7))
  })
})

// The block of the season frames in index.css, between its opening comment and its end.
const BLOCK_START = '/* Patrono season frames (patron_s<N>_<slug>, migration 0218).'
const BLOCK_END = '/* End of the Patrono season frame art. */'
const block = INDEX_CSS.slice(INDEX_CSS.indexOf(BLOCK_START), INDEX_CSS.indexOf(BLOCK_END))
const rules = parseRules(block)
const allRules = parseRules(INDEX_CSS)

describe('the stylesheet of the season frames', () => {
  it('holds the palettes the script writes from the data', () => {
    expect(INDEX_CSS.indexOf(START)).toBeGreaterThan(INDEX_CSS.indexOf(BLOCK_START))
    expect(INDEX_CSS.indexOf(END)).toBeLessThan(INDEX_CSS.indexOf(BLOCK_END))
    expect(INDEX_CSS).toContain(generatedCss(DATA))
  })

  it('keeps every palette legible: the text on every colour of the cloth, the seal, the card labels', () => {
    for (const frame of dataFrames(DATA)) expect(contrastFailures(frame), frame.key).toEqual([])
  })

  it('keeps every rule in one block that names a season frame class', () => {
    expect(rules.length).toBeGreaterThan(25)
    for (const rule of rules.filter((r) => !r.keyframes)) {
      for (const selector of selectorsOf(rule.selector)) expect(selector).toMatch(/\.is-patron-(season-|s\d+-)/)
    }
    const outside = INDEX_CSS.slice(0, INDEX_CSS.indexOf(BLOCK_START)) + INDEX_CSS.slice(INDEX_CSS.indexOf(BLOCK_END))
    expect(outside).not.toMatch(/is-patron-season|is-patron-s\d+-|patron-season-breeze/)
  })

  it('animates only transform, with its own keyframes, and stops it under reduced motion', () => {
    const keyframes = rules.filter((rule) => rule.keyframes)
    expect(keyframes.map((rule) => rule.selector)).toEqual(['@keyframes patron-season-breeze'])
    for (const [, body] of keyframes[0].body.matchAll(/[^{}]+\{([^}]*)\}/g)) {
      for (const { property } of declarations(body)) expect(property).toBe('transform')
    }
    const animated = rules.filter((rule) => rule.media === null && !rule.keyframes
      && declarations(rule.body).some((d) => d.property === 'animation'))
    expect(animated.flatMap((rule) => declarations(rule.body).filter((d) => d.property === 'animation').map((d) => d.value)))
      .toEqual(['patron-season-breeze 9s ease-in-out infinite'])
    const reduced = rules.filter((rule) => rule.media?.includes('prefers-reduced-motion:reduce')).flatMap((rule) => selectorsOf(rule.selector))
    for (const selector of animated.flatMap((rule) => selectorsOf(rule.selector))) expect(reduced).toContain(selector)
    // The light rests out of the box.
    expect(block).toContain('0%{transform:translateX(-120%) skewX(-10deg)}')
  })
})

// A frame on its surfaces: a lobby seat (the classes Multiplayer.tsx gives it), a gallery card and a
// player frame (the real components).
function frameSurfaces(key: string, member: boolean): Record<'seat' | 'card' | 'frame', Element> {
  const seatClass = `player-seat confirmed ${member ? 'is-member' : ''} ${playerFrameClasses(key, { isMember: member })} has-equipped-medal-frame`
  return {
    seat: render(<div className={seatClass}><span className="player-seat-frame-icon">7</span></div>).container.firstElementChild!,
    card: render(<MultiplayerMedalGallery medals={[award(key)]} isMember={member} />).container.querySelector('.multiplayer-medal:not(.is-member-frame-option)')!,
    frame: render(<PlayerFrame frameKey={key} isMember={member}><span>CR</span></PlayerFrame>).container.querySelector('.player-actions-profile-frame')!,
  }
}

describe('the motion of the season frames, in the cascade of the whole stylesheet', () => {
  const BASE = 'multiplayer-medal-tuned 7s ease-in-out infinite'

  it.each(SEASON_7)('%s keeps the base motion of the art frames for members, with the breeze over seats and cards', (key) => {
    const member = frameSurfaces(key, true)
    for (const [surface, element] of Object.entries(member)) expect(animationOf(allRules, element), surface).toBe(BASE)
    for (const surface of ['seat', 'card'] as const) {
      expect(animationOf(allRules, member[surface], { pseudo: 'before' }), `${surface}::before`).toBe('patron-season-breeze 9s ease-in-out infinite')
    }
  })

  it.each(SEASON_7)('%s shows the still art under reduced motion and stays still for a free owner', (key) => {
    for (const [surface, element] of Object.entries(frameSurfaces(key, true))) {
      expect(animationOf(allRules, element, { reduced: true }), surface).toBe('none')
      expect(animationOf(allRules, element, { reduced: true, pseudo: 'before' }) ?? 'none', `${surface}::before`).toBe('none')
    }
    for (const [surface, element] of Object.entries(frameSurfaces(key, false))) {
      for (const reduced of [false, true]) {
        expect(animationOf(allRules, element, { reduced }), surface).toBe('none')
        expect(animationOf(allRules, element, { reduced, pseudo: 'before' }) ?? 'none', `${surface}::before`).toBe('none')
      }
    }
  })
})

describe('the paint of the season frames', () => {
  it.each(SEASON_7)('%s paints the cloth for members and the paper for free owners, with a legible seal, in both themes', (key) => {
    for (const theme of ['light', 'dark']) {
      document.documentElement.dataset.theme = theme
      const resolver = createCssResolver([INDEX_CSS], { width: 390 })
      for (const member of [true, false]) {
        const surfaces = frameSurfaces(key, member)
        for (const [surface, element] of Object.entries(surfaces)) {
          const where = `${key} ${surface} ${member ? 'member' : 'free'} ${theme}`
          const { images } = resolver.background(element)
          if (member) {
            // The shade, the pattern, the cloth and the trim.
            expect(images, where).toHaveLength(4)
            expect(images[1], where).toMatch(/gradient\(/)
            expect(images[3], where).toMatch(/^linear-gradient\(115deg,#/)
          } else {
            expect(images, where).toHaveLength(2)
            expect(images[1], where).toMatch(/^linear-gradient\(115deg,#/)
          }
          const icon = element.querySelector('.player-seat-frame-icon, .multiplayer-medal-icon, .player-actions-frame-medal')
          if (icon) {
            const seal = resolver.discPaint(icon)
            expect(seal.a, where).toBe(1)
            expect(contrastRatio(resolver.textColor(icon), seal), where).toBeGreaterThanOrEqual(4.5)
          }
        }
        cleanup()
      }
    }
  })
})

// The profile editor of the owner, on a server that answers the season in progress.
function authValue(over: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true, paidResolved: true, session: null, userId: 'me', email: null, isRegistered: true,
    paid: false, patron: false, lifetimeMember: false, lifetimePatron: false, renewsAt: null, provider: null,
    subscriptionActive: false, subscriptionCanceled: false, storeSubscriptionRenews: false, discordId: null,
    displayName: 'Craque', displayNameChangedAt: null, cloudEnabled: true, wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: false }), verifyEmailCode: async () => ({ ok: false }),
    signInWithGoogle: async () => ({ ok: false }), signInWithApple: async () => ({ ok: false }),
    signOut: async () => {}, deleteAccount: async () => ({ ok: false }), refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }),
    ...over,
  } as AuthValue
}

const profile = (over: Partial<ClubProfile> = {}) => ({
  displayName: 'Craque', slug: 'craque', bio: '', theme: 'classic', isOwner: true, isMember: false, isPatron: false,
  identity: DEFAULT_CLUB_IDENTITY, earnedTitles: [], equippedFrameKey: null, currentSeason: null, ...over,
}) as ClubProfile

function server(window: Record<string, unknown> | null) {
  const rpc = vi.fn(async (name: string) => name === 'patron_season_frame_window'
    ? window ? { data: window, error: null } : { data: null, error: { message: 'function not found' } }
    : { data: null, error: null })
  vi.mocked(getSupabase).mockResolvedValue({ rpc } as never)
  return rpc
}

// The editor as the profile screen mounts it: `onPatronOffer` is the way to the plans page. A test
// passes its own spy to read the call, or null for a screen that gives no way.
function renderEditor(auth: AuthValue, club: ClubProfile, medals: MultiplayerMedalAward[] = [], onPatronOffer: ((surface: string) => void) | null = () => {}) {
  return render(createElement(AuthCtx.Provider, { value: auth }, <ClubCustomizer profile={club} medals={medals} onBack={() => {}} onSaved={() => {}} onPatronOffer={onPatronOffer ?? undefined} />))
}

/** The payloads of one event sent to analytics so far. */
function sent(gtag: ReturnType<typeof vi.fn>, name: string): Record<string, unknown>[] {
  return gtag.mock.calls.filter(([, event]) => event === name).map(([, , payload]) => payload)
}
// The calls of the editor, the one of the locked kit section aside: that one is on screen from the
// start for an account that is not a Patrono, and tests/club-kit.test.tsx covers it.
const calls = () => screen.queryAllByRole('button', { name: 'Ver como ter' }).filter((call) => !call.closest('#club-kit'))

const SEASON_WINDOW = { season_number: 7, medal_keys: SEASON_7 }

describe('the profile editor and the frames of the season', () => {
  let gtag: ReturnType<typeof vi.fn>
  // The editor has one way to the plans page, the screen's callback: it never sends the page event itself.
  const pageEvent = vi.fn()

  beforeEach(() => {
    setLang('pt')
    Object.assign(sale, { configured: true, wooviPix: true, patronCard: false })
    gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    pageEvent.mockClear()
    window.addEventListener(OPEN_BENEFITS_EVENT, pageEvent)
  })
  afterEach(() => {
    window.removeEventListener(OPEN_BENEFITS_EVENT, pageEvent)
    delete (window as unknown as { gtag?: unknown }).gtag
    vi.restoreAllMocks()
  })

  it('shows a free account the three frames locked with the PATRONO badge, and the call to the Patrono section', async () => {
    const rpc = server(SEASON_WINDOW)
    const onPatronOffer = vi.fn()
    renderEditor(authValue(), profile(), [], onPatronOffer)
    const group = await screen.findByLabelText('Molduras da Temporada 7')
    expect(rpc).toHaveBeenCalledWith('patron_season_frame_window')
    expect(within(group).getByText('PATRONO · TEMPORADA 7')).toBeTruthy()
    const options = [...group.querySelectorAll(':scope > button')]
    expect(options.map((button) => button.textContent)).toEqual(['7CrListrada GrenáPATRONO', '7CrFaixa Água-MarinhaPATRONO', '7CrAros CoralPATRONO'])
    for (const option of options) {
      expect(option.getAttribute('aria-disabled')).toBe('true')
      // The preview wears the frame as this account would: the still free look.
      expect(option.querySelector('.player-actions-profile-frame')?.className).toContain('is-patron-season-frame')
      expect(option.querySelector('.player-actions-profile-frame')?.className).not.toContain('is-member-tuned')
    }
    expect(within(group).getByText(/Exclusivas de quem é Patrono durante a Temporada 7/)).toBeTruthy()
    // The call is under the frames from the start, and it is the only one of the editor.
    const call = within(group).getByRole('button', { name: 'Ver como ter' })
    expect(calls()).toEqual([call])

    // A tap on a locked frame of the season is a lock tap like any other: counted, with its own
    // message. The call is already under the frames, so the save bar gets no second one.
    fireEvent.click(options[0])
    expect(document.querySelector('.club-savebar [role="status"]')?.textContent).toBe('Moldura da Temporada 7: exclusiva de quem é Patrono durante a temporada.')
    expect(sent(gtag, 'profile_lock_tapped')).toEqual([expect.objectContaining({ tier: 'patron', lock_section: 'season_frame' })])
    expect(calls()).toEqual([call])
    expect(sent(gtag, 'membership_cta_clicked')).toEqual([])

    fireEvent.click(call)
    expect(PATRON_SEASON_FRAMES_SURFACE).toBe('patron_season_frames')
    expect(isPatronCallSurface(PATRON_SEASON_FRAMES_SURFACE)).toBe(true)
    expect(onPatronOffer.mock.calls).toEqual([[PATRON_SEASON_FRAMES_SURFACE]])
    expect(sent(gtag, 'membership_cta_clicked')).toHaveLength(1)
    expect(sent(gtag, 'membership_cta_clicked')[0]).toMatchObject({ surface: 'patron_season_frames', action: 'see_patron', lock_section: 'season_frame' })
    // `section` is the plans-page section (patron, gift) of membership_cta_clicked: never the fieldset.
    expect(sent(gtag, 'membership_cta_clicked')[0]).not.toHaveProperty('section')
    expect(pageEvent).not.toHaveBeenCalled()
  })

  it('takes both calls of the editor the same way, each with its own surface', async () => {
    server(SEASON_WINDOW)
    const onPatronOffer = vi.fn()
    renderEditor(authValue(), profile(), [], onPatronOffer)
    const group = await screen.findByLabelText('Molduras da Temporada 7')
    const seasonCall = within(group).getByRole('button', { name: 'Ver como ter' })

    // A Patrono lock of another section: its call comes beside the message, in the save bar.
    const fireworks = [...document.querySelectorAll<HTMLElement>('#club-entrance .club-options > button')].find((option) => option.textContent === 'Fogos')!
    fireEvent.click(fireworks)
    const lockCall = calls().find((button) => button !== seasonCall)!
    expect(lockCall.closest('.club-savebar')).toBeTruthy()
    fireEvent.click(lockCall)
    fireEvent.click(seasonCall)

    expect(onPatronOffer.mock.calls).toEqual([['patron_customizer_lock'], ['patron_season_frames']])
    expect(sent(gtag, 'membership_cta_clicked')).toEqual([
      expect.objectContaining({ surface: 'patron_customizer_lock', action: 'see_patron', lock_section: 'entrance' }),
      expect.objectContaining({ surface: 'patron_season_frames', action: 'see_patron', lock_section: 'season_frame' }),
    ])
    expect(pageEvent).not.toHaveBeenCalled()

    // One of the six Patrono frames is a lock of the frame fieldset; a frame of the season has its own name.
    const patronFrame = [...document.querySelectorAll<HTMLElement>('#club-frame .club-frame-options:not(.club-season-frames) > button')].find((option) => option.querySelector('.club-option-lock'))!
    fireEvent.click(patronFrame)
    expect(sent(gtag, 'profile_lock_tapped').at(-1)).toMatchObject({ tier: 'patron', lock_section: 'frame' })
    fireEvent.click(group.querySelector(':scope > button')!)
    expect(sent(gtag, 'profile_lock_tapped').at(-1)).toMatchObject({ tier: 'patron', lock_section: 'season_frame' })
    // The message of the season frame replaced the lock message, and its call left with it.
    expect(calls()).toEqual([seasonCall])
  })

  it('asks before the call leaves unsaved changes', async () => {
    server(SEASON_WINDOW)
    const onPatronOffer = vi.fn()
    renderEditor(authValue({ paid: true }), profile({ isMember: true }), [], onPatronOffer)
    const group = await screen.findByLabelText('Molduras da Temporada 7')
    fireEvent.change(screen.getByLabelText('Nome do clube'), { target: { value: 'Meu Clube' } })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    fireEvent.click(within(group).getByRole('button', { name: 'Ver como ter' }))
    expect(confirm).toHaveBeenCalledOnce()
    expect(onPatronOffer).not.toHaveBeenCalled()
    // The tap is the wish: it is counted even when the player stays.
    expect(sent(gtag, 'membership_cta_clicked')).toEqual([expect.objectContaining({ surface: 'patron_season_frames' })])
    expect((screen.getByLabelText('Nome do clube') as HTMLInputElement).value).toBe('Meu Clube')
    confirm.mockReturnValue(true)
    fireEvent.click(within(group).getByRole('button', { name: 'Ver como ter' }))
    expect(onPatronOffer.mock.calls).toEqual([[PATRON_SEASON_FRAMES_SURFACE]])
    expect(pageEvent).not.toHaveBeenCalled()
  })

  it('lists an owned frame with the earned frames, and locks only the others', async () => {
    server(SEASON_WINDOW)
    renderEditor(authValue(), profile(), [award('patron_s7_faixa')])
    const group = await screen.findByLabelText('Molduras da Temporada 7')
    expect([...group.querySelectorAll(':scope > button')].map((button) => button.textContent)).toEqual(['7CrListrada GrenáPATRONO', '7CrAros CoralPATRONO'])
    const owned = within(document.getElementById('club-frame')!).getByRole('button', { name: /Faixa Água-Marinha · Temporada 7/ })
    expect(owned.getAttribute('aria-disabled')).toBe('false')
    expect(group.contains(owned)).toBe(false)
  })

  it('shows no call where the tier does not sell, and none to a Patrono', async () => {
    server(SEASON_WINDOW)
    sale.configured = false
    const view = renderEditor(authValue(), profile())
    const group = await screen.findByLabelText('Molduras da Temporada 7')
    expect(within(group).queryByRole('button', { name: 'Ver como ter' })).toBeNull()
    view.unmount()

    sale.configured = true
    const patronView = renderEditor(authValue({ paid: true, patron: true }), profile({ isMember: true, isPatron: true }))
    const patronGroup = await screen.findByLabelText('Molduras da Temporada 7')
    expect(within(patronGroup).queryByRole('button', { name: 'Ver como ter' })).toBeNull()
    expect(within(patronGroup).getByText('Chegam à sua conta como Patrono desta temporada.')).toBeTruthy()
    patronView.unmount()

    // A screen that gives no way to the plans page: the frames and their note, no call.
    renderEditor(authValue(), profile(), [], null)
    const plainGroup = await screen.findByLabelText('Molduras da Temporada 7')
    expect(within(plainGroup).getByText(/Exclusivas de quem é Patrono durante a Temporada 7/)).toBeTruthy()
    expect(calls()).toEqual([])
  })

  it('waits for the session and for the profile before it shows the call', async () => {
    server(SEASON_WINDOW)
    // Until the profile answers, a Patrono reads as a free account: no call for an instant.
    const tree = (auth: Partial<AuthValue>) => createElement(AuthCtx.Provider, { value: authValue(auth) },
      <ClubCustomizer profile={profile()} medals={[]} onBack={() => {}} onSaved={() => {}} onPatronOffer={() => {}} />)
    const view = render(tree({ ready: false, paidResolved: false }))
    await screen.findByLabelText('Molduras da Temporada 7')
    expect(calls()).toEqual([])
    view.rerender(tree({ ready: true, paidResolved: false }))
    expect(calls()).toEqual([])
    view.rerender(tree({ ready: true, paidResolved: true }))
    expect(calls()).toHaveLength(1)
    view.rerender(tree({ ready: true, paidResolved: true, paid: true, patron: true }))
    expect(calls()).toEqual([])
  })

  it('shows nothing before the season starts, for an owner of the whole set, or when the server cannot answer', async () => {
    for (const [window, medals] of [
      [{ season_number: 6, medal_keys: [] }, []],
      [SEASON_WINDOW, SEASON_7.map((key) => award(key))],
      [null, []],
    ] as const) {
      const rpc = server(window)
      const view = renderEditor(authValue(), profile(), [...medals])
      await waitFor(() => expect(rpc).toHaveBeenCalledWith('patron_season_frame_window'))
      await new Promise((done) => setTimeout(done, 0))
      expect(screen.queryByLabelText(/Molduras da Temporada/)).toBeNull()
      expect(calls()).toEqual([])
      view.unmount()
    }
  })
})

describe('the Patrono perk list', () => {
  it('names the season frames right after the six animated frames, from the data, in every language', () => {
    for (const [lang, text] of [
      ['pt', 'Molduras exclusivas de cada temporada, pra colecionar: 3 novas na temporada 7'],
      ['en', 'Exclusive frames every season, to collect: 3 new in season 7'],
      ['es', 'Marcos exclusivos de cada temporada, para coleccionar: 3 nuevos en la temporada 7'],
    ] as const) {
      setLang(lang)
      const perks = patronPerks()
      const at = perks.findIndex((perk) => perk.id === 'patron-frames')
      expect(perks[at + 1], lang).toEqual({ id: 'season-frames', text })
    }
  })
})

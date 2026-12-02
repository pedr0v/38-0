// @vitest-environment jsdom
// The rank line (`small`, "Temporada 4 · #7") and the "moldura em uso" label of every medal card
// read at WCAG 4.5:1 or more, the minimum for normal text, on what the card shows behind them, in
// the four galleries that show the cards: the public profile, the owner's frame editor, the room
// player sheet and the ClubCustomizer. Member and free owner, light and dark theme, 390 and 1440 px
// (card t_f04fce1d). Both texts take --medal-ink (src/index.css); before it they took the
// --medal-accent of the frame, drawn for the light paper, and sank into the dark paper on 134 of 135
// frames (1.19:1 on the Classic Era 4th place).
// The backdrop is the top opaque background layer of the card: the paper of the theme on a paper
// card, the art on a member's art frame, its colour stops sampled along the gradient (an SVG art
// counts by the stops of its base gradient). The translucent light, rays and shade drawn over a
// member's enamel and the corner inlays are left to the pixel probe
// (scripts/medal-contrast/probe.mjs), which measures the painted pixels of the same cards.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { ReactNode } from 'react'
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ClubCustomizer } from '../src/components/ClubCustomizer'
import { MultiplayerMedalGallery } from '../src/components/MultiplayerMedalGallery'
import { PlayerActionsSheet } from '../src/components/PlayerActionsSheet'
import { DEFAULT_CLUB_IDENTITY } from '../src/clubIdentity'
import type { ClubProfile } from '../src/clubProfile'
import { setLang } from '../src/i18n'
import { isPatronSeasonFrameKey, PATRON_SEASON_FRAME_SETS } from '../src/patronSeasonFrames'
import type { MultiplayerPlayer } from '../src/multiplayer'
import type { MultiplayerMedalAward } from '../src/multiplayerMedals'
import { contrastRatio, createCssResolver, hex, over, parseColor, splitTopLevel, type CssResolver, type Rgba } from './css-computed'

const multiplayerRequestMock = vi.hoisted(() => vi.fn())
vi.mock('../src/multiplayerClient', () => ({ multiplayerRequest: multiplayerRequestMock }))
vi.mock('../src/clubProfile', () => ({ saveClubProfile: vi.fn() }))

// Every stylesheet that can be on the page: the app, the profile page and the ClubCustomizer.
const STYLESHEETS = ['../src/index.css', '../src/screens/MultiplayerProfile.css', '../src/components/ClubCustomizer.css']
  .map((path) => readFileSync(resolve(__dirname, path), 'utf8'))

// One award key per medal frame look, as the frame catalog of scripts/qa-visual.mjs (the frames the
// pixel probe measures). Seasons 1-4 of the division frames share their classes, so Season 4 stands
// for them; arena and passport frames repeat their palette every four seasons. The Passport miles
// frames start in Season 7: Seasons 7 and 8 wear palettes 3 and 4.
const seriesKeys = (season: number) => ['a', 'b', 'c', 'd'].flatMap((letter) => ['champion', 'runner_up', { a: 'g4', b: 'g4', c: 'g6', d: 'g8' }[letter]!, 'participant', 'relegated']
  .filter((tier) => !(letter === 'd' && tier === 'relegated'))
  .map((tier) => `series_s${season}_${letter}_${tier}`))
const FRAME_KEYS = [
  ...['champion', 'runner_up', 'third_place', 'fourth_place', 'fifth_place', 'top_10', 'top_100', 'participant'].map((tier) => `v3_${tier}`),
  ...[1, 2, 3, 4].flatMap((season) => ['champion', 'runner_up', 'third_place'].map((tier) => `arena_${tier}_s${season}_a1`)),
  ...[1, 2, 3, 4].flatMap((season) => ['champion', 'runner_up', 'third_place', 'fourth_place', 'fifth_place', 'top_10'].map((tier) => `arena_season_s${season}_${tier}`)),
  ...[1, 2, 3, 4].flatMap((season) => ['champion', 'runner_up', 'third_place', 'fourth_place', 'fifth_place', 'top_10', 'top_25', 'top_50', 'top_100', 'participant'].map((tier) => `passport_s${season}_${tier}`)),
  'preseason_champion',
  'weekend_champion',
  ...['001', '002', '003', '004', '005', '006', '007', '008', '009', '010'].flatMap((edition) => ['champion', 'participant'].map((tier) => `weekend_${edition}_${tier}`)),
  ...seriesKeys(4),
  ...seriesKeys(5),
  ...seriesKeys(6),
  'black_2026',
  ...PATRON_SEASON_FRAME_SETS.flatMap((set) => set.frames.map((frame) => frame.key)),
  ...[7, 8].flatMap((season) => ['bronze', 'silver', 'gold'].map((metal) => `pass_s${season}_${metal}`)),
]
// Classic Era and weekend-edition participants, the Black 26 campaign and the Patrono season frames
// have no rank, so their cards have no rank line; every other card shows one.
const rankless = (key: string) => key === 'black_2026' || isPatronSeasonFrameKey(key) || /^(v3|weekend_\d{3})_participant$/.test(key)
// The Passport miles frames have no rank either (0225), but their card writes the season and the
// level on that line, so it is read like a rank line.
const unranked = (key: string) => rankless(key) || /^pass_s\d+_/.test(key)

// Every frame in use, so every card shows the label as well as its rank line (the ClubCustomizer
// marks only the frame of the profile).
const awards: MultiplayerMedalAward[] = FRAME_KEYS.map((medalKey, index) => ({
  id: `award-${index}`,
  medalKey,
  seasonKey: `qa-season-${index}`,
  finalRank: unranked(medalKey) ? null : 1 + (index % 9),
  awardedAt: '2026-11-12T03:00:00Z',
  equipped: true,
}))

const THEMES = ['light', 'dark'] as const
const WIDTHS = [390, 1440] as const
const OWNERS = [['member', true], ['free', false]] as const
const SURFACES = ['gallery', 'editor', 'sheet', 'customizer'] as const
type Surface = (typeof SURFACES)[number]
const TEXTS = [['rank', '.multiplayer-medal-copy small'], ['label', '.multiplayer-medal-equipped']] as const

const profilePage = (children: ReactNode) => (
  <main className="multiplayer-profile-screen club-profile-page">
    <div className="club-profile-layout"><div className="club-profile-content">{children}</div></div>
  </main>
)

const owner = (isMember: boolean): MultiplayerPlayer => ({
  id: 'owner-player',
  room_id: 'room-1',
  user_key: 'owner-key',
  slot_number: 2,
  display_name: 'Bia 38',
  is_member: isMember,
  draft_status: 'confirmed',
  picks_count: 11,
  average: 90,
  xi: null,
  confirmed_at: null,
  joined_at: '2026-11-01T03:00:00Z',
  last_seen_at: '2026-11-01T03:00:00Z',
})

const clubProfile = (isMember: boolean) => ({
  displayName: 'Bia 38',
  slug: 'bia-38',
  userKey: null,
  bio: '',
  theme: 'classic',
  isOwner: true,
  isMember,
  isPatron: false,
  memberSince: null,
  equippedFrameKey: FRAME_KEYS[0],
  equippedMedalKey: FRAME_KEYS[0],
  medals: [],
  currentSeason: null,
  identity: DEFAULT_CLUB_IDENTITY,
  earnedTitles: [],
}) as ClubProfile

/** The surface as the app renders it, and its medal cards in award order (a member's gallery opens
 * with the member frame, which is not a medal). */
async function renderSurface(surface: Surface, isMember: boolean): Promise<Element[]> {
  if (surface === 'gallery') {
    // The public profile page (also the owner's own page outside the editor).
    render(profilePage(
      <section className="multiplayer-profile-medals"><MultiplayerMedalGallery medals={awards} isMember={isMember} /></section>,
    ))
  } else if (surface === 'editor') {
    // "EDITAR PÁGINA" on the owner's page (/medals): compact cards with the equip buttons.
    render(profilePage(
      <section className="paper-panel multiplayer-profile-editor">
        <div className="multiplayer-profile-frame-editor">
          <MultiplayerMedalGallery medals={awards} isMember={isMember} compact busyId={null} onEquip={() => {}} onEquipMember={() => {}} />
        </div>
      </section>,
    ))
  } else if (surface === 'sheet') {
    multiplayerRequestMock.mockResolvedValue({
      ok: true,
      profile: {
        medals: awards.map((award) => ({
          id: award.id,
          medal_key: award.medalKey,
          season_key: award.seasonKey,
          final_rank: award.finalRank,
          awarded_at: award.awardedAt,
          equipped: award.equipped,
        })),
      },
    })
    render(
      <PlayerActionsSheet
        userId={null}
        session={null}
        roomCode="ABC123"
        target={owner(isMember)}
        header={<span>Bia 38</span>}
        canAdmin={false}
        onClose={() => {}}
        onSnapshot={() => {}}
        onMuteChange={() => {}}
      />,
    )
  } else {
    // The owner's "Suas conquistas": the ClubCustomizer always shows the cards untuned.
    render(<ClubCustomizer profile={clubProfile(isMember)} medals={awards} onBack={() => {}} onSaved={() => {}} />)
  }
  const container = { gallery: '.multiplayer-profile-medals', editor: '.multiplayer-profile-frame-editor', sheet: '.player-actions-sheet', customizer: '.club-achievements' }[surface]
  const selector = `${container} .multiplayer-medal:not(.is-member-frame-option)`
  await waitFor(() => expect(document.querySelectorAll(selector)).toHaveLength(FRAME_KEYS.length))
  return [...document.querySelectorAll(selector)]
}

/** The colours a background layer paints, sampled between its colour stops. An SVG art gives the
 * stops of its first gradient, the base it draws the rest of the art on. An SVG that draws only
 * noise (feTurbulence, the leather grain of the Season 6 division frames) is a translucent texture
 * over the layers below it. */
function layerColors(image: string, current: Rgba): Rgba[] {
  let stops: Rgba[]
  if (image.startsWith('url(')) {
    const svg = decodeURIComponent(image.slice(image.indexOf(',') + 1))
    const gradient = /<(linear|radial)Gradient[\s\S]*?<\/\1Gradient>/.exec(svg)?.[0]
    if (!gradient && svg.includes('<feTurbulence') && !/\sfill=/.test(svg)) return [{ r: 0, g: 0, b: 0, a: 0 }]
    if (!gradient) throw new Error(`no base gradient in the art ${svg.slice(0, 80)}`)
    stops = [...gradient.matchAll(/<stop\b[^>]*>/g)].map(([stop]) => {
      const color = parseColor(/stop-color="([^"]+)"/.exec(stop)?.[1] ?? 'black', current)!
      return { ...color, a: color.a * Number(/stop-opacity="([^"]+)"/.exec(stop)?.[1] ?? 1) }
    })
  } else {
    // Every argument that starts with a colour is a stop; the others place the gradient.
    const open = image.indexOf('(')
    stops = splitTopLevel(image.slice(open + 1, image.lastIndexOf(')')), ',')
      .map((arg) => parseColor(splitTopLevel(arg, /\s/)[0], current))
      .filter((color): color is Rgba => color !== null)
  }
  if (!stops.length) throw new Error(`no colour stop in ${image.slice(0, 80)}`)
  return stops.flatMap((from, i) => {
    const to = stops[i + 1] ?? from
    return Array.from({ length: i + 1 < stops.length ? 10 : 1 }, (_, step) => {
      const t = step / 10
      return { r: from.r + (to.r - from.r) * t, g: from.g + (to.g - from.g) * t, b: from.b + (to.b - from.b) * t, a: from.a + (to.a - from.a) * t }
    })
  })
}

/** The colours behind the texts of a card: its top opaque background layer, else its background
 * colour. The texts and the copy around them paint no background. */
function backdrop(resolver: CssResolver, card: Element, text: Element): Rgba[] {
  for (let node = text.parentElement; node && node !== card; node = node.parentElement) {
    const own = resolver.background(node)
    if (own.images.length || own.color.a > 0) throw new Error(`${node.className} paints a background behind the text`)
  }
  const { color, images } = resolver.background(card)
  const current = resolver.color(card)
  for (const image of images) {
    const colors = layerColors(image, current)
    if (colors.every((paint) => paint.a === 1)) return colors
  }
  if (color.a < 1) throw new Error(`${card.className} paints no opaque background`)
  return [color]
}

interface Reading { key: string; text: string; ink: string; ratio: number; worst: string }

/** The lowest contrast of the rank line and the label of each card against its backdrop. */
function readings(cards: Element[], theme: (typeof THEMES)[number], width: number): Reading[] {
  document.documentElement.dataset.theme = theme
  const resolver = createCssResolver(STYLESHEETS, { width, hover: width >= 1024 })
  return cards.flatMap((card, index) => TEXTS.flatMap(([text, selector]) => {
    const element = card.querySelector(selector)
    if (!element?.textContent?.trim()) return []
    const ink = resolver.textColor(element)
    const ratios = backdrop(resolver, card, element).map((paint) => ({ paint, ratio: contrastRatio(over(ink, paint), paint) }))
    const worst = ratios.reduce((low, next) => (next.ratio < low.ratio ? next : low))
    return [{ key: FRAME_KEYS[index], text, ink: hex(ink), ratio: worst.ratio, worst: hex(worst.paint) }]
  }))
}

beforeEach(() => {
  setLang('pt')
  multiplayerRequestMock.mockReset()
})
afterEach(() => {
  cleanup()
  delete document.documentElement.dataset.theme
})

describe('the rank line and the frame label of the medal cards', () => {
  it.each(SURFACES.flatMap((surface) => OWNERS.map(([name, isMember]) => [surface, name, isMember] as const)))(
    'read at 4.5:1 or more on every frame, both themes, 390 and 1440 px: %s, %s owner',
    async (surface, _name, isMember) => {
      const cards = await renderSurface(surface, isMember)
      const low: string[] = []
      const read = new Map<string, number>()
      for (const theme of THEMES) {
        for (const width of WIDTHS) {
          for (const { key, text, ink, ratio, worst } of readings(cards, theme, width)) {
            read.set(text, (read.get(text) ?? 0) + 1)
            if (ratio < 4.5) low.push(`${key} ${theme} ${width}px ${text} ${ink} on ${worst}: ${ratio.toFixed(2)}:1`)
          }
        }
      }
      expect(low).toEqual([])
      // Every card was read: the rank line on each card that has a rank, the label on each card in
      // use (in the ClubCustomizer, the frame of the profile).
      const scenarios = THEMES.length * WIDTHS.length
      expect(Object.fromEntries(read)).toEqual({
        rank: FRAME_KEYS.filter((key) => !rankless(key)).length * scenarios,
        label: (surface === 'customizer' ? 1 : FRAME_KEYS.length) * scenarios,
      })
    },
  )

  it('read on the member frame card too, when a member wears it', () => {
    // No medal in use: the member frame is the frame in use, and its card shows the label.
    render(profilePage(
      <section className="multiplayer-profile-medals">
        <MultiplayerMedalGallery medals={awards.slice(0, 2).map((award) => ({ ...award, equipped: false }))} isMember />
      </section>,
    ))
    const card = document.querySelector('.multiplayer-medal.is-member-frame-option')!
    const label = card.querySelector('.multiplayer-medal-equipped')!
    expect(label.textContent).toBe('moldura em uso')
    const ratios = THEMES.flatMap((theme) => WIDTHS.map((width) => {
      document.documentElement.dataset.theme = theme
      const resolver = createCssResolver(STYLESHEETS, { width, hover: width >= 1024 })
      const ink = resolver.textColor(label)
      const lowest = Math.min(...backdrop(resolver, card, label).map((paint) => contrastRatio(over(ink, paint), paint)))
      return `${theme} ${width}px ${hex(ink)} ${lowest >= 4.5 ? 'ok' : lowest.toFixed(2)}`
    }))
    expect(ratios.filter((reading) => !reading.endsWith(' ok'))).toEqual([])
  })
})

// @vitest-environment jsdom
// The text of the generic "Campeão da Liga do Fim de Semana" card (weekend_champion, the award an
// edition holds until it gets its own frames) must read at WCAG 4.5:1, the minimum for normal text,
// in the four galleries that show it: the public profile, the owner's frame editor, the room player
// sheet and the ClubCustomizer. Both themes, 390 and 1440 px, member and free owner.
// A free owner's card is the night art of the frame; a member's card is the paper of the member
// rules. QA of PR #59 (card t_22d4bcf7): the member title kept the cream of the night art on the
// light paper (1.02:1), and the free description kept the paper ink on the night art (1.4:1).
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
import type { MultiplayerPlayer } from '../src/multiplayer'
import type { MultiplayerMedalAward } from '../src/multiplayerMedals'
import { contrastRatio, createCssResolver, hex, over, parseColor, splitTopLevel, type CssResolver, type Rgba } from './css-computed'

const multiplayerRequestMock = vi.hoisted(() => vi.fn())
vi.mock('../src/multiplayerClient', () => ({ multiplayerRequest: multiplayerRequestMock }))
vi.mock('../src/clubProfile', () => ({ saveClubProfile: vi.fn() }))

// Every stylesheet that can be on the page: the app, the profile page and the ClubCustomizer.
const STYLESHEETS = ['../src/index.css', '../src/screens/MultiplayerProfile.css', '../src/components/ClubCustomizer.css']
  .map((path) => readFileSync(resolve(__dirname, path), 'utf8'))

// The award twice: the worn frame (its card says "moldura em uso") and a second edition (the
// owner's editor offers "Usar moldura"). The rank line shows the champion's #1.
const awards: MultiplayerMedalAward[] = [1, 2].map((edition) => ({
  id: `weekend-champion-${edition}`,
  medalKey: 'weekend_champion',
  seasonKey: `weekend-qa-${edition}`,
  finalRank: 1,
  awardedAt: '2026-11-08T03:00:00Z',
  equipped: edition === 1,
}))

const THEMES = ['light', 'dark'] as const
const WIDTHS = [390, 1440] as const
const OWNERS = [['member', true], ['free', false]] as const
const SURFACES = ['gallery', 'editor', 'sheet', 'customizer'] as const
type Surface = (typeof SURFACES)[number]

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
  equippedFrameKey: 'weekend_champion',
  equippedMedalKey: 'weekend_champion',
  medals: [],
  currentSeason: null,
  identity: DEFAULT_CLUB_IDENTITY,
  earnedTitles: [],
}) as ClubProfile

/** The surface as the app renders it, and the weekend champion cards in it. */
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
  const selector = `${container} .multiplayer-medal.is-weekend-champion-frame`
  await waitFor(() => expect(document.querySelectorAll(selector)).toHaveLength(awards.length))
  return [...document.querySelectorAll(selector)]
}

/** The colours of the top background layer of a box, sampled along its gradient. */
function layerColors(image: string, current: Rgba): Rgba[] {
  const open = image.indexOf('(')
  if (image.slice(0, open) !== 'linear-gradient') throw new Error(`unsupported backdrop ${image}`)
  const stops = splitTopLevel(image.slice(open + 1, image.lastIndexOf(')')), ',')
    .map((arg) => parseColor(splitTopLevel(arg, /\s/)[0], current))
    .filter((color): color is Rgba => color !== null)
  return stops.flatMap((from, i) => {
    const to = stops[i + 1] ?? from
    return Array.from({ length: 10 }, (_, step) => {
      const t = step / 10
      return { r: from.r + (to.r - from.r) * t, g: from.g + (to.g - from.g) * t, b: from.b + (to.b - from.b) * t, a: from.a + (to.a - from.a) * t }
    })
  })
}

/** Every colour behind the text of an element: the nearest box, up to the card, that paints. */
function backdrop(resolver: CssResolver, element: Element, card: Element): Rgba[] {
  for (let node: Element | null = element; node; node = node === card ? null : node.parentElement) {
    const { color, images } = resolver.background(node)
    const colors = images.length ? layerColors(images[0], resolver.color(node)) : color.a > 0 ? [color] : []
    if (!colors.length) continue
    if (colors.some((paint) => paint.a < 1)) throw new Error(`translucent backdrop on ${node.className}`)
    return colors
  }
  throw new Error('the card paints no background')
}

const TEXTS = [
  ['title', '.multiplayer-medal-copy strong'],
  ['description', '.multiplayer-medal-copy p'],
  ['rank', '.multiplayer-medal-copy small'],
  ['label', '.multiplayer-medal-equipped'],
  ['button', '.multiplayer-medal-equip'],
] as const

interface Reading { card: number; look: 'night' | 'paper'; text: string; ink: string; ratio: number; worst: string }

/** The lowest contrast of each text of each card against the colours behind it. */
function readings(cards: Element[], theme: (typeof THEMES)[number], width: number): Reading[] {
  document.documentElement.dataset.theme = theme
  const resolver = createCssResolver(STYLESHEETS, { width, hover: width >= 1024 })
  return cards.flatMap((card, index) => {
    // A member card is the paper of the member rules; any other card shows the night art.
    const look = card.classList.contains('is-member-tuned') ? 'paper' : 'night'
    return TEXTS.flatMap(([text, selector]) => {
      const element = card.querySelector(selector)
      if (!element?.textContent?.trim()) return []
      const colors = backdrop(resolver, element, card)
      const ink = resolver.textColor(element)
      const ratios = colors.map((paint) => ({ paint, ratio: contrastRatio(over(ink, paint), paint) }))
      const worst = ratios.reduce((low, next) => (next.ratio < low.ratio ? next : low))
      return [{ card: index, look, text, ink: hex(ink), ratio: worst.ratio, worst: hex(worst.paint) }]
    })
  })
}

const scenarios = () => THEMES.flatMap((theme) => WIDTHS.map((width) => ({ theme, width })))
const describeLow = (surface: string, owner: string, theme: string, width: number, { card, look, text, ink, worst, ratio }: Reading) =>
  `${surface} ${owner} ${theme} ${width}px card ${card} (${look}) ${text} ${ink} on ${worst}: ${ratio.toFixed(2)}:1`

beforeEach(() => {
  setLang('pt')
  multiplayerRequestMock.mockReset()
})
afterEach(() => {
  cleanup()
  delete document.documentElement.dataset.theme
})

describe('the generic Weekend League champion card', () => {
  it.each(SURFACES.flatMap((surface) => OWNERS.map(([name, isMember]) => [surface, name, isMember] as const)))(
    'reads at 4.5:1 or more on its background: %s, %s owner',
    async (surface, name, isMember) => {
      const cards = await renderSurface(surface, isMember)
      const low: string[] = []
      const seen = new Set<string>()
      for (const { theme, width } of scenarios()) {
        for (const reading of readings(cards, theme, width)) {
          seen.add(`${reading.look} ${reading.text}`)
          if (reading.ratio < 4.5) low.push(describeLow(surface, name, theme, width, reading))
        }
      }
      expect(low).toEqual([])
      // The test reads the texts it claims to read: title everywhere, the description where the
      // cards are not compact, the rank line, and the label or the button of each card.
      const look = isMember && surface !== 'customizer' ? 'paper' : 'night'
      const expected = ['title', 'rank', surface === 'gallery' || surface === 'customizer' ? 'description' : null, 'label', surface === 'editor' ? 'button' : null]
        .filter(Boolean).map((text) => `${look} ${text}`)
      expect([...seen].sort()).toEqual(expected.sort())
    },
  )

  it('keeps the night art for a free owner and the member paper for a member', async () => {
    const looks: string[] = []
    for (const [name, isMember] of OWNERS) {
      const cards = await renderSurface('gallery', isMember)
      for (const { theme, width } of scenarios()) {
        document.documentElement.dataset.theme = theme
        const resolver = createCssResolver(STYLESHEETS, { width, hover: width >= 1024 })
        const [top] = resolver.background(cards[0]).images
        looks.push(`${name} ${theme} ${width}: ${top.replace(/\s+/g, ' ')}`)
      }
      cleanup()
    }
    expect(looks).toEqual([
      'member light 390: linear-gradient(#faf3e3, #faf3e3)',
      'member light 1440: linear-gradient(#faf3e3, #faf3e3)',
      'member dark 390: linear-gradient(#221e15, #221e15)',
      'member dark 1440: linear-gradient(#221e15, #221e15)',
      'free light 390: linear-gradient(115deg, #191824, #352749, #191824)',
      'free light 1440: linear-gradient(115deg, #191824, #352749, #191824)',
      'free dark 390: linear-gradient(115deg, #191824, #352749, #191824)',
      'free dark 1440: linear-gradient(115deg, #191824, #352749, #191824)',
    ])
  })
})

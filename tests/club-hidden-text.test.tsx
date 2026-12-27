// @vitest-environment jsdom
// Text of the club editor that takes its colour from one rule and its surface from another: the
// visitor button on the page, the profile card of each theme, the room card in each Patrono frame, and
// the initials inside a frame sample. The Back link of the public profile sits on the page the same way.
// All of it reads at WCAG 4.5:1 in both themes. A kit name never breaks inside a word.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BackButton } from '../src/components/BackButton'
import { ClubCustomizer } from '../src/components/ClubCustomizer'
import { DEFAULT_CLUB_IDENTITY } from '../src/clubIdentity'
import type { ClubProfile } from '../src/clubProfile'
import { setLang } from '../src/i18n'
import { MULTIPLAYER_PATRON_FRAMES, type MultiplayerMedalAward } from '../src/multiplayerMedals'
import { MULTIPLAYER_PROFILE_THEME_META } from '../src/multiplayerProfile'
import type { PatronSeasonFrameWindow } from '../src/patronSeasonFrames'
import { contrastRatio, createCssResolver, gradientCentre, over, type CssResolver, type Rgba } from './css-computed'

vi.mock('../src/clubProfile', () => ({ saveClubProfile: vi.fn() }))
const season = vi.hoisted(() => ({ window: null as PatronSeasonFrameWindow | null }))
vi.mock('../src/patronSeasonFrames', async (original) => ({
  ...await original<typeof import('../src/patronSeasonFrames')>(),
  fetchPatronSeasonFrameWindow: async () => season.window,
}))

const read = (path: string) => readFileSync(resolve(__dirname, path), 'utf8')
const STYLESHEETS = ['../src/index.css', '../src/components/ClubIdentity.css', '../src/components/ClubProfileIdentity.css', '../src/screens/MultiplayerProfile.css', '../src/components/ClubCustomizer.css'].map(read)
const WHITE: Rgba = { r: 255, g: 255, b: 255, a: 1 }
// The lighter stripe of the pitch card.
const GRASS: Rgba = { r: 0x2c, g: 0x58, b: 0x38, a: 1 }

const owner = (own: Partial<ClubProfile> = {}) => ({
  displayName: 'Craque', slug: 'craque', bio: '', theme: 'classic', isOwner: true, isMember: false, isPatron: false,
  identity: { ...DEFAULT_CLUB_IDENTITY, clubName: 'Atlético', stadium: 'Vila Nova' }, earnedTitles: [] as string[], equippedFrameKey: null, currentSeason: null, ...own,
}) as ClubProfile
const member = { isMember: true }
const patron = { isMember: true, isPatron: true }
const medals = ['arena_champion_1', 'season_top_10', 'arena_season_5_champion'].map((medalKey, i) => ({ id: `m${i}`, medalKey, awardedAt: '2026-01-01', sourceSeasonNumber: 1 })) as unknown as MultiplayerMedalAward[]

/** The contrast of a text on what shows behind it, dimmed by the opacity of each ancestor. A `surface` is what shows behind `from`. */
function contrast(css: CssResolver, text: Element, surface?: Rgba, from = text): number {
  const chain: Element[] = []
  for (let node: Element | null = text; node; node = node.parentElement) chain.unshift(node)
  let behind: Rgba = css.discPaint(document.documentElement)
  let dim = 1
  for (const node of chain) {
    dim *= Number(css.winners(node).get('opacity')?.value ?? 1)
    if (surface && node === from) behind = surface
    // The paper of a member frame is a gradient layer inside its border.
    const own = node.matches('.player-actions-profile-frame:not(.is-patron-frame)') ? css.discPaint(node) : css.background(node).color
    behind = over({ ...own, a: own.a * dim }, behind)
  }
  const ink = css.textColor(text)
  return contrastRatio(over({ ...ink, a: ink.a * dim }, behind), behind)
}

const open = (profile: ClubProfile) => render(<main className="app"><ClubCustomizer profile={profile} medals={medals} onBack={() => {}} onSaved={() => {}} /></main>).container

afterEach(() => {
  cleanup()
  season.window = null
  delete document.documentElement.dataset.theme
})

describe.each(['light', 'dark'] as const)('club editor, %s theme', (theme) => {
  const css = createCssResolver(STYLESHEETS, { width: 1440 })
  const paint = (profile: ClubProfile) => {
    setLang('pt')
    document.documentElement.dataset.theme = theme
    return open(profile)
  }

  it('shows both labels of the visitor button', () => {
    paint(owner())
    const button = screen.getByRole('button', { name: 'Ver como visitante' })
    expect(contrast(css, button)).toBeGreaterThanOrEqual(4.5)
    fireEvent.click(button)
    expect(contrast(css, screen.getByRole('button', { name: 'Voltar a customizar' }))).toBeGreaterThanOrEqual(4.5)
  })

  it.each(MULTIPLAYER_PROFILE_THEME_META.map(({ key }) => key))('shows every text of the %s profile card', (card) => {
    const container = paint(owner({ ...patron, theme: card }))
    const texts = [...container.querySelectorAll('.club-public-preview :is(.club-player-title,h2,p,.club-preview-stats small,.club-preview-stats strong)')]
    expect(texts.length).toBeGreaterThan(8)
    const preview = container.querySelector('.club-public-preview')!
    // The gold wash is see-through: the paper of the page and its dots of 7% ink show behind it. It is
    // brightest in the middle of its gradient, and it moves: any text can sit there.
    const dot = over({ ...css.textColor(document.body), a: 0.07 }, css.background(document.body).color)
    const gold = () => over(gradientCentre(css.background(preview).images[0], css.textColor(preview)), dot)
    const surface = card === 'stadium' ? GRASS : card === 'gold' ? gold() : undefined
    for (const text of texts) expect(contrast(css, text, surface), text.textContent!).toBeGreaterThanOrEqual(4.5)
  })

  it('shows the READY seal of the room card', () => {
    expect(contrast(css, paint(owner()).querySelector('.club-room-preview>small')!)).toBeGreaterThanOrEqual(4.5)
  })

  it.each(MULTIPLAYER_PATRON_FRAMES.map(({ key }) => key))('shows every text of the room card in the frame %s', (equippedFrameKey) => {
    const card = paint(owner({ ...patron, equippedFrameKey })).querySelector('.club-room-preview.is-patron-frame')!
    const texts = [...card.querySelectorAll(':scope>div>:is(strong,span)')]
    expect(texts).toHaveLength(4)
    // The scene moves behind the plates: white is the brightest it can get.
    for (const text of texts) expect(contrast(css, text, WHITE, text.parentElement!), text.textContent!).toBeGreaterThanOrEqual(4.5)
    // Its glints pass in front of anything that is not raised above them.
    for (const raised of card.querySelectorAll(':scope>:is(div,small)')) expect(css.winners(raised).get('z-index')?.value).toBe('1')
  })

  it('shows the Back link of the public profile', () => {
    document.documentElement.dataset.theme = theme
    const { container } = render(<main className="multiplayer-profile-screen club-profile-page"><div className="multiplayer-profile-topbar"><BackButton onClick={() => {}} /></div></main>)
    const back = container.querySelector('.link-btn')!
    // The paper of the page carries dots of 7% ink at most: a letter can sit on one.
    const dot = over({ ...css.textColor(container.querySelector('main')!), a: 0.07 }, css.background(document.body).color)
    expect(contrast(css, back, dot)).toBeGreaterThanOrEqual(4.5)
  })

  it.each([['free', {}], ['member', member], ['member wearing it', { ...member, equippedFrameKey: 'member' }], ['patron', patron]] as const)('shows the initials in every frame sample, %s', (_name, tier) => {
    const container = paint(owner(tier))
    const samples = [...container.querySelectorAll('.club-frame-options>button>.player-actions-profile-frame>span:not(.player-actions-frame-medal)')]
    expect(samples).toHaveLength(2 + medals.length + MULTIPLAYER_PATRON_FRAMES.length)
    for (const initials of samples) {
      // The art of a Patrono frame moves behind the initials: white is the brightest it can get.
      const art = initials.closest('.is-patron-frame') ? WHITE : undefined
      expect(contrast(css, initials, art), initials.parentElement!.className).toBeGreaterThanOrEqual(4.5)
    }
    // Every sample but "no frame" has an icon at its left: the initials start after it.
    const withIcon = [...container.querySelectorAll('.club-frame-options>button>:has(>.player-actions-frame-medal)')]
    expect(withIcon).toHaveLength(1 + medals.length + MULTIPLAYER_PATRON_FRAMES.length)
    for (const sample of withIcon) expect(css.winners(sample).get('padding-inline')?.value, sample.className).toBe('29px 0')
  })
})

describe('frame samples', () => {
  it.each([320, 390, 768, 901, 1440])('are wide enough for the icon, two wide initials and the corner inlay at %i px', (width) => {
    setLang('pt')
    const container = open(owner(patron))
    const css = createCssResolver(STYLESHEETS, { width })
    const options = container.querySelector('#club-frame>.club-options')!
    const columns = css.winners(options).get('grid-template-columns')?.value
    const floor = Number(/^repeat\(auto-fill,minmax\((\d+)px,1fr\)\)$/.exec(columns ?? '')?.[1])
    const button = css.winners(options.querySelector(':scope>button')!)
    const padding = Number.parseFloat(button.get('padding')!.value)
    const border = Number.parseFloat(button.get('border')!.value)
    expect(floor - 2 * (padding + border)).toBeGreaterThanOrEqual(74)
    // The category titles take a row of their own, not a column.
    for (const title of options.querySelectorAll('.club-option-category')) expect(css.winners(title).get('grid-column')?.value).toBe('1/-1')
  })

  it.each([320, 390, 768, 901, 1440])('leave the note of the season frames a whole row at %i px', async (width) => {
    setLang('pt')
    season.window = { seasonNumber: 7, medalKeys: ['patron_s7_listrada', 'patron_s7_faixa', 'patron_s7_aros'] }
    const container = open(owner())
    const note = await waitFor(() => container.querySelector('.club-season-frames>.club-season-frames-note') ?? Promise.reject(new Error('no note')))
    expect(createCssResolver(STYLESHEETS, { width }).winners(note).get('grid-column')?.value).toBe('1/-1')
  })
})

describe('kit names', () => {
  it.each([320, 390, 768, 900, 1440])('wrap between words at %i px', (width) => {
    setLang('pt')
    const container = open(owner(patron))
    const css = createCssResolver(STYLESHEETS, { width })
    const names = [...container.querySelectorAll('#club-kit>.club-options>button')]
    expect(names.length).toBeGreaterThan(5)
    for (const name of names) expect(css.winners(name).get('overflow-wrap')?.value).toBe('break-word')
    // `break-word` still breaks a word wider than its column, so six columns need a wide editor.
    const columns = css.winners(container.querySelector('#club-kit>.club-options')!).get('grid-template-columns')?.value
    expect(columns).toBe(`repeat(${width <= 900 ? 3 : 6},minmax(0,1fr))`)
  })
})

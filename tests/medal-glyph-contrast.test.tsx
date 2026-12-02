// @vitest-environment jsdom
// The glyph on the disc of a medal card must stay readable (WCAG 3:1, the minimum for large text
// and graphics) in the room player sheet, where the cards are compact, in both themes and for
// member and free owners. The sheet paints each disc like the public gallery does.
// QA t_88bbd633 found the FDS #4 crown and the pre-season PT invisible in the member sheet (triage
// t_eb2cea21): their disc colours lived only under the public profile page.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MultiplayerMedalGallery } from '../src/components/MultiplayerMedalGallery'
import { PlayerActionsSheet } from '../src/components/PlayerActionsSheet'
import { setLang } from '../src/i18n'
import type { MultiplayerPlayer } from '../src/multiplayer'
import type { MultiplayerMedalAward } from '../src/multiplayerMedals'
import { isEmojiGlyph, MEDAL_FRAME_KEYS } from '../scripts/medal-frame-keys.mjs'
import { contrastRatio, createCssResolver, hex, over } from './css-computed'

const multiplayerRequestMock = vi.hoisted(() => vi.fn())
vi.mock('../src/multiplayerClient', () => ({ multiplayerRequest: multiplayerRequestMock }))

// The room loads index.css; the public profile page adds its own stylesheet.
const INDEX_CSS = readFileSync(resolve(__dirname, '../src/index.css'), 'utf8')
const PROFILE_CSS = readFileSync(resolve(__dirname, '../src/screens/MultiplayerProfile.css'), 'utf8')

// One key per medal frame look, shared with scripts/check-medal-glyph-contrast.mjs.
const MEDAL_KEYS: string[] = MEDAL_FRAME_KEYS
const awards: MultiplayerMedalAward[] = MEDAL_KEYS.map((medalKey, index) => ({
  id: `award-${index}`,
  medalKey,
  seasonKey: 'qa-glyph-contrast',
  finalRank: index + 1,
  awardedAt: '2026-11-01T03:00:00Z',
  equipped: medalKey === 'v3_participant',
}))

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

const THEMES = ['light', 'dark'] as const
const WIDTHS = [390, 1440] as const
const OWNERS = [['member', true], ['free', false]] as const
type Theme = (typeof THEMES)[number]

/** The room player sheet of the owner, open on every medal. */
async function renderSheet(isMember: boolean) {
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
  const view = render(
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
  // A member owner also gets the member frame card, first.
  await waitFor(() => expect(view.container.querySelectorAll('.player-actions-sheet .multiplayer-medal-grid.is-compact .multiplayer-medal')).toHaveLength(MEDAL_KEYS.length + (isMember ? 1 : 0)))
  return view.container.querySelector('.player-actions-sheet')!
}

/** The medal gallery of the public profile page of the owner. */
function renderGallery(isMember: boolean) {
  const view = render(
    <main className="multiplayer-profile-screen club-profile-page">
      <section className="multiplayer-profile-medals">
        <MultiplayerMedalGallery medals={awards} isMember={isMember} />
      </section>
    </main>,
  )
  return view.container.querySelector('.multiplayer-profile-medals')!
}

interface Disc { key: string; glyph: string; disc: string; ink: string; ratio: number }

/** The disc colour behind each glyph and the glyph colour, per medal, in one theme and width. */
function discs(root: Element, stylesheets: string[], theme: Theme, width: number): Disc[] {
  document.documentElement.dataset.theme = theme
  const resolver = createCssResolver(stylesheets, { width, hover: width >= 1024 })
  const cards = [...root.querySelectorAll('.multiplayer-medal:not(.is-member-frame-option)')]
  expect(cards).toHaveLength(MEDAL_KEYS.length)
  return cards.map((card, index) => {
    const icon = card.querySelector('.multiplayer-medal-icon')!
    const disc = resolver.discPaint(icon)
    // A disc that lets the card art through has no single colour to measure against.
    expect(disc.a, `${MEDAL_KEYS[index]}: translucent disc`).toBe(1)
    const ink = over(resolver.textColor(icon), disc)
    return { key: MEDAL_KEYS[index], glyph: icon.textContent ?? '', disc: hex(disc), ink: hex(ink), ratio: contrastRatio(ink, disc) }
  })
}

const scenarios = () => THEMES.flatMap((theme) => WIDTHS.map((width) => ({ theme, width })))

beforeEach(() => {
  setLang('pt')
  multiplayerRequestMock.mockReset()
})
afterEach(() => {
  cleanup()
  delete document.documentElement.dataset.theme
})

describe('medal disc glyphs in the room player sheet', () => {
  it('shows the FDS #4 crown and the pre-season PT of a member in both themes, 390 and 1440 px', async () => {
    const sheet = await renderSheet(true)
    for (const { theme, width } of scenarios()) {
      const byKey = new Map(discs(sheet, [INDEX_CSS], theme, width).map((disc) => [disc.key, disc]))
      for (const key of ['weekend_004_champion', 'preseason_champion']) {
        const { glyph, ink, disc, ratio } = byKey.get(key)!
        expect(ratio, `${theme} ${width}px ${key} "${glyph}" ${ink} on ${disc}`).toBeGreaterThanOrEqual(3)
      }
    }
  })

  it.each(OWNERS)('keeps every text glyph at 3:1 or more on its disc, %s owner', async (_, isMember) => {
    const sheet = await renderSheet(isMember)
    const low: string[] = []
    for (const { theme, width } of scenarios()) {
      for (const { key, glyph, ink, disc, ratio } of discs(sheet, [INDEX_CSS], theme, width)) {
        if (!isEmojiGlyph(glyph) && ratio < 3) low.push(`${theme} ${width}px ${key} "${glyph}" ${ink} on ${disc}: ${ratio.toFixed(2)}:1`)
      }
    }
    expect(low).toEqual([])
  })

  it.each(OWNERS)('paints every disc and glyph like the public gallery, %s owner', async (_, isMember) => {
    const sheet = await renderSheet(isMember)
    const sheetDiscs = scenarios().map(({ theme, width }) => discs(sheet, [INDEX_CSS], theme, width))
    cleanup()
    const gallery = renderGallery(isMember)
    const galleryDiscs = scenarios().map(({ theme, width }) => discs(gallery, [INDEX_CSS, PROFILE_CSS], theme, width))
    const differences = scenarios().flatMap(({ theme, width }, scenario) => sheetDiscs[scenario].flatMap((disc, index) => {
      const shown = galleryDiscs[scenario][index]
      return disc.disc === shown.disc && disc.ink === shown.ink
        ? []
        : [`${theme} ${width}px ${disc.key}: sheet ${disc.ink} on ${disc.disc}, gallery ${shown.ink} on ${shown.disc}`]
    }))
    expect(differences).toEqual([])
  })
})

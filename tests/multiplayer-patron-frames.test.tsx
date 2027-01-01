// @vitest-environment jsdom
import './dom-setup'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn(async () => null) }))

import { MembershipBadge } from '../src/components/MembershipBadge'
import { membershipBadgeTier } from '../src/components/membershipBadgeTier'
import { MultiplayerPatronFrameGallery } from '../src/components/MultiplayerMedalGallery'
import { PlayerFrame, PlayerFrameIcon } from '../src/components/PlayerFrame'
import { playerFrameClasses, playerFrameMedalKey } from '../src/components/playerFrameClasses'
import { setLang } from '../src/i18n'
import {
  MULTIPLAYER_PATRON_FRAMES,
  isMultiplayerPatronFrameKey,
  multiplayerFrameClass,
  multiplayerFrameIcon,
  multiplayerFrameLabel,
  multiplayerPatronFrameClass,
  multiplayerPlayerFrameKey,
} from '../src/multiplayerMedals'
import { multiplayerPublicProfileFromRow } from '../src/multiplayerProfile'
import { playersWithRoomSessionFrames } from '../supabase/functions/_shared/multiplayerRoomSession'
import { contrastRatio, createCssResolver, type CssResolver } from './css-computed'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')
const readPatronMigration = () => read('supabase/migrations/0116_patron_frames_and_loadout.sql')

beforeEach(() => {
  setLang('pt')
})

afterEach(() => {
  cleanup()
  delete document.documentElement.dataset.theme
})

describe('patron frame registry', () => {
  it('keeps six frames with distinct keys, icons and labels', () => {
    expect(MULTIPLAYER_PATRON_FRAMES).toHaveLength(6)
    const keys = MULTIPLAYER_PATRON_FRAMES.map((frame) => frame.key)
    const icons = MULTIPLAYER_PATRON_FRAMES.map((frame) => frame.icon)
    const labels = MULTIPLAYER_PATRON_FRAMES.map((frame) => multiplayerFrameLabel(frame.key))
    expect(new Set(keys).size).toBe(6)
    expect(new Set(icons).size).toBe(6)
    expect(new Set(labels).size).toBe(6)
  })

  it('builds one class string per frame and routes the shared frame helpers', () => {
    for (const frame of MULTIPLAYER_PATRON_FRAMES) {
      expect(isMultiplayerPatronFrameKey(frame.key)).toBe(true)
      expect(multiplayerPatronFrameClass(frame.key)).toBe(`is-patron-frame is-patron-frame-${frame.slug}`)
      expect(multiplayerFrameClass(frame.key)).toBe(`is-patron-frame is-patron-frame-${frame.slug}`)
      expect(multiplayerFrameIcon(frame.key)).toBe(frame.icon)
    }
    expect(isMultiplayerPatronFrameKey('v3_champion')).toBe(false)
    expect(isMultiplayerPatronFrameKey('member')).toBe(false)
    expect(multiplayerFrameClass('member')).toBe('is-member-frame')
  })

  it('matches every registry frame with a seat and medal rule in the stylesheet', () => {
    const css = read('src/index.css')
    for (const frame of MULTIPLAYER_PATRON_FRAMES) {
      expect(css).toContain(`.player-seat.is-patron-frame-${frame.slug}`)
      expect(css).toContain(`.multiplayer-medal.is-patron-frame-${frame.slug}`)
      expect(css).toContain(`.player-actions-profile-frame.is-patron-frame-${frame.slug}`)
    }
    expect(css).toContain('@keyframes patron-aurora-stars')
    const reduced = css.slice(css.lastIndexOf('@media (prefers-reduced-motion: reduce)'))
    expect(css).toContain('.player-seat.is-patron-frame.is-patron-tuned')
    expect(reduced.length).toBeGreaterThan(0)
    const reduceBlocks = css.split('@media (prefers-reduced-motion: reduce)')
    expect(reduceBlocks.some((block) => block.includes('.player-seat.is-patron-frame.is-patron-tuned'))).toBe(true)
  })

  it('gives every frame its own cut, not only its own palette', () => {
    const css = read('src/index.css')
    const rule = (slug: string) => {
      const start = css.indexOf(`.multiplayer-medal.is-patron-frame-${slug},`)
      expect(start).toBeGreaterThan(-1)
      return css.slice(start, css.indexOf('}', start))
    }
    // Aurora: double ring. Maré: wave-cut bottom. Prisma: chamfered octagon.
    expect(rule('aurora')).toContain('border-radius: 22px 6px 22px 6px')
    expect(css).toContain('.player-seat.is-patron-frame-aurora::after')
    expect(rule('mare')).toContain('clip-path: polygon(')
    expect(rule('mare')).toContain('padding-bottom: 30px')
    expect(rule('prisma')).toContain('clip-path: polygon(')
    expect(rule('prisma')).toContain('46% 50%')
    // Brasa: notched corners plus an ember ring. Relva: turf band. Eclipse: thick ring.
    expect(rule('brasa')).toContain('clip-path: polygon(')
    expect(css).toContain('.player-seat.is-patron-frame-brasa::after')
    expect(rule('relva')).toContain('border-width: 3px 3px 14px')
    expect(rule('relva')).toContain('repeating-linear-gradient(90deg')
    expect(rule('eclipse')).toContain('border-radius: 999px')
    expect(rule('eclipse')).toContain('border-width: 7px')
    expect(css).toContain('.player-seat.is-patron-frame-eclipse::after')
    // No frame may stay a plain rounded rectangle.
    const plain = MULTIPLAYER_PATRON_FRAMES.filter((frame) => {
      const body = rule(frame.slug)
      return !body.includes('clip-path')
        && !body.includes('border-width')
        && !css.includes(`.player-seat.is-patron-frame-${frame.slug}::after`)
    })
    expect(plain).toEqual([])
  })

  it('gives every frame its own thematic keyframes in all three contexts', () => {
    const css = read('src/index.css')
    // One theme per frame: galaxy, swell, neon flicker, embers, glints, orbit.
    const themes: Record<string, string[]> = {
      aurora: ['patron-aurora-nebula', 'patron-aurora-stars'],
      mare: ['patron-mare-tide', 'patron-mare-swell'],
      prisma: ['patron-prisma-sweep', 'patron-prisma-flicker'],
      brasa: ['patron-brasa-breathe', 'patron-brasa-sparks'],
      relva: ['patron-relva-sun', 'patron-relva-glint'],
      eclipse: ['patron-eclipse-orbit'],
    }
    const allNames = Object.values(themes).flat()
    expect(new Set(allNames).size).toBe(allNames.length)

    for (const [slug, names] of Object.entries(themes)) {
      for (const name of names) {
        expect(css).toContain(`@keyframes ${name}`)
        // The frame rule must reference its own keyframe, never a shared one.
        expect(css).toContain(`animation: ${name}`)
        expect(name.startsWith(`patron-${slug}-`)).toBe(true)
      }
      // Every context drives the frame: seat, name plate and gallery card.
      for (const context of ['.multiplayer-medal', '.player-actions-profile-frame', '.player-seat']) {
        const drives = css.includes(`${context}.is-patron-frame-${slug}.is-patron-tuned`)
          || css.includes(`${context}.is-patron-frame-${slug}::before`)
          || css.includes(`${context}.is-patron-frame-${slug}.is-patron-tuned::after`)
          || css.includes(`${context}.is-patron-frame-${slug}::after`)
        expect(drives).toBe(true)
      }
    }
    // No frame may fall back to the removed shared sliding gradient.
    expect(css).not.toContain('animation: patron-frame-flow')
  })

  it('keeps every frame duration inside the four-to-ten second band', () => {
    const css = read('src/index.css')
    const durations = [...css.matchAll(/animation: patron-[a-z-]+ ([\d.]+)s/g)].map((match) => Number(match[1]))
    expect(durations.length).toBeGreaterThanOrEqual(11)
    for (const duration of durations) {
      expect(duration).toBeGreaterThanOrEqual(4)
      expect(duration).toBeLessThanOrEqual(10)
    }
  })

  it('keeps the rich state visible in a still capture and static under reduced motion', () => {
    const css = read('src/index.css')
    // Playwright freezes animations on the 0% frame, so 0% must already be the rich state.
    const stars = css.slice(css.indexOf('@keyframes patron-aurora-stars'))
    expect(stars.slice(0, 120)).toContain('0%, 100% { opacity: 0.95')
    const glint = css.slice(css.indexOf('@keyframes patron-relva-glint'))
    expect(glint.slice(0, 90)).toContain('from { background-position: 8% 0')
    // The drift starts off-origin and the sweep starts on the border, so a still shows both.
    expect(css).toMatch(/@property --patron-drift-x \{[^}]*initial-value: 32%;/)
    expect(css).toMatch(/@property --patron-drift-y \{[^}]*initial-value: 68%;/)
    expect(css).toMatch(/@property --patron-sweep \{[^}]*initial-value: 30%;/)
    const sweep = css.slice(css.indexOf('@keyframes patron-border-sweep'))
    expect(sweep.slice(0, 80)).toContain('0% { --patron-sweep: 30%; }')
    const reduceBlocks = css.split('@media (prefers-reduced-motion: reduce)')
    const frozen = reduceBlocks.some((block) =>
      block.includes('.player-seat.is-patron-frame::before')
      && block.includes('.player-seat.is-patron-frame::after'))
    expect(frozen).toBe(true)
  })

  it('tunes a patron frame even when the row omits the tier flag', () => {
    const frameKey = MULTIPLAYER_PATRON_FRAMES[0].key
    expect(playerFrameClasses(frameKey, {})).toContain('is-patron-tuned')
    // A patron who wears a medal gets the medal motion, which lives under is-member-tuned.
    expect(playerFrameClasses('v3_champion', { isPatron: true })).toContain('is-member-tuned')
    expect(playerFrameClasses('v3_champion', { isPatron: true })).not.toContain('is-patron-tuned')
    expect(playerFrameClasses('v3_champion', { isMember: true })).toContain('is-member-tuned')
    expect(playerFrameClasses('v3_champion', { isMember: false })).not.toContain('is-member-tuned')
    expect(playerFrameClasses(null, { isMember: true })).toBe('')
  })

  it('keeps a patron frame for a player row and drops it when the row denies the tier', () => {
    const frameKey = MULTIPLAYER_PATRON_FRAMES[1].key
    expect(multiplayerPlayerFrameKey({ is_member: true, equipped_frame_key: frameKey })).toBe(frameKey)
    expect(multiplayerPlayerFrameKey({ is_member: true, is_patron: true, equipped_frame_key: frameKey })).toBe(frameKey)
    expect(multiplayerPlayerFrameKey({ is_member: true, is_patron: false, equipped_frame_key: frameKey })).toBe('member')
    expect(multiplayerPlayerFrameKey({ is_member: false, is_patron: false, equipped_frame_key: frameKey })).toBeNull()
  })
})

describe('membership badge', () => {
  it('renders both paid tiers and nothing for a free player', () => {
    const member = render(<MembershipBadge tier="member" />)
    expect(member.container.querySelector('.member-badge')?.textContent).toBe('membro')
    expect(member.container.querySelector('.is-patron')).toBeNull()
    cleanup()

    const patron = render(<MembershipBadge tier="patron" />)
    const badge = patron.container.querySelector('.member-badge')
    expect(badge?.textContent).toBe('PATRONO')
    expect(badge?.classList.contains('is-patron')).toBe(true)
    expect(badge?.classList.contains('patron-badge')).toBe(true)
    cleanup()

    const free = render(<MembershipBadge tier="none" />)
    expect(free.container.querySelector('.member-badge')).toBeNull()
  })

  it.each(['light', 'dark'])('keeps the text of the member badge at 4.5:1 or more in %s mode', (theme) => {
    document.documentElement.dataset.theme = theme
    const styles = ['src/index.css', 'src/screens/MultiplayerProfile.css', 'src/screens/PassportApp.css', 'src/components/WeekendLeague.css'].map(read)
    const badge = <MembershipBadge tier="member" />
    const view = render(
      <>
        <p>{badge}</p>
        <div className="ranking-name-cell">{badge}</div>
        <div className="club-profile-membership">{badge}</div>
        <div className="pass-rank-row">{badge}</div>
        <div className="weekend-league-top"><span className="team-name-label is-member">{badge}</span></div>
        <div className="friends-person-button">{badge}</div>
        <div className="player-seat"><span className="seat-badge-row">{badge}</span></div>
      </>,
    )
    const badges = [...view.container.querySelectorAll('.member-badge')]
    expect(badges).toHaveLength(7)
    for (const width of [390, 1440]) {
      const css = createCssResolver(styles, { width })
      for (const label of badges) {
        const behind = css.background(label).color
        expect(behind.a, 'the badge is opaque').toBe(1)
        expect(contrastRatio(css.textColor(label), behind), `.${label.parentElement!.className} at ${width} px`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it('reads the tier from a row and prefers patron over member', () => {
    expect(membershipBadgeTier({ is_member: true, is_patron: true })).toBe('patron')
    expect(membershipBadgeTier({ is_member: true })).toBe('member')
    expect(membershipBadgeTier({ is_member: false, is_patron: false })).toBe('none')
    expect(membershipBadgeTier({})).toBe('none')
  })
})

describe('patron frame gallery', () => {
  it('locks the section for a non-patron and offers one upsell call', () => {
    const onUpsell = vi.fn()
    const view = render(<MultiplayerPatronFrameGallery isPatron={false} onUpsell={onUpsell} />)
    expect(view.container.querySelectorAll('.multiplayer-medal')).toHaveLength(6)
    expect(view.container.querySelectorAll('.is-patron-locked')).toHaveLength(6)
    expect(view.container.querySelector('.multiplayer-medal.is-patron-tuned')).toBeNull()
    // The locked card still previews the real frame, so the preview keeps the tuned class.
    expect(view.container.querySelectorAll('.patron-frame-preview.is-patron-tuned')).toHaveLength(6)
    const buttons = screen.getAllByRole('button', { name: 'Virar Patrono' })
    expect(buttons).toHaveLength(6)
    buttons[0].click()
    expect(onUpsell).toHaveBeenCalledTimes(1)
  })

  it('unlocks the section for a patron and marks the equipped frame', () => {
    const onEquip = vi.fn()
    const equippedKey = MULTIPLAYER_PATRON_FRAMES[2].key
    const view = render(
      <MultiplayerPatronFrameGallery isPatron displayName="Craque 10" equippedFrameKey={equippedKey} onEquip={onEquip} />,
    )
    expect(view.container.querySelectorAll('.multiplayer-medal.is-patron-tuned')).toHaveLength(6)
    expect(view.container.querySelector('.is-patron-locked')).toBeNull()
    // Every card previews the frame on the player's own name plate.
    const previews = view.container.querySelectorAll('.patron-frame-preview')
    expect(previews).toHaveLength(6)
    expect(previews[0].textContent).toContain('Craque 10')
    for (const frame of MULTIPLAYER_PATRON_FRAMES) {
      expect(view.container.querySelector(`.patron-frame-preview.is-patron-frame-${frame.slug}`)).toBeTruthy()
    }
    const equipped = view.container.querySelector('.multiplayer-medal.is-equipped')
    expect(equipped?.classList.contains(`is-patron-frame-${MULTIPLAYER_PATRON_FRAMES[2].slug}`)).toBe(true)
    expect(within(equipped as HTMLElement).getByText('moldura em uso')).toBeTruthy()
    // Every other frame can be worn, and a patron is never asked to become one.
    expect(screen.getAllByRole('button', { name: 'Usar moldura' })).toHaveLength(5)
    expect(screen.queryByRole('button', { name: 'Virar Patrono' })).toBeNull()
    screen.getAllByRole('button', { name: 'Usar moldura' })[0].click()
    expect(onEquip).toHaveBeenCalledWith(MULTIPLAYER_PATRON_FRAMES[0].key)
  })
})

describe('patron loadout migration', () => {
  it('extends the loadout constraint with the patron frame', () => {
    const sql = readPatronMigration()
    expect(sql).toContain('add column if not exists patron_frame_key text')
    expect(sql).toContain("(frame_key = 'medal' and award_id is not null and patron_frame_key is null)")
    expect(sql).toContain("or (frame_key = 'member' and award_id is null and patron_frame_key is null)")
    expect(sql).toContain("or (frame_key = 'patron' and patron_frame_key is not null)")
    expect(sql).toContain('not valid;')
    expect(sql).toContain('validate constraint multiplayer_medal_loadouts_frame_key_check')
    for (const frame of MULTIPLAYER_PATRON_FRAMES) {
      expect(sql).toContain(`'${frame.key}'`)
    }
  })

  it('gates the equip RPC behind the patron tier', () => {
    const sql = readPatronMigration()
    const rpc = sql.slice(
      sql.indexOf('create or replace function public.multiplayer_equip_patron_frame('),
      sql.indexOf('revoke execute on function public.multiplayer_equip_patron_frame(text, uuid)'),
    )
    expect(rpc).toContain('public.is_patron(profiles)')
    expect(rpc).toContain("raise exception 'multiplayer-frame-patron-only' using errcode = '42501'")
    expect(rpc).toContain("raise exception 'multiplayer-frame-medal-not-owned' using errcode = '42501'")
    expect(rpc).toContain("raise exception 'multiplayer-frame-unknown' using errcode = '22023'")
    expect(sql).toContain('grant execute on function public.multiplayer_equip_patron_frame(text, uuid) to authenticated')
  })

  it('keeps the patron frame while the player swaps the displayed medal', () => {
    const sql = readPatronMigration()
    const rpc = sql.slice(
      sql.indexOf('create or replace function public.multiplayer_equip_medal(p_award_id uuid)'),
      sql.indexOf('revoke execute on function public.multiplayer_equip_medal(uuid)'),
    )
    expect(rpc).toContain('keeps_patron_frame')
    expect(rpc).toContain('public.is_patron(profiles)')
    expect(rpc).toContain('set award_id = p_award_id')
    expect(rpc).toContain("frame_key = 'medal'")
  })

  it('projects the patron tier and drops an expired frame in the profile row', () => {
    const sql = readPatronMigration()
    const row = sql.slice(
      sql.indexOf('create function public._multiplayer_profile_row(profile_user_id uuid)'),
      sql.indexOf('revoke all on function public._multiplayer_profile_row(uuid)'),
    )
    expect(row).toContain('is_patron boolean')
    expect(row).toContain('equipped_medal_key text')
    expect(row).toContain("when loadouts.frame_key = 'patron' and public.is_patron(profiles) then loadouts.patron_frame_key")
    expect(row).toContain("when loadouts.frame_key = 'patron' and equipped_award.medal_key is not null then equipped_award.medal_key")
    expect(row).toContain('equipped_award.medal_key as equipped_medal_key')
  })

  it('recreates every wrapper that returns the profile row type', () => {
    const sql = readPatronMigration()
    for (const wrapper of [
      'public.multiplayer_public_profile(text)',
      'public.multiplayer_public_profile_by_user_key(text)',
      'public.multiplayer_my_public_profile()',
      'public.multiplayer_update_public_profile(text, text, text)',
    ]) {
      expect(sql).toContain(`drop function if exists ${wrapper}`)
    }
    expect(sql).toContain('drop function if exists public._multiplayer_profile_row(uuid)')
    expect(sql.match(/is_patron boolean/g)?.length).toBe(5)
    expect(sql.match(/equipped_medal_key text/g)?.length).toBe(5)
  })
})

describe('profile row hydration', () => {
  it('shapes the patron tier and the displayed medal key', () => {
    const profile = multiplayerPublicProfileFromRow({
      slug: 'craque-10',
      display_name: 'Craque 10',
      is_member: true,
      is_patron: true,
      equipped_frame_key: 'patron_prisma',
      equipped_medal_key: 'v3_champion',
      medals: [],
    })
    expect(profile?.isPatron).toBe(true)
    expect(profile?.equippedFrameKey).toBe('patron_prisma')
    expect(profile?.equippedMedalKey).toBe('v3_champion')
  })
})

describe('room session patron hydration', () => {
  const player = (overrides: Record<string, unknown> = {}) => ({
    id: 'player-1',
    auth_user_id: 'user-1',
    is_member: true,
    ...overrides,
  })

  it('carries the patron frame and the live patron flag onto the seat', async () => {
    const players = await playersWithRoomSessionFrames(
      { readFrames: async () => new Map([['user-1', { frameKey: 'patron_aurora', isPatron: true }]]) },
      [player()],
    )
    expect(players[0].equipped_frame_key).toBe('patron_aurora')
    expect(players[0].is_patron).toBe(true)
  })

  it('falls back to the resolved frame when the patron tier expired', async () => {
    const players = await playersWithRoomSessionFrames(
      { readFrames: async () => new Map([['user-1', { frameKey: 'v3_champion', isPatron: false }]]) },
      [player()],
    )
    expect(players[0].equipped_frame_key).toBe('v3_champion')
    expect(players[0].is_patron).toBe(false)
  })

  it('falls back to the member frame when an expired patron owns no medal', async () => {
    const players = await playersWithRoomSessionFrames(
      { readFrames: async () => new Map([['user-1', { frameKey: null, isPatron: false }]]) },
      [player()],
    )
    expect(players[0].equipped_frame_key).toBe('member')
    expect(players[0].is_patron).toBe(false)
  })

  it('still revokes a member frame from a lapsed member', async () => {
    const players = await playersWithRoomSessionFrames(
      { readFrames: async () => new Map([['user-1', { frameKey: 'member', isPatron: false }]]) },
      [player({ is_member: false })],
    )
    expect(players[0].equipped_frame_key).toBeNull()
  })
})

describe('patron frame motion in every seat state', () => {
  const css = read('src/index.css')
  const ruleBody = (selector: string) => {
    const start = css.indexOf(`${selector} {`)
    expect(start).toBeGreaterThan(-1)
    return css.slice(start, css.indexOf('}', start))
  }

  it('drives the drift through custom properties, so extra layers never freeze the border', () => {
    for (const name of ['patron-aurora-nebula', 'patron-mare-tide', 'patron-prisma-sweep', 'patron-relva-sun', 'patron-border-drift']) {
      const body = css.slice(css.indexOf(`@keyframes ${name}`), css.indexOf('}\n}', css.indexOf(`@keyframes ${name}`)))
      expect(body).toContain('--patron-drift-x')
      expect(body).not.toContain('background-position')
    }
    // The confirmed seat changes only the surface. It used to repeat a three-layer list that
    // the two-value keyframes could not move.
    const confirmed = ruleBody('.player-seat.is-member.is-patron-frame')
    expect(confirmed).toContain('--seat-confirmed-wash')
    expect(confirmed).not.toContain('background-position')
    expect(confirmed).not.toContain('background:')
  })

  it('runs the border sweep on all six frames in all three contexts', () => {
    for (const frame of MULTIPLAYER_PATRON_FRAMES) {
      for (const context of ['.multiplayer-medal', '.player-actions-profile-frame', '.player-seat']) {
        const selector = `${context}.is-patron-frame-${frame.slug}.is-patron-tuned`
        const start = css.indexOf(`${selector} {`) > -1 ? css.indexOf(`${selector} {`) : css.indexOf(`${selector},`)
        expect(start, selector).toBeGreaterThan(-1)
        const body = css.slice(start, css.indexOf('}', start))
        expect(body, selector).toContain('patron-border-sweep')
      }
    }
    expect(css).toContain('@keyframes patron-border-sweep')
    expect(css).toContain('var(--patron-sweep-gradient) border-box')
  })

  it('fills every seat and name plate with its own moving scene', () => {
    const bases = new Set<string>()
    for (const frame of MULTIPLAYER_PATRON_FRAMES) {
      const body = ruleBody(`.player-seat.is-patron-frame-${frame.slug},\n.player-actions-profile-frame.is-patron-frame-${frame.slug}`)
      for (const layer of ['--patron-fill-1:', '--patron-fill-2:', '--patron-fill-3:', '--patron-fill-base:']) {
        expect(body, `${frame.slug} ${layer}`).toContain(layer)
      }
      bases.add(body.slice(body.indexOf('--patron-fill-base:')).split(';')[0])
    }
    expect(bases.size).toBe(MULTIPLAYER_PATRON_FRAMES.length)
    // One shared rule paints the fill, and the drift moves the three scene layers.
    const fill = ruleBody('.player-actions-profile-frame.is-patron-frame.has-equipped-frame')
    expect(fill).toContain('var(--patron-fill-1) padding-box')
    expect(fill).toContain('calc(100% - var(--patron-drift-x)) var(--patron-drift-y)')
    expect(css).toContain('.player-seat.is-patron-frame.has-equipped-frame,')
  })

  it('reduces the neutral wash after READY without replacing frame motion', () => {
    const ready = ruleBody('.player-seat.is-member.has-equipped-frame.is-ready')
    expect(ready).toContain('var(--paper) 70%')
    expect(ready).toContain('rgba(128, 128, 128, 0.12)')
    expect(ready).not.toContain('animation')
    const wash = ruleBody('.player-seat.is-member.is-patron-frame')
    expect(wash).toContain('--seat-confirmed-wash')
    expect(wash).not.toContain('animation')
    expect(wash).not.toContain('--patron-surface')
  })

  it('keeps the patron gradient on the border of a profile frame', () => {
    const avatar = ruleBody('.player-actions-profile-frame.is-patron-frame.has-equipped-frame')
    expect(avatar).toContain('border-color: transparent')
    expect(avatar).toContain('var(--patron-border-gradient) border-box')
    expect(avatar).toContain('var(--patron-drift-x) var(--patron-drift-y)')
  })

  it('tunes a seat icon and a profile frame from the patron key alone', () => {
    const frameKey = MULTIPLAYER_PATRON_FRAMES[2].key
    const view = render(
      <PlayerFrame className="multiplayer-profile-avatar" frameKey={frameKey}>
        <span>CR</span>
      </PlayerFrame>,
    )
    const frame = view.container.querySelector('.player-actions-profile-frame')
    expect(frame?.classList.contains('is-patron-frame')).toBe(true)
    expect(frame?.classList.contains('is-patron-tuned')).toBe(true)
  })
})

describe('patron badge neon', () => {
  it('paints PATRONO in the pink and violet palette, not in the member gold', () => {
    const view = render(<MembershipBadge tier="patron" />)
    expect(view.container.querySelector('.member-badge')?.classList.contains('is-patron')).toBe(true)
    const css = read('src/index.css')
    const start = css.indexOf('.member-badge.is-patron {')
    const body = css.slice(start, css.indexOf('}', start))
    expect(body).toContain('text-shadow')
    expect(body).toContain('#ff4fd1')
    expect(body).not.toContain('--yellow')
    expect(css).toContain(":root[data-theme='dark'] .member-badge.is-patron {")
  })
})

describe('patron frame with a displayed medal', () => {
  const frameKey = MULTIPLAYER_PATRON_FRAMES[0].key

  it('shows the medal seal only beside a patron frame', () => {
    expect(playerFrameMedalKey(frameKey, 'v3_champion')).toBe('v3_champion')
    expect(playerFrameMedalKey('v3_champion', 'v3_champion')).toBeNull()
    expect(playerFrameMedalKey('member', 'v3_champion')).toBeNull()
    expect(playerFrameMedalKey(frameKey, null)).toBeNull()
    expect(playerFrameMedalKey(frameKey, 'member')).toBeNull()
    expect(playerFrameMedalKey(frameKey, MULTIPLAYER_PATRON_FRAMES[1].key)).toBeNull()
  })

  it('renders the seal on a seat icon and on a profile frame', () => {
    const seat = render(<PlayerFrameIcon frameKey={frameKey} variant="seat" medalKey="v3_champion" />)
    const seal = seat.container.querySelector('.player-frame-medal-seal.is-seat')
    expect(seal?.textContent).toBe('🏆')
    expect(seal?.getAttribute('aria-label')).toContain('Medalha em exibição')
    expect(seat.container.querySelector('.player-seat-frame-icon')?.textContent).toBe(MULTIPLAYER_PATRON_FRAMES[0].icon)
    cleanup()

    const profile = render(
      <PlayerFrame frameKey={frameKey} medalKey="v3_champion" isMember>
        <strong>Craque 10</strong>
      </PlayerFrame>,
    )
    const frame = profile.container.querySelector('.player-actions-profile-frame')
    expect(frame?.classList.contains('has-displayed-medal')).toBe(true)
    expect(frame?.querySelector('.player-frame-medal-seal.is-profile')?.textContent).toBe('🏆')
    cleanup()

    const medalFrame = render(<PlayerFrame frameKey="v3_champion" medalKey="v3_champion" isMember />)
    expect(medalFrame.container.querySelector('.player-frame-medal-seal')).toBeNull()
    expect(medalFrame.container.querySelector('.has-displayed-medal')).toBeNull()
  })

  it('emits the displayed medal on the room player row', async () => {
    const players = await playersWithRoomSessionFrames(
      {
        readFrames: async () => new Map([
          ['user-1', { frameKey: 'patron_prisma', isPatron: true, medalKey: 'v3_champion' }],
          ['user-2', { frameKey: 'v3_top_10', isPatron: false }],
        ]),
      },
      [
        { id: 'player-1', auth_user_id: 'user-1', is_member: true },
        { id: 'player-2', auth_user_id: 'user-2', is_member: true },
        { id: 'player-3', auth_user_id: 'user-3', is_member: true },
      ],
    )
    expect(players[0].equipped_frame_key).toBe('patron_prisma')
    expect(players[0].equipped_medal_key).toBe('v3_champion')
    expect(players[1].equipped_frame_key).toBe('v3_top_10')
    expect(players[1].equipped_medal_key).toBeNull()
    expect(players[2].equipped_frame_key).toBe('member')
    expect(players[2].equipped_medal_key).toBeNull()
  })

  it('reads the displayed medal only when the patron frame wins', () => {
    const source = read('supabase/functions/multiplayer-room/index.ts')
    const reader = source.slice(
      source.indexOf('async function readEquippedFrames('),
      source.indexOf('async function playersWithEquippedFrames('),
    )
    expect(reader).toContain('if (isPatron && patronFrameKey) {')
    expect(reader).toContain('{ frameKey: patronFrameKey, isPatron, medalKey: medalKey || null }')
    // A medal swap under the same frame must change the snapshot version.
    expect(source).toContain('player.equipped_medal_key ?? null,')
  })
})

describe('texts of a room card inside its Patrono frame', () => {
  const sheets = ['src/index.css', 'src/screens/GameEditorial.css', 'src/screens/MultiplayerRail.css'].map(read)

  /** The seat of another player in the waiting room, with the parts the layout rules name. */
  function seatOf(slug: string, rail = false): Element {
    document.body.innerHTML = `<main class="app ${rail ? 'app-shell-rail' : ''}"><div class="room-cols"><section class="room-edition is-waiting">
      <div class="player-grid"><button class="player-seat is-actionable has-equipped-frame is-patron-frame is-patron-frame-${slug}">
        <strong class="seat-player-name"><span class="seat-badge-row"><span class="member-badge is-patron">PATRONO</span></span></strong>
        <small class="seat-status">CONFIRMADO</small>
      </button></div></section></div></main>`
    return document.querySelector('.player-seat')!
  }

  /** The px a side of the box takes, from its shorthand or longhands, whichever wins the cascade. */
  function side(css: CssResolver, seat: Element, property: 'padding' | 'border', name: 'bottom' | 'left'): number {
    const all = css.winners(seat)
    const px = (value: string) => {
      const parts = value.split(/\s+/).map(parseFloat)
      return name === 'bottom' ? parts[2] ?? parts[0] : parts[3] ?? parts[1] ?? parts[0]
    }
    const names = property === 'border'
      ? ['border', 'border-width', `border-${name}-width`]
      : ['padding', `padding-${name}`, ...(name === 'left' ? ['padding-inline'] : [])]
    const found = names.flatMap((key) => all.get(key) ?? [])
    const [winner] = found.sort((a, b) => b.specificity[1] - a.specificity[1] || b.order - a.order || b.index - a.index)
    return winner.property === 'padding-inline' ? parseFloat(winner.value) : px(winner.value)
  }

  it.each([320, 390, 768, 1440])('keeps the plate in the lowest corner of the seat off the cut of the frame at %ipx', (width) => {
    const css = createCssResolver(sheets, { width })
    const PLATE = 3 // How far the shadow of a plate reaches past its text box.
    const corner = (slug: string) => {
      const seat = seatOf(slug)
      const at = (name: 'bottom' | 'left') => side(css, seat, 'border', name) + side(css, seat, 'padding', name) - PLATE
      return { seat, x: at('left'), y: at('bottom') }
    }
    // The waves of Maré are 16px deep. The corners of Prisma and Brasa are cut at 45 degrees.
    expect(corner('mare').y).toBeGreaterThanOrEqual(16)
    const prisma = corner('prisma')
    expect(prisma.x + prisma.y).toBeGreaterThanOrEqual(15)
    const brasa = corner('brasa')
    expect(brasa.x + brasa.y).toBeGreaterThanOrEqual(20)
    const eclipse = corner('eclipse')
    const radius = parseFloat(css.winners(eclipse.seat).get('border-radius')!.value)
    const inner = radius - side(css, eclipse.seat, 'border', 'left')
    expect(Math.hypot(Math.max(0, radius - eclipse.x), Math.max(0, radius - eclipse.y))).toBeLessThanOrEqual(inner)
  })

  it('leaves the tier badge inside the plate of the name, and the plate clear of the seal in a narrow seat', () => {
    for (const { slug } of MULTIPLAYER_PATRON_FRAMES) {
      for (const [width, rail, stacked] of [[320, false, true], [390, false, false], [1440, false, false], [1440, true, true]] as const) {
        const css = createCssResolver(sheets, { width })
        const seat = seatOf(slug, rail)
        const where = `${slug} ${width} ${rail ? 'rail' : 'page'}`
        expect(parseFloat(css.winners(seat.querySelector('.seat-badge-row')!).get('margin-right')!.value), where).toBe(0)
        // Beside the crest, the name of a narrow seat has less room than the badge, which cannot wrap.
        expect(css.winners(seat).get('display')?.value, where).toBe(stacked ? 'flex' : 'grid')
      }
    }
  })

  it('counts the margin of the outer ring in the width of the seat', () => {
    const css = createCssResolver(sheets, { width: 390 })
    for (const slug of ['aurora', 'eclipse']) {
      const all = css.winners(seatOf(slug))
      expect(all.get('width')?.value, slug).toBe(`calc(100% - ${2 * parseFloat(all.get('margin')!.value)}px)`)
    }
  })
})

// @vitest-environment jsdom
// The theme buttons of the profile form and the head-to-head table share the page with a sidebar on a
// tablet, so their columns are narrower than the screen says. A theme name keeps to its button, clear
// of the crown, and the longest record players reached keeps to its column.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setLang } from '../src/i18n'
import type { MultiplayerHeadToHeadRow } from '../src/overallRanking'
import { createCssResolver } from './css-computed'

const mocks = vi.hoisted(() => ({ profile: vi.fn() }))
vi.mock('../src/multiplayerProfile', async (original) => ({
  ...await original<typeof import('../src/multiplayerProfile')>(),
  fetchMultiplayerPublicProfile: mocks.profile,
}))
// The form shows when the club profile does not answer.
vi.mock('../src/clubProfile', () => ({ fetchClubProfile: vi.fn().mockResolvedValue(null) }))
import { MULTIPLAYER_PROFILE_THEME_META, multiplayerPublicProfileFromRow } from '../src/multiplayerProfile'
import { MultiplayerHeadToHeadRecord } from '../src/components/MultiplayerHeadToHead'
import { MultiplayerProfile } from '../src/screens/MultiplayerProfile'

const STYLESHEETS = ['../src/index.css', '../src/screens/MultiplayerProfile.css'].map((path) => readFileSync(resolve(__dirname, path), 'utf8'))
const px = (value?: string) => Number(/^(\d+(?:\.\d+)?)px/.exec(value ?? '')?.[1])

afterEach(cleanup)

async function openForm(lang: 'pt' | 'en' | 'es') {
  setLang(lang)
  mocks.profile.mockResolvedValue({ ok: true, profile: multiplayerPublicProfileFromRow({
    slug: 'craque', user_key: 'a'.repeat(64), display_name: 'Craque', bio: null, theme: 'classic',
    is_owner: true, is_member: true, is_patron: false, member_since: null,
    equipped_frame_key: null, equipped_medal_key: null, medals: [], current_season: null,
  }) })
  const { container } = render(<main className="app"><MultiplayerProfile slug="craque" onBack={() => {}} onSignIn={() => {}} onSlugChange={() => {}} /></main>)
  fireEvent.click(await screen.findByRole('button', { name: { pt: 'EDITAR PÁGINA', en: 'EDIT PAGE', es: 'EDITAR PÁGINA' }[lang] }))
  return container.querySelector('.multiplayer-profile-theme-picker')!
}

describe.each(['pt', 'en', 'es'] as const)('theme buttons of the profile form, %s', (lang) => {
  it.each([320, 390, 768, 1440])('hold their name and crown side by side at %i px', async (width) => {
    const picker = await openForm(lang)
    const css = createCssResolver(STYLESHEETS, { width })
    const buttons = [...picker.querySelectorAll('.multiplayer-profile-theme')]
    expect(buttons).toHaveLength(MULTIPLAYER_PROFILE_THEME_META.length)
    expect(picker.querySelectorAll('.multiplayer-profile-theme-crown')).toHaveLength(MULTIPLAYER_PROFILE_THEME_META.filter(({ memberOnly }) => memberOnly).length)

    // One column takes the whole form; more columns need a floor, or they shrink under their text.
    const columns = css.winners(picker).get('grid-template-columns')!.value
    const floor = columns === 'minmax(0, 1fr)' ? Infinity : Number(/^repeat\(auto-fill, minmax\(max\((\d+)px, \d+%\), 1fr\)\)$/.exec(columns)?.[1])
    for (const button of buttons) {
      const style = css.winners(button)
      const [, size] = /^700 (\d+)px\/1\.2 'Courier Prime', monospace$/.exec(style.get('font')!.value)!
      const name = [...button.childNodes].find((node) => node.nodeType === Node.TEXT_NODE)!.textContent!
      const gap = px(style.get('gap')?.value)
      const crown = button.querySelector('.multiplayer-profile-theme-crown')
      if (crown) {
        expect(css.winners(crown).get('position')?.value, name).toBeUndefined()
        expect(css.winners(crown).get('grid-column')?.value, name).toBe('3')
      }
      // A letter of Courier Prime is 0.6em wide.
      const needed = px(style.get('grid-template-columns')?.value) + gap + name.length * 0.6 * Number(size)
        + (crown ? gap + px(css.winners(crown).get('width')?.value) : 0)
        + 2 * (px(style.get('padding')?.value) + px(style.get('border')?.value))
      expect(floor, name).toBeGreaterThanOrEqual(needed)
    }
  })
})

describe('head-to-head table of a profile', () => {
  it.each([320, 390, 768, 1440])('breaks the goals after the dash when they are wider than their column at %i px', (width) => {
    const row = { display_name: 'Rival', is_member: false, encounters: 1415, wins: 707, draws: 1, losses: 707, goals_for: 2841, goals_against: 2703 } as MultiplayerHeadToHeadRow
    const { container } = render(<main className="club-profile-page"><MultiplayerHeadToHeadRecord className="profile-head-to-head" row={row} /></main>)
    const css = createCssResolver(STYLESHEETS, { width })
    const cells = [...container.querySelectorAll('tbody td')]
    expect(cells).toHaveLength(5)
    expect(cells.map((cell) => css.winners(cell).get('white-space')?.value)).toEqual(['nowrap', 'nowrap', 'nowrap', 'nowrap', 'normal'])
    expect(css.winners(container.querySelector('table')!).get('min-width')?.value).toBe('0')
  })
})

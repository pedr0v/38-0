// @vitest-environment jsdom
// The names of the room entrances live in one plain module (src/clubEntrance.ts). The profile
// customizer prints them and the Patrono perk list names them (tests/membership-perks.test.ts), so
// this file pins the customizer side: what the entrance section shows is what the module says.
import './dom-setup'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'

vi.mock('../src/clubProfile', () => ({ saveClubProfile: vi.fn() }))

import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { ClubCustomizer } from '../src/components/ClubCustomizer'
import { ClubArrival } from '../src/components/ClubIdentity'
import { entranceLabel, entranceLabels, entranceSectionLabel } from '../src/clubEntrance'
import { CLUB_ENTRANCES, DEFAULT_CLUB_IDENTITY } from '../src/clubIdentity'
import type { ClubProfile } from '../src/clubProfile'
import { getLang, setLang, type Lang } from '../src/i18n'

const profile = {
  displayName: 'Craque', slug: 'craque', bio: '', theme: 'classic', isOwner: true, isMember: false, isPatron: false,
  identity: DEFAULT_CLUB_IDENTITY, earnedTitles: [], equippedFrameKey: null, currentSeason: null,
} as unknown as ClubProfile

const original = getLang()
afterEach(() => {
  cleanup()
  setLang(original)
})

describe('the entrance section of the profile customizer', () => {
  it.each(['pt', 'en', 'es'] as Lang[])('prints the names of src/clubEntrance.ts, one per entrance, in %s', (lang) => {
    setLang(lang)
    const { container } = render(<ClubCustomizer profile={profile} medals={[]} onBack={() => {}} onSaved={() => {}} />)
    const section = container.querySelector('#club-entrance')

    expect(section?.querySelector('legend')?.textContent).toBe(entranceSectionLabel())
    const options = [...(section?.querySelectorAll('.club-options button') ?? [])].map((button) => button.textContent)
    expect(options).toEqual(entranceLabels())
    expect(options).toHaveLength(CLUB_ENTRANCES.length)
  })

  it('lists the names in the order of CLUB_ENTRANCES, which the customizer pairs them by', () => {
    for (const lang of ['pt', 'en', 'es'] as Lang[]) {
      setLang(lang)
      expect(entranceLabels()).toEqual(CLUB_ENTRANCES.map((entrance) => entranceLabel(entrance)))
    }
    expect(CLUB_ENTRANCES[0]).toBe('none')
  })

  it('names "none" first and then the eight entrances a Patrono picks from', () => {
    setLang('pt')
    expect(entranceLabels()).toEqual(['Nenhuma', 'Apito', 'Sinalizador', 'Bandeirão', 'Fogos', 'Papel picado', 'Mosaico', 'Bateria', 'Refletores'])
    setLang('en')
    expect(entranceLabels()).toEqual(['None', 'Whistle', 'Flare', 'Banner', 'Fireworks', 'Confetti', 'Tifo', 'Drums', 'Floodlights'])
    setLang('es')
    expect(entranceLabels()).toEqual(['Ninguna', 'Silbato', 'Bengala', 'Bandera', 'Fuegos', 'Papelitos', 'Mosaico', 'Bombos', 'Reflectores'])
  })

  it('offers the list of the server: club_update accepts exactly CLUB_ENTRANCES, in the same order', () => {
    // The latest migration that defines public.club_entrances() is the list club_update checks.
    const dir = resolve(__dirname, '../supabase/migrations')
    const definitions = readdirSync(dir).filter((file) => file.endsWith('.sql')).sort()
      .map((file) => readFileSync(resolve(dir, file), 'utf8'))
      .map((sql) => sql.match(/create or replace function public\.club_entrances\(\)[\s\S]*?array\[([^\]]*)\]/)?.[1])
      .filter((list): list is string => !!list)
    expect(definitions.length).toBeGreaterThan(0)
    const server = definitions[definitions.length - 1].split(',').map((item) => item.trim().replace(/^'|'$/g, ''))
    expect(server).toEqual([...CLUB_ENTRANCES])
  })

  it('locks every entrance but "none" for an account that is not a Patrono', () => {
    setLang('pt')
    const { container } = render(<ClubCustomizer profile={profile} medals={[]} onBack={() => {}} onSaved={() => {}} />)
    const buttons = [...(container.querySelector('#club-entrance')?.querySelectorAll('.club-options button') ?? [])]
    expect(buttons.map((button) => button.getAttribute('aria-disabled'))).toEqual(CLUB_ENTRANCES.map((entrance) => String(entrance !== 'none')))
  })

  it.each(CLUB_ENTRANCES.filter((entrance) => entrance !== 'none'))('plays the %s entrance with its own class and pieces', (entrance) => {
    const { container } = render(<ClubArrival identity={{ ...DEFAULT_CLUB_IDENTITY, entrance }} name="Craque" />)
    const card = container.querySelector('.club-entry')
    expect(card?.classList.contains(`is-${entrance}`)).toBe(true)
    const fx = card?.querySelector('.club-entry-fx')
    expect(fx?.getAttribute('aria-hidden')).toBe('true')
    expect(fx?.querySelector('svg') || fx?.querySelector('i')).toBeTruthy()
  })

  it('draws every entrance in the stylesheet, and none of them moves under reduced motion', () => {
    const css = readFileSync(resolve(__dirname, '../src/components/ClubIdentity.css'), 'utf8')
    for (const entrance of CLUB_ENTRANCES.filter((name) => name !== 'none')) {
      expect(css, entrance).toMatch(new RegExp(`\\.club-entry\\.is-${entrance}\\{[^}]*animation:`))
    }
    expect(css).toMatch(/@media\(prefers-reduced-motion:reduce\)\{\.club-entry,\.club-entry \*\{animation:none!important\}\.club-entry-fx\{display:none\}\}/)
    // mod() is newer than the store apps' oldest webviews.
    expect(css).not.toMatch(/\bmod\(/)
  })
})

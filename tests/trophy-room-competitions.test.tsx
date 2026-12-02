// @vitest-environment jsdom
//
// The wall of the trophy room names the competition of each multiplayer room. It once knew only
// eight competitions, so a Weekend League room (and Brasileirão Mata-Mata, Copa do Brasil, Copa
// América and the Club World Cup) showed as "Brasileirão · Clássico". Each mode boots its own
// module graph the way main.tsx does (see native-competition-lobby.test.tsx).
import './dom-setup'
import { cleanup, render } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MultiplayerCompetition } from '../src/multiplayer'
import type { RecordEntry } from '../src/records'
import { officialNames } from './native-competition-oracle'

type Lang = 'pt' | 'en' | 'es'
const LANGS: Lang[] = ['pt', 'en', 'es']

const WEEKEND: Record<Lang, string> = { pt: 'Liga do Fim de Semana', en: 'Weekend League', es: 'Liga del Fin de Semana' }
const CLASSIC: Record<Lang, string> = { pt: 'Brasileirão · Clássico', en: 'Brasileirão · Classic', es: 'Brasileirão · Clásico' }

async function boot(native: boolean) {
  vi.resetModules()
  vi.stubEnv('VITE_NATIVE_APP', native ? '1' : '')
  await import('../src/nativeCompetitionBranding')
  const [{ Trophies }, { setLang }, { isNativeExperience }, multiplayer] = await Promise.all([
    import('../src/screens/Trophies'),
    import('../src/i18n'),
    import('../src/native'),
    import('../src/multiplayer'),
  ])
  expect(isNativeExperience()).toBe(native)
  return { Trophies, setLang, ...multiplayer }
}

const record = (over: Partial<RecordEntry>): RecordEntry => ({
  kind: 'multiplayer', teamName: 'QA', mode: 'roundRobin', league: 'brasileirao', w: 3, d: 0, l: 1, outcome: 'CAMPEÃO', date: '2026-11-15', games: 4, ...over,
})

// The competition text of each card of the wall, by room code.
function wall(Trophies: (props: { onBack: () => void }) => unknown, records: RecordEntry[]) {
  localStorage.setItem('38-0:campanhas', JSON.stringify(records))
  const view = render(createElement(Trophies as never, { onBack: () => {} }))
  const labels = new Map([...view.container.querySelectorAll('.campaign-comp')].map((node) => {
    const text = node.textContent ?? ''
    return [text.slice(text.lastIndexOf(' · ') + 3), text.slice(0, text.lastIndexOf(' · '))] as const
  }))
  return { view, labels }
}

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe('the competition of a multiplayer room on the trophy wall', () => {
  it.each(LANGS)('names every competition a room can have, the Weekend League included (%s)', async (lang) => {
    const { Trophies, setLang, MULTIPLAYER_ROOM_SIZES, multiplayerCompetitionConfig, multiplayerCompetitionLabel } = await boot(false)
    setLang(lang)
    const competitions = Object.keys(MULTIPLAYER_ROOM_SIZES) as MultiplayerCompetition[]
    expect(competitions).toHaveLength(20)
    // Each record as the room saves it: the competition, and the league and mode it plays with.
    const { labels } = wall(Trophies, competitions.map((competition, index) => record({ competition, ...multiplayerCompetitionConfig(competition), roomCode: `ROOM${index}` })))
    expect(labels.size).toBe(20)
    competitions.forEach((competition, index) => {
      expect(labels.get(`ROOM${index}`), competition).toBe(multiplayerCompetitionLabel(competition))
    })
    expect(labels.get(`ROOM${competitions.indexOf('weekend')}`)).toBe(WEEKEND[lang])
    // Only the classic Brasileirão room carries that name.
    expect([...labels.values()].filter((label) => label === CLASSIC[lang])).toHaveLength(1)
    expect(new Set(labels.values()).size).toBe(20)
  })

  it('keeps reading a record without a known competition by its mode and league', async () => {
    const { Trophies, setLang } = await boot(false)
    setLang('pt')
    const { labels } = wall(Trophies, [
      record({ roomCode: 'OLDEUR', mode: 'euro', league: 'euro' }),
      record({ roomCode: 'OLDCHA', mode: 'champions', league: 'champions' }),
      record({ roomCode: 'OLDLIB', mode: 'libertadores', league: 'libertadores' }),
      record({ roomCode: 'OLDSUL', mode: 'sudamericana', league: 'sudamericana' }),
      record({ roomCode: 'OLDW26', mode: 'worldcup', league: 'wc2026' }),
      record({ roomCode: 'OLDWCP', mode: 'worldcup', league: 'selecoes' }),
      record({ roomCode: 'OLDB26', league: 'brasileirao2026' }),
      record({ roomCode: 'OLDENG', league: 'english' }),
      record({ roomCode: 'OLDBRA' }),
      // A competition this bundle does not know (a newer client wrote it) falls back the same way.
      record({ roomCode: 'NEWONE', competition: 'supercopa', mode: 'champions', league: 'champions' }),
      // An inherited property name is not a competition.
      record({ roomCode: 'PROTO1', competition: 'toString', league: 'english' }),
    ])
    expect(Object.fromEntries(labels)).toEqual({
      OLDEUR: 'Eurocopa', OLDCHA: 'Champions League', OLDLIB: 'Copa Libertadores', OLDSUL: 'Copa Sul-Americana', OLDW26: 'Copa do Mundo · 2026', OLDWCP: 'Copa do Mundo · Clássica',
      OLDB26: 'Brasileirão · 2026', OLDENG: 'Premier League', OLDBRA: 'Brasileirão · Clássico', NEWONE: 'Champions League', PROTO1: 'Premier League',
    })
  })

  it.each(LANGS)('shows the names of the app inside the store apps (%s)', async (lang) => {
    const { Trophies, setLang, MULTIPLAYER_ROOM_SIZES, multiplayerCompetitionConfig } = await boot(true)
    setLang(lang)
    const competitions = Object.keys(MULTIPLAYER_ROOM_SIZES) as MultiplayerCompetition[]
    const { view, labels } = wall(Trophies, competitions.map((competition, index) => record({ competition, ...multiplayerCompetitionConfig(competition), roomCode: `ROOM${index}` })))
    expect(labels.get(`ROOM${competitions.indexOf('weekend')}`)).toBe(WEEKEND[lang])
    expect(new Set(labels.values()).size).toBe(20)
    expect(officialNames(view.container.querySelector('.campaign-list') ?? view.container, lang)).toEqual([])
  })
})

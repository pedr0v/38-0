// @vitest-environment jsdom
//
// "La Liga" is the Spanish competition, and it is also how Spanish writes the article plus the
// common noun: "Ranking de la Liga", "Crea la liga de tu banda", "NOVEDAD EN LA LIGA". The native
// names once matched the alias without regard to case, so every league of the game turned into
// "Liga Española" in the Spanish app. Only the exact spellings of the name are the competition.
import './dom-setup'
import { cleanup, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AuthValue } from '../src/authContext'
import { genericCompetitionText } from '../src/competitionBranding'
import { sourceStrings } from './source-strings'

type Lang = 'pt' | 'en' | 'es'
const LANGS: Lang[] = ['pt', 'en', 'es']

const mocks = vi.hoisted(() => ({ request: vi.fn(), now: vi.fn() }))
vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn(async () => ({ rpc: async () => ({ data: [], error: null }) })) }))
vi.mock('../src/multiplayerClient', () => ({ multiplayerRequest: mocks.request }))
vi.mock('../src/serverClock', () => ({ serverNow: mocks.now }))

afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllEnvs(); vi.resetModules() })

const articleAndNoun = /(?<![\p{L}\p{N}_])la\s*liga(?![\p{L}\p{N}_])/iu
const nameSpelling = /La Liga|LaLiga|LALIGA/g
const spanishLeague = /Liga Española|Liga Espanhola|Spanish League/gi
const count = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0

// Every string of src that holds "la liga" in any case.
const sweepSource = () => sourceStrings(articleAndNoun)

// Sentences that open with the capitalised article: the league is the game's own.
const GAME_LEAGUE_SENTENCES = ['La Liga del Fin de Semana está cerrada.']

// The Spanish strings the store screenshots and the Android build showed as "Liga Española".
const GAME_LEAGUE_TEXT = [
  'Ranking de la Liga →',
  'Top 3 de la Liga',
  'No se pudo actualizar la Liga. Reintentando…',
  '¡EXTRA! ¡EXTRA! · NOVEDAD EN LA LIGA',
  'Vamos a jugar la Liga',
  'Ver la Liga',
  'Cerrar aviso de la Liga',
  'Reabrir aviso de la Liga →',
  'Crea la liga de tu banda.',
  'Nombre de la liga',
  'Código de la liga',
  'ENTRAR EN LA LIGA →',
  'SALIR DE LA LIGA',
  'La liga cambia la próxima temporada',
  'Entra por la cola de la Liga del Fin de Semana.',
  'Campeón de la Liga del Fin de Semana',
]

describe('"la liga" in the native competition names', () => {
  const swept = sweepSource()

  it('finds the league strings of the game in src', () => {
    expect(swept.size).toBeGreaterThan(60)
    for (const text of [...GAME_LEAGUE_TEXT, ...GAME_LEAGUE_SENTENCES]) expect(swept.has(text), text).toBe(true)
  })

  it('never turns the article plus "liga" into the Spanish competition, in any string of src', () => {
    const renamed: string[] = []
    for (const [text, file] of swept) {
      // With the exact spellings of the name masked, nothing else may produce the Spanish league.
      const masked = text.replace(nameSpelling, '§')
      for (const lang of LANGS) {
        const shown = genericCompetitionText(masked, lang)
        if (count(shown, spanishLeague) !== count(masked, spanishLeague)) renamed.push(`${file} [${lang}] ${text} => ${shown}`)
      }
      if (/Liga Española\s+(?:del Fin de Semana|FDS)/i.test(genericCompetitionText(text, 'es'))) renamed.push(`${file} [es] ${text}`)
    }
    expect(renamed).toEqual([])
    for (const text of [...GAME_LEAGUE_TEXT, ...GAME_LEAGUE_SENTENCES]) expect(genericCompetitionText(text, 'es')).toBe(text)
  })

  it('still renames every string of src that spells the name of the Spanish competition', () => {
    const named = [...swept.keys()].filter((text) => count(text, nameSpelling) > 0 && !GAME_LEAGUE_SENTENCES.includes(text))
    // The Osasuna winger in three languages and the Cameroon keeper of 1990.
    expect(named.length).toBeGreaterThanOrEqual(4)
    for (const text of named) {
      for (const lang of LANGS) {
        const shown = genericCompetitionText(text, lang)
        expect(count(shown, nameSpelling), `${swept.get(text)} [${lang}] ${text} => ${shown}`).toBe(0)
        expect(count(shown, spanishLeague), `${swept.get(text)} [${lang}] ${text} => ${shown}`).toBe(count(text, spanishLeague) + count(text, nameSpelling))
      }
    }
    expect(genericCompetitionText('joven extremo del Osasuna, revelación de la temporada en La Liga', 'es'))
      .toBe('joven extremo del Osasuna, revelación de la temporada en Liga Española')
    expect(genericCompetitionText('jovem ponta do Osasuna, revelação da temporada na La Liga', 'pt'))
      .toBe('jovem ponta do Osasuna, revelação da temporada na Liga Espanhola')
    expect(genericCompetitionText('young Osasuna winger, a La Liga breakout of the season', 'en'))
      .toBe('young Osasuna winger, a Spanish League breakout of the season')
  })

  it('tells the name from the article by its spelling and its place in the sentence', () => {
    // The name, in the three languages.
    expect(genericCompetitionText('La Liga', 'pt')).toBe('Liga Espanhola')
    expect(genericCompetitionText('La Liga star with Deportivo', 'en')).toBe('Spanish League star with Deportivo')
    expect(genericCompetitionText('Campeón de LaLiga en 2024', 'es')).toBe('Campeón de Liga Española en 2024')
    expect(genericCompetitionText('LaLiga 2024', 'es')).toBe('Liga Española 2024')
    expect(genericCompetitionText('Bicampeón de LALIGA', 'es')).toBe('Bicampeón de Liga Española')
    expect(genericCompetitionText('El Barça, líder de "La Liga"', 'es')).toBe('El Barça, líder de "Liga Española"')
    // The article plus the noun, in any case and in any language.
    for (const lang of LANGS) {
      for (const text of ['Ranking de la Liga →', 'título de la liga', 'NOVEDAD EN LA LIGA', 'La liga ya tiene 30 miembros.', 'Copa de la Liga en 1983-84']) {
        expect(genericCompetitionText(text, lang)).toBe(text)
      }
    }
    // The article plus a league that has a name of its own: the Mexican one, never the Spanish one.
    expect(genericCompetitionText('revelacion de la Liga MX', 'es')).toBe('revelacion de la Liga Mexicana')
    expect(genericCompetitionText('revelacion de La Liga MX', 'es')).toBe('revelacion de La Liga Mexicana')
    // A Spanish sentence that opens with the capitalised article.
    for (const text of ['La Liga del Fin de Semana está cerrada.', 'Sala llena. La Liga sigue abierta.', '¡La Liga vuelve el viernes!', '«La Liga de tu banda»', 'FDS · La Liga de los sábados', 'Aviso:\nLa Liga cierra a las 21h']) {
      expect(genericCompetitionText(text, 'es')).toBe(text)
    }
    // Other names in the same text keep their rename.
    expect(genericCompetitionText('El ranking de la Liga no cuenta para el Brasileirão', 'es')).toBe('El ranking de la Liga no cuenta para la Liga Brasileña')
    expect(genericCompetitionText('Campeona de la Liga de las Naciones en 2025', 'es')).toBe('Campeona de la Liga de Selecciones en 2025')
  })
})

function authValue(over: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true, paidResolved: true, session: null, userId: null, email: null, isRegistered: false, paid: false,
    patron: false, lifetimeMember: false, lifetimePatron: false, favoriteClub: null, favoriteClubPrompted: true,
    renewsAt: null, provider: null, subscriptionActive: false, discordId: null, displayName: null,
    displayNameChangedAt: null, cloudEnabled: true,
    wakeAuth: () => {}, signInWithEmail: async () => ({ ok: false }), verifyEmailCode: async () => ({ ok: false }),
    signInWithGoogle: async () => ({ ok: false }), signInWithApple: async () => ({ ok: false }), signOut: async () => {},
    deleteAccount: async () => ({ ok: false }), refreshProfile: async () => false, updateDisplayName: async () => ({ ok: false }),
    setFavoriteClub: async () => ({ ok: false }),
    ...over,
  } as AuthValue
}

const event = { id: 'weekend-001', starts_at: '2026-10-02T18:00:00Z', ends_at: '2026-10-05T00:00:00Z', patron_cutoff_at: '2026-10-03T18:00:00Z', points_multiplier: 1.5, multiplier_starts_at: '2026-10-03T15:00:00Z', settled_at: null }
const ranking = ['Campeón', 'Segundo', 'Tercero'].map((display_name, i) => ({ rank: i + 1, user_id: `player-${i}`, display_name, total_points: 321 - i, titles: 2, rooms_played: 3 }))

// One module graph per mode, booted the way main.tsx does: the build flag, then
// src/nativeCompetitionBranding, then the screens.
describe.each([['app', true], ['website', false]] as const)('the leagues of the game in Spanish on the %s', (_name, native) => {
  async function boot() {
    vi.resetModules()
    vi.stubEnv('VITE_NATIVE_APP', native ? '1' : '')
    await import('../src/nativeCompetitionBranding')
    const [{ isNativeExperience }, i18n] = await Promise.all([import('../src/native'), import('../src/i18n')])
    expect(isNativeExperience()).toBe(native)
    i18n.setLang('es')
    return i18n
  }

  it('keeps "la Liga" on the Weekend League card', async () => {
    await boot()
    const [{ WeekendLeague }, { useWeekendLeague }] = await Promise.all([import('../src/components/WeekendLeague'), import('../src/weekendLeague')])
    mocks.now.mockReturnValue(Date.parse('2026-10-04T12:00:00Z'))
    mocks.request.mockResolvedValue({ ok: true, event, ranking })
    function Card() {
      return createElement(WeekendLeague, { busy: false, onJoin: () => {}, onRanking: () => {}, league: useWeekendLeague(), queue: { loaded: true, error: false, humans: null, capacity: 16, timer: '' } })
    }
    const { container } = render(createElement(Card))
    expect(await screen.findByRole('button', { name: 'Ranking de la Liga →' })).toBeTruthy()
    expect(screen.getByRole('list', { name: 'Top 3 de la Liga' }).textContent).toContain('Campeón')
    expect(container.textContent).not.toMatch(/Liga Española/i)
  })

  it('keeps "la liga" on /ligas', async () => {
    await boot()
    const [{ Leagues }, { AuthCtx }] = await Promise.all([import('../src/screens/Leagues'), import('../src/authContext')])
    const { container } = render(createElement(AuthCtx.Provider, { value: authValue({ isRegistered: true, userId: 'me' }) },
      createElement(Leagues, { onBack: () => {}, onOpenLeague: () => {} })))
    expect(await screen.findByRole('heading', { name: 'Crea la liga de tu banda.' })).toBeTruthy()
    expect(container.textContent).toMatch(/la liga/)
    expect(container.textContent).not.toMatch(/Liga Española/i)
  })

  it('names the Spanish competition only in the app', async () => {
    const { L, tr } = await boot()
    const winger = { pt: 'revelação da temporada na La Liga', en: 'a La Liga breakout of the season', es: 'revelación de la temporada en La Liga' }
    expect(tr(winger)).toBe(native ? 'revelación de la temporada en Liga Española' : winger.es)
    expect(L('A Liga do Fim de Semana está fechada.', 'The Weekend League is closed.', 'La Liga del Fin de Semana está cerrada.')).toBe('La Liga del Fin de Semana está cerrada.')
    expect(L('Ranking da Liga →', 'League ranking →', 'Ranking de la Liga →')).toBe('Ranking de la Liga →')
  })
})

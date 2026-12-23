import { describe, it, expect, afterEach } from 'vitest'
import { LANGS, setLang, getLang, tr, nationName, type Lang } from '../src/i18n'
import { seasonCompetitionSummaries, seasonEliminationStage, seasonFixtureDisplayLabel, type SeasonState, type UserMatch } from '../src/engine/season'
import type { League } from '../src/engine/sim'
import { POOLS, startSeason } from './harness'

const original = getLang()
afterEach(() => setLang(original))

describe('tr() picks the current language with graceful fallback', () => {
  it('returns the matching language', () => {
    const t = { pt: 'campeão', en: 'champion', es: 'campeón' }
    setLang('pt'); expect(tr(t)).toBe('campeão')
    setLang('en'); expect(tr(t)).toBe('champion')
    setLang('es'); expect(tr(t)).toBe('campeón')
  })
  it('passes a plain string straight through (legacy, pre-migration)', () => {
    setLang('pt'); expect(tr('Brasileirão 2009')).toBe('Brasileirão 2009')
  })
})

describe('nationName() translates nations but leaves clubs alone', () => {
  it('translates nation names per language', () => {
    setLang('pt')
    expect(nationName('Brazil')).toBe('Brasil')
    expect(nationName('South Korea')).toBe('Coreia do Sul')
    expect(nationName('West Germany')).toBe('Alemanha Ocidental')
    setLang('es')
    expect(nationName('Germany')).toBe('Alemania')
    expect(nationName('Ivory Coast')).toBe('Costa de Marfil')
    setLang('en')
    expect(nationName('Brazil')).toBe('Brazil') // English source unchanged
  })
  it('passes club names through unchanged (not in the table)', () => {
    setLang('pt')
    expect(nationName('Flamengo')).toBe('Flamengo')
    expect(nationName('Manchester United')).toBe('Manchester United')
  })
})

describe('season labels display in every supported language', () => {
  const expected: Record<Lang, { next: string; exit: string; status: RegExp }> = {
    pt: {
      next: 'Copa do Mundo · grupos · 1ª rodada',
      exit: 'quartas',
      status: /Eliminado · quartas/,
    },
    en: {
      next: 'World Cup · group stage · Matchday 1',
      exit: 'quarterfinals',
      status: /Eliminated · quarterfinals/,
    },
    es: {
      next: 'Copa del Mundo · grupos · Jornada 1',
      exit: 'cuartos',
      status: /Eliminado · cuartos/,
    },
  }

  for (const lang of LANGS) {
    it(`localizes season fixture and retrospective labels in ${lang}`, () => {
      setLang(lang)
      expect(seasonFixtureDisplayLabel('Copa do Mundo · grupos · 1ª rodada', 'english')).toBe(expected[lang].next)
      expect(seasonEliminationStage('Copa do Mundo · quartas — volta')).toBe(expected[lang].exit)

      const match: UserMatch = {
        opponent: 1,
        home: true,
        score: { homeGoals: 0, awayGoals: 1 },
        scorers: [],
        oppScorers: [],
        events: [],
        label: 'Copa do Mundo · quartas — volta',
        tieOutcome: 'eliminated',
      }
      const season = {
        mode: 'season',
        league: 'english',
        userIndex: 0,
        history: [match],
        table: [],
        seasonEliminated: { worldCup: true },
      } as unknown as SeasonState

      expect(seasonCompetitionSummaries(season).find((c) => c.key === 'worldCup')?.status).toMatch(expected[lang].status)
    })
  }

  const leaguePhase: Record<Lang, { fixture: string; exit: string; status: string }> = {
    pt: { fixture: 'Champions · fase de liga · 3ª rodada', exit: 'fase de liga', status: 'Eliminado · fase de liga' },
    en: { fixture: 'Champions League · league phase · Matchday 3', exit: 'league phase', status: 'Eliminated · league phase' },
    es: { fixture: 'Champions · fase de liga · Jornada 3', exit: 'fase de liga', status: 'Eliminado · fase de liga' },
  }

  it.each(LANGS)('names the league phase of the Champions in %s', (lang) => {
    setLang(lang)
    const label = 'Champions · fase de liga · 3ª rodada'
    expect(seasonFixtureDisplayLabel(label, 'english')).toBe(leaguePhase[lang].fixture)
    expect(seasonEliminationStage(label)).toBe(leaguePhase[lang].exit)

    const season = {
      mode: 'season',
      league: 'english',
      userIndex: 0,
      history: [{ opponent: 1, home: true, score: { homeGoals: 0, awayGoals: 1 }, scorers: [], oppScorers: [], events: [], label }],
      table: [],
      seasonEliminated: { continental: true },
    } as unknown as SeasonState
    expect(seasonCompetitionSummaries(season).find((c) => c.key === 'continental')?.status).toBe(leaguePhase[lang].status)
  })

  // A stage the display does not know falls through in the stored Portuguese.
  const SAME_IN_ENGLISH = ['play-off', 'semifinal', 'FINAL']
  // The stage and the leg apart: a translated "1st leg" would hide an unknown stage before it.
  const pieces = (label: string) => label.split(/ · | — /)

  it.each<[League, keyof typeof POOLS, number]>([
    ['brasileirao', 'brasileirao', 0],
    ['english', 'english', 8],
  ])('translates every stage of the %s season calendar and keeps the stored labels', (league, pool, leaguePhaseGames) => {
    setLang('en')
    const { s } = startSeason('season', league, POOLS[pool](), 1, 0)!
    const labels = s.seasonSchedule!.map((fixture) => fixture.label)
    const untranslated = labels.flatMap((label) => {
      const shown = pieces(seasonFixtureDisplayLabel(label, league))
      return pieces(label).filter((piece, i) => i > 0 && piece === shown[i] && !SAME_IN_ENGLISH.includes(piece))
    })
    expect(untranslated).toEqual([])
    expect(labels.filter((label) => label.includes('fase de liga'))).toHaveLength(leaguePhaseGames)
  })
})

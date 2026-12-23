import { seasonFixtureDisplayLabel, stageLabel, type SeasonState, type Stage } from './engine/season'
import { L } from './i18n'

// The engine stores the label of a solo match ("Quartas — ida", "Round 12") in the language it was
// played in, and saves keep it. These are the three spellings of every stage it can store.
const KNOCKOUT_STAGES: Record<string, Stage> = {
  Repescagem: 'playoff', 'Knockout play-off': 'playoff', Repechaje: 'playoff',
  '16 avos': 'wcround32', 'Round of 32': 'wcround32', '16avos': 'wcround32',
  Oitavas: 'round16', 'Round of 16': 'round16', Octavos: 'round16',
  Quartas: 'quarterfinals', Quarterfinal: 'quarterfinals', Cuartos: 'quarterfinals',
  Semifinal: 'semifinals',
  FINAL: 'final',
}
const COPA_DO_BRASIL_PHASES: Stage[] = ['phase1', 'phase2', 'phase3', 'phase4', 'phase5']
const FA_CUP_ROUNDS: Stage[] = ['faround1', 'faround2', 'faround3', 'faround4', 'faround5']
const FA_CUP_ORDINALS = ['First', 'Second', 'Third', 'Fourth', 'Fifth']

function storedStage(name: string, mode: SeasonState['mode']): Stage | undefined {
  // "Round 3" is a phase of the Copa do Brasil and a matchday everywhere else.
  if (mode === 'copadobrasil') {
    const phase = /^(?:(\d)ª fase|(?:Round|Fase) (\d))$/.exec(name)
    if (phase) return COPA_DO_BRASIL_PHASES[Number(phase[1] ?? phase[2]) - 1]
  }
  if (mode === 'facup') {
    const round = /^(?:(\d)ª (?:fase|ronda)|(\w+) Round)$/.exec(name)
    if (round) return FA_CUP_ROUNDS[round[1] ? Number(round[1]) - 1 : FA_CUP_ORDINALS.indexOf(round[2])]
  }
  return Object.hasOwn(KNOCKOUT_STAGES, name) ? KNOCKOUT_STAGES[name] : undefined
}

/** The label of a match in the current language, whatever language it was played in. */
export function fixtureDisplayLabel(season: Pick<SeasonState, 'mode' | 'league'>, label: string): string {
  const tie = /^(.+?)(?: — (?:(ida|1st leg)|volta|2nd leg|vuelta))?$/.exec(label)
  const stage = tie && storedStage(tie[1], season.mode)
  if (stage) {
    if (tie[1] === label) return stageLabel(stage)
    return `${stageLabel(stage)} — ${tie[2] ? L('ida', '1st leg', 'ida') : L('volta', '2nd leg', 'vuelta')}`
  }
  const group = /^(?:Grupos|Group Stage) · (?:(\d+)ª rodada|(?:Matchday|Jornada) (\d+))$/.exec(label)
  if (group) {
    const n = group[1] ?? group[2]
    return L(`Grupos · ${n}ª rodada`, `Group Stage · Matchday ${n}`, `Grupos · Jornada ${n}`)
  }
  const round = /^(?:Rodada|Round|Jornada) (\d+)$/.exec(label)
  if (round) return L(`Rodada ${round[1]}`, `Round ${round[1]}`, `Jornada ${round[1]}`)
  // The labels of a season calendar and of the Champions play-off, stored with their competition.
  return seasonFixtureDisplayLabel(label, season.league)
}

import { askConfirm } from './confirm'
import { sameDailyRun } from './dailyReplayRun'
import { competitionName } from './engine/sim'
import { L } from './i18n'
import { loadDraftSnapshot, loadGame, rankedDailyRunsInProgress } from './persistence'
import { countsForRecords } from './practiceRun'
import type { GameConfig } from './screens/Home'
import type { StorageScope } from './storageScope'

// An account keeps one campaign and one draft in progress (src/persistence.ts). The draft of a new
// game takes the draft slot when it opens, and its campaign takes the save at "Simular". So a start
// asks first when it would drop something the player cannot get back: a ranked Daily in progress,
// draft or season, whose attempt is already used, and, before a practice run, any campaign or draft
// that counts. A Career game has slots of its own and drops nothing.

/**
 * The campaign, or the draft in progress, that a practice run would replace. Null when both slots
 * are free or hold a practice run already: nothing that counts is lost then.
 */
export function progressReplacedByPractice(scope?: StorageScope): GameConfig | null {
  for (const kept of [loadGame(scope), loadDraftSnapshot(scope)]) {
    if (kept && countsForRecords(kept.config)) return kept.config
  }
  return null
}

const campaignName = (kept: GameConfig) => `${kept.teamName} · ${competitionName(kept.league, kept.mode)}`

/**
 * Asked where a game starts. `true` at once when it drops nothing of the above. Otherwise the answer
 * of the player (src/confirm.ts): "no" must leave the save and the draft exactly as they are.
 */
export function confirmGameStart(
  next: Pick<GameConfig, 'careerId' | 'practice'>,
  scope?: StorageScope,
): boolean | Promise<boolean> {
  if (next.careerId) return true
  const daily = rankedDailyRunsInProgress(scope)
  if (!countsForRecords(next)) return confirmPracticeStart(daily, scope)
  if (!daily.draft && !daily.season) return true
  const both = !!daily.draft && !!daily.season
  const lost: string[] = []
  if (daily.draft) {
    const challenge = campaignName(daily.draft)
    lost.push(L(
      `O draft de ${challenge} é apagado e não dá para retomar.`,
      `The draft of ${challenge} is erased and cannot be resumed.`,
      `El draft de ${challenge} se borra y no se puede retomar.`,
    ))
  }
  if (daily.season) {
    const challenge = campaignName(daily.season)
    lost.push(L(
      `A temporada de ${challenge} é apagada quando você terminar o novo draft e não dá para retomar.`,
      `The season of ${challenge} is erased when you finish the new draft and cannot be resumed.`,
      `La temporada de ${challenge} se borra cuando termines el nuevo draft y no se puede retomar.`,
    ))
  }
  lost.push(both
    ? L(
        'As tentativas dos dois Desafios já foram usadas e não voltam.',
        'The attempts of both Challenges are already used and do not come back.',
        'Los intentos de los dos Desafíos ya se usaron y no se recuperan.',
      )
    : L(
        'A tentativa do Desafio já foi usada e não volta.',
        'The Challenge attempt is already used and does not come back.',
        'El intento del Desafío ya se usó y no se recupera.',
      ))
  return askConfirm({
    title: both
      ? L(
          'Começar outro jogo e perder os dois Desafios do Dia em andamento?',
          'Start another game and lose both Daily Challenges in progress?',
          '¿Empezar otra partida y perder los dos Desafíos del Día en curso?',
        )
      : L(
          'Começar outro jogo e perder o Desafio do Dia em andamento?',
          'Start another game and lose the Daily Challenge in progress?',
          '¿Empezar otra partida y perder el Desafío del Día en curso?',
        ),
    text: lost.join(' '),
    confirmLabel: L('Apagar e começar', 'Erase and start', 'Borrar y empezar'),
    cancelLabel: both
      ? L('Manter os dois Desafios', 'Keep both Challenges', 'Mantener los dos Desafíos')
      : L('Manter o Desafio', 'Keep the Challenge', 'Mantener el Desafío'),
    danger: true,
    surface: 'daily_in_progress',
  })
}

function confirmPracticeStart(
  daily: ReturnType<typeof rankedDailyRunsInProgress>,
  scope?: StorageScope,
): boolean | Promise<boolean> {
  const kept = progressReplacedByPractice(scope)
  if (!kept) return true
  const campaign = campaignName(kept)
  const text = [L(
    `${campaign} está salva no mesmo lugar que o treino usa. Com o treino ela é apagada e não dá para retomar.`,
    `${campaign} is saved in the slot the practice run uses. The practice run erases it, and it cannot be resumed.`,
    `${campaign} está guardada en el mismo lugar que usa la práctica. Con la práctica se borra y no se puede retomar.`,
  )]
  const draftNamed = !!daily.draft && sameDailyRun(daily.draft, kept)
  if (daily.season || draftNamed) {
    text.push(L(
      'É um Desafio do Dia em andamento, e a tentativa dele já foi usada.',
      'It is a Daily Challenge in progress, and its attempt is already used.',
      'Es un Desafío del Día en curso, y su intento ya se usó.',
    ))
  }
  if (daily.draft && !draftNamed) {
    text.push(L(
      'O draft do seu Desafio do Dia também se perde, e a tentativa dele já foi usada.',
      'The draft of your Daily Challenge is lost with it, and its attempt is already used.',
      'El draft de tu Desafío del Día también se pierde, y su intento ya se usó.',
    ))
  }
  return askConfirm({
    title: L(
      'Começar o treino e apagar a campanha em andamento?',
      'Start the practice run and erase the campaign in progress?',
      '¿Empezar la práctica y borrar la campaña en curso?',
    ),
    text: text.join(' '),
    confirmLabel: L('Apagar e treinar', 'Erase and practice', 'Borrar y practicar'),
    cancelLabel: L('Manter a campanha', 'Keep the campaign', 'Mantener la campaña'),
    danger: true,
    surface: 'free_draft',
  })
}

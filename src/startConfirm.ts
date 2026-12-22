import { askConfirm } from './confirm'
import { isRankedDaily } from './dailyReplayRun'
import { competitionName } from './engine/sim'
import { L } from './i18n'
import { loadDraftSnapshot, loadGame } from './persistence'
import { countsForRecords } from './practiceRun'
import type { GameConfig } from './screens/Home'
import type { StorageScope } from './storageScope'

// An account keeps one campaign and one draft in progress (src/persistence.ts). The draft of a new
// game takes the draft slot when it opens, and its campaign takes the save at "Simular". So a start
// asks first when it would drop something the player cannot get back: the draft of a ranked Daily,
// whose attempt is already used, and, before a practice run, any campaign or draft that counts.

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

/**
 * The ranked Daily whose draft in progress the start of `next` would replace. Null for a Career
 * game, which has slots of its own.
 */
export function rankedDailyReplacedBy(next: Pick<GameConfig, 'careerId'>, scope?: StorageScope): GameConfig | null {
  if (next.careerId) return null
  const draft = loadDraftSnapshot(scope)
  return draft && isRankedDaily(draft.config) ? draft.config : null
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
  const daily = rankedDailyReplacedBy(next, scope)
  if (!countsForRecords(next)) return confirmPracticeStart(daily !== null, scope)
  if (!daily) return true
  const challenge = campaignName(daily)
  return askConfirm({
    title: L(
      'Começar outro jogo e perder o Desafio do Dia em andamento?',
      'Start another game and lose the Daily Challenge in progress?',
      '¿Empezar otra partida y perder el Desafío del Día en curso?',
    ),
    text: L(
      `O draft de ${challenge} é apagado e não dá para retomar. A tentativa do Desafio já foi usada e não volta.`,
      `The draft of ${challenge} is erased and cannot be resumed. The Challenge attempt is already used and does not come back.`,
      `El draft de ${challenge} se borra y no se puede retomar. El intento del Desafío ya se usó y no se recupera.`,
    ),
    confirmLabel: L('Apagar e começar', 'Erase and start', 'Borrar y empezar'),
    cancelLabel: L('Manter o Desafio', 'Keep the Challenge', 'Mantener el Desafío'),
    danger: true,
    surface: 'daily_draft',
  })
}

function confirmPracticeStart(dropsRankedDaily: boolean, scope?: StorageScope): boolean | Promise<boolean> {
  const kept = progressReplacedByPractice(scope)
  if (!kept) return true
  const campaign = campaignName(kept)
  const text = L(
    `${campaign} está salva no mesmo lugar que o treino usa. Com o treino ela é apagada e não dá para retomar.`,
    `${campaign} is saved in the slot the practice run uses. The practice run erases it, and it cannot be resumed.`,
    `${campaign} está guardada en el mismo lugar que usa la práctica. Con la práctica se borra y no se puede retomar.`,
  )
  const dailyText = L(
    'O draft do seu Desafio do Dia também se perde, e a tentativa dele já foi usada.',
    'The draft of your Daily Challenge is lost with it, and its attempt is already used.',
    'El draft de tu Desafío del Día también se pierde, y su intento ya se usó.',
  )
  return askConfirm({
    title: L(
      'Começar o treino e apagar a campanha em andamento?',
      'Start the practice run and erase the campaign in progress?',
      '¿Empezar la práctica y borrar la campaña en curso?',
    ),
    text: dropsRankedDaily ? `${text} ${dailyText}` : text,
    confirmLabel: L('Apagar e treinar', 'Erase and practice', 'Borrar y practicar'),
    cancelLabel: L('Manter a campanha', 'Keep the campaign', 'Mantener la campaña'),
    danger: true,
    surface: 'free_draft',
  })
}

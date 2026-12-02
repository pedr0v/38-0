import { askConfirm } from './confirm'
import { competitionName } from './engine/sim'
import { L } from './i18n'
import { loadDraftSnapshot, loadGame } from './persistence'
import { countsForRecords } from './practiceRun'
import type { GameConfig } from './screens/Home'
import type { StorageScope } from './storageScope'

// A practice run is kept where any campaign is: the one save and the one draft in progress of the
// account (src/persistence.ts). Its draft takes the draft slot when the picker opens, and its
// campaign takes the save at "Simular". So the start of a practice run asks first when one of the
// two holds something that counts.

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
 * Asked where a practice run starts. `true` at once when it replaces nothing. Otherwise the answer
 * of the player (src/confirm.ts): "no" must leave the save and the draft exactly as they are.
 */
export function confirmPracticeStart(scope?: StorageScope): boolean | Promise<boolean> {
  const kept = progressReplacedByPractice(scope)
  if (!kept) return true
  const campaign = `${kept.teamName} · ${competitionName(kept.league, kept.mode)}`
  return askConfirm({
    title: L(
      'Começar o treino e apagar a campanha em andamento?',
      'Start the practice run and erase the campaign in progress?',
      '¿Empezar la práctica y borrar la campaña en curso?',
    ),
    text: L(
      `${campaign} está salva no mesmo lugar que o treino usa. Com o treino ela é apagada e não dá para retomar.`,
      `${campaign} is saved in the slot the practice run uses. The practice run erases it, and it cannot be resumed.`,
      `${campaign} está guardada en el mismo lugar que usa la práctica. Con la práctica se borra y no se puede retomar.`,
    ),
    confirmLabel: L('Apagar e treinar', 'Erase and practice', 'Borrar y practicar'),
    cancelLabel: L('Manter a campanha', 'Keep the campaign', 'Mantener la campaña'),
    danger: true,
    surface: 'free_draft',
  })
}

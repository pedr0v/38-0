import { useEffect } from 'react'
import type { PickedPlayer } from './engine/draft'
import type { DraftState } from './engine/draft'
import type { RosterPlayer } from './engine/roster'
import { rngState, type Rng } from './engine/rng'
import type { SeasonState } from './engine/season'
import type { DailyChallengeTrace } from './dailyLeaderboard'
import { clearDraftBehindSeason, clearSave, formatSaveTimestamp, saveGame } from './persistence'
import type { GameConfig } from './screens/Home'
import type { StorageScope } from './storageScope'

interface SeasonAutosaveInput {
  season: SeasonState
  config: GameConfig
  formationId: string
  lineup: (number | null)[]
  managerRoster?: RosterPlayer[]
  picks: PickedPlayer[]
  worldCupDraft?: DraftState | null
  rng?: Rng | null
  dailyTrace?: DailyChallengeTrace | null
  storageScope?: StorageScope
  enabled?: boolean
  broadcasting: boolean
  isOver: boolean
}

export function useSeasonAutosave({
  season,
  config,
  formationId,
  lineup,
  managerRoster,
  picks,
  worldCupDraft,
  rng,
  dailyTrace,
  storageScope,
  enabled = true,
  broadcasting,
  isOver,
}: SeasonAutosaveInput): void {
  useEffect(() => {
    if (!enabled) return
    if (broadcasting) return
    if (isOver && !config.careerId) {
      clearSave(storageScope)
      return
    }
    const serializedRngState = rngState(rng)
    const saved = saveGame({
      // Only a manager changes the formation along the season. A campaign without one keeps the
      // formation of its draft: a Daily trace names it, and a save whose config says another one
      // is refused on the next load.
      config: managerRoster ? { ...config, formationId } : config,
      season,
      roster: managerRoster,
      picks,
      userXI: season.xiByTeam[season.userIndex],
      userTeam: season.teams[season.userIndex],
      lineup: managerRoster ? lineup : undefined,
      worldCupDraft,
      dailyTrace,
      rngState: serializedRngState ?? undefined,
      savedAt: formatSaveTimestamp(),
    }, storageScope)
    if (saved && !config.careerId) clearDraftBehindSeason(config, storageScope)
  }, [season, config, formationId, lineup, managerRoster, picks, worldCupDraft, rng, dailyTrace, storageScope, enabled, broadcasting, isOver])
}

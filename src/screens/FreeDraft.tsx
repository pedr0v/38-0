import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import type { Squad } from '../data/types'
import { isDraftDone, type DraftState } from '../engine/draft'
import {
  clearFreeDraftSlot, freeDraftCandidates, placeFreeDraftPlayer, type FreeDraftCandidate,
} from '../engine/freeDraft'
import { DraftDock, DraftLineup, DraftStatus } from '../components/DraftAlbum'
import { draftAverage, draftFromLabel, draftSearchKey, draftSlotLabel, useShowLineupWhenDone } from '../draftUi'
import { L, posList, teamLabel } from '../i18n'
import { ovrTier } from '../ovrTier'
import { practiceRunNotice } from '../practiceRun'
import type { GameConfig } from './Home'
import './FreeDraft.css'

// The picker of a practice run: the Patrono fills each slot of the formation with any player of the
// competition's pool (src/engine/freeDraft.ts) and starts the campaign with "Simular". It uses the
// layout of the draft album: the same header row, dock and line-up panel.

/** How many players the list draws at once. A pool has thousands, a slot some hundreds. */
export const FREE_DRAFT_PAGE = 40

interface Props {
  draft: DraftState
  config: GameConfig
  onChange: (draft: DraftState) => void
  onDone: (draft?: DraftState) => void
}

const firstOpenSlot = (draft: DraftState, from = 0): number => {
  const count = draft.picks.length
  for (let step = 0; step < count; step++) {
    const index = (from + step) % count
    if (draft.picks[index] === null) return index
  }
  return -1
}

export function FreeDraft({ draft, config, onChange, onDone }: Props) {
  const [pool, setPool] = useState<Squad[] | null>(null)
  const [poolFailed, setPoolFailed] = useState(false)
  const [poolAttempt, setPoolAttempt] = useState(0)
  const [activeSlot, setActiveSlot] = useState(() => Math.max(0, firstOpenSlot(draft)))
  const [query, setQuery] = useState('')
  const [squadId, setSquadId] = useState('')
  const [shown, setShown] = useState(FREE_DRAFT_PAGE)
  const [announcement, setAnnouncement] = useState('')
  const slotButtons = useRef<(HTMLButtonElement | null)[]>([])

  // The pool is a lazy chunk per competition: the same one the drawn draft of this config reads.
  // Only the competition picks the pool, so a new config object with the same one keeps it.
  const currentConfig = useEffectEvent(() => config)
  useEffect(() => {
    const poolConfig = currentConfig()
    let alive = true
    setPoolFailed(false)
    void import('../gameFlow')
      .then(({ freeDraftPoolFlow }) => freeDraftPoolFlow(poolConfig))
      .then((squads) => { if (alive) setPool(squads) })
      .catch(() => { if (alive) setPoolFailed(true) })
    return () => { alive = false }
  }, [config.league, config.mode, config.engineVersion, poolAttempt])

  const done = isDraftDone(draft)
  const screenRef = useShowLineupWhenDone(done)
  const slots = draft.formation.slots
  const slot = slots[activeSlot]
  const holder = draft.picks[activeSlot]
  const filled = draft.picks.filter((pick) => pick !== null).length
  const average = draftAverage(draft.picks)
  const avgLabel = average !== null ? `${L('média', 'avg', 'prom')} ${average}` : null

  // Everyone who may take the slot, best first. Recomputed per slot and per signing: the identity
  // rule depends on who is already in the XI.
  const candidates = useMemo(() => {
    if (!pool) return []
    return freeDraftCandidates(draft, pool, activeSlot)
      .sort((a, b) => b.player.overall - a.player.overall || a.player.name.localeCompare(b.player.name))
  }, [pool, draft, activeSlot])

  const squadOptions = useMemo(() => {
    const seen = new Map<string, string>()
    for (const { squad } of candidates) if (!seen.has(squad.id)) seen.set(squad.id, teamLabel(squad.club, squad.year))
    return [...seen].map(([id, label]) => ({ id, label })).sort((a, b) => a.label.localeCompare(b.label))
  }, [candidates])
  // A squad filter that the new slot has no player for falls back to every squad.
  const squadFilter = squadOptions.some((option) => option.id === squadId) ? squadId : ''

  const matches = useMemo(() => {
    const needle = draftSearchKey(query)
    return candidates.filter(({ squad, player }) =>
      (!squadFilter || squad.id === squadFilter) &&
      (!needle || draftSearchKey(player.name).includes(needle) || draftSearchKey(teamLabel(squad.club, squad.year)).includes(needle)))
  }, [candidates, query, squadFilter])
  const visible = matches.slice(0, shown)

  const chooseSlot = (index: number) => {
    setActiveSlot(index)
    setShown(FREE_DRAFT_PAGE)
  }

  const place = ({ squad, player }: FreeDraftCandidate) => {
    const next = placeFreeDraftPlayer(draft, squad, player, activeSlot)
    if (next === draft) return
    onChange(next)
    setAnnouncement(L(
      `${player.name} escalado: ${draftSlotLabel(slot)}`,
      `${player.name} placed: ${draftSlotLabel(slot)}`,
      `${player.name} alineado: ${draftSlotLabel(slot)}`,
    ))
    // The list of the slot just filled is gone, so the next open slot takes over, with the focus:
    // a keyboard or screen-reader user is never left on a removed row.
    const nextSlot = firstOpenSlot(next, activeSlot)
    const target = nextSlot >= 0 ? nextSlot : activeSlot
    setQuery('')
    chooseSlot(target)
    slotButtons.current[target]?.focus()
  }

  const clear = () => {
    if (!holder) return
    onChange(clearFreeDraftSlot(draft, activeSlot))
    setAnnouncement(L(`${holder.name} saiu do time`, `${holder.name} left the team`, `${holder.name} salió del equipo`))
  }

  const slotName = slot ? draftSlotLabel(slot) : ''

  return (
    <div ref={screenRef} className="draft-layout draft-screen free-draft">
      <div className="draft-controls">
        <DraftStatus
          label={done
            ? L('Escalação fechada!', 'Lineup complete!', '¡Alineación lista!')
            : L(`Treino ${filled}/${slots.length}`, `Practice ${filled}/${slots.length}`, `Práctica ${filled}/${slots.length}`)}
          done={done}
          rerolls={0}
          rerollsTotal={0}
          baseRerolls={0}
        />
        <DraftDock count={filled} total={slots.length} note={avgLabel ?? L('escale seu time', 'build your XI', 'arma tu once')}>
          <button type="button" className="btn green draft-start" disabled={!done} onClick={() => onDone(draft)}>
            {L('Simular →', 'Simulate →', 'Simular →')}
          </button>
        </DraftDock>
      </div>

      <div className="draft-main">
        <p className="fd-notice" role="note">{practiceRunNotice()}</p>

        <div className="fd-slots" role="group" aria-label={L('Posições do time', 'Team positions', 'Posiciones del equipo')}>
          {slots.map((item, index) => {
            const pick = draft.picks[index]
            return (
              <button
                key={index}
                ref={(node) => { slotButtons.current[index] = node }}
                type="button"
                className={`fd-slot${index === activeSlot ? ' is-active' : ''}${pick ? ' is-filled' : ''}`}
                aria-pressed={index === activeSlot}
                onClick={() => chooseSlot(index)}
              >
                <span className="fd-slot-pos">{draftSlotLabel(item)}</span>
                <span className="fd-slot-name">{pick ? pick.name : L('vazio', 'empty', 'vacío')}</span>
              </button>
            )
          })}
        </div>

        <section className="fd-picker" aria-labelledby="fd-picker-title">
          <div className="fd-picker-head">
            <h2 id="fd-picker-title">
              {L(`Quem joga de ${slotName}?`, `Who plays at ${slotName}?`, `¿Quién juega de ${slotName}?`)}
            </h2>
            {holder && (
              <button type="button" className="btn mini ghost fd-clear" onClick={clear}>
                {L(`Tirar ${holder.name}`, `Remove ${holder.name}`, `Quitar a ${holder.name}`)}
              </button>
            )}
          </div>

          <div className="fd-filters">
            <label className="fd-field">
              <span>{L('Buscar', 'Search', 'Buscar')}</span>
              <input
                type="search"
                value={query}
                autoComplete="off"
                spellCheck={false}
                placeholder={L('jogador ou time', 'player or team', 'jugador o equipo')}
                onChange={(event) => { setQuery(event.target.value); setShown(FREE_DRAFT_PAGE) }}
              />
            </label>
            <label className="fd-field">
              <span>{L('Elenco', 'Squad', 'Plantel')}</span>
              <select value={squadFilter} onChange={(event) => { setSquadId(event.target.value); setShown(FREE_DRAFT_PAGE) }}>
                <option value="">{L('Todos os elencos', 'Every squad', 'Todos los planteles')}</option>
                {squadOptions.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
              </select>
            </label>
          </div>

          {!pool ? (
            poolFailed ? (
              <p className="fd-empty" role="alert">
                {L('Não deu para carregar os elencos.', 'The squads could not be loaded.', 'No se pudieron cargar los planteles.')}{' '}
                <button type="button" className="btn mini" onClick={() => setPoolAttempt((attempt) => attempt + 1)}>
                  {L('Tentar de novo', 'Try again', 'Reintentar')}
                </button>
              </p>
            ) : (
              <p className="fd-empty" role="status">{L('Carregando elencos…', 'Loading squads…', 'Cargando planteles…')}</p>
            )
          ) : (
            <>
              <p className="fd-count" role="status">
                {L(
                  `${matches.length} jogador${matches.length === 1 ? '' : 'es'}`,
                  `${matches.length} player${matches.length === 1 ? '' : 's'}`,
                  `${matches.length} jugador${matches.length === 1 ? '' : 'es'}`,
                )}
              </p>
              {matches.length === 0 ? (
                <p className="fd-empty">{L('Nenhum jogador encontrado.', 'No player found.', 'Ningún jugador encontrado.')}</p>
              ) : (
                <ul className="fd-list">
                  {visible.map((candidate) => {
                    const { squad, player } = candidate
                    const from = draftFromLabel(squad.club, squad.year)
                    return (
                      <li key={`${squad.id}|${player.name}`}>
                        <button type="button" className="fd-player" onClick={() => place(candidate)}>
                          <span className={`fd-rating ${ovrTier(player.overall)}`}>{player.overall}</span>
                          <span className="fd-player-name">{player.name}</span>
                          <span className="fd-player-pos">{posList(player.pos)}</span>
                          <span className="fd-player-from">{from}</span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
              {matches.length > visible.length && (
                <button type="button" className="btn mini ghost fd-more" onClick={() => setShown((count) => count + FREE_DRAFT_PAGE)}>
                  {L(
                    `Mostrar mais (${matches.length - visible.length})`,
                    `Show more (${matches.length - visible.length})`,
                    `Mostrar más (${matches.length - visible.length})`,
                  )}
                </button>
              )}
            </>
          )}
        </section>
        <p className="fd-sr" role="status" aria-live="polite">{announcement}</p>
      </div>

      <DraftLineup draft={draft} teamName={config.teamName} encyclopedia={false} avgLabel={avgLabel} />
    </div>
  )
}

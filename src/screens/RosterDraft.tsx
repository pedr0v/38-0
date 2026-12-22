import { useId, useMemo } from 'react'
import {
  sign, rosterDraftDone, rerollSquad, canSign, nextSquad, noSignableLeft,
  type RosterDraftState,
} from '../engine/draft'
import { ROSTER_TARGET, PICKS_PER_SQUAD } from '../engine/roster'
import { L, posLabel } from '../i18n'
import { trackEvent } from '../analytics'
import { DraftAlbumPage, DraftDock, DraftMemberPerk, DraftRerollLabel, DraftRerollNotice, DraftStatus } from '../components/DraftAlbum'
import { baseRerollCount, draftFromLabel, draftSectors, noOtherSquadText, useMemberRerollGrant, useShowLineupWhenDone } from '../draftUi'
import { ovrTier } from '../ovrTier'
import type { MemberUpsell } from '../memberCallPrice'
import { useAppShell } from '../appShell'
import { haptic } from '../haptics'

interface Props {
  draft: RosterDraftState
  teamName: string
  encyclopedia: boolean
  onChange: (d: RosterDraftState) => void
  onDone: () => void
  onUpsell?: MemberUpsell // opens the member offer (App's openBenefitsScreen)
}

export function RosterDraft({ draft, teamName, encyclopedia, onChange, onDone, onUpsell }: Props) {
  const shell = useAppShell()
  const done = rosterDraftDone(draft)
  const screenRef = useShowLineupWhenDone(done)
  // Becoming a member mid-draft grants the member's extra re-roll on the spot.
  useMemberRerollGrant(draft, onChange, encyclopedia)

  const rerolled = useMemo(() => rerollSquad(draft), [draft])
  const canReroll = rerolled !== draft
  const noOtherSquad = !done && draft.rerolls > 0 && !canReroll
  const rerollNoticeId = useId()
  const squad = draft.current
  const avgRating =
    draft.roster.length > 0
      ? Math.round(draft.roster.reduce((s, p) => s + p.overall, 0) / draft.roster.length)
      : null
  const avgLabel = avgRating !== null && !encyclopedia ? `${L('média', 'avg', 'media')} ${avgRating}` : null
  const canAdvance = noSignableLeft(draft)

  return (
    <div ref={screenRef} className={`draft-layout draft-screen is-roster${done ? ' is-done' : ''}`}>
      <div className="draft-controls">
        <DraftStatus
          label={done
            ? L('Elenco fechado!', 'Squad complete!', '¡Plantilla completa!')
            : L(`Contratação ${draft.roster.length + 1}/${ROSTER_TARGET}`, `Signing ${draft.roster.length + 1}/${ROSTER_TARGET}`, `Fichaje ${draft.roster.length + 1}/${ROSTER_TARGET}`)}
          done={done}
          pot={draft.pot}
          stars={draft.stars}
          rerolls={draft.rerolls}
          rerollsTotal={draft.rerollsTotal}
          baseRerolls={baseRerollCount(encyclopedia)}
        />
        <DraftDock
          count={draft.roster.length}
          total={ROSTER_TARGET}
          note={avgLabel ?? L('monte seu elenco', 'build your squad', 'arma tu plantilla')}
          notice={noOtherSquad && <DraftRerollNotice id={rerollNoticeId} />}
        >
          {!done && (
            <>
              <button
                type="button"
                className="btn red draft-reroll"
                disabled={!canReroll}
                onClick={() => onChange(rerolled)}
                aria-describedby={noOtherSquad ? rerollNoticeId : undefined}
                title={
                  noOtherSquad ? noOtherSquadText()
                    : draft.picksInCurrent > 0
                    ? L('Re-sorteia — como você já contratou 1, leva só 1 do próximo elenco', 'Re-roll — since you already signed 1, you only get 1 from the next squad', 'Vuelve a sortear — como ya fichaste 1, solo te llevas 1 de la próxima plantilla')
                    : L('Rejeita o elenco sorteado e sorteia outro', 'Reject the drawn squad and draw another', 'Rechaza la plantilla sorteada y sortea otra')
                }
              >
                <DraftRerollLabel rerolls={draft.rerolls} />
              </button>
              <DraftMemberPerk onUpsell={onUpsell} />
              <button
                type="button"
                className="btn ghost draft-next"
                disabled={!canAdvance}
                onClick={() => onChange(nextSquad(draft))}
                title={
                  canAdvance
                    ? L('Ninguém mais contratável neste elenco — pode seguir', 'No one left to sign from this squad — you can move on', 'No queda nadie por fichar de esta plantilla — puedes avanzar')
                    : L(`Contratar ${PICKS_PER_SQUAD} deste elenco é obrigatório!`, `You must sign ${PICKS_PER_SQUAD} from this squad!`, `¡Debes fichar ${PICKS_PER_SQUAD} de esta plantilla!`)
                }
              >
                {L('Próximo elenco →', 'Next squad →', 'Siguiente plantilla →')}
              </button>
            </>
          )}
          {done && (
            <button type="button" className="btn green draft-start" onClick={onDone}>
              {L('Ir pro vestiário →', 'Go to the dressing room →', 'Ir al vestidor →')}
            </button>
          )}
        </DraftDock>
      </div>

      {!done && (
        <div className="draft-main">
          <DraftAlbumPage
            squad={squad}
            encyclopedia={encyclopedia}
            note={`${L('Contratações neste elenco', 'Signings from this squad', 'Fichajes de esta plantilla')}: ${draft.picksInCurrent}/${PICKS_PER_SQUAD}`}
            isDisabled={(p) => !canSign(draft, p, squad.id)}
            onPick={(p) => {
              trackEvent('draft_pick', { round: draft.roster.length + 1 })
              // The app shell answers every signing with a tap of the phone.
              if (shell) haptic('sign')
              onChange(sign(draft, p))
            }}
          />
        </div>
      )}

      <aside className="lineup-panel">
        <h3>
          <span className="team-name">{teamName}</span>
          {avgLabel && <span className="avg">{avgLabel}</span>}
        </h3>
        {draftSectors().map((sector) => {
          const group = draft.roster
            .map((p, i) => ({ p, i }))
            .filter(({ p }) => sector.pos.includes(p.pos[0]))
          return (
            <div key={sector.name} className="lineup-sector">
              <h4 className="sector-title">
                {sector.name} ({group.length})
              </h4>
              {group.length === 0 && (
                <div className="slot-row">
                  <span className="slot-name empty">{L('— ninguém ainda —', '— nobody yet —', '— nadie aún —')}</span>
                </div>
              )}
              {group.map(({ p, i }) => {
                const from = draftFromLabel(p.club, p.year)
                return (
                  <div key={i} className="slot-row">
                    <span className="slot-pos">{posLabel(p.pos[0])}</span>
                    <span className="slot-name">{p.name}</span>
                    <span className="slot-from" title={from}>{from}</span>
                    {!encyclopedia && <span className={`slot-rating ${ovrTier(p.overall)}`}>{p.overall}</span>}
                  </div>
                )
              })}
            </div>
          )
        })}
      </aside>
    </div>
  )
}

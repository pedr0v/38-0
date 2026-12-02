import { fmtNum, L } from '../i18n'
import { MILESTONE_FAMILIES, MILESTONE_METALS, milestoneFamilyDetail, milestoneFamilyLabel, milestoneFrameKey, milestoneMetalLabel, milestoneTierLabel, parseMilestoneFrame, seasonalMilestoneProgressCopy } from '../milestoneFrames'
import { multiplayerFrameLabel, multiplayerMedalLabel, multiplayerPassLevelMedal, type MultiplayerMedalAward } from '../multiplayerMedals'
import { passFrameKey, type MultiplayerPassStatus } from '../multiplayerPass'
import type { MultiplayerAchievements } from '../multiplayerAchievements'
import { PlayerFrame } from './PlayerFrame'
import './PassportAchievements.css'

const ACHIEVEMENTS_ID = 'passport-achievements'
const FRAMES_ID = 'passport-frames'

function jumpTo(id: string) {
  const section = document.getElementById(id)
  section?.focus({ preventScroll: true })
  section?.scrollIntoView()
}

function hasMilestoneAchievements(data: MultiplayerAchievements): boolean {
  return data.progress.length > 0 || data.awards.some((award) => parseMilestoneFrame(award.medalKey))
}

export function AchievementsNav({ data, frames }: { data: MultiplayerAchievements; frames: boolean }) {
  const milestones = hasMilestoneAchievements(data)
  if (!milestones && !frames) return null
  return (
    <nav className="achievement-nav" aria-label={L('Coleção de molduras', 'Frame collection', 'Colección de marcos')}>
      {milestones && <button type="button" className="achievement-action" onClick={() => jumpTo(ACHIEVEMENTS_ID)}>{L('Ver conquistas', 'View achievements', 'Ver logros')} <span aria-hidden="true">↓</span></button>}
      {frames && <button type="button" className="achievement-action" onClick={() => jumpTo(FRAMES_ID)}>{L('Ver molduras de milhas', 'View miles frames', 'Ver marcos de millas')} <span aria-hidden="true">↓</span></button>}
    </nav>
  )
}

interface FrameEntry {
  frameKey: string
  label: string
  award?: MultiplayerMedalAward
  progress?: string
}

function passportFrameEntries(awards: MultiplayerMedalAward[], pass: MultiplayerPassStatus | null): FrameEntry[] {
  const season = pass?.seasonNumber
  const entries: FrameEntry[] = pass && season ? pass.marks.filter((mark) => mark.tier !== null).flatMap((mark) => {
    const frameKey = passFrameKey(season, mark.level)
    if (!frameKey) return []
    const award = awards.find((item) => item.medalKey === frameKey)
    return [{ frameKey, label: multiplayerMedalLabel(frameKey), award, progress: `${fmtNum(pass.level)} / ${fmtNum(mark.level)}` }]
  }) : []
  for (const award of awards) {
    if (!multiplayerPassLevelMedal(award.medalKey) || entries.some((entry) => entry.frameKey === award.medalKey)) continue
    entries.push({ frameKey: award.medalKey, label: multiplayerMedalLabel(award.medalKey), award })
  }
  return entries
}

/** The frame other players see, so an active Patrono frame is never hidden behind "Em uso". */
function CurrentFrame({ frameKey }: { frameKey: string | null }) {
  const label = frameKey && frameKey !== 'none' ? multiplayerFrameLabel(frameKey) : null
  return (
    <p className="achievement-current">
      {label
        ? L(`Moldura em uso no perfil e nas salas: ${label}.`, `Frame on your profile and in rooms: ${label}.`, `Marco en uso en tu perfil y en las salas: ${label}.`)
        : L('Nenhuma moldura em uso no perfil e nas salas.', 'No frame on your profile or in rooms.', 'Ningún marco en uso en tu perfil ni en las salas.')}
    </p>
  )
}

interface Actions {
  busy: boolean
  onEquip: (award: MultiplayerMedalAward) => void
}

function AchievementTier({ entry, seasonal = false, busy, onEquip }: Actions & { entry: FrameEntry; seasonal?: boolean }) {
  const { frameKey, label, award, progress } = entry
  return (
    <li className={`achievement-tier ${award ? 'is-unlocked' : 'is-locked'}${award?.equipped ? ' is-equipped' : ''}`}>
      <div aria-hidden="true"><PlayerFrame className="achievement-frame" frameKey={frameKey} iconVariant="seat" /></div>
      <strong>{label}</strong>
      {seasonal && award
        ? <span className="achievement-tier-status">{L('Já conquistada', 'Already earned', 'Ya conseguido')}</span>
        : progress && <span className="achievement-progress">{progress}</span>}
      {!award ? (
        <span className="achievement-tier-status">{L('Bloqueada', 'Locked', 'Bloqueado')}</span>
      ) : award.equipped ? (
        <span className="achievement-tier-status">{L('Em uso', 'Equipped', 'En uso')}</span>
      ) : (
        <button type="button" className="achievement-action" disabled={busy} aria-label={`${L('Equipar', 'Equip', 'Equipar')} ${multiplayerMedalLabel(frameKey)}`} onClick={() => onEquip(award)}>
          {L('Equipar', 'Equip', 'Equipar')}
        </button>
      )}
    </li>
  )
}

export function PassportAchievements({ data, pass, feedback, busy, onEquip }: Actions & { data: MultiplayerAchievements; pass: MultiplayerPassStatus | null; feedback: string | null }) {
  const frames = passportFrameEntries(data.awards, pass)
  const milestones = hasMilestoneAchievements(data)
  if (!milestones && !frames.length) return null
  const awardsByKey = new Map(data.awards.map((award) => [award.medalKey, award]))
  return (
    <div className="achievement-collection">
      {data.equippedFrameKey !== undefined && <CurrentFrame frameKey={data.equippedFrameKey} />}
      {milestones && (
        <section className="achievement-section" id={ACHIEVEMENTS_ID} tabIndex={-1} aria-labelledby="passport-achievements-title">
          <p className="achievement-kicker">{data.seasonNumber === null
            ? L('Multijogador', 'Multiplayer', 'Multijugador')
            : L(`Multijogador · Temporada #${data.seasonNumber}`, `Multiplayer · Season #${data.seasonNumber}`, `Multijugador · Temporada #${data.seasonNumber}`)}</p>
          <h2 id="passport-achievements-title">{L('Conquistas', 'Achievements', 'Logros')}</h2>
          <p className="achievement-section-copy">{data.seasonNumber === null ? L(
            'O progresso por temporada ainda não está disponível.',
            'Seasonal progress isn’t available yet.',
            'El progreso por temporada aún no está disponible.',
          ) : seasonalMilestoneProgressCopy()}</p>
          <div className="achievement-families">
            {MILESTONE_FAMILIES.map((family) => {
              const progress = data.progress.find((item) => item.family === family)
              const ownedTier = MILESTONE_METALS.findIndex((metal) => awardsByKey.has(milestoneFrameKey(family, metal)))
              const tiers = MILESTONE_METALS.map((metal, index) => {
                if (index < ownedTier) return null
                const frameKey = milestoneFrameKey(family, metal)
                const award = awardsByKey.get(frameKey)
                if (!progress && !award) return null
                const entry = { frameKey, label: award ? milestoneTierLabel(metal, award.sourceSeasonNumber) : milestoneMetalLabel(metal), award, progress: progress && `${fmtNum(progress.count)} / ${fmtNum(progress.targets[index])}` }
                return <AchievementTier key={frameKey} entry={entry} seasonal busy={busy} onEquip={onEquip} />
              })
              if (!tiers.some(Boolean)) return null
              return (
                <article className={`achievement-family is-milestone-${family}-frame`} key={family}>
                  <header><h3>{milestoneFamilyLabel(family)}</h3><p>{milestoneFamilyDetail(family)}</p></header>
                  <ul className="achievement-tiers">{tiers}</ul>
                </article>
              )
            })}
          </div>
        </section>
      )}
      {frames.length > 0 && (
        <section className="achievement-section achievement-pass-frames" id={FRAMES_ID} tabIndex={-1} aria-labelledby="passport-frames-title">
          <p className="achievement-kicker">{L('Passaporte · Temporada', 'Passport · Season', 'Pasaporte · Temporada')}</p>
          <h2 id="passport-frames-title">{L('Molduras de milhas', 'Miles frames', 'Marcos de millas')}</h2>
          <p className="achievement-section-copy">{L('Molduras da trilha de níveis do Passaporte.', 'Frames from the Passport level trail.', 'Marcos de la ruta de niveles del Pasaporte.')}</p>
          <ul className="achievement-tiers">
            {frames.map((entry) => <AchievementTier key={entry.frameKey} entry={entry} busy={busy} onEquip={onEquip} />)}
          </ul>
        </section>
      )}
      <p className="achievement-feedback" aria-live="polite">{feedback}</p>
    </div>
  )
}

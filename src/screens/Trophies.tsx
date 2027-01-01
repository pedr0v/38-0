import { useEffect, useState } from 'react'
import { effectiveCareer, loadCareer, loadRecords, RECORDS_CHANGED, recordKind, type RecordEntry, type RecordKind } from '../records'
import { careerCompetition, careerCompetitionName, outcomeStampClass as outcomeClass, pointsShare, recordCompetitionLabel } from '../careerStats'
import { loadDailyStreak, liveDailyStreak, type DailyStreak } from '../persistence'
import { trophyTotals } from '../trophyTotals'
import { challengeDateLabel, challengeDayIndex, challengeNumber } from '../engine/daily'
import { useAuth } from '../authContext'
import { MembershipBadge } from '../components/MembershipBadge'
import { PatronPerkCall } from '../components/PatronPerkCall'
import { PATRON_STREAK_SHIELD_SURFACE } from '../patronOffer'
import { fetchStreakShields, streakShieldView, type StreakShieldStatus } from '../streakShield'
import { L, fmtNum, outcomeLabel } from '../i18n'
import { useServerClock } from '../useServerClock'
import { BackButton } from '../components/BackButton'
import { AD_SIZES, AD_SLOTS } from '../ads'
import { PaperInsert } from '../components/PaperInsert'

interface Props {
  onBack: () => void
  /** Opens the plans page (App's openBenefitsScreen) from the Patrono call of the streak card. */
  onUpsell?: (surface: string) => void
}

// The marquee number everyone chases — a perfect Pontos Corridos / Premier League run.
const DREAM = 38

type TrophyFilter = 'all' | RecordKind

const trophyKindLabel = (kind: RecordKind): string =>
  kind === 'multiplayer'
    ? L('Multiplayer', 'Multiplayer', 'Multijugador')
    : L('Solo', 'Singleplayer', 'Un jugador')

// One row of the per-competition table. The key stays as stored: an old key without the kind and
// its newer twin are two rows.
function compFromCareerKey(key: string, stats: { played: number; titles: number }) {
  const competition = careerCompetition(key)
  return competition ? { ...competition, key, name: careerCompetitionName(competition), ...stats } : null
}

function recordDetail(record: RecordEntry): string | null {
  if (recordKind(record) !== 'multiplayer') return null
  const parts = [
    record.multiplayerPlayers ? L(`${record.multiplayerPlayers} humanos`, `${record.multiplayerPlayers} humans`, `${record.multiplayerPlayers} humanos`) : null,
    record.roomCapacity ? L(`${record.roomCapacity} vagas`, `${record.roomCapacity} slots`, `${record.roomCapacity} cupos`) : null,
    record.multiplayerChampion ? L(`campeão: ${record.multiplayerChampion}`, `champion: ${record.multiplayerChampion}`, `campeón: ${record.multiplayerChampion}`) : null,
  ].filter(Boolean)
  return parts.length ? parts.join(' · ') : null
}

/**
 * The streak shield line of the Daily streak card. A Patrono reads when a shield last covered a
 * missed day and whether this week's shield is still free (combining the server's answer with the
 * covered days in the local save). Everybody else reads the perk with the PATRONO badge
 * and the call to the plans page. Nothing shows until the profile of a signed-in account answered,
 * so a Patrono never sees the lock for an instant.
 */
function StreakShieldLine({ streak, today, onUpsell }: { streak: DailyStreak; today: number; onUpsell?: (surface: string) => void }) {
  const auth = useAuth()
  const patron = !!auth.userId && auth.patron
  const [server, setServer] = useState<{ userId: string; status: StreakShieldStatus | null } | null>(null)
  const userId = auth.userId
  useEffect(() => {
    if (!patron || !userId) return
    let live = true
    void fetchStreakShields(userId).then((status) => { if (live) setServer({ userId, status }) })
    return () => { live = false }
  }, [patron, userId, streak.last])
  if (!auth.ready || !auth.paidResolved) return null
  if (patron) {
    const view = streakShieldView(streak, server?.userId === userId ? server.status : null, today)
    const date = view.lastCovered === null ? null : challengeDateLabel(challengeNumber(view.lastCovered))
    return (
      <div className="ds-shield is-patron">
        <span className="ds-shield-icon" aria-hidden="true">🛡</span>
        <div className="ds-shield-text">
          {date && (
            <span className="ds-shield-used">
              {L(`Proteção usada em ${date}`, `Shield used on ${date}`, `Protección usada el ${date}`)}
            </span>
          )}
          <span className="ds-shield-week">
            {view.weekFree
              ? L('Proteção da semana: disponível', "This week's shield: available", 'Protección de la semana: disponible')
              : L('Proteção da semana: usada', "This week's shield: used", 'Protección de la semana: usada')}
          </span>
        </div>
      </div>
    )
  }
  return (
    <div className="ds-shield is-locked">
      <span className="ds-shield-icon" aria-hidden="true">🛡</span>
      <div className="ds-shield-text">
        <MembershipBadge tier="patron" />
        <span className="ds-shield-copy">
          {L('1 dia por semana sem perder a sequência.', 'Miss 1 day a week and keep your streak.', '1 día por semana sin perder tu racha.')}
        </span>
      </div>
      <PatronPerkCall surface={PATRON_STREAK_SHIELD_SURFACE} onUpsell={onUpsell} />
    </div>
  )
}

export function Trophies({ onBack, onUpsell }: Props) {
  const { serverTime } = useServerClock()
  // A Daily play or a streak shield (src/streakShield.ts) can land while the room is open.
  const [, setSaved] = useState(0)
  useEffect(() => {
    const onChange = () => setSaved((value) => value + 1)
    window.addEventListener(RECORDS_CHANGED, onChange)
    return () => window.removeEventListener(RECORDS_CHANGED, onChange)
  }, [])
  const [filter, setFilter] = useState<TrophyFilter>('all')
  // The raw career with the server's recount of the multiplayer counters applied (display only).
  const career = effectiveCareer(loadCareer())
  const records = loadRecords()
  const { games, wins, draws, losses, unbeaten, perfects, bestStreak } = career
  // Aproveitamento: share of the points actually taken (3 per win, 1 per draw).
  const ptsPct = pointsShare(wins, draws, games) ?? 0
  const filteredRecords = filter === 'all' ? records : records.filter((record) => recordKind(record) === filter)
  const byComp = Object.entries(career.byComp)
    .map(([k, v]) => compFromCareerKey(k, v))
    .filter((row) => row !== null)
    .sort((a, b) => b.titles - a.titles || b.played - a.played)
  const filteredByComp = filter === 'all' ? byComp : byComp.filter((row) => row.kind === filter)
  // The totals the Perfil tab of the app shell prints too.
  const { kindTotals, campaigns: displayCampaigns, titles: displayTitles } = trophyTotals(career, records)

  // Daily Challenge streak — the Wordle-style "show up every day" hook.
  const dailyStreak = loadDailyStreak()
  const today = challengeDayIndex(serverTime)
  const liveStreak = liveDailyStreak(dailyStreak, today)
  const playedToday = dailyStreak.last === today
  const streakCard = dailyStreak.best > 0 && (
    <div className={`daily-streak-card ${liveStreak > 0 ? 'is-live' : ''}`}>
      <span className="ds-flame">🔥</span>
      <div className="ds-main">
        <span className="ds-n">{liveStreak}</span>
        <span className="ds-l">{L('desafios do dia seguidos', 'day challenge streak', 'desafíos del día seguidos')}</span>
      </div>
      <div className="ds-best">{L('recorde', 'best', 'récord')} {dailyStreak.best}</div>
      {!playedToday && (
        <div className="ds-warn">
          {liveStreak > 0
            ? L('jogue hoje pra manter a sequência!', 'play today to keep the streak!', '¡juega hoy para mantener la racha!')
            : L('o desafio de hoje te espera 👀', "today's challenge awaits 👀", 'el desafío de hoy te espera 👀')}
        </div>
      )}
      <StreakShieldLine streak={dailyStreak} today={today} onUpsell={onUpsell} />
    </div>
  )

  if (displayCampaigns === 0 && records.length === 0) {
    return (
      <div className="trophy-room">
        <div className="trophy-head">
          <h2 className="display">{L('Sala de Troféus', 'Trophy Room', 'Sala de Trofeos')}</h2>
          <BackButton variant="ghost" onClick={onBack} />
        </div>
        {streakCard}
        <div className="trophy-empty">
          {L('A estante ainda está vazia. Monte um timaço e venha buscar a primeira taça. 🏆',
             'The cabinet is still empty. Build a squad and come win your first trophy. 🏆',
             'La vitrina todavía está vacía. Arma un equipazo y ven a ganar tu primer trofeo. 🏆')}
        </div>
      </div>
    )
  }

  const streakPct = Math.min(100, Math.round((bestStreak / DREAM) * 100))

  return (
    <div className="trophy-room">
      <div className="trophy-head">
        <h2 className="display">{L('Sala de Troféus', 'Trophy Room', 'Sala de Trofeos')}</h2>
        <BackButton variant="ghost" onClick={onBack} />
      </div>

      {streakCard}

      {/* Marquee: how close you've come to the perfect campaign. */}
      <div className={`trophy-marquee ${bestStreak >= DREAM ? 'is-perfect' : ''}`}>
        <div className="marquee-label">
          {L('Sua maior sequência de vitórias desde o pontapé', 'Your longest win streak from kickoff', 'Tu mayor racha de victorias desde el inicio')}
        </div>
        <div className="marquee-score">
          <span className="big">{bestStreak}</span><span className="dash">–0</span>
        </div>
        <div className="marquee-goal">{L('o sonho: 38–0', 'the dream: 38–0', 'el sueño: 38–0')}</div>
        <div className="marquee-bar">
          <div className="marquee-fill" style={{ width: `${streakPct}%` }} />
        </div>
        <div className="marquee-note">
          {bestStreak >= DREAM
            // A full 38-game perfect can only happen in the league — the real 38-0 dream.
            ? L('🐐 LENDÁRIO: você fez o 38–0 PERFEITO! ~1 em 100.000 conseguem.',
                "🐐 LEGENDARY: you've gone a PERFECT 38–0! ~1 in 100,000 ever do.",
                '🐐 LEGENDARIO: ¡lograste el 38–0 PERFECTO! ~1 de cada 100,000 lo consigue.')
            : perfects > 0
              // A shorter perfect run (e.g. a 13–0 Copa do Brasil): brag, but don't claim a 38-0.
              ? L(`🐐 LENDÁRIO: você já fez ${perfects === 1 ? 'uma campanha PERFEITA' : `${fmtNum(perfects)} campanhas PERFEITAS`} — venceu TODAS as partidas!`,
                  `🐐 LEGENDARY: you've gone ${perfects === 1 ? 'a PERFECT campaign' : `${fmtNum(perfects)} PERFECT campaigns`} — won EVERY match!`,
                  `🐐 LEGENDARIO: lograste ${perfects === 1 ? 'una campaña PERFECTA' : `${fmtNum(perfects)} campañas PERFECTAS`} — ¡ganaste TODOS los partidos!`)
              : L('O 38–0 perfeito é cerca de 1 em 100.000. Continua tentando. 😈',
                  'A perfect 38–0 is about 1 in 100,000. Keep grinding. 😈',
                  'El 38–0 perfecto es cerca de 1 de cada 100,000. Sigue intentándolo. 😈')}
        </div>
      </div>

      <div className="trophy-source-grid" role="tablist" aria-label={L('Filtrar campanhas', 'Filter campaigns', 'Filtrar campañas')}>
        <button
          type="button"
          className={`trophy-source-card ${filter === 'all' ? 'active' : ''}`}
          onClick={() => setFilter('all')}
          role="tab"
          aria-selected={filter === 'all'}
        >
          <span className="source-kicker">{L('geral', 'overall', 'general')}</span>
          <span className="source-title">{L('Tudo', 'All', 'Todo')}</span>
          <span className="source-stat">{fmtNum(displayCampaigns)}</span>
          <span className="source-note">{L(`${displayTitles} títulos`, `${displayTitles} titles`, `${displayTitles} títulos`)}</span>
        </button>
        <button
          type="button"
          className={`trophy-source-card ${filter === 'single' ? 'active' : ''}`}
          onClick={() => setFilter('single')}
          role="tab"
          aria-selected={filter === 'single'}
        >
          <span className="source-kicker">{L('campanha', 'campaign', 'campaña')}</span>
          <span className="source-title">{trophyKindLabel('single')}</span>
          <span className="source-stat">{fmtNum(kindTotals.single.campaigns)}</span>
          <span className="source-note">{L(`${kindTotals.single.titles} títulos`, `${kindTotals.single.titles} titles`, `${kindTotals.single.titles} títulos`)}</span>
        </button>
        <button
          type="button"
          className={`trophy-source-card is-multi ${filter === 'multiplayer' ? 'active' : ''}`}
          onClick={() => setFilter('multiplayer')}
          role="tab"
          aria-selected={filter === 'multiplayer'}
        >
          <span className="source-kicker">{L('tempo real', 'real time', 'tiempo real')}</span>
          <span className="source-title">{trophyKindLabel('multiplayer')}</span>
          <span className="source-stat">{fmtNum(kindTotals.multiplayer.campaigns)}</span>
          <span className="source-note">{L(`${kindTotals.multiplayer.titles} títulos`, `${kindTotals.multiplayer.titles} titles`, `${kindTotals.multiplayer.titles} títulos`)}</span>
        </button>
      </div>

      {/* Form strip: bars of your best campaigns, oldest to newest (height = closeness to 38-0). */}
      {records.length > 0 && (
        <div className="forma-strip">
          <div className="forma-head">
            <span className="t">{L('forma · suas melhores campanhas', 'form · your best campaigns', 'forma · tus mejores campañas')}</span>
            <span className="n">
              {L(`${displayTitles} ${displayTitles === 1 ? 'título' : 'títulos'} em ${displayCampaigns}`,
                 `${displayTitles} ${displayTitles === 1 ? 'title' : 'titles'} in ${displayCampaigns}`,
                 `${displayTitles} ${displayTitles === 1 ? 'título' : 'títulos'} en ${displayCampaigns}`)}
            </span>
          </div>
          <div className="forma-cells">
            {records.slice(0, 16).slice().reverse().map((r, i) => {
              const cls = outcomeClass(r.outcome)
              const h = r.streak
                ? Math.max(28, Math.round((r.streak / DREAM) * 100))
                : cls === 'stamp-title' ? 70 : cls === 'stamp-good' ? 52 : 32
              return (
                <div
                  key={i}
                  className={`forma-cell ${cls}`}
                  style={{ height: `${h}%` }}
                  title={`${r.teamName}: ${outcomeLabel(r.outcome)}`}
                />
              )
            })}
          </div>
          <div className="forma-legend">
            <span><i className="stamp-perfect" /> {L('perfeito', 'perfect', 'perfecto')}</span>
            <span><i className="stamp-title" /> {L('campeão', 'champion', 'campeón')}</span>
            <span><i className="stamp-good" /> {L('invicto', 'unbeaten', 'invicto')}</span>
            <span><i className="stamp-out" /> {L('sem taça', 'no trophy', 'sin título')}</span>
          </div>
        </div>
      )}

      {/* Lifetime tiles. */}
      <div className="trophy-tiles">
        <div className="tile"><span className="tile-n">{fmtNum(displayCampaigns)}</span><span className="tile-l">{L('campanhas', 'campaigns', 'campañas')}</span></div>
        <div className="tile"><span className="tile-n">{fmtNum(displayTitles)}</span><span className="tile-l">{L('títulos', 'titles', 'títulos')}</span></div>
        <div className="tile"><span className="tile-n">{fmtNum(unbeaten)}</span><span className="tile-l">{L('invictos', 'unbeaten', 'invictos')}</span></div>
        <div className="tile"><span className="tile-n">{ptsPct}%</span><span className="tile-l">{L('aproveitamento', 'points won', 'puntos ganados')}</span></div>
        <div className="tile span2">
          <span className="tile-n small">{fmtNum(wins)}<small>{L('V', 'W', 'V')}</small> {fmtNum(draws)}<small>{L('E', 'D', 'E')}</small> {fmtNum(losses)}<small>{L('D', 'L', 'D')}</small></span>
          <span className="tile-l">{L(`em ${fmtNum(games)} jogos`, `across ${fmtNum(games)} games`, `en ${fmtNum(games)} partidos`)}</span>
        </div>
      </div>

      <PaperInsert
        slot={AD_SLOTS.trophies}
        slotKey="trophies"
        format="horizontal"
        className="insert-trophies"
        size={AD_SIZES.band}
      />

      {/* Per-competition breakdown. */}
      {filteredByComp.length > 0 && (
        <div className="table-box trophy-comps">
          <h3>{L('Por competição', 'By competition', 'Por torneo')}</h3>
          <table className="standings">
            <thead>
              <tr>
                <th>{L('Origem', 'Source', 'Origen')}</th>
                <th className="name">{L('Competição', 'Competition', 'Torneo')}</th>
                <th>{L('Jog.', 'Pld', 'Jug.')}</th>
                <th>{L('Títulos', 'Titles', 'Títulos')}</th>
              </tr>
            </thead>
            <tbody>
              {filteredByComp.map((c) => (
                <tr key={c.key}>
                  <td><span className={`campaign-source ${c.kind}`}>{trophyKindLabel(c.kind)}</span></td>
                  <td className="name">{c.name}</td>
                  <td>{c.played}</td>
                  <td>{c.titles}{c.titles > 0 ? ' 🏆' : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* The wall of campaigns — your best 20, freshest at the top of each tier. */}
      {records.length > 0 && (
        <div className="table-box trophy-wall">
          <h3>{L('Mural de campanhas', 'Wall of campaigns', 'Muro de campañas')}</h3>
          {filteredRecords.length > 0 ? (
            <div className="campaign-list">
              {filteredRecords.map((r, i) => {
                const kind = recordKind(r)
                const detail = recordDetail(r)
                return (
                  <div key={`${kind}-${r.date}-${r.teamName}-${i}`} className={`campaign-row ${kind === 'multiplayer' ? 'is-multi' : ''}`}>
                    <span className={`campaign-source ${kind}`}>{trophyKindLabel(kind)}</span>
                    <span className={`mini-stamp ${outcomeClass(r.outcome)}`}>{outcomeLabel(r.outcome)}</span>
                    <span className="campaign-main">
                      <span className="campaign-team">{r.teamName}</span>
                      {detail && <span className="campaign-detail">{detail}</span>}
                    </span>
                    <span className="campaign-score">{r.w}{L('V', 'W', 'V')} {r.d}{L('E', 'D', 'E')} {r.l}{L('D', 'L', 'D')}</span>
                    <span className="campaign-comp">{recordCompetitionLabel(r)}</span>
                    {r.streak ? <span className="campaign-streak">{r.streak}–0</span> : <span className="campaign-streak" />}
                    <span className="campaign-date">{r.date}</span>
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="trophy-empty trophy-empty-small">
              {filteredByComp.length > 0
                ? L('Campanhas antigas desse filtro estão no agregado, mas sem card detalhado salvo neste aparelho.', 'Older campaigns in this filter are counted, but this device has no detailed card saved for them.', 'Campañas antiguas de este filtro están contadas, pero este dispositivo no tiene tarjeta detallada guardada.')
                : L('Nada salvo nesse filtro ainda.', 'Nothing saved in this filter yet.', 'Nada guardado en este filtro todavía.')}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

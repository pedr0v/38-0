import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { useAuth } from '../authContext'
import { loadPool } from '../data/squads'
import { activeEngineVersion } from '../engineSchedule'
import type { League, Player, Squad } from '../data/types'
import { getSupabase } from '../lib/supabase'
import { trackEvent } from '../analytics'
import { fmtNum, L, posList, teamLabel, tr } from '../i18n'
import { MembershipBadge } from '../components/MembershipBadge'
import { squadRatings, type SectorRatings } from '../engine/team'
import { BackButton } from '../components/BackButton'
import { submitRatingSuggestion } from '../ratingSuggestions'
import { nativeBillingUnavailable } from '../nativeBillingUnavailable'

interface Props {
  onBack: () => void
  onUpsell: (surface: string) => void
}

type PoolId =
  | 'brasileirao'
  | 'copa-do-brasil'
  | 'english'
  | 'fa-cup'
  | 'selecoes'
  | 'wc2026'
  | 'libertadores'
  | 'champions'

type PoolOption = {
  id: PoolId
  league: League
  isCup: boolean
  label: string
  desc: string
}

type TeamRow = {
  squad: Squad
  name: string
  ratings: SectorRatings
}

type RatingSuggestion = {
  id: string
  pool: string
  team: string
  player: string
  suggested_overall: number
  reason: string
  status: string
  created_at: string
}

type PoolState =
  | { status: 'idle' | 'loading'; squads: Squad[]; error: null }
  | { status: 'ready'; squads: Squad[]; error: null }
  | { status: 'error'; squads: Squad[]; error: string }

type SuggestionsState =
  | { status: 'idle' | 'loading'; rows: RatingSuggestion[]; error: null }
  | { status: 'ready'; rows: RatingSuggestion[]; error: null }
  | { status: 'error'; rows: RatingSuggestion[]; error: string }

const SUGGESTION_COLUMNS = 'id,pool,team,player,suggested_overall,reason,status,created_at'

const poolOptions = (): PoolOption[] => [
  {
    id: 'brasileirao',
    league: 'brasileirao',
    isCup: false,
    label: L('Brasileirão', 'Brasileirão', 'Brasileirão'),
    desc: L('clubes brasileiros principais', 'main Brazilian clubs', 'clubes brasileños principales'),
  },
  {
    id: 'copa-do-brasil',
    league: 'brasileirao',
    isCup: true,
    label: L('Copa do Brasil', 'Copa do Brasil', 'Copa de Brasil'),
    desc: L('Brasileirão + zebras da copa', 'Brasileirão + cup underdogs', 'Brasileirão + sorpresas de copa'),
  },
  {
    id: 'english',
    league: 'english',
    isCup: false,
    label: L('Futebol Inglês', 'English Football', 'Fútbol Inglés'),
    desc: L('liga inglesa histórica', 'historic English league', 'liga inglesa histórica'),
  },
  {
    id: 'fa-cup',
    league: 'english',
    isCup: true,
    label: L('FA Cup', 'FA Cup', 'FA Cup'),
    desc: L('ingleses + divisões inferiores', 'English clubs + lower divisions', 'ingleses + divisiones inferiores'),
  },
  {
    id: 'selecoes',
    league: 'selecoes',
    isCup: false,
    label: L('Seleções clássicas', 'Classic national teams', 'Selecciones clásicas'),
    desc: L('Copas históricas', 'historic World Cups', 'Mundiales históricos'),
  },
  {
    id: 'wc2026',
    league: 'wc2026',
    isCup: false,
    label: L('Copa 2026', 'World Cup 2026', 'Mundial 2026'),
    desc: L('campo atual de 48 seleções', 'current 48-team field', 'campo actual de 48 selecciones'),
  },
  {
    id: 'libertadores',
    league: 'libertadores',
    isCup: false,
    label: L('Libertadores', 'Libertadores', 'Libertadores'),
    desc: L('América do Sul + Brasil', 'South America + Brazil', 'Sudamérica + Brasil'),
  },
  {
    id: 'champions',
    league: 'champions',
    isCup: false,
    label: L('Champions League', 'Champions League', 'Champions League'),
    desc: L('pool europeu expandido', 'expanded European pool', 'pool europeo expandido'),
  },
]

function rating(n: number): string {
  return Number.isFinite(n) ? String(Math.round(n)) : '-'
}

function sortedPlayers(players: Player[]): Player[] {
  return [...players].sort((a, b) => b.overall - a.overall || a.name.localeCompare(b.name))
}

function statusLabel(status: string): string {
  if (status === 'pending') return L('pendente', 'pending', 'pendiente')
  if (status === 'approved') return L('aprovada', 'approved', 'aprobada')
  if (status === 'rejected') return L('rejeitada', 'rejected', 'rechazada')
  return status
}

function dateLabel(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '-'
  return d.toLocaleDateString(undefined, { day: '2-digit', month: 'short' })
}

async function fetchOwnSuggestions(userId: string): Promise<{ ok: true; rows: RatingSuggestion[] } | { ok: false; error: string }> {
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, error: 'cloud-disabled' }
  const { data, error } = await supabase
    .from('rating_suggestions')
    .select(SUGGESTION_COLUMNS)
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
  if (error) return { ok: false, error: error.message }
  return { ok: true, rows: (data ?? []) as RatingSuggestion[] }
}

export function SquadBank({ onBack, onUpsell }: Props) {
  const auth = useAuth()
  const options = poolOptions()
  const [poolId, setPoolId] = useState<PoolId>('brasileirao')
  const selectedOption = options.find((option) => option.id === poolId) ?? options[0]
  const [poolState, setPoolState] = useState<PoolState>({ status: 'idle', squads: [], error: null })
  const [expandedTeamId, setExpandedTeamId] = useState<string | null>(null)
  const [selectedTeamId, setSelectedTeamId] = useState('')
  const [playerMode, setPlayerMode] = useState<'listed' | 'free'>('listed')
  const [selectedPlayerName, setSelectedPlayerName] = useState('')
  const [manualPlayer, setManualPlayer] = useState('')
  const [suggestedOverall, setSuggestedOverall] = useState('80')
  const [reason, setReason] = useState('')
  const [suggestions, setSuggestions] = useState<SuggestionsState>({ status: 'idle', rows: [], error: null })
  const [submitting, setSubmitting] = useState(false)
  const [submitFeedback, setSubmitFeedback] = useState<'sent' | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)

  useEffect(() => {
    if (!auth.ready || !auth.paid) return
    let active = true
    setExpandedTeamId(null)
    setPoolState({ status: 'loading', squads: [], error: null })
    // The squads of the version live now (before engine v8 starts, the v7 squads).
    void loadPool(selectedOption.league, selectedOption.isCup, activeEngineVersion())
      .then((squads) => {
        if (active) setPoolState({ status: 'ready', squads, error: null })
      })
      .catch((error) => {
        if (active) setPoolState({ status: 'error', squads: [], error: error instanceof Error ? error.message : 'pool-error' })
      })
    return () => { active = false }
  }, [auth.ready, auth.paid, selectedOption.league, selectedOption.isCup])

  useEffect(() => {
    if (!auth.paid || !auth.userId) return
    let active = true
    setSuggestions({ status: 'loading', rows: [], error: null })
    void fetchOwnSuggestions(auth.userId)
      .then((result) => {
        if (!active) return
        if (result.ok || result.error === 'cloud-disabled') {
          setSuggestions({ status: 'ready', rows: result.ok ? result.rows : [], error: null })
        } else {
          setSuggestions({ status: 'error', rows: [], error: result.error })
        }
      })
      .catch(() => {
        if (active) setSuggestions({ status: 'error', rows: [], error: 'suggestions-error' })
      })
    return () => { active = false }
  }, [auth.paid, auth.userId])

  const teams = useMemo<TeamRow[]>(() => {
    return poolState.squads
      .map((squad) => ({ squad, name: teamLabel(squad.club, squad.year), ratings: squadRatings(squad) }))
      .sort((a, b) => b.ratings.overall - a.ratings.overall || a.name.localeCompare(b.name))
  }, [poolState.squads])

  useEffect(() => {
    if (!teams.length) {
      setSelectedTeamId('')
      return
    }
    setSelectedTeamId((current) => teams.some((row) => row.squad.id === current) ? current : teams[0].squad.id)
  }, [teams])

  const selectedTeam = teams.find((row) => row.squad.id === selectedTeamId) ?? null
  const teamPlayers = useMemo(() => selectedTeam ? sortedPlayers(selectedTeam.squad.players) : [], [selectedTeam])

  useEffect(() => {
    setSelectedPlayerName((current) => teamPlayers.some((player) => player.name === current) ? current : teamPlayers[0]?.name ?? '')
  }, [teamPlayers])

  const playerName = playerMode === 'free' ? manualPlayer.trim() : selectedPlayerName
  const parsedOverall = Number.parseInt(suggestedOverall, 10)
  const canSubmit = !!auth.userId &&
    !!selectedTeam &&
    !!playerName &&
    Number.isInteger(parsedOverall) &&
    parsedOverall >= 1 &&
    parsedOverall <= 99 &&
    reason.trim().length >= 3 &&
    !submitting

  const refreshSuggestions = async () => {
    if (!auth.userId) return
    const result = await fetchOwnSuggestions(auth.userId)
    if (result.ok) setSuggestions({ status: 'ready', rows: result.rows, error: null })
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canSubmit || !selectedTeam || !auth.userId) return
    setSubmitting(true)
    setSubmitFeedback(null)
    setSubmitError(null)
    void submitRatingSuggestion({
      userId: auth.userId,
      pool: selectedOption.id,
      team: selectedTeam.name,
      player: playerName,
      suggestedOverall: parsedOverall,
      reason: reason.trim(),
    }).then(async (result) => {
      setSubmitting(false)
      if (!result.ok) {
        setSubmitError(result.error)
        return
      }
      setSubmitFeedback('sent')
      setReason('')
      await refreshSuggestions()
    }).catch(() => {
      setSubmitting(false)
      setSubmitError('submit-error')
    })
  }

  if (!auth.ready) {
    return (
      <main className="squad-bank-screen">
        <p className="daily-ranking-note">{L('Carregando conta...', 'Loading account...', 'Cargando cuenta...')}</p>
      </main>
    )
  }

  if (!auth.paid) {
    return (
      <main className="squad-bank-screen">
        <BackButton className="ranking-back" onClick={onBack} />
        <section className="squad-bank-upsell">
          <p className="mode-kicker">👑 {L('área de membros', 'members area', 'área de miembros')}</p>
          <h1 className="display squad-bank-title">{L('Banco de Elencos', 'Squad Bank', 'Banco de Plantillas')}</h1>
          <p>
            {L(
              'Veja todos os times do jogo, OVR por setor e envie sugestões de nota como membro.',
              'See every team in the game, sector OVRs, and send rating suggestions as a member.',
              'Ve todos los equipos del juego, OVR por sector y envía sugerencias de nota como miembro.',
            )}
          </p>
          {/* The page still says whose area it is; a native bundle without a store sells no way in. */}
          {!nativeBillingUnavailable() && (
            <button
              type="button"
              className="btn green squad-bank-cta"
              onClick={() => {
                trackEvent('membership_cta_clicked', { surface: 'squad_bank' })
                onUpsell('squad_bank')
              }}
            >
              👑 {L('Ver benefícios', 'See benefits', 'Ver beneficios')}
            </button>
          )}
        </section>
      </main>
    )
  }

  return (
    <main className="squad-bank-screen">
      <BackButton className="ranking-back" onClick={onBack} />

      <section className="squad-bank-head">
        <p className="mode-kicker">👑 {L('membros', 'members', 'miembros')}</p>
        <h1 className="display squad-bank-title">{L('Banco de Elencos', 'Squad Bank', 'Banco de Plantillas')}</h1>
        <p>
          {L(
            'Todos os pools do jogo, carregados sob demanda, com o mesmo OVR de melhor XI usado pelo motor.',
            'Every game pool, loaded on demand, with the same best-XI OVR used by the engine.',
            'Todos los pools del juego, cargados bajo demanda, con el mismo OVR de mejor XI usado por el motor.',
          )}
        </p>
      </section>

      <div className="squad-bank-tabs" role="tablist" aria-label={L('Pool de elencos', 'Squad pool', 'Pool de plantillas')}>
        {options.map((option) => (
          <button
            key={option.id}
            type="button"
            role="tab"
            aria-selected={poolId === option.id}
            className={`squad-bank-tab ${poolId === option.id ? 'active' : ''}`}
            onClick={() => setPoolId(option.id)}
          >
            <strong>{option.label}</strong>
            <span>{option.desc}</span>
          </button>
        ))}
      </div>

      <section className="squad-bank-board" aria-live="polite">
        <div className="squad-bank-board-head">
          <div>
            <strong>{selectedOption.label}</strong>
            <span>
              {poolState.status === 'ready'
                ? L(`${fmtNum(teams.length)} times`, `${fmtNum(teams.length)} teams`, `${fmtNum(teams.length)} equipos`)
                : selectedOption.desc}
            </span>
          </div>
          {/* This banner marks a member-only pool; the row carries no is_patron field. */}
          <MembershipBadge tier="member" crown />
        </div>

        {poolState.status === 'loading' ? (
          <p className="daily-ranking-note">{L('Carregando elencos...', 'Loading squads...', 'Cargando plantillas...')}</p>
        ) : poolState.status === 'error' ? (
          <p className="daily-ranking-note">{L('Não foi possível carregar este pool agora.', 'This pool could not be loaded right now.', 'No fue posible cargar este pool ahora.')}</p>
        ) : (
          <div className="squad-bank-list">
            {teams.map((row, index) => {
              const expanded = expandedTeamId === row.squad.id
              const players = expanded ? sortedPlayers(row.squad.players) : []
              return (
                <article key={row.squad.id} className={`squad-bank-team ${expanded ? 'is-open' : ''}`}>
                  <button
                    type="button"
                    className="squad-bank-team-toggle"
                    aria-expanded={expanded}
                    onClick={() => setExpandedTeamId(expanded ? null : row.squad.id)}
                  >
                    <span className="squad-bank-rank">#{index + 1}</span>
                    <span className="squad-bank-swatch" style={{ background: row.squad.colors.primary, borderColor: row.squad.colors.secondary }} aria-hidden="true" />
                    <span className="squad-bank-team-main">
                      <strong>{row.name}</strong>
                      <small>{tr(row.squad.title)} · {row.squad.shortName}</small>
                    </span>
                    <span className="squad-bank-ovr">
                      <small>OVR</small>
                      <strong>{rating(row.ratings.overall)}</strong>
                    </span>
                  </button>
                  {expanded && (
                    <div className="squad-bank-team-detail">
                      <div className="squad-bank-sectors" aria-label={L('Notas por setor', 'Sector ratings', 'Notas por sector')}>
                        <span>{L('DEF', 'DEF', 'DEF')} <strong>{rating(row.ratings.def)}</strong></span>
                        <span>{L('MEI', 'MID', 'MED')} <strong>{rating(row.ratings.mid)}</strong></span>
                        <span>{L('ATA', 'ATK', 'DEL')} <strong>{rating(row.ratings.atk)}</strong></span>
                      </div>
                      <ol className="squad-bank-players">
                        {players.map((player) => (
                          <li key={`${row.squad.id}:${player.name}`}>
                            <span className="squad-bank-player-name">{player.name}</span>
                            <span>{posList(player.pos)}</span>
                            <strong>{player.overall}</strong>
                          </li>
                        ))}
                      </ol>
                    </div>
                  )}
                </article>
              )
            })}
          </div>
        )}
      </section>

      <section className="squad-bank-suggestions">
        <div className="squad-bank-section-head">
          <h2>{L('Sugerir ajuste', 'Suggest a rating change', 'Sugerir ajuste')}</h2>
          <span>{selectedOption.label}</span>
        </div>
        <form className="squad-bank-form" onSubmit={handleSubmit}>
          <label>
            <span>{L('Time', 'Team', 'Equipo')}</span>
            <select value={selectedTeamId} onChange={(event) => setSelectedTeamId(event.target.value)}>
              {teams.map((row) => <option key={row.squad.id} value={row.squad.id}>{row.name}</option>)}
            </select>
          </label>

          <label>
            <span>{L('Jogador', 'Player', 'Jugador')}</span>
            <select
              value={selectedPlayerName}
              disabled={playerMode === 'free' || !teamPlayers.length}
              onChange={(event) => setSelectedPlayerName(event.target.value)}
            >
              {teamPlayers.map((player) => (
                <option key={player.name} value={player.name}>{player.name} · {posList(player.pos)} · {player.overall}</option>
              ))}
            </select>
          </label>

          <label className="squad-bank-checkbox">
            <input
              type="checkbox"
              checked={playerMode === 'free'}
              onChange={(event) => setPlayerMode(event.target.checked ? 'free' : 'listed')}
            />
            <span>{L('usar texto livre', 'use free text', 'usar texto libre')}</span>
          </label>

          {playerMode === 'free' && (
            <label>
              <span>{L('Texto livre', 'Free text', 'Texto libre')}</span>
              <input
                value={manualPlayer}
                maxLength={80}
                onChange={(event) => setManualPlayer(event.target.value)}
                placeholder={L('Ex.: lateral reserva', 'E.g. backup full-back', 'Ej.: lateral suplente')}
              />
            </label>
          )}

          <label>
            <span>{L('Nota sugerida', 'Suggested overall', 'Nota sugerida')}</span>
            <input
              type="number"
              min={1}
              max={99}
              value={suggestedOverall}
              onChange={(event) => setSuggestedOverall(event.target.value)}
            />
          </label>

          <label className="squad-bank-reason">
            <span>{L('Justificativa curta', 'Short reason', 'Justificación corta')}</span>
            <textarea
              value={reason}
              maxLength={320}
              onChange={(event) => setReason(event.target.value)}
              placeholder={L('O que mudou ou o que parece fora da curva?', 'What changed, or what feels off?', '¿Qué cambió o qué parece fuera de curva?')}
            />
          </label>

          <button type="submit" className="btn green" disabled={!canSubmit}>
            {submitting ? L('Enviando...', 'Sending...', 'Enviando...') : L('Enviar sugestão', 'Send suggestion', 'Enviar sugerencia')}
          </button>
          {submitFeedback === 'sent' && <p className="squad-bank-feedback">{L('enviada ✓', 'sent ✓', 'enviada ✓')}</p>}
          {submitError && <p className="squad-bank-error">{L('Não foi possível enviar agora.', 'Could not send it right now.', 'No fue posible enviar ahora.')}</p>}
        </form>
      </section>

      <section className="squad-bank-own">
        <h2>{L('Suas sugestões', 'Your suggestions', 'Tus sugerencias')}</h2>
        {suggestions.status === 'loading' ? (
          <p className="daily-ranking-note">{L('Carregando sugestões...', 'Loading suggestions...', 'Cargando sugerencias...')}</p>
        ) : suggestions.status === 'error' ? (
          <p className="daily-ranking-note">{L('Sugestões indisponíveis agora.', 'Suggestions are unavailable right now.', 'Sugerencias no disponibles ahora.')}</p>
        ) : suggestions.rows.length ? (
          <ul className="squad-bank-submissions">
            {suggestions.rows.map((item) => (
              <li key={item.id}>
                <strong>{item.team}</strong>
                <span>{item.player} · OVR {item.suggested_overall} · {statusLabel(item.status)} · {dateLabel(item.created_at)}</span>
                <small>{item.reason}</small>
              </li>
            ))}
          </ul>
        ) : (
          <p className="daily-ranking-note">{L('Nenhuma sugestão enviada ainda.', 'No suggestions sent yet.', 'Todavía no enviaste sugerencias.')}</p>
        )}
      </section>
    </main>
  )
}

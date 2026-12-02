import { LeagueInvitePicker } from '../components/LeagueInvitePicker'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useAuth } from '../authContext'
import { BackButton } from '../components/BackButton'
import { LeaguePatronCall } from '../components/LeaguePatronCall'
import { RankingTable, type RankingTableColumn } from '../components/RankingTable'
import { fmtNum, L } from '../i18n'
import { passportSeasonCompetitionCount } from '../multiplayerPassport'
import { multiplayerPlayerFrameKey } from '../multiplayerMedals'
import {
  closeMultiplayerLeague,
  fetchMultiplayerLeaguePublic,
  fetchMultiplayerLeagueStandings,
  joinMultiplayerLeague,
  kickMultiplayerLeagueMember,
  leagueErrorMessage,
  leaguePatronRuleActive,
  leaguePatronRuleFirstDay,
  leaguePatronRuleLastOpenDay,
  leagueShareUrl,
  leaveMultiplayerLeague,
  MULTIPLAYER_LEAGUE_NAME_MAX,
  renameMultiplayerLeague,
  reopenMultiplayerLeague,
  type MultiplayerLeagueChampion,
  type MultiplayerLeaguePublic,
  type MultiplayerLeagueSeason,
  type MultiplayerLeagueStandingRow,
} from '../multiplayerLeagues'
import { displayNameSnapshot } from '../profileName'
import { AppLoadingNote } from '../components/appShell/AppKit'

interface Props {
  leagueKey: string
  onBack: () => void
  onSignIn?: () => void
  onOpenProfile?: (userKey: string) => void
  onLeagues?: () => void
  onUpsell?: (surface: string) => void
}

function memberName(row: MultiplayerLeagueStandingRow): string {
  return displayNameSnapshot(row.displayName, null, row.userKey?.slice(0, 8) ?? '38-0')
}

function championName(champion: MultiplayerLeagueChampion): string {
  return displayNameSnapshot(champion.displayName, null, champion.userKey?.slice(0, 8) ?? '38-0')
}

/**
 * The columns of the league board. A frozen league has no points this season (the server sends
 * every number as zero), so its current list has no number column: only the members.
 */
function standingColumns(
  canManage: boolean,
  onKick: (row: MultiplayerLeagueStandingRow) => void,
  busy: boolean,
  membersOnly: boolean,
): RankingTableColumn<MultiplayerLeagueStandingRow>[] {
  const columns: RankingTableColumn<MultiplayerLeagueStandingRow>[] = membersOnly ? [] : [
    {
      key: 'score',
      header: L('pontos da temporada', 'season points', 'puntos de temporada'),
      cell: (row) => <strong>{fmtNum(row.totalPoints)}</strong>,
    },
    {
      key: 'competitions',
      header: L('competições', 'competitions', 'competiciones'),
      cell: (row) => `${fmtNum(row.familiesPlayed)}/${passportSeasonCompetitionCount()}`,
    },
    {
      key: 'rooms',
      header: L('salas jogadas', 'rooms played', 'salas jugadas'),
      cell: (row) => fmtNum(row.roomsPlayed),
    },
    {
      key: 'titles',
      header: `🏆 ${L('títulos', 'titles', 'títulos')}`,
      cell: (row) => fmtNum(row.titles),
    },
    {
      key: 'goals',
      header: L('gols', 'goals', 'goles'),
      cell: (row) => fmtNum(row.goals),
    },
    {
      key: 'duels',
      header: L('vitórias na liga', 'wins in the league', 'victorias en la liga'),
      cell: (row) => fmtNum(row.winsInLeague),
    },
  ]
  if (!canManage) return columns
  return [...columns, {
    key: 'manage',
    header: L('dono', 'owner', 'dueño'),
    cell: (row) => row.isOwner ? null : (
      <button type="button" className="btn mini ghost" disabled={busy} onClick={() => onKick(row)}>
        {L('REMOVER', 'REMOVE', 'QUITAR')}
      </button>
    ),
  }]
}

/** The public league page: standings, the join button, the invite link and the owner tools. */
export function League({ leagueKey, onBack, onSignIn, onOpenProfile, onLeagues, onUpsell }: Props) {
  const auth = useAuth()
  // The clock of the Patrono rule, read once: the page does not change its gate while it is open.
  const [now] = useState(Date.now)
  const [league, setLeague] = useState<MultiplayerLeaguePublic | null>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'missing' | 'error'>('loading')
  const [season, setSeason] = useState<MultiplayerLeagueSeason>('current')
  const [standings, setStandings] = useState<{
    status: 'idle' | 'loading' | 'ready' | 'error'
    rows: MultiplayerLeagueStandingRow[]
  }>({ status: 'idle', rows: [] })
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [renameOpen, setRenameOpen] = useState(false)
  const [nameInput, setNameInput] = useState('')
  const [copied, setCopied] = useState(false)

  const loadLeague = useCallback(async () => {
    const result = await fetchMultiplayerLeaguePublic(leagueKey)
    if (!result.ok) {
      setStatus(result.error === 'multiplayer-league-invalid-key' ? 'missing' : 'error')
      return
    }
    if (!result.league) {
      setStatus('missing')
      return
    }
    setLeague(result.league)
    setNameInput(result.league.name)
    setStatus('ready')
  }, [leagueKey])

  const loadStandings = useCallback(async () => {
    if (!auth.isRegistered) {
      setStandings({ status: 'idle', rows: [] })
      return
    }
    setStandings({ status: 'loading', rows: [] })
    const result = await fetchMultiplayerLeagueStandings(leagueKey, season)
    if (!result.ok) {
      setStandings({ status: result.error === 'cloud-disabled' ? 'ready' : 'error', rows: [] })
      return
    }
    setStandings({ status: 'ready', rows: result.rows })
  }, [auth.isRegistered, leagueKey, season])

  useEffect(() => { void loadLeague() }, [loadLeague, auth.userId])
  useEffect(() => { void loadStandings() }, [loadStandings, auth.userId])

  const runAction = async (action: () => Promise<{ ok: boolean; error?: string }>) => {
    setBusy(true)
    setMessage(null)
    const result = await action()
    setBusy(false)
    if (!result.ok) {
      setMessage(leagueErrorMessage(result.error ?? 'multiplayer-league-error'))
      return false
    }
    await loadLeague()
    await loadStandings()
    return true
  }

  const submitRename = async (event: FormEvent) => {
    event.preventDefault()
    const done = await runAction(() => renameMultiplayerLeague(leagueKey, nameInput))
    if (done) setRenameOpen(false)
  }

  const copyInvite = async () => {
    await navigator.clipboard?.writeText(leagueShareUrl(leagueKey)).catch(() => {})
    setCopied(true)
  }

  const isOwner = league?.viewerRole === 'owner'
  const isMemberOfLeague = league?.viewerRole !== null && league?.viewerRole !== undefined
  // Rename and reopen follow the gate of creation: an active member until the Patrono rule starts,
  // an active Patrono from then on. An owner without it keeps the league, close and remove.
  const patronRule = leaguePatronRuleActive(now)
  const ownerToolsOpen = patronRule ? auth.patron : auth.paid
  const isFrozen = league?.isFrozen === true
  // The current list of a frozen league: the members, with no place and no number.
  const membersOnly = isFrozen && season === 'current'
  const gamesBetween = standings.rows[0]?.gamesBetween ?? 0
  const columns = standingColumns(isOwner === true, (row) => {
    if (row.userKey) void runAction(() => kickMultiplayerLeagueMember(leagueKey, row.userKey as string))
  }, busy, membersOnly)
  // The wide floor of the standings table is for its number columns; the member list has none.
  const tableClass = membersOnly ? 'league-members' : isOwner ? 'league-table has-manage' : 'league-table'
  const ownerName = league?.ownerDisplayName ?? L('o dono', 'the owner', 'el dueño')

  return (
    <main className="league-screen">
      <BackButton className="league-back" onClick={onBack} />

      {status === 'loading' ? (
        <AppLoadingNote rows={4} className="daily-ranking-note">{L('Carregando liga...', 'Loading league...', 'Cargando liga...')}</AppLoadingNote>
      ) : status !== 'ready' || !league ? (
        <section className="paper-panel league-missing">
          <h1 className="display">{L('Liga não encontrada', 'League not found', 'Liga no encontrada')}</h1>
          <p>{L('Confira o link do convite com quem te chamou.', 'Check the invite link with the player who called you.', 'Revisa el enlace de invitación con quien te invitó.')}</p>
          {onLeagues && (
            <button type="button" className="btn green" onClick={onLeagues}>
              {L('VER MINHAS LIGAS →', 'SEE MY LEAGUES →', 'VER MIS LIGAS →')}
            </button>
          )}
        </section>
      ) : (
        <>
          <header className="league-head">
            <div>
              <p className="leagues-kicker">🏆 {L('LIGA', 'LEAGUE', 'LIGA')}</p>
              <h1 className="display league-title">{league.name}</h1>
            </div>
            <p>
              {L(
                `Dono: ${league.ownerDisplayName ?? '—'} · ${fmtNum(league.memberCount)}/${fmtNum(league.memberLimit)} membros`,
                `Owner: ${league.ownerDisplayName ?? '—'} · ${fmtNum(league.memberCount)}/${fmtNum(league.memberLimit)} members`,
                `Dueño: ${league.ownerDisplayName ?? '—'} · ${fmtNum(league.memberCount)}/${fmtNum(league.memberLimit)} miembros`,
              )}
            </p>
          </header>

          {message && <p className="leagues-message" role="alert">{message}</p>}

          {isFrozen ? (
            <section className="paper-panel league-state is-frozen" aria-labelledby="league-state-title">
              <h2 id="league-state-title">{L('Liga congelada', 'Frozen league', 'Liga congelada')}</h2>
              <p>
                {isOwner
                  ? L(
                    'Sua liga não pontua nesta temporada. Ela volta, com a tabela completa, quando você virar Patrono.',
                    'Your league does not score this season. It comes back, with the full table, when you become a Patron.',
                    'Tu liga no puntúa esta temporada. Vuelve, con la tabla completa, cuando seas Patrono.',
                  )
                  : L(
                    `Ela não pontua nesta temporada porque o dono não é Patrono. A liga volta, com a tabela completa, quando ${ownerName} virar Patrono.`,
                    `It does not score this season because the owner is not a Patron. The league comes back, with the full table, when ${ownerName} becomes a Patron.`,
                    `No puntúa esta temporada porque el dueño no es Patrono. La liga vuelve, con la tabla completa, cuando ${ownerName} sea Patrono.`,
                  )}
              </p>
              {isOwner && <LeaguePatronCall className="btn mini green" onUpsell={onUpsell} />}
            </section>
          ) : !patronRule && league.ownerIsPatron === false ? (
            // Before the rule starts, a league whose owner is not a Patrono still scores: say when it stops.
            <p className="paper-panel league-state is-notice" role="note">
              {L(
                `Esta liga encerra a temporada em ${leaguePatronRuleLastOpenDay()}. Na próxima, ela só pontua se o dono for Patrono.`,
                `This league closes the season on ${leaguePatronRuleLastOpenDay()}. In the next one, it only scores if the owner is a Patron.`,
                `Esta liga cierra la temporada el ${leaguePatronRuleLastOpenDay()}. En la próxima, solo puntúa si el dueño es Patrono.`,
              )}
            </p>
          ) : null}

          <section className="paper-panel league-hero" aria-label={L('Convite da liga', 'League invite', 'Invitación de la liga')}>
            <div className="league-hero-main">
              <p className="kicker">{L('código do convite', 'invite code', 'código de invitación')}</p>
              <h2 className="leagues-key-chip">{league.key}</h2>
              {!league.isOpen && (
                <p className="daily-ranking-note">{L('Liga fechada pelo dono.', 'League closed by the owner.', 'Liga cerrada por el dueño.')}</p>
              )}
            </div>
            <div className="league-hero-actions">
              <button type="button" className="btn mini ghost" onClick={() => void copyInvite()}>
                {copied
                  ? L('LINK COPIADO ✓', 'LINK COPIED ✓', 'ENLACE COPIADO ✓')
                  : L('COPIAR LINK', 'COPY LINK', 'COPIAR ENLACE')}
              </button>
              {auth.isRegistered && !isMemberOfLeague && league.isOpen && (
                <button
                  type="button"
                  className="btn green"
                  disabled={busy}
                  onClick={() => { void runAction(() => joinMultiplayerLeague(leagueKey, 'invite_link')) }}
                >
                  {L('ENTRAR NA LIGA →', 'JOIN THE LEAGUE →', 'ENTRAR EN LA LIGA →')}
                </button>
              )}
              {auth.isRegistered && isMemberOfLeague && !isOwner && (
                <button
                  type="button"
                  className="btn mini ghost"
                  disabled={busy}
                  onClick={() => { void runAction(() => leaveMultiplayerLeague(leagueKey)) }}
                >
                  {L('SAIR DA LIGA', 'LEAVE THE LEAGUE', 'SALIR DE LA LIGA')}
                </button>
              )}
              {onLeagues && (
                <button type="button" className="btn mini ghost" onClick={onLeagues}>
                  {L('Minhas ligas', 'My leagues', 'Mis ligas')}
                </button>
              )}
            </div>
          </section>

          {isOwner && (
            <section className="paper-panel league-owner-tools" aria-label={L('Ferramentas do dono', 'Owner tools', 'Herramientas del dueño')}>
              <div className="leagues-section-head">
                <h2>{L('Ferramentas do dono', 'Owner tools', 'Herramientas del dueño')}</h2>
              </div>
              {league.isOpen && <LeagueInvitePicker key={leagueKey} leagueKey={leagueKey} />}
              {renameOpen ? (
                <form onSubmit={submitRename}>
                  <input
                    value={nameInput}
                    onChange={(event) => setNameInput(event.target.value)}
                    aria-label={L('Nome da liga', 'League name', 'Nombre de la liga')}
                    maxLength={MULTIPLAYER_LEAGUE_NAME_MAX}
                  />
                  <button type="submit" className="btn mini green" disabled={busy}>
                    {L('SALVAR', 'SAVE', 'GUARDAR')}
                  </button>
                  <button type="button" className="btn mini ghost" onClick={() => setRenameOpen(false)}>
                    {L('CANCELAR', 'CANCEL', 'CANCELAR')}
                  </button>
                </form>
              ) : (
                <div className="league-owner-actions">
                  {ownerToolsOpen && (
                    <button type="button" className="btn mini ghost" onClick={() => setRenameOpen(true)}>
                      {L('RENOMEAR', 'RENAME', 'RENOMBRAR')}
                    </button>
                  )}
                  {league.isOpen ? (
                    <button
                      type="button"
                      className="btn mini ghost"
                      disabled={busy}
                      onClick={() => { void runAction(() => closeMultiplayerLeague(leagueKey)) }}
                    >
                      {L('FECHAR LIGA', 'CLOSE LEAGUE', 'CERRAR LIGA')}
                    </button>
                  ) : ownerToolsOpen ? (
                    <button
                      type="button"
                      className="btn mini green"
                      disabled={busy}
                      onClick={() => { void runAction(() => reopenMultiplayerLeague(leagueKey)) }}
                    >
                      {L('REABRIR LIGA', 'REOPEN LEAGUE', 'REABRIR LIGA')}
                    </button>
                  ) : null}
                  {/* A frozen league already carries the call in its banner above. */}
                  {!isFrozen && <LeaguePatronCall className="btn mini green" onUpsell={onUpsell} />}
                </div>
              )}
              <p className="daily-ranking-note">
                {patronRule
                  ? L(
                    'Renomear e reabrir pedem Patrono ativo. A liga continua sua, e volta a pontuar quando você for Patrono.',
                    'Rename and reopen need an active Patron tier. The league stays yours, and it scores again when you are a Patron.',
                    'Renombrar y reabrir piden Patrono activo. La liga sigue siendo tuya, y vuelve a puntuar cuando seas Patrono.',
                  )
                  : [
                    L(
                      'Renomear e reabrir pedem membro ativo. A liga continua sua mesmo se você deixar de ser membro.',
                      'Rename and reopen need an active membership. The league stays yours even if your membership ends.',
                      'Renombrar y reabrir piden membresía activa. La liga sigue siendo tuya aunque dejes de ser miembro.',
                    ),
                    // The date is news for the owner it will lock out. A Patrono keeps both tools,
                    // as the create card of the league list says nothing of the date to a Patrono.
                    !auth.patron && L(
                      `A partir de ${leaguePatronRuleFirstDay()}, renomear e reabrir passam a ser do Patrono.`,
                      `From ${leaguePatronRuleFirstDay()}, rename and reopen become a Patron benefit.`,
                      `A partir del ${leaguePatronRuleFirstDay()}, renombrar y reabrir pasan a ser del Patrono.`,
                    ),
                  ].filter(Boolean).join(' ')}
              </p>
            </section>
          )}

          <section className="paper-panel league-board" aria-live="polite">
            <div className="daily-leaderboard-head ranking-board-head">
              <strong>
                {membersOnly
                  ? L('Participantes', 'Members', 'Participantes')
                  : L('Classificação', 'Standings', 'Clasificación')}
              </strong>
              {!membersOnly && (
                <span>
                  {L(
                    `${fmtNum(gamesBetween)} confrontos entre membros`,
                    `${fmtNum(gamesBetween)} matchups between members`,
                    `${fmtNum(gamesBetween)} enfrentamientos entre miembros`,
                  )}
                </span>
              )}
            </div>

            <div className="ranking-period-tabs" role="tablist" aria-label={L('Temporada atual ou encerrada', 'Current or closed season', 'Temporada actual o cerrada')}>
              <button
                type="button"
                role="tab"
                aria-selected={season === 'current'}
                className={`ranking-period-pill ${season === 'current' ? 'active' : ''}`}
                onClick={() => setSeason('current')}
              >
                {L('Atual', 'Current', 'Actual')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={season === 'previous'}
                className={`ranking-period-pill ${season === 'previous' ? 'active' : ''}`}
                onClick={() => setSeason('previous')}
              >
                {L('Encerrada', 'Closed', 'Cerrada')}
              </button>
            </div>

            {!auth.isRegistered ? (
              <button
                type="button"
                className="link-btn ranking-signin"
                onClick={() => { auth.wakeAuth(); onSignIn?.() }}
              >
                {L('Entre para ver a classificação e entrar na liga.', 'Sign in to see the standings and join the league.', 'Entra para ver la clasificación y unirte a la liga.')}
              </button>
            ) : standings.status === 'loading' ? (
              <AppLoadingNote rows={8} className="daily-ranking-note">{L('Carregando classificação...', 'Loading standings...', 'Cargando clasificación...')}</AppLoadingNote>
            ) : standings.status === 'error' ? (
              <p className="daily-ranking-note">{L('Classificação indisponível agora.', 'Standings unavailable right now.', 'Clasificación no disponible ahora.')}</p>
            ) : standings.rows.length > 0 ? (
              <RankingTable
                columns={columns}
                rows={standings.rows}
                rowKey={(row) => row.userKey ?? String(row.rank)}
                identity={(row) => ({
                  rank: row.rank,
                  displayName: memberName(row),
                  userKey: row.userKey,
                  isMember: row.isMember,
                  isPatron: row.isPatron,
                  isCurrentUser: row.isMe,
                  frameKey: multiplayerPlayerFrameKey({
                    is_member: row.isMember,
                    is_patron: row.isPatron,
                    equipped_frame_key: row.equippedFrameKey,
                  }),
                  extra: row.isOwner
                    ? <span className="leagues-owner-chip">{L('dono', 'owner', 'dueño')}</span>
                    : null,
                })}
                onOpenProfile={onOpenProfile}
                className={tableClass}
                unranked={membersOnly}
              />
            ) : (
              <p className="daily-ranking-note">
                {L('A liga espera a primeira campanha da temporada.', 'The league is waiting for the first campaign of the season.', 'La liga espera la primera campaña de la temporada.')}
              </p>
            )}
          </section>

          {league.champions.length > 0 && (
            <section className="paper-panel league-champions" aria-labelledby="league-champions-title">
              <div className="leagues-section-head">
                <h2 id="league-champions-title">{L('Campeões', 'Champions', 'Campeones')}</h2>
              </div>
              <ol className="league-champions-list">
                {league.champions.map((champion) => {
                  const name = championName(champion)
                  const championKey = champion.userKey
                  return (
                    <li key={champion.seasonNumber}>
                      <b>{L(`T${champion.seasonNumber}`, `S${champion.seasonNumber}`, `T${champion.seasonNumber}`)}</b>
                      {' · '}
                      {champion.trophy && <span aria-hidden="true">🏆 </span>}
                      {championKey && onOpenProfile ? (
                        <button
                          type="button"
                          className="link-btn"
                          aria-label={L(`abrir perfil de ${name}`, `open ${name}'s profile`, `abrir perfil de ${name}`)}
                          onClick={() => onOpenProfile(championKey)}
                        >
                          {name}
                        </button>
                      ) : name}
                      {' · '}
                      {fmtNum(champion.totalPoints)} {L('pts', 'pts', 'pts')}
                    </li>
                  )
                })}
              </ol>
            </section>
          )}
        </>
      )}
    </main>
  )
}

import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useAuth } from '../authContext'
import { LeaguePatronCall } from '../components/LeaguePatronCall'
import {
  MultiplayerLobbyFrame,
  type MultiplayerLobbyTab,
} from '../components/MultiplayerLobbyFrame'
import { fmtNum, L } from '../i18n'
import {
  createMultiplayerLeague,
  fetchMyMultiplayerLeagues,
  joinMultiplayerLeague,
  leagueErrorMessage,
  leagueKeyFromInput,
  leaguePatronRuleActive,
  leaguePatronRuleFirstDay,
  leagueShareUrl,
  MULTIPLAYER_LEAGUE_MEMBERS_PER_LEAGUE,
  MULTIPLAYER_LEAGUE_NAME_MAX,
  MULTIPLAYER_LEAGUE_NAME_MIN,
  MULTIPLAYER_LEAGUE_OPEN_PER_OWNER,
  MULTIPLAYER_LEAGUE_PER_MEMBER,
  type MultiplayerLeagueSummary,
} from '../multiplayerLeagues'
import './Leagues.css'
import { AppLoadingNote } from '../components/appShell/AppKit'

interface Props {
  onBack: () => void
  onOpenLeague: (key: string) => void
  onSignIn?: () => void
  // Opens the plans page for a CTA surface: here, the Patrono call of the locked create card.
  onUpsell?: (surface: string) => void
  // Opens another lobby tab: Salas, Arena or Meu perfil.
  onLobbyTab?: (tab: Exclude<MultiplayerLobbyTab, 'leagues'>) => void
}

// A podium place shows in green, like the design.
const PODIUM_RANK = 3

/**
 * The "Minhas ligas" tab of the Multiplayer lobby (Direção 1A, 3A): my leagues, the create card and
 * the join box. The league page itself lives in League.tsx.
 */
export function Leagues({ onBack, onOpenLeague, onSignIn, onUpsell, onLobbyTab }: Props) {
  const auth = useAuth()
  // The clock of the Patrono rule, read once: the screen does not change its gate while it is open.
  const [now] = useState(Date.now)
  const [leagues, setLeagues] = useState<MultiplayerLeagueSummary[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [nameInput, setNameInput] = useState('')
  const [keyInput, setKeyInput] = useState('')
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    const result = await fetchMyMultiplayerLeagues()
    setLoading(false)
    if (!result.ok) {
      if (result.error !== 'cloud-disabled') setMessage(leagueErrorMessage(result.error))
      setLeagues([])
      return
    }
    setLeagues(result.leagues)
  }, [])

  useEffect(() => {
    if (!auth.isRegistered) {
      setLeagues(null)
      return
    }
    void refresh()
  }, [auth.isRegistered, auth.userId, refresh])

  const submitCreate = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setMessage(null)
    const result = await createMultiplayerLeague(nameInput)
    setBusy(false)
    if (!result.ok) {
      setMessage(leagueErrorMessage(result.error))
      return
    }
    setNameInput('')
    await refresh()
    onOpenLeague(result.league.key)
  }

  const submitJoin = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    const key = leagueKeyFromInput(keyInput)
    if (!key) {
      setMessage(L('Cole um código ou um link de liga.', 'Paste a league code or link.', 'Pega un código o un enlace de liga.'))
      return
    }
    setBusy(true)
    setMessage(null)
    const result = await joinMultiplayerLeague(key, 'code')
    setBusy(false)
    if (!result.ok) {
      setMessage(leagueErrorMessage(result.error))
      return
    }
    setKeyInput('')
    await refresh()
    onOpenLeague(key)
  }

  const copyInvite = async (key: string) => {
    await navigator.clipboard?.writeText(leagueShareUrl(key)).catch(() => {})
    setCopiedKey(key)
  }

  // League creation is a Patrono benefit. Until the rule starts the server still takes a league
  // from an active member, so a member keeps the form, with a note that says when it ends.
  const patronRule = leaguePatronRuleActive(now)
  const canCreate = patronRule ? auth.patron : auth.paid
  const createEndsSoon = canCreate && !auth.patron

  const ownedOpenLeagues = (leagues ?? []).filter((league) => league.role === 'owner' && league.isOpen).length
  const firstLeague = leagues?.[0] ?? null

  return (
    <main className="mpl-leagues">
      <MultiplayerLobbyFrame
        tab="leagues"
        onBack={onBack}
        onTab={(tab) => { if (tab !== 'leagues') onLobbyTab?.(tab) }}
      >
        <header className="mpl-head mpl-leagues-head">
          <div className="mpl-head-copy">
            <p className="mpl-kicker">{L('Ligas privadas', 'Private leagues', 'Ligas privadas')}</p>
            <h1 className="mpl-title">{L('Suas ligas', 'Your leagues', 'Tus ligas')}</h1>
          </div>
          <p className="mpl-lede">
            {L(
              'Os pontos da temporada de cada um contam na liga, e a classificação vale a temporada inteira. O Patrono cria, qualquer pessoa entra pelo link.',
              'Everyone’s season points count in the league, and the standings run the whole season. A Patron creates it, anyone joins by link.',
              'Los puntos de temporada de cada uno cuentan en la liga, y la clasificación vale toda la temporada. El Patrono la crea, cualquiera entra por el enlace.',
            )}
          </p>
        </header>

        {message && <p className="mpl-alert" role="alert">{message}</p>}

        {!auth.isRegistered ? (
          <section className="mpl-card mpl-leagues-gate" aria-labelledby="mpl-leagues-gate-title">
            <h2 id="mpl-leagues-gate-title">{L('Entre para jogar uma liga', 'Sign in to play a league', 'Entra para jugar una liga')}</h2>
            <p>{L('Sua conta guarda a liga em todos os aparelhos.', 'Your account keeps the league on every device.', 'Tu cuenta guarda la liga en todos los dispositivos.')}</p>
            <button type="button" className="mpl-btn is-green" onClick={() => { auth.wakeAuth(); onSignIn?.() }}>
              {L('Entrar ou criar conta →', 'Sign in or create account →', 'Entrar o crear cuenta →')}
            </button>
          </section>
        ) : (
          <div className="mpl-leagues-grid">
            <section className="mpl-card mpl-leagues-board" aria-labelledby="mpl-leagues-mine-title">
              <h2 id="mpl-leagues-mine-title" className="mpl-sr">{L('Minhas ligas', 'My leagues', 'Mis ligas')}</h2>
              <div className="mpl-leagues-cols" aria-hidden="true">
                <span>{L('Liga', 'League', 'Liga')}</span>
                <span>{L('Membros', 'Members', 'Miembros')}</span>
                <span>{L('Sua posição', 'Your place', 'Tu posición')}</span>
                <span />
              </div>
              {loading && !leagues ? (
                <AppLoadingNote rows={4} className="mpl-leagues-empty">{L('Carregando ligas...', 'Loading leagues...', 'Cargando ligas...')}</AppLoadingNote>
              ) : leagues && leagues.length > 0 ? (
                <ul className="mpl-leagues-list">
                  {leagues.map((league) => {
                    const members = `${fmtNum(league.memberCount)}/${fmtNum(league.memberLimit)}`
                    // A frozen league has no table this season, so it has no place to show.
                    const myRank = league.isFrozen ? null : league.myRank
                    const rankClass = myRank == null
                      ? ' is-none'
                      : myRank <= PODIUM_RANK ? ' is-podium' : ''
                    return (
                      <li key={league.key} className={`mpl-league${league.isOpen ? '' : ' is-closed'}${league.isFrozen ? ' is-frozen' : ''}`}>
                        <button
                          type="button"
                          className="mpl-league-open"
                          onClick={() => onOpenLeague(league.key)}
                          aria-label={L(`Abrir a liga ${league.name}`, `Open the ${league.name} league`, `Abrir la liga ${league.name}`)}
                        >
                          <span className="mpl-league-name">{league.name}</span>
                          <span className="mpl-league-meta">
                            <b className="mpl-league-key">{league.key}</b>
                            <span className="mpl-league-meta-members">· {members}</span>
                            {league.role === 'owner' && <span>· {L('dono', 'owner', 'dueño')}</span>}
                            {!league.isOpen && <span>· {L('fechada', 'closed', 'cerrada')}</span>}
                            {league.isFrozen && <span>· {L('congelada', 'frozen', 'congelada')}</span>}
                          </span>
                        </button>
                        <span className="mpl-league-members">
                          {members}
                          <span className="mpl-sr"> {L('membros', 'members', 'miembros')}</span>
                        </span>
                        <span className={`mpl-league-rank${rankClass}`}>
                          {myRank == null ? (
                            <>
                              <span className="mpl-sr">
                                {league.isFrozen
                                  ? L('sem posição: liga congelada', 'no place: frozen league', 'sin posición: liga congelada')
                                  : L('sem posição ainda', 'no place yet', 'sin posición aún')}
                              </span>
                              <span aria-hidden="true">—</span>
                            </>
                          ) : (
                            <>
                              <span className="mpl-sr">{L('sua posição', 'your place', 'tu posición')} </span>
                              #{fmtNum(myRank)}
                            </>
                          )}
                        </span>
                        <div className="mpl-league-actions">
                          <button type="button" className="mpl-btn is-flat" onClick={() => void copyInvite(league.key)}>
                            {copiedKey === league.key
                              ? L('Link copiado ✓', 'Link copied ✓', 'Enlace copiado ✓')
                              : L('Copiar link', 'Copy link', 'Copiar enlace')}
                          </button>
                          <button
                            type="button"
                            className="mpl-btn is-green mpl-league-go"
                            onClick={() => onOpenLeague(league.key)}
                            aria-label={L(`Ver a classificação de ${league.name}`, `See the ${league.name} standings`, `Ver la clasificación de ${league.name}`)}
                          >
                            →
                          </button>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              ) : (
                <div className="mpl-leagues-empty">
                  <strong>{L('Você ainda não tem liga.', 'You have no league yet.', 'Todavía no tienes liga.')}</strong>
                  <p>{L('Crie uma liga ou entre com o código de um amigo.', 'Create a league or join with a friend’s code.', 'Crea una liga o entra con el código de un amigo.')}</p>
                </div>
              )}
              <div className="mpl-leagues-foot">
                <span>
                  {L(
                    `Você está em ${fmtNum(leagues?.length ?? 0)} das ${MULTIPLAYER_LEAGUE_PER_MEMBER} ligas possíveis.`,
                    `You are in ${fmtNum(leagues?.length ?? 0)} of ${MULTIPLAYER_LEAGUE_PER_MEMBER} possible leagues.`,
                    `Estás en ${fmtNum(leagues?.length ?? 0)} de las ${MULTIPLAYER_LEAGUE_PER_MEMBER} ligas posibles.`,
                  )}
                </span>
                {firstLeague && (
                  <button type="button" className="mpl-inline-link" onClick={() => onOpenLeague(firstLeague.key)}>
                    {L(`Abrir ${firstLeague.name} →`, `Open ${firstLeague.name} →`, `Abrir ${firstLeague.name} →`)}
                  </button>
                )}
              </div>
            </section>

            <div className="mpl-leagues-side">
              {canCreate ? (
                <section className="mpl-card mpl-league-create" aria-labelledby="mpl-league-create-title">
                  <div className="mpl-league-create-head">
                    <h2 id="mpl-league-create-title">{L('Criar liga', 'Create league', 'Crear liga')}</h2>
                    <span className="mpl-league-create-count">
                      {L(
                        `${fmtNum(ownedOpenLeagues)} de ${MULTIPLAYER_LEAGUE_OPEN_PER_OWNER} abertas`,
                        `${fmtNum(ownedOpenLeagues)} of ${MULTIPLAYER_LEAGUE_OPEN_PER_OWNER} open`,
                        `${fmtNum(ownedOpenLeagues)} de ${MULTIPLAYER_LEAGUE_OPEN_PER_OWNER} abiertas`,
                      )}
                    </span>
                  </div>
                  <form className="mpl-league-create-form" onSubmit={submitCreate}>
                    <input
                      value={nameInput}
                      onChange={(event) => setNameInput(event.target.value)}
                      aria-label={L('Nome da liga', 'League name', 'Nombre de la liga')}
                      placeholder={L(
                        `nome da liga (${MULTIPLAYER_LEAGUE_NAME_MIN} a ${MULTIPLAYER_LEAGUE_NAME_MAX} letras)`,
                        `league name (${MULTIPLAYER_LEAGUE_NAME_MIN} to ${MULTIPLAYER_LEAGUE_NAME_MAX} letters)`,
                        `nombre de la liga (${MULTIPLAYER_LEAGUE_NAME_MIN} a ${MULTIPLAYER_LEAGUE_NAME_MAX} letras)`,
                      )}
                      maxLength={MULTIPLAYER_LEAGUE_NAME_MAX}
                    />
                    <button type="submit" className="mpl-btn is-yellow" disabled={busy}>
                      {L('Criar liga →', 'Create league →', 'Crear liga →')}
                    </button>
                  </form>
                  <p className="mpl-league-create-note">
                    {L(
                      `Até ${fmtNum(MULTIPLAYER_LEAGUE_MEMBERS_PER_LEAGUE)} pessoas. Você recebe um link pra mandar no grupo.`,
                      `Up to ${fmtNum(MULTIPLAYER_LEAGUE_MEMBERS_PER_LEAGUE)} people. You get a link to send to the group.`,
                      `Hasta ${fmtNum(MULTIPLAYER_LEAGUE_MEMBERS_PER_LEAGUE)} personas. Recibes un enlace para mandar al grupo.`,
                    )}
                  </p>
                  {createEndsSoon && (
                    <p className="mpl-league-create-note">
                      {L(
                        `A partir de ${leaguePatronRuleFirstDay()}, criar liga passa a ser do Patrono.`,
                        `From ${leaguePatronRuleFirstDay()}, creating a league becomes a Patron benefit.`,
                        `A partir del ${leaguePatronRuleFirstDay()}, crear una liga pasa a ser del Patrono.`,
                      )}
                    </p>
                  )}
                </section>
              ) : (
                <section className="mpl-card mpl-league-create is-locked" aria-labelledby="mpl-league-create-title">
                  <p className="mpl-league-perk">★ {L('Vantagem do Patrono', 'Patron perk', 'Ventaja del Patrono')}</p>
                  <h2 id="mpl-league-create-title">{L('Crie a liga da sua turma.', 'Create your crew’s league.', 'Crea la liga de tu banda.')}</h2>
                  <p>
                    {L(
                      `Até ${fmtNum(MULTIPLAYER_LEAGUE_OPEN_PER_OWNER)} ligas abertas, com ${fmtNum(MULTIPLAYER_LEAGUE_MEMBERS_PER_LEAGUE)} vagas cada. Entrar numa liga continua grátis pra todo mundo.`,
                      `Up to ${fmtNum(MULTIPLAYER_LEAGUE_OPEN_PER_OWNER)} open leagues, with ${fmtNum(MULTIPLAYER_LEAGUE_MEMBERS_PER_LEAGUE)} places each. Joining a league stays free for everyone.`,
                      `Hasta ${fmtNum(MULTIPLAYER_LEAGUE_OPEN_PER_OWNER)} ligas abiertas, con ${fmtNum(MULTIPLAYER_LEAGUE_MEMBERS_PER_LEAGUE)} lugares cada una. Entrar a una liga sigue gratis para todos.`,
                    )}
                  </p>
                  <LeaguePatronCall className="mpl-btn is-ink" onUpsell={onUpsell} />
                </section>
              )}

              <section className="mpl-card mpl-league-join" aria-labelledby="mpl-league-join-title">
                <h2 id="mpl-league-join-title">{L('Entrar por código', 'Join by code', 'Entrar por código')}</h2>
                <p>{L('Cole o código de 8 letras ou o link do convite.', 'Paste the 8-letter code or the invite link.', 'Pega el código de 8 letras o el enlace de invitación.')}</p>
                <form className="mpl-code" onSubmit={submitJoin}>
                  <input
                    value={keyInput}
                    onChange={(event) => setKeyInput(event.target.value)}
                    aria-label={L('Código da liga', 'League code', 'Código de la liga')}
                    placeholder="CRAQUE38"
                    autoCapitalize="characters"
                    autoComplete="off"
                    autoCorrect="off"
                    spellCheck={false}
                  />
                  <button type="submit" disabled={busy}>
                    {L('Entrar', 'Join', 'Entrar')}
                  </button>
                </form>
              </section>
            </div>
          </div>
        )}
      </MultiplayerLobbyFrame>
    </main>
  )
}

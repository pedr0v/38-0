import { useEffect, useState } from 'react'
import { trackEvent } from '../analytics'
import { useAuth } from '../authContext'
import {
  BEST_DRAFTS_SHOWN,
  CAREER_OPPONENTS_SHOWN,
  bestDrafts,
  careerCompetitionName,
  careerDateLabel,
  careerStatsSections,
  careerStatsTitle,
  careerTitles,
  competitionPerformance,
  headToHeadPointsShare,
  outcomeStampClass,
  pointsShare,
  recordCompetitionLabel,
  topOpponents,
} from '../careerStats'
import { BackButton } from '../components/BackButton'
import { MembershipBadge } from '../components/MembershipBadge'
import { L, fmtNum, outcomeLabel } from '../i18n'
import { fetchMyMultiplayerMedals, multiplayerMedalLabel, type MultiplayerMedalAward } from '../multiplayerMedals'
import { fetchMultiplayerHeadToHead, type MultiplayerHeadToHeadRow } from '../overallRanking'
import { PATRON_CAREER_STATS_SURFACE, patronCallAvailable, patronCallLabel } from '../patronOffer'
import { RECORDS_CHANGED, effectiveCareer, loadCareer, loadRecords, recordKind, type RecordEntry } from '../records'
import './CareerStats.css'

interface Props {
  onBack: () => void
  onSignIn?: () => void
  /** Opens the plans page for a CTA surface (the Patrono section for a `patron_` surface). */
  onUpsell?: (surface: string) => void
}

type Remote<T> = { status: 'loading' } | { status: 'ready'; value: T } | { status: 'error' }

// The tables carry explicit roles: on a phone the stylesheet stacks their rows, and some browsers
// drop the table semantics of an element whose display changes.
const pct = (value: number | null): string => (value === null ? '—' : `${value}%`)
const kindLabel = (record: RecordEntry): string => recordKind(record) === 'multiplayer'
  ? L('Multiplayer', 'Multiplayer', 'Multijugador')
  : L('Solo', 'Singleplayer', 'Un jugador')
const wdl = (w: number, d: number, l: number): string =>
  `${fmtNum(w)}${L('V', 'W', 'V')} ${fmtNum(d)}${L('E', 'D', 'E')} ${fmtNum(l)}${L('D', 'L', 'D')}`

/** The trophy room of this account, read again whenever it changes (a campaign, a cloud merge). */
function useTrophyRoom() {
  const [room, setRoom] = useState(() => ({ records: loadRecords(), career: effectiveCareer(loadCareer()) }))
  useEffect(() => {
    const reread = () => setRoom({ records: loadRecords(), career: effectiveCareer(loadCareer()) })
    window.addEventListener(RECORDS_CHANGED, reread)
    return () => window.removeEventListener(RECORDS_CHANGED, reread)
  }, [])
  return room
}

/**
 * The career statistics of a Patrono: points won per competition, the best drafts, the titles and
 * the head-to-head against the players met most. Display only, from what the account already has:
 * the trophy room on this device (synced with the account), the medals and the head-to-head that
 * the ranking and the profile already read. Anyone else sees what the screen holds and, where the
 * tier sells, the call to the Patrono section of the plans page.
 */
export function CareerStats({ onBack, onSignIn, onUpsell }: Props) {
  const auth = useAuth()
  // Until the profile of a signed-in account is in, a Patrono reads as "not a Patrono".
  const resolving = !auth.ready || (auth.isRegistered && !auth.paidResolved)
  return (
    <div className="career-stats-page">
      <BackButton onClick={onBack} />
      <header className="career-stats-head">
        <MembershipBadge tier="patron" />
        <h1 className="career-stats-title">{careerStatsTitle()}</h1>
      </header>
      {resolving
        ? <p className="career-stats-lead" role="status">{L('Carregando…', 'Loading…', 'Cargando…')}</p>
        : auth.patron
          ? <CareerStatsBody userId={auth.userId} />
          : <CareerStatsLocked onSignIn={auth.isRegistered ? undefined : onSignIn} onUpsell={patronCallAvailable(auth) ? onUpsell : undefined} />}
    </div>
  )
}

function CareerStatsLocked({ onSignIn, onUpsell }: { onSignIn?: () => void; onUpsell?: (surface: string) => void }) {
  return (
    <section className="career-stats-locked" aria-labelledby="career-stats-locked-title">
      <h2 id="career-stats-locked-title" className="career-stats-locked-title">
        {L('Exclusivo do Patrono', 'Patron only', 'Exclusivo del Patrono')}
      </h2>
      <p className="career-stats-lead">
        {L(
          'Sua carreira inteira numa tela: só números que você já tem, sem vantagem nenhuma no jogo.',
          'Your whole career on one screen: only numbers you already have, with no advantage in the game.',
          'Toda tu carrera en una pantalla: solo números que ya tienes, sin ninguna ventaja en el juego.',
        )}
      </p>
      <ul className="career-stats-teaser">
        {careerStatsSections().map((section) => (
          <li key={section.id}>
            <strong>{section.title}</strong>
            <span>{section.detail}</span>
          </li>
        ))}
      </ul>
      {(onUpsell || onSignIn) && (
        <div className="career-stats-locked-actions">
          {onUpsell && (
            <button
              type="button"
              className="btn career-stats-call"
              onClick={() => {
                trackEvent('membership_cta_clicked', { surface: PATRON_CAREER_STATS_SURFACE, action: 'see_patron' })
                onUpsell(PATRON_CAREER_STATS_SURFACE)
              }}
            >
              {patronCallLabel()}
            </button>
          )}
          {onSignIn && (
            <button type="button" className="link-btn career-stats-signin" onClick={onSignIn}>
              {L('Já é Patrono? Entrar', 'Already a Patron? Sign in', '¿Ya eres Patrono? Entrar')}
            </button>
          )}
        </div>
      )}
    </section>
  )
}

function CareerStatsBody({ userId }: { userId: string | null }) {
  const { records, career } = useTrophyRoom()
  const [medals, setMedals] = useState<Remote<MultiplayerMedalAward[]>>({ status: 'loading' })
  const [opponents, setOpponents] = useState<Remote<MultiplayerHeadToHeadRow[]>>({ status: 'loading' })

  useEffect(() => {
    // The screen is keyed by the account (App), so a new account mounts a new body in the loading state.
    let active = true
    void fetchMyMultiplayerMedals()
      .then((result) => { if (active) setMedals(result.ok ? { status: 'ready', value: result.medals } : { status: 'error' }) })
      .catch(() => { if (active) setMedals({ status: 'error' }) })
    void fetchMultiplayerHeadToHead('all', null, CAREER_OPPONENTS_SHOWN)
      .then((result) => { if (active) setOpponents(result.ok ? { status: 'ready', value: result.rows } : { status: 'error' }) })
      .catch(() => { if (active) setOpponents({ status: 'error' }) })
    return () => { active = false }
  }, [userId])

  const sections = Object.fromEntries(careerStatsSections().map((section) => [section.id, section]))
  const rows = competitionPerformance(career, records)
  const campaigns = Math.max(career.campaigns, rows.reduce((sum, row) => sum + row.played, 0))
  const titles = Math.max(career.titles, rows.reduce((sum, row) => sum + row.titles, 0))
  const drafts = bestDrafts(records)
  const titleList = careerTitles(records, medals.status === 'ready' ? medals.value : [])
  const listedCampaignTitles = titleList.filter((title) => title.source === 'campaign').length

  return (
    <>
      <p className="career-stats-lead">
        {L(
          'Tudo aqui sai da sua Sala de Troféus e do seu multiplayer. É só para ver: nada muda pontos ou resultados.',
          'Everything here comes from your Trophy Room and your multiplayer. It is only to look at: nothing changes points or results.',
          'Todo sale de tu Sala de Trofeos y de tu multijugador. Es solo para ver: nada cambia puntos ni resultados.',
        )}
      </p>

      <dl className="career-stats-summary" role="group" aria-label={L('Resumo da carreira', 'Career summary', 'Resumen de la carrera')}>
        <div><dt>{L('Campanhas', 'Campaigns', 'Campañas')}</dt><dd>{fmtNum(campaigns)}</dd></div>
        <div><dt>{L('Títulos', 'Titles', 'Títulos')}</dt><dd>{fmtNum(titles)}</dd></div>
        <div><dt>{L('Aproveitamento', 'Points won', 'Rendimiento')}</dt><dd>{pct(pointsShare(career.wins, career.draws, career.games))}</dd></div>
      </dl>

      <section className="career-stats-section" aria-labelledby="career-stats-competitions">
        <h2 id="career-stats-competitions">{sections.competitions.title}</h2>
        {rows.length === 0 ? (
          <p className="career-stats-empty">{L('Nenhuma campanha ainda. Jogue a primeira e ela aparece aqui.', 'No campaign yet. Play your first and it shows up here.', 'Ninguna campaña todavía. Juega la primera y aparece aquí.')}</p>
        ) : (
          <>
            <table className="career-stats-table career-stats-comps" role="table">
              <thead role="rowgroup">
                <tr role="row">
                  <th scope="col" role="columnheader">{L('Competição', 'Competition', 'Competición')}</th>
                  <th scope="col" role="columnheader">{L('Campanhas', 'Campaigns', 'Campañas')}</th>
                  <th scope="col" role="columnheader">{L('Títulos', 'Titles', 'Títulos')}</th>
                  <th scope="col" role="columnheader">{L('% de títulos', '% titles', '% de títulos')}</th>
                  <th scope="col" role="columnheader">{L('Aproveitamento', 'Points won', 'Rendimiento')}</th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {rows.map((row) => (
                  <tr key={row.key} role="row">
                    <th scope="row" role="rowheader" className="career-stats-name">
                      <span>{careerCompetitionName(row)}</span>
                      {row.cards > 0 && (
                        <small>
                          {wdl(row.wins, row.draws, row.losses)}
                          {' · '}
                          {L(
                            `${fmtNum(row.cards)} ${row.cards === 1 ? 'campanha salva' : 'campanhas salvas'}`,
                            `${fmtNum(row.cards)} saved ${row.cards === 1 ? 'campaign' : 'campaigns'}`,
                            `${fmtNum(row.cards)} ${row.cards === 1 ? 'campaña guardada' : 'campañas guardadas'}`,
                          )}
                        </small>
                      )}
                    </th>
                    <td role="cell" data-label={L('Campanhas', 'Campaigns', 'Campañas')}>{fmtNum(row.played)}</td>
                    <td role="cell" data-label={L('Títulos', 'Titles', 'Títulos')}>{fmtNum(row.titles)}</td>
                    <td role="cell" data-label={L('% de títulos', '% titles', '% de títulos')}>{pct(row.titleShare)}</td>
                    <td role="cell" data-label={L('Aproveitamento', 'Points won', 'Rendimiento')}>{pct(row.pointsShare)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="career-stats-note">
              {L(
                'Aproveitamento: pontos ganhos sobre os possíveis (3 por vitória, 1 por empate) nas campanhas salvas na Sala de Troféus, que guarda as 20 melhores de cada tipo. Campanhas e títulos contam a carreira inteira.',
                'Points won: points taken out of those possible (3 per win, 1 per draw) in the campaigns saved in the Trophy Room, which keeps the best 20 of each kind. Campaigns and titles count the whole career.',
                'Rendimiento: puntos ganados sobre los posibles (3 por victoria, 1 por empate) en las campañas guardadas en la Sala de Trofeos, que guarda las 20 mejores de cada tipo. Campañas y títulos cuentan toda la carrera.',
              )}
            </p>
          </>
        )}
      </section>

      <section className="career-stats-section" aria-labelledby="career-stats-drafts">
        <h2 id="career-stats-drafts">{sections.drafts.title}</h2>
        {drafts.length === 0 ? (
          <p className="career-stats-empty">{L('Seus melhores times aparecem aqui depois da primeira campanha.', 'Your best squads show up here after your first campaign.', 'Tus mejores equipos aparecen aquí después de la primera campaña.')}</p>
        ) : (
          <ol className="career-stats-drafts">
            {drafts.map(({ record, pointsShare: share }, index) => (
              <li key={`${record.date}-${record.teamName}-${index}`} className="career-stats-draft">
                <span className="career-stats-rank" aria-hidden="true">{index + 1}</span>
                <span className="career-stats-draft-main">
                  <strong>{record.teamName}</strong>
                  <span>{recordCompetitionLabel(record, false)} · {kindLabel(record)} · {careerDateLabel(record.date)}</span>
                </span>
                <span className="career-stats-draft-result">
                  <span className={`mini-stamp ${outcomeStampClass(record.outcome)}`}>{outcomeLabel(record.outcome)}</span>
                  <span>{wdl(record.w, record.d, record.l)} · {pct(share)}</span>
                </span>
              </li>
            ))}
          </ol>
        )}
        {drafts.length > 0 && (
          <p className="career-stats-note">
            {L(
              `Os ${BEST_DRAFTS_SHOWN} primeiros pela ordem do mural da Sala de Troféus: mais vitórias, com bônus para campanha invicta e perfeita.`,
              `The top ${BEST_DRAFTS_SHOWN} by the order of the Trophy Room wall: most wins, with a bonus for unbeaten and perfect campaigns.`,
              `Los ${BEST_DRAFTS_SHOWN} primeros según el orden del muro de la Sala de Trofeos: más victorias, con bonus para campaña invicta y perfecta.`,
            )}
          </p>
        )}
      </section>

      <section className="career-stats-section" aria-labelledby="career-stats-titles">
        <h2 id="career-stats-titles">{sections.titles.title}</h2>
        {titleList.length > 0 && (
          <ol className="career-stats-titles">
            {titleList.map((title, index) => (
              <li key={`${title.source}-${title.date}-${index}`} className={`career-stats-title-row is-${title.source}`}>
                <span className="career-stats-title-date">{title.date ? careerDateLabel(title.date) : '—'}</span>
                {title.source === 'campaign' ? (
                  <span className="career-stats-title-main">
                    <strong>{recordCompetitionLabel(title.record, false)}</strong>
                    <span>{title.record.teamName} · {kindLabel(title.record)} · {outcomeLabel(title.record.outcome)}</span>
                  </span>
                ) : (
                  <span className="career-stats-title-main">
                    <strong>{multiplayerMedalLabel(title.medal.medalKey)}</strong>
                    <span>{L('Medalha de campeão · Multiplayer', 'Champion medal · Multiplayer', 'Medalla de campeón · Multijugador')}</span>
                  </span>
                )}
              </li>
            ))}
          </ol>
        )}
        {medals.status === 'loading' && <p className="career-stats-note" role="status">{L('Carregando medalhas…', 'Loading medals…', 'Cargando medallas…')}</p>}
        {medals.status === 'error' && <p className="career-stats-error" role="alert">{L('Não deu para carregar suas medalhas agora. As taças da Sala de Troféus estão acima.', 'Your medals could not load right now. The Trophy Room titles are above.', 'No se pudieron cargar tus medallas ahora. Los títulos de la Sala de Trofeos están arriba.')}</p>}
        {titleList.length === 0 && medals.status !== 'loading' && (
          <p className="career-stats-empty">{L('Nenhum título ainda. A primeira taça entra aqui com a data.', 'No title yet. Your first trophy goes here with its date.', 'Ningún título todavía. El primer trofeo entra aquí con su fecha.')}</p>
        )}
        {titles > listedCampaignTitles && (
          <p className="career-stats-note">
            {L(
              `Sua carreira tem ${fmtNum(titles)} ${titles === 1 ? 'título' : 'títulos'} de campanha; a lista mostra os ${fmtNum(listedCampaignTitles)} que a Sala de Troféus guarda com data.`,
              `Your career has ${fmtNum(titles)} campaign ${titles === 1 ? 'title' : 'titles'}; the list shows the ${fmtNum(listedCampaignTitles)} the Trophy Room keeps with a date.`,
              `Tu carrera tiene ${fmtNum(titles)} ${titles === 1 ? 'título' : 'títulos'} de campaña; la lista muestra los ${fmtNum(listedCampaignTitles)} que la Sala de Trofeos guarda con fecha.`,
            )}
          </p>
        )}
      </section>

      <section className="career-stats-section" aria-labelledby="career-stats-opponents">
        <h2 id="career-stats-opponents">{sections.opponents.title}</h2>
        {opponents.status === 'loading' ? (
          <p className="career-stats-note" role="status">{L('Carregando confrontos…', 'Loading head-to-heads…', 'Cargando enfrentamientos…')}</p>
        ) : opponents.status === 'error' ? (
          <p className="career-stats-error" role="alert">{L('Não deu para carregar seus confrontos agora. Tente de novo mais tarde.', 'Your head-to-heads could not load right now. Try again later.', 'No se pudieron cargar tus enfrentamientos ahora. Inténtalo más tarde.')}</p>
        ) : topOpponents(opponents.value).length === 0 ? (
          <p className="career-stats-empty">{L('Nenhum confronto ainda. Jogue uma sala com amigos e o retrospecto começa aqui.', 'No head-to-head yet. Play a room with friends and the record starts here.', 'Ningún enfrentamiento todavía. Juega una sala con amigos y el historial empieza aquí.')}</p>
        ) : (
          <>
            <table className="career-stats-table career-stats-opponents" role="table">
              <thead role="rowgroup">
                <tr role="row">
                  <th scope="col" role="columnheader">{L('Adversário', 'Opponent', 'Rival')}</th>
                  <th scope="col" role="columnheader">{L('jogos', 'matches', 'partidos')}</th>
                  <th scope="col" role="columnheader">{L('vitórias', 'wins', 'victorias')}</th>
                  <th scope="col" role="columnheader">{L('empates', 'draws', 'empates')}</th>
                  <th scope="col" role="columnheader">{L('derrotas', 'losses', 'derrotas')}</th>
                  <th scope="col" role="columnheader">{L('gols', 'goals', 'goles')}</th>
                  <th scope="col" role="columnheader">{L('Aproveitamento', 'Points won', 'Rendimiento')}</th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {topOpponents(opponents.value).map((row) => (
                  <tr key={row.opponent_key} role="row">
                    <th scope="row" role="rowheader" className="career-stats-name">
                      <span>{row.display_name}{row.is_member && <> · 👑</>}</span>
                      <small>{L('último jogo', 'last match', 'último partido')} {careerDateLabel(row.last_played_at)}</small>
                    </th>
                    <td role="cell" data-label={L('jogos', 'matches', 'partidos')}>{fmtNum(row.encounters)}</td>
                    <td role="cell" data-label={L('vitórias', 'wins', 'victorias')}>{fmtNum(row.wins)}</td>
                    <td role="cell" data-label={L('empates', 'draws', 'empates')}>{fmtNum(row.draws)}</td>
                    <td role="cell" data-label={L('derrotas', 'losses', 'derrotas')}>{fmtNum(row.losses)}</td>
                    <td role="cell" data-label={L('gols', 'goals', 'goles')}>{fmtNum(row.goals_for)}–{fmtNum(row.goals_against)}</td>
                    <td role="cell" data-label={L('Aproveitamento', 'Points won', 'Rendimiento')}>{pct(headToHeadPointsShare(row))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="career-stats-note">
              {L(
                'Partidas contra outros jogadores nas salas do multiplayer, de quem você mais enfrentou para baixo.',
                'Matches against other players in multiplayer rooms, from the player you met most down.',
                'Partidos contra otros jugadores en las salas del multijugador, de quien más enfrentaste hacia abajo.',
              )}
            </p>
          </>
        )}
      </section>
    </>
  )
}

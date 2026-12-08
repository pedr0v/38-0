import { useState, type FormEvent } from 'react'
import { L } from '../i18n'
import {
  CAREER_REGIONS,
  careerCalendar,
  careerCompetitionName,
  careerConfederation,
  careerDivisionName,
  careerRegionLabel,
} from '../career/calendar'
import { SCOUT_MISSION_COST, initialBoardState } from '../career/clubLife'
import { initialCareerFinances, monthlyWageBill } from '../career/economy'
import { boardObjectiveLabel, formatCareerMoney as money, formatCareerNewsItem } from '../career/format'
import { canSellCareerPlayer, canSignMarketOffer, MAX_CAREER_SQUAD_SIZE, MIN_CAREER_SQUAD_SIZE, type CareerOfferBid } from '../career/market'
import { CAREER_FORMATIONS, tacticalCohesionDelta } from '../career/tactics'
import { MAX_TRAINING_WEEKS_PER_SEASON } from '../career/training'
import type {
  CareerDivision, CareerMarketOffer, CareerRegion, CareerState, CareerTactics,
  ScoutSector, TacticalPressing, TacticalTempo, TrainingFocus, TrainingIntensity, TrainingPlan,
} from '../career/types'
import type { PlayStyle } from '../engine/sim'
import '../components/career/CareerControls.css'
import './CareerHub.css'

const clubMark = (name: string): string => {
  const letters = name.replace(/[^A-Za-zÀ-ÿ0-9]/g, '').toUpperCase()
  return (letters.slice(0, 3) || 'FC')
}

interface Props {
  career: CareerState | null
  onCreate: (details: { managerName: string; clubName: string; division: CareerDivision; region: CareerRegion }) => void
  onStartSeason: () => void
  onContinueDraft: () => void
  onContinueSeason: () => void
  onRenewPlayer: (playerId: string) => void
  onTrainingChange: (training: TrainingPlan) => void
  onRunTrainingWeek: () => void
  onTacticsChange: (patch: Partial<Omit<CareerTactics, 'familiarity' | 'roles'>> & { roles?: Partial<CareerTactics['roles']> }) => void
  onRunScout: (sector: ScoutSector) => void
  onOpenScoutOffer: (reportId: string) => void
  onPromoteYouth: (prospectId: string) => void
  onRefreshMarket: () => void
  onSubmitMarketBid: (offerId: string, bid: CareerOfferBid) => void
  onSignMarketOffer: (offerId: string) => void
  onSellPlayer: (playerId: string) => void
  onDelete: () => void
  onHome: () => void
}

export function CareerHub({
  career, onCreate, onStartSeason, onContinueDraft, onContinueSeason, onRenewPlayer,
  onTrainingChange, onRunTrainingWeek, onTacticsChange, onRunScout, onOpenScoutOffer,
  onPromoteYouth, onRefreshMarket, onSubmitMarketBid, onSignMarketOffer, onSellPlayer, onDelete, onHome,
}: Props) {
  const [managerName, setManagerName] = useState('')
  const [clubName, setClubName] = useState('')
  const [division, setDivision] = useState<CareerDivision>('A')
  const [region, setRegion] = useState<CareerRegion>('brazil')
  const [error, setError] = useState('')
  const [biddingOfferId, setBiddingOfferId] = useState<string | null>(null)
  const [bidFee, setBidFee] = useState('')
  const [bidWage, setBidWage] = useState('')
  const [scoutSector, setScoutSector] = useState<ScoutSector>('all')

  const openBidForm = (offer: CareerMarketOffer) => {
    setBiddingOfferId(offer.id)
    setBidFee(String(offer.fee === 0 ? 0 : Math.round((offer.fee * 0.85) / 10_000) * 10_000))
    setBidWage(String(Math.max(1_000, Math.round((offer.monthlyWage * 0.92) / 1_000) * 1_000)))
  }

  const submitBid = (event: FormEvent, offerId: string) => {
    event.preventDefault()
    const fee = Number(bidFee)
    const monthlyWage = Number(bidWage)
    if (!Number.isFinite(fee) || fee < 0 || !Number.isFinite(monthlyWage) || monthlyWage <= 0) return
    onSubmitMarketBid(offerId, { fee, monthlyWage })
    setBiddingOfferId(null)
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!managerName.trim() || !clubName.trim()) {
      setError(L('Preencha seu nome e o nome do seu time.', 'Enter your name and your team name.', 'Escribe tu nombre y el nombre de tu equipo.'))
      return
    }
    setError('')
    onCreate({ managerName, clubName, division, region })
  }

  const previewFinances = initialCareerFinances('custom', division)
  const previewBoard = initialBoardState(division)
  const isInitialSetup = !!career && career.seasons.length === 0 && career.squad.length === 0
  const isInSeason = !!career && career.status === 'in-season'
  const isOffseason = !!career && !isInitialSetup && !isInSeason

  return (
    <main className="career-hub">
      <header className="career-hub-head">
        <p className="career-kicker">{L('MODO MANAGER · CARREIRA CONTÍNUA', 'MANAGER MODE · CONTINUOUS CAREER', 'MODO MANAGER · CARRERA CONTINUA')}</p>
        <h1>{L('Carreira', 'Career', 'Carrera')}</h1>
        <p>
          {L(
            'Monte seu elenco de 22 jogadores e gerencie táticas, olheiros, base, finanças e vestiário rodada a rodada.',
            'Draft a 22-player squad and manage tactics, scouts, youth academy, finances and the dressing room every matchday.',
            'Arma tu plantilla de 22 jugadores y gestiona táctica, ojeadores, cantera, finanzas y vestuario jornada a jornada.',
          )}
        </p>
      </header>

      {!career ? (
        <form className="career-create" onSubmit={submit}>
          <label>
            {L('Nome do técnico', 'Manager name', 'Nombre del entrenador')}
            <input
              autoComplete="name"
              maxLength={40}
              value={managerName}
              onChange={(event) => setManagerName(event.target.value)}
              placeholder={L('Como vamos chamar você?', 'What should we call you?', '¿Cómo te llamamos?')}
            />
          </label>
          <label>
            {L('Nome do clube', 'Club name', 'Nombre del club')}
            <input
              maxLength={40}
              value={clubName}
              onChange={(event) => setClubName(event.target.value)}
              placeholder={L('Digite o nome do seu clube', 'Enter your club name', 'Escribe el nombre de tu club')}
            />
          </label>
          <label>
            {L('País da carreira', 'Career country', 'País de la carrera')}
            <select value={region} onChange={(event) => setRegion(event.target.value as CareerRegion)}>
              {CAREER_REGIONS.map((entry) => (
                <option key={entry} value={entry}>{careerRegionLabel(entry)}</option>
              ))}
            </select>
          </label>
          <label>
            {L('Divisão de largada', 'Starting division', 'División inicial')}
            <select value={division} onChange={(event) => setDivision(event.target.value as CareerDivision)}>
              <option value="A">{careerDivisionName('A', region)} · {L('Maior orçamento', 'Larger budget', 'Mayor presupuesto')}</option>
              <option value="B">{careerDivisionName('B', region)} · {L('Desafio de acesso', 'Promotion challenge', 'Desafío de ascenso')}</option>
            </select>
          </label>

          <div className="career-finance-grid" aria-label={L('Condições iniciais', 'Starting conditions', 'Condiciones iniciales')}>
            <div>
              <span>{L('Caixa inicial', 'Starting cash', 'Caja inicial')}</span>
              <strong>{money(previewFinances.cash)}</strong>
            </div>
            <div>
              <span>{L('Teto salarial/mês', 'Wage cap/month', 'Tope salarial/mes')}</span>
              <strong>{money(previewFinances.wageBudget)}</strong>
            </div>
            <div>
              <span>{L('Meta da diretoria', 'Board objective', 'Objetivo directivo')}</span>
              <strong>{boardObjectiveLabel(previewBoard.objective)}</strong>
            </div>
          </div>

          {error && <p className="career-error" role="alert">{error}</p>}
          <button type="submit" className="btn green">{L('Assinar contrato e criar clube', 'Sign contract & create club', 'Firmar contrato y crear club')} →</button>
        </form>
      ) : (
        <section className="career-card">
          <div className="career-card-top">
            <div>
              <p className="career-kicker">
                {L(`TEMPORADA ${career.seasonNumber}`, `SEASON ${career.seasonNumber}`, `TEMPORADA ${career.seasonNumber}`)}
                {' · '}
                {careerRegionLabel(career.region)}
                {' · '}
                {careerDivisionName(career.division, career.region)}
              </p>
              <h2>{career.clubName}</h2>
              <p>{L('Técnico', 'Manager', 'Entrenador')}: <strong>{career.managerName}</strong></p>
            </div>
            <span className="career-club-mark">{clubMark(career.clubName)}</span>
          </div>

          <section className="career-history" aria-labelledby="career-calendar-title">
            <h3 id="career-calendar-title">{L('Competições da temporada', 'Season competitions', 'Competiciones de la temporada')}</h3>
            <p>{careerCalendar(career).map((entry) => careerCompetitionName(entry, career)).join(' · ')}</p>
            <small>{careerConfederation(career.region) === 'europe'
              ? L(
                'Os quatro primeiros da elite entram na Champions. O campeão da Champions também disputa o Mundial de Clubes.',
                'The top four in the first division enter the Champions League. Its winner also plays in the Club World Cup.',
                'Los cuatro primeros de la élite entran en la Champions. Su campeón también juega el Mundial de Clubes.',
              )
              : L(
                `Na elite, do 1º ao 6º vai à Libertadores e do 7º ao 12º vai à Sul-Americana. Vencer a ${careerCompetitionName('domesticCup', career)} ou a Sul-Americana também dá vaga na Libertadores. O campeão da Libertadores vai ao Mundial de Clubes.`,
                `In the top flight, 1st–6th qualify for Libertadores and 7th–12th for Sudamericana. Winning ${careerCompetitionName('domesticCup', career)} or Sudamericana also earns a Libertadores spot. The Libertadores winner goes to the Club World Cup.`,
                `En la élite, del 1.º al 6.º van a la Libertadores y del 7.º al 12.º a la Sudamericana. Ganar ${careerCompetitionName('domesticCup', career)} o la Sudamericana también da plaza en la Libertadores. El campeón de la Libertadores va al Mundial de Clubes.`,
              )}</small>
          </section>

          {isInitialSetup && (
            <>
              <section className="career-board" aria-label={L('Carta da diretoria', 'Board welcome', 'Carta de la directiva')}>
                <h3>{L('Boas-vindas da Diretoria', 'Welcome from the Board', 'Bienvenida de la Directiva')}</h3>
                <p className="career-note">
                  {L(
                    `Bem-vindo ao comando do ${career.clubName}! Seu primeiro passo é montar o elenco completo de 22 jogadores no Draft Livre. Depois que a bola rolar, todo o gerenciamento de FM (escalação, treinos, olheiros, base Sub-20, janelas de transferências e coletivas) acontece ao vivo rodada a rodada dentro da temporada!`,
                    `Welcome to ${career.clubName}! Your first step is building your full 22-player squad in the Free Draft. Once the season kicks off, all FM management (lineup, training, scouting, U-20 academy, transfer windows, and press conferences) runs live every matchday!`,
                    `¡Bienvenido al mando de ${career.clubName}! Tu primer paso es armar la plantilla completa de 22 jugadores en el Draft Libre. Cuando ruede el balón, toda la gestión FM funcionará en vivo jornada a jornada dentro de la temporada.`,
                  )}
                </p>
                <div className="career-finance-grid">
                  <div>
                    <span>{L('Caixa do clube', 'Club cash', 'Caja del club')}</span>
                    <strong>{money(career.finances.cash)}</strong>
                  </div>
                  <div>
                    <span>{L('Teto salarial/mês', 'Wage budget/mo', 'Tope salarial/mes')}</span>
                    <strong>{money(career.finances.wageBudget)}</strong>
                  </div>
                  <div>
                    <span>{L('Meta da temporada', 'Season objective', 'Objetivo de temporada')}</span>
                    <strong>{boardObjectiveLabel(career.board.objective)}</strong>
                  </div>
                </div>
              </section>

              <section className="career-tactics" aria-label={L('Formação base', 'Base formation', 'Formación base')}>
                <h3>{L('Esquema tático inicial', 'Initial tactical setup', 'Esquema táctico inicial')}</h3>
                <div className="career-tactics-grid">
                  <label>
                    {L('Formação preferida', 'Preferred formation', 'Formación preferida')}
                    <select
                      value={career.tactics.formationId}
                      disabled={career.status !== 'ready'}
                      onChange={(event) => onTacticsChange({ formationId: event.target.value })}
                    >
                      {CAREER_FORMATIONS.map((formation) => (
                        <option key={formation.id} value={formation.id}>{formation.name}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    {L('Postura inicial', 'Initial mentality', 'Mentalidad inicial')}
                    <select
                      value={career.tactics.style}
                      disabled={career.status !== 'ready'}
                      onChange={(event) => onTacticsChange({ style: event.target.value as PlayStyle })}
                    >
                      <option value="defensive">{L('Defensivo', 'Defensive', 'Defensivo')}</option>
                      <option value="balanced">{L('Equilibrado', 'Balanced', 'Equilibrado')}</option>
                      <option value="offensive">{L('Ofensivo', 'Offensive', 'Ofensivo')}</option>
                    </select>
                  </label>
                </div>
              </section>

              <div className="career-actions">
                <button
                  type="button"
                  className="btn green"
                  onClick={career.status === 'drafting' ? onContinueDraft : onStartSeason}
                >
                  {career.status === 'drafting'
                    ? L('Continuar Draft do Elenco (22 jogadores)', 'Continue Squad Draft (22 players)', 'Continuar Draft de Plantilla (22 jugadores)')
                    : L('Montar Elenco (Draft de 22 jogadores)', 'Draft Squad (22 players)', 'Armar Plantilla (Draft de 22 jugadores)')} →
                </button>
                <button type="button" className="btn ghost" onClick={onDelete}>
                  {L('Apagar carreira', 'Delete career', 'Borrar carrera')}
                </button>
              </div>
            </>
          )}

          {isInSeason && (
            <>
              <section className="career-finances" aria-label={L('Resumo da temporada ativa', 'Active season summary', 'Resumen de temporada activa')}>
                <h3>
                  {L(
                    `Temporada ${career.seasonNumber} em andamento · ${career.matchesPlayedInSeason} jogos disputados`,
                    `Season ${career.seasonNumber} in progress · ${career.matchesPlayedInSeason} matches played`,
                    `Temporada ${career.seasonNumber} en curso · ${career.matchesPlayedInSeason} partidos jugados`,
                  )}
                </h3>
                <div className="career-finance-grid">
                  <div><span>{L('Caixa', 'Cash', 'Caja')}</span><strong>{money(career.finances.cash)}</strong></div>
                  <div>
                    <span>{L('Folha mensal', 'Monthly wages', 'Masa salarial')}</span>
                    <strong>{money(monthlyWageBill(career.squad))} / {money(career.finances.wageBudget)}</strong>
                  </div>
                  <div>
                    <span>{L('Diretoria · Moral', 'Board · Morale', 'Directiva · Moral')}</span>
                    <strong>{career.board.confidence}% · {career.morale}%</strong>
                  </div>
                </div>
                <p className="career-note">
                  {L(
                    'O Gabinete FM completo (Elenco, Treino, Olheiros, Mercado, Base Sub-20 e Coletivas) está ativo dentro da tela da temporada.',
                    'Your full FM Desk (Squad, Training, Scouting, Market, U-20 Academy, and Press) is live inside the season screen.',
                    'El Gabinete FM completo (Plantilla, Entrenamiento, Ojeadores, Mercado, Cantera Sub-20 y Prensa) está activo dentro de la temporada.',
                  )}
                </p>
              </section>

              <div className="career-actions">
                <button type="button" className="btn green" onClick={onContinueSeason}>
                  {L('Voltar ao Campo & Gabinete FM', 'Return to Pitch & FM Desk', 'Volver al Campo y Gabinete FM')} →
                </button>
                <button type="button" className="btn ghost" onClick={onDelete}>
                  {L('Apagar carreira', 'Delete career', 'Borrar carrera')}
                </button>
              </div>
            </>
          )}

          {isOffseason && (
            <>
              {career.seasons.length > 0 && (
                <div className="career-history">
                  <h3>{L('Temporadas concluídas', 'Completed seasons', 'Temporadas completadas')}</h3>
                  <ol>
                    {career.seasons.slice().reverse().map((entry) => (
                      <li key={`${entry.seasonNumber}-${entry.seed}`}>
                        <div>
                          <strong>{L(`Temporada ${entry.seasonNumber}`, `Season ${entry.seasonNumber}`, `Temporada ${entry.seasonNumber}`)}</strong>
                          {entry.competitions && entry.competitions.length > 0 && (
                            <small className="career-departures">
                              {entry.competitions.filter((result) => result.competition !== 'league').map((result) => (
                                `${careerCompetitionName(result.competition, career)} (${result.outcome === 'champion'
                                  ? L('campeão', 'champion', 'campeón')
                                  : L('eliminado', 'eliminated', 'eliminado')})`
                              )).join(' · ')}
                            </small>
                          )}
                          {entry.departures && entry.departures.length > 0 && (
                            <small className="career-departures">
                              {L('Saídas', 'Departures', 'Salidas')}: {entry.departures.map((dep) => (
                                `${dep.playerName} (${dep.reason === 'retired'
                                  ? L('aposentou', 'retired', 'retirado')
                                  : L('fim de contrato', 'contract expired', 'fin de contrato')})`
                              )).join(', ')}
                            </small>
                          )}
                        </div>
                        <span>{entry.position}º · {careerDivisionName(entry.division, career.region)} · {L(
                          entry.outcome === 'champion' ? 'Campeão' : entry.outcome === 'eliminated' ? 'Eliminado' : 'Sem título',
                          entry.outcome === 'champion' ? 'Champion' : entry.outcome === 'eliminated' ? 'Eliminated' : 'No title',
                          entry.outcome === 'champion' ? 'Campeón' : entry.outcome === 'eliminated' ? 'Eliminado' : 'Sin título',
                        )}{entry.movement ? ` · ${entry.movement === 'promoted' ? L('SUBIU', 'PROMOTED', 'ASCENDIÓ') : L('CAIU', 'RELEGATED', 'DESCENDIÓ')}` : ''} · {entry.matches} {L('jogos', 'matches', 'partidos')}</span>
                      </li>
                    ))}
                  </ol>
                </div>
              )}

              <section className="career-finances" aria-label={L('Finanças do clube', 'Club finances', 'Finanzas del club')}>
                <h3>{L('Intersafra · Finanças do clube', 'Offseason · Club finances', 'Pretemporada · Finanzas del club')}</h3>
                <div className="career-finance-grid">
                  <div><span>{L('Caixa', 'Cash', 'Caja')}</span><strong>{money(career.finances.cash)}</strong></div>
                  <div><span>{L('Orçamento de transferências', 'Transfer budget', 'Presupuesto de fichajes')}</span><strong>{money(career.finances.transferBudget)}</strong></div>
                  <div>
                    <span>{L('Folha mensal', 'Monthly wages', 'Salarios mensuales')}</span>
                    <strong>{money(monthlyWageBill(career.squad))} / {money(career.finances.wageBudget)}</strong>
                  </div>
                </div>
                {career.finances.ledger.length > 0 && (
                  <p className="career-ledger-line">
                    {L('Última temporada', 'Last season', 'Última temporada')}: {money(career.finances.ledger.at(-1)!.net)} {L('de saldo', 'net', 'netos')}
                  </p>
                )}
              </section>

              <section className="career-board" aria-label={L('Diretoria e vestiário', 'Board and dressing room', 'Directiva y vestuario')}>
                <h3>{L('Diretoria e vestiário', 'Board and dressing room', 'Directiva y vestuario')}</h3>
                <div className="career-finance-grid">
                  <div>
                    <span>{L('Confiança da diretoria', 'Board confidence', 'Confianza directiva')}</span>
                    <strong>{career.board.confidence}% · {career.board.status === 'secure'
                      ? L('Segura', 'Secure', 'Segura')
                      : career.board.status === 'under-pressure'
                        ? L('Sob pressão', 'Under pressure', 'Bajo presión')
                        : L('Em risco crítico', 'Critical', 'Crítico')}</strong>
                  </div>
                  <div>
                    <span>{L('Objetivo da temporada', 'Season objective', 'Objetivo de temporada')}</span>
                    <strong>{boardObjectiveLabel(career.board.objective)}</strong>
                  </div>
                  <div>
                    <span>{L('Moral do vestiário', 'Squad morale', 'Moral del vestuario')}</span>
                    <strong>{career.morale}%</strong>
                  </div>
                </div>
              </section>

              <section className="career-tactics" aria-label={L('Tática e funções', 'Tactics and roles', 'Táctica y roles')}>
                <h3>{L('Tática e entrosamento', 'Tactics and familiarity', 'Táctica y cohesión')}</h3>
                <div className="career-tactics-grid">
                  <label>
                    {L('Formação', 'Formation', 'Formación')}
                    <select
                      value={career.tactics.formationId}
                      disabled={career.status !== 'ready'}
                      onChange={(event) => onTacticsChange({ formationId: event.target.value })}
                    >
                      {CAREER_FORMATIONS.map((formation) => (
                        <option key={formation.id} value={formation.id}>{formation.name}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    {L('Postura', 'Mentality', 'Mentalidad')}
                    <select
                      value={career.tactics.style}
                      disabled={career.status !== 'ready'}
                      onChange={(event) => onTacticsChange({ style: event.target.value as PlayStyle })}
                    >
                      <option value="defensive">{L('Defensivo', 'Defensive', 'Defensivo')}</option>
                      <option value="balanced">{L('Equilibrado', 'Balanced', 'Equilibrado')}</option>
                      <option value="offensive">{L('Ofensivo', 'Offensive', 'Ofensivo')}</option>
                    </select>
                  </label>
                  <label>
                    {L('Pressão', 'Pressing', 'Presión')}
                    <select
                      value={career.tactics.pressing}
                      disabled={career.status !== 'ready'}
                      onChange={(event) => onTacticsChange({ pressing: event.target.value as TacticalPressing })}
                    >
                      <option value="low">{L('Baixa', 'Low', 'Baja')}</option>
                      <option value="normal">{L('Normal', 'Normal', 'Normal')}</option>
                      <option value="high">{L('Alta', 'High', 'Alta')}</option>
                    </select>
                  </label>
                  <label>
                    {L('Ritmo', 'Tempo', 'Ritmo')}
                    <select
                      value={career.tactics.tempo}
                      disabled={career.status !== 'ready'}
                      onChange={(event) => onTacticsChange({ tempo: event.target.value as TacticalTempo })}
                    >
                      <option value="patient">{L('Cadenciado', 'Patient', 'Pausado')}</option>
                      <option value="balanced">{L('Equilibrado', 'Balanced', 'Equilibrado')}</option>
                      <option value="direct">{L('Direto', 'Direct', 'Directo')}</option>
                    </select>
                  </label>
                </div>
                <p className="career-note">
                  {L('Entrosamento tático', 'Tactical familiarity', 'Cohesión táctica')}: <strong>{career.tactics.familiarity}%</strong>
                  {tacticalCohesionDelta(career.tactics, career.morale) > 0 && ` · ${L('Bônus de coesão (+1 OVR)', 'Cohesion bonus (+1 OVR)', 'Bono de cohesión (+1 OVR)')}`}
                  {tacticalCohesionDelta(career.tactics, career.morale) < 0 && ` · ${L('Falta de entrosamento/moral (-1 OVR)', 'Low cohesion/morale (-1 OVR)', 'Baja cohesión/moral (-1 OVR)')}`}
                </p>
              </section>

              <section className="career-training" aria-label={L('Pré-temporada e treino', 'Pre-season training', 'Pretemporada y entrenamiento')}>
                <div className="career-section-title">
                  <div>
                    <h3>{L('Pré-temporada · Treino', 'Pre-season · Training', 'Pretemporada · Entrenamiento')}</h3>
                    <p>{L('Ajuste o plano de treino da temporada ou rode sessões extras de pré-temporada.', 'Set your season training plan or run extra pre-season sessions.', 'Configura el plan de entrenamiento o realiza sesiones de pretemporada.')}</p>
                  </div>
                  <button
                    type="button"
                    className="btn ghost mini"
                    disabled={career.status !== 'ready' || career.squad.length === 0 || career.trainingWeeksUsed >= MAX_TRAINING_WEEKS_PER_SEASON}
                    onClick={onRunTrainingWeek}
                  >
                    {L(`Treinar semana (${career.trainingWeeksUsed}/${MAX_TRAINING_WEEKS_PER_SEASON})`, `Train week (${career.trainingWeeksUsed}/${MAX_TRAINING_WEEKS_PER_SEASON})`, `Entrenar semana (${career.trainingWeeksUsed}/${MAX_TRAINING_WEEKS_PER_SEASON})`)}
                  </button>
                </div>
                <div className="career-training-controls">
                  <label>
                    {L('Foco', 'Focus', 'Enfoque')}
                    <select
                      value={career.training.focus}
                      disabled={career.status !== 'ready'}
                      onChange={(event) => onTrainingChange({ ...career.training, focus: event.target.value as TrainingFocus })}
                    >
                      <option value="balanced">{L('Equilibrado', 'Balanced', 'Equilibrado')}</option>
                      <option value="attack">{L('Ataque', 'Attack', 'Ataque')}</option>
                      <option value="defense">{L('Defesa', 'Defense', 'Defensa')}</option>
                      <option value="midfield">{L('Meio-campo', 'Midfield', 'Mediocampo')}</option>
                    </select>
                  </label>
                  <label>
                    {L('Intensidade', 'Intensity', 'Intensidad')}
                    <select
                      value={career.training.intensity}
                      disabled={career.status !== 'ready'}
                      onChange={(event) => onTrainingChange({ ...career.training, intensity: event.target.value as TrainingIntensity })}
                    >
                      <option value="light">{L('Leve (+moral)', 'Light (+morale)', 'Ligera (+moral)')}</option>
                      <option value="normal">{L('Normal', 'Normal', 'Normal')}</option>
                      <option value="intense">{L('Intensa (+evolução)', 'Intense (+growth)', 'Intensa (+progreso)')}</option>
                    </select>
                  </label>
                </div>
                {career.lastTrainingReport.length > 0 && (
                  <div className="career-training-report">
                    <strong>{L('Evolução recente no treino:', 'Recent training growth:', 'Progreso reciente:')}</strong>{' '}
                    {career.lastTrainingReport.map((entry) => `${entry.playerName} (${entry.fromOverall} → ${entry.toOverall})`).join(', ')}
                  </div>
                )}
              </section>

              <section className="career-scouts" aria-label={L('Olheiros', 'Scouting', 'Ojeadores')}>
                <div className="career-market-head">
                  <div>
                    <h3>{L('Olheiros', 'Scouting', 'Ojeadores')}</h3>
                    <p>{L(`Envie um olheiro (${money(SCOUT_MISSION_COST)}) na pré-temporada para mapear alvos.`, `Send a scout (${money(SCOUT_MISSION_COST)}) in pre-season to find targets.`, `Envía un ojeador (${money(SCOUT_MISSION_COST)}) en pretemporada.`)}</p>
                  </div>
                  <div className="career-scout-controls">
                    <select value={scoutSector} disabled={career.status !== 'ready'} onChange={(event) => setScoutSector(event.target.value as ScoutSector)}>
                      <option value="all">{L('Todos setores', 'All sectors', 'Todos')}</option>
                      <option value="GOL">{L('Goleiros', 'Goalkeepers', 'Porteros')}</option>
                      <option value="DEF">{L('Defensores', 'Defenders', 'Defensas')}</option>
                      <option value="MID">{L('Meio-campo', 'Midfielders', 'Medios')}</option>
                      <option value="ATT">{L('Atacantes', 'Forwards', 'Delanteros')}</option>
                    </select>
                    <button
                      type="button"
                      className="btn ghost mini"
                      disabled={career.status !== 'ready' || career.finances.cash < SCOUT_MISSION_COST}
                      onClick={() => onRunScout(scoutSector)}
                    >
                      {L('Enviar olheiro', 'Send scout', 'Enviar ojeador')}
                    </button>
                  </div>
                </div>
                {career.scouts.length > 0 && (
                  <div className="career-market-list">
                    {career.scouts.map((report) => (
                      <article className="career-market-card" key={report.id}>
                        <div className="career-market-info">
                          <strong>{report.player.name} · {L('Nota', 'Grade', 'Nota')} {report.grade}</strong>
                          <span>{report.player.pos.join('/')} · {report.player.age} {L('anos', 'yrs', 'años')} · OVR {report.player.overall} · {L('Pot.', 'Pot.', 'Pot.')} {report.player.potential}</span>
                          <small>{L('Estimativa', 'Estimate', 'Estimado')}: {money(report.estimatedFee)} · {money(report.estimatedWage)}/{L('mês', 'mo', 'mes')}</small>
                        </div>
                        <button
                          type="button"
                          className="btn ghost mini"
                          disabled={career.status !== 'ready'}
                          onClick={() => onOpenScoutOffer(report.id)}
                        >
                          {L('Abrir negociação', 'Open talks', 'Abrir negociación')}
                        </button>
                      </article>
                    ))}
                  </div>
                )}
              </section>

              {career.news.length > 0 && (
                <section className="career-news" aria-label={L('Notícias do clube', 'Club news', 'Noticias del club')}>
                  <h3>{L('Notícias do clube', 'Club news', 'Noticias del club')}</h3>
                  <ul>
                    {career.news.slice(0, 6).map((item) => (
                      <li key={item.id}>
                        <span className="career-news-tag">T{item.seasonNumber}</span>
                        <span>{formatCareerNewsItem(item)}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {career.academy.length > 0 && (
                <section className="career-academy" aria-label={L('Categorias de base', 'Youth academy', 'Cantera')}>
                  <h3>{L('Categorias de base (Sub-20)', 'Youth academy (U-20)', 'Cantera (Sub-20)')}</h3>
                  <div className="career-youth-list">
                    {career.academy.map((prospect) => (
                      <article className="career-youth-card" key={prospect.id}>
                        <div>
                          <strong>{prospect.name}</strong>
                          <span>{prospect.pos.join('/')} · {prospect.age} {L('anos', 'years', 'años')} · OVR {prospect.overall} · {L('potencial', 'potential', 'potencial')} {prospect.potential}</span>
                          <small>{L('Salário estimado', 'Estimated wage', 'Salario estimado')}: {money(prospect.monthlyWage)} / {L('mês', 'month', 'mes')}</small>
                        </div>
                        <button
                          type="button"
                          className="btn ghost mini"
                          disabled={career.status !== 'ready' || career.squad.length >= MAX_CAREER_SQUAD_SIZE}
                          onClick={() => onPromoteYouth(prospect.id)}
                        >
                          {L('Promover', 'Promote', 'Promover')}
                        </button>
                      </article>
                    ))}
                  </div>
                </section>
              )}

              <section className="career-market" aria-label={L('Janela de pré-temporada', 'Pre-season transfer window', 'Mercado de pretemporada')}>
                <div className="career-market-head">
                  <div>
                    <h3>{L('Janela de pré-temporada', 'Pre-season transfer window', 'Mercado de pretemporada')}</h3>
                    <p>{L('Reforce o elenco antes da estreia ou negocie renovações e vendas.', 'Strengthen your squad before kick-off or handle renewals and sales.', 'Refuerza la plantilla antes del debut o gestiona renovaciones y ventas.')}</p>
                  </div>
                  <button
                    type="button"
                    className="btn ghost mini"
                    disabled={career.status !== 'ready' || career.squad.length >= MAX_CAREER_SQUAD_SIZE}
                    onClick={onRefreshMarket}
                  >
                    {L('Buscar ofertas', 'Find players', 'Buscar jugadores')}
                  </button>
                </div>
                {career.marketOffers.length > 0 ? (
                  <div className="career-market-list">
                    {career.marketOffers.map((offer) => {
                      const negStatus = offer.negotiation?.status ?? 'open'
                      const canNegotiate = career.status === 'ready' && negStatus !== 'rejected' && negStatus !== 'accepted'
                      return (
                        <article className="career-market-card" key={offer.id}>
                          <div className="career-market-info">
                            <strong>{offer.player.name}</strong>
                            <span>{offer.player.pos.join('/')} · OVR {offer.player.overall} · {offer.player.club} {offer.player.year}</span>
                            <small>
                              {offer.fee === 0
                                ? L('Passe livre', 'Free agent', 'Agente libre')
                                : `${L('Taxa', 'Fee', 'Traspaso')}: ${money(offer.fee)}`}
                              {' · '}
                              {L('Salário/mês', 'Wage/month', 'Salario/mes')}: {money(offer.monthlyWage)}
                            </small>
                            {negStatus === 'countered' && (
                              <small className="career-neg-status">
                                {L('Contraproposta recebida — aceite ou faça nova oferta.', 'Counter-offer received — accept or bid again.', 'Contraoferta recibida — acepta o haz otra oferta.')}
                              </small>
                            )}
                            {negStatus === 'accepted' && (
                              <small className="career-neg-status is-accepted">
                                {L('Proposta aceita! Clique em fechar negócio.', 'Offer accepted! Click to complete signing.', '¡Oferta aceptada! Haz clic para fichar.')}
                              </small>
                            )}
                            {negStatus === 'rejected' && (
                              <small className="career-neg-status is-rejected">
                                {L('Negociação encerrada nesta janela.', 'Negotiation closed for this window.', 'Negociación cerrada en este mercado.')}
                              </small>
                            )}
                            {biddingOfferId === offer.id && canNegotiate && (
                              <form className="career-bid-form" onSubmit={(event) => submitBid(event, offer.id)}>
                                <label>
                                  {L('Taxa (R$)', 'Fee (BRL)', 'Traspaso (BRL)')}
                                  <input type="number" min={0} step={10000} value={bidFee} onChange={(event) => setBidFee(event.target.value)} />
                                </label>
                                <label>
                                  {L('Salário/mês', 'Wage/month', 'Salario/mes')}
                                  <input type="number" min={1000} step={1000} value={bidWage} onChange={(event) => setBidWage(event.target.value)} />
                                </label>
                                <div className="career-action-group career-bid-actions">
                                  <button type="submit" className="btn green mini">{L('Enviar proposta', 'Submit bid', 'Enviar oferta')}</button>
                                  <button type="button" className="btn ghost mini" onClick={() => setBiddingOfferId(null)}>{L('Cancelar', 'Cancel', 'Cancelar')}</button>
                                </div>
                              </form>
                            )}
                          </div>
                          <div className="career-action-group">
                            {canNegotiate && biddingOfferId !== offer.id && (
                              <button type="button" className="btn ghost mini" onClick={() => openBidForm(offer)}>
                                {negStatus === 'countered'
                                  ? L('Nova proposta', 'Counter', 'Contraoferta')
                                  : L('Propor', 'Make bid', 'Ofertar')}
                              </button>
                            )}
                            <button
                              type="button"
                              className="btn green mini"
                              disabled={!canSignMarketOffer(career, offer)}
                              onClick={() => onSignMarketOffer(offer.id)}
                            >
                              {negStatus === 'accepted'
                                ? L('Fechar negócio', 'Complete signing', 'Cerrar fichaje')
                                : negStatus === 'countered'
                                  ? L('Aceitar contraproposta', 'Accept counter', 'Aceptar contraoferta')
                                  : L('Contratar', 'Sign', 'Fichar')}
                            </button>
                          </div>
                        </article>
                      )
                    })}
                  </div>
                ) : (
                  <p className="career-note">{L('Busque ofertas para abrir a janela de pré-temporada.', 'Find players to open the pre-season transfer window.', 'Busca jugadores para abrir el mercado de pretemporada.')}</p>
                )}
              </section>

              {career.squad.length > 0 && (
                <section className="career-squad" aria-label={L('Elenco', 'Squad', 'Plantilla')}>
                  <h3>{L(`Elenco (${career.squad.length})`, `Squad (${career.squad.length})`, `Plantilla (${career.squad.length})`)}</h3>
                  <div className="career-table-scroll" role="region" aria-label={L('Elenco', 'Squad', 'Plantilla')} tabIndex={0}>
                    <table>
                      <thead><tr>
                        <th>{L('Jogador', 'Player', 'Jugador')}</th>
                        <th>{L('Pos.', 'Pos.', 'Pos.')}</th>
                        <th>OVR</th>
                        <th>{L('Idade', 'Age', 'Edad')}</th>
                        <th>{L('Pot.', 'Pot.', 'Pot.')}</th>
                        <th>{L('Valor', 'Value', 'Valor')}</th>
                        <th>{L('Salário/mês', 'Wage/month', 'Salario/mes')}</th>
                        <th>{L('Contrato', 'Contract', 'Contrato')}</th>
                      </tr></thead>
                      <tbody>
                        {career.squad.map((player) => (
                          <tr key={player.id}>
                            <th scope="row">{player.name}</th>
                            <td>{player.pos.join('/')}</td>
                            <td>{player.overall}</td>
                            <td>{player.age}</td>
                            <td>{player.potential}</td>
                            <td>{money(player.marketValue)}</td>
                            <td>{money(player.monthlyWage)}</td>
                            <td>
                              <div className="career-squad-row-actions">
                                <span className={player.contractYears <= 1 ? 'career-contract-expiring' : undefined}>
                                  {player.contractYears} {player.contractYears === 1 ? L('ano', 'year', 'año') : L('anos', 'years', 'años')}
                                </span>
                                <button
                                  type="button"
                                  className="btn ghost mini"
                                  disabled={player.contractYears >= 5 || career.status !== 'ready'}
                                  onClick={() => onRenewPlayer(player.id)}
                                >
                                  {player.contractYears >= 5
                                    ? L('Máximo', 'Maxed', 'Máximo')
                                    : L('Renovar +2', 'Renew +2', 'Renovar +2')}
                                </button>
                                <button
                                  type="button"
                                  className="btn ghost mini"
                                  disabled={!canSellCareerPlayer(career, player.id)}
                                  onClick={() => onSellPlayer(player.id)}
                                >
                                  {L('Vender', 'Sell', 'Vender')}
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}

              {career.squad.length < MIN_CAREER_SQUAD_SIZE && (
                <p className="career-error" role="alert">
                  {L(
                    `Seu elenco está com ${career.squad.length} jogadores após saídas/aposentadorias. Contrate no mercado ou promova da base até completar pelo menos ${MIN_CAREER_SQUAD_SIZE} jogadores.`,
                    `Your squad has ${career.squad.length} players after departures/retirements. Sign players or promote from the academy to reach at least ${MIN_CAREER_SQUAD_SIZE}.`,
                    `Tu plantilla tiene ${career.squad.length} jugadores tras salidas/retiros. Ficha en el mercado o sube de la cantera hasta llegar a ${MIN_CAREER_SQUAD_SIZE}.`,
                  )}
                </p>
              )}

              <div className="career-actions">
                <button
                  type="button"
                  className="btn green"
                  disabled={career.squad.length < MIN_CAREER_SQUAD_SIZE}
                  onClick={career.status === 'drafting' ? onContinueDraft : onStartSeason}
                >
                  {L(`Iniciar Temporada ${career.seasonNumber}`, `Start Season ${career.seasonNumber}`, `Iniciar Temporada ${career.seasonNumber}`)} →
                </button>
                <button type="button" className="btn ghost" onClick={onDelete}>
                  {L('Apagar carreira', 'Delete career', 'Borrar carrera')}
                </button>
              </div>
            </>
          )}
        </section>
      )}
      <button type="button" className="btn ghost career-back" onClick={onHome}>{L('Voltar ao menu principal', 'Back to main menu', 'Volver al menú principal')}</button>
    </main>
  )
}

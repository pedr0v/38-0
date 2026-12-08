import { useState, type FormEvent } from 'react'
import { useAppShell } from '../../appShell'
import { SCOUT_MISSION_COST } from '../../career/clubLife'
import { careerCompetitionName, careerDivisionName } from '../../career/calendar'
import { monthlyWageBill } from '../../career/economy'
import { boardObjectiveLabel, formatCareerMoney as money, formatCareerNewsItem } from '../../career/format'
import { describePressEvent } from '../../career/interviews'
import { canSellCareerPlayer, canSignMarketOffer, MAX_CAREER_SQUAD_SIZE, type CareerOfferBid } from '../../career/market'
import { isCareerTransferWindowOpen, isEmergencyFreeAgentAllowed, SCOUT_MISSION_ROUNDS } from '../../career/matchday'
import { tacticalCohesionDelta } from '../../career/tactics'
import type {
  CareerCompetition,
  CareerMarketOffer,
  CareerPressChoiceId,
  CareerState,
  CareerTactics,
  ScoutSector,
  TacticalPressing,
  TacticalTempo,
  TrainingFocus,
  TrainingIntensity,
  TrainingPlan,
} from '../../career/types'
import type { PlayStyle } from '../../engine/sim'
import { L } from '../../i18n'
import { EnergyBadge, SeasonDialog } from '../LockerRoom'
import './CareerControls.css'
import './CareerSeasonDesk.css'

type DeskModal = 'squad' | 'training' | 'market' | 'youth' | 'news' | null

interface Props {
  career: CareerState
  competition?: CareerCompetition
  onRenewPlayer: (playerId: string) => void
  onSellPlayer: (playerId: string) => void
  onTrainingChange: (plan: TrainingPlan) => void
  onTacticsChange: (patch: Partial<Omit<CareerTactics, 'familiarity' | 'roles'>> & { roles?: Partial<CareerTactics['roles']> }) => void
  onSendScout: (sector: ScoutSector) => void
  onOpenScoutOffer: (reportId: string) => void
  onRefreshMarket: () => void
  onSubmitMarketBid: (offerId: string, bid: CareerOfferBid) => void
  onSignMarketOffer: (offerId: string) => void
  onPromoteYouth: (prospectId: string) => void
  onResolvePress: (choice: CareerPressChoiceId) => void
}

export function CareerSeasonDesk({
  career,
  competition,
  onRenewPlayer,
  onSellPlayer,
  onTrainingChange,
  onTacticsChange,
  onSendScout,
  onOpenScoutOffer,
  onRefreshMarket,
  onSubmitMarketBid,
  onSignMarketOffer,
  onPromoteYouth,
  onResolvePress,
}: Props) {
  const shell = useAppShell()
  const [modal, setModal] = useState<DeskModal>(null)
  const [scoutSector, setScoutSector] = useState<ScoutSector>('all')
  const [biddingOfferId, setBiddingOfferId] = useState<string | null>(null)
  const [bidFee, setBidFee] = useState('')
  const [bidWage, setBidWage] = useState('')

  const windowOpen = isCareerTransferWindowOpen(career.matchesPlayedInSeason)
  const emergencyOpen = !windowOpen && isEmergencyFreeAgentAllowed(career.squad)
  const wages = monthlyWageBill(career.squad)
  const press = career.pendingPress ? describePressEvent(career, career.pendingPress) : null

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

  const nextWindowHint = career.matchesPlayedInSeason < 18
    ? L(`Reabre na rodada 18 (faltam ${18 - career.matchesPlayedInSeason})`, `Reopens at match 18 (${18 - career.matchesPlayedInSeason} left)`, `Reabre en el partido 18 (faltan ${18 - career.matchesPlayedInSeason})`)
    : L('Reabre na intersafra', 'Reopens in offseason', 'Reabre en pretemporada')

  return (
    <section className="career-desk" aria-label={L('Gabinete do Manager', 'Manager Desk', 'Gabinete del Manager')}>
      <div className="career-desk-top">
        <div className="career-desk-title">
          <span className="career-desk-kicker">
            {competition ? careerCompetitionName(competition, career) : careerDivisionName(career.division, career.region)}
            {' · '}
            {L(`T${career.seasonNumber} · JOGO ${career.matchesPlayedInSeason + 1}`, `S${career.seasonNumber} · MATCH ${career.matchesPlayedInSeason + 1}`, `T${career.seasonNumber} · PARTIDO ${career.matchesPlayedInSeason + 1}`)}
          </span>
          <strong>{L('Gabinete FM', 'FM Manager Desk', 'Gabinete FM')} — {career.managerName}</strong>
        </div>
        <span className={`career-desk-window ${windowOpen ? 'is-open' : emergencyOpen ? 'is-warn' : 'is-closed'}`}>
          {windowOpen
            ? `🪟 ${L('Janela Aberta', 'Window Open', 'Mercado Abierto')}`
            : emergencyOpen
              ? `🚑 ${L('Emergência (Passe Livre)', 'Emergency Free Agents', 'Emergencia (Libres)')}`
              : `🔒 ${L('Janela Fechada', 'Window Closed', 'Mercado Cerrado')}`}
        </span>
      </div>

      <div className="career-desk-kpis">
        <div className="career-desk-kpi">
          <span>{L('Caixa · Verba trans.', 'Cash · Transfer budget', 'Caja · Presupuesto')}</span>
          <strong>{money(career.finances.cash)}</strong>
          <small>
            {L('Verba:', 'Budget:', 'Fichajes:')} {money(career.finances.transferBudget)}
            {career.lastMatchRevenue !== null && career.lastMatchRevenue > 0 && (
              <span className="career-desk-gate">
                {' · '}🎟 +{money(career.lastMatchRevenue)}
              </span>
            )}
          </small>
        </div>
        <div className="career-desk-kpi">
          <span>{L('Folha / Teto mensal', 'Wages / Cap', 'Salarios / Tope')}</span>
          <strong className={wages > career.finances.wageBudget ? 'is-danger' : undefined}>
            {money(wages)} / {money(career.finances.wageBudget)}
          </strong>
          <small>{L('fecha a cada 4 jogos', 'settled every 4 games', 'cada 4 partidos')}</small>
        </div>
        <div className="career-desk-kpi">
          <span>{L('Diretoria', 'Board', 'Directiva')}</span>
          <strong>{career.board.confidence}%</strong>
          <small>{boardObjectiveLabel(career.board.objective)}</small>
        </div>
        <div className="career-desk-kpi">
          <span>{L('Vestiário · Coesão', 'Morale · Cohesion', 'Moral · Cohesión')}</span>
          <strong>🔥 {career.morale}% · ⚙️ {career.tactics.familiarity}%</strong>
          <small>
            {L('Treino:', 'Training:', 'Entreno:')} {career.training.intensity === 'light'
              ? L('Leve', 'Light', 'Ligero')
              : career.training.intensity === 'intense'
                ? L('Intenso', 'Intense', 'Intenso')
                : L('Normal', 'Normal', 'Normal')}
          </small>
        </div>
      </div>

      <div className="career-desk-actions">
        <button type="button" className="btn ghost mini" onClick={() => setModal('squad')}>
          📋 {L(`Elenco & Contratos (${career.squad.length})`, `Squad & Contracts (${career.squad.length})`, `Plantilla y Contratos (${career.squad.length})`)}
        </button>
        <button type="button" className="btn ghost mini" onClick={() => setModal('training')}>
          🏋️ {L('Treino & Tática', 'Training & Tactics', 'Entreno y Táctica')}
        </button>
        <button type="button" className="btn ghost mini" onClick={() => setModal('market')}>
          🔭 {L('Olheiros & Mercado', 'Scouts & Market', 'Ojeadores y Mercado')}
          {(career.scouts.length > 0 || career.activeScoutMissions.length > 0) && (
            <span className="career-desk-pill">{career.scouts.length + career.activeScoutMissions.length}</span>
          )}
        </button>
        <button type="button" className="btn ghost mini" onClick={() => setModal('youth')}>
          🌱 {L('Base Sub-20', 'U-20 Academy', 'Cantera Sub-20')}
          {career.academy.length > 0 && <span className="career-desk-pill">{career.academy.length}</span>}
        </button>
        <button type="button" className="btn ghost mini" onClick={() => setModal('news')}>
          📰 {L('Bastidores', 'Club News', 'Noticias')}
          {career.news.length > 0 && <span className="career-desk-pill">{career.news.length}</span>}
        </button>
      </div>

      {/* 1. SQUAD & CONTRACTS MODAL */}
      {modal === 'squad' && (
        <SeasonDialog
          sheet="career_squad"
          titleId="career-squad-title"
          ariaLabel={L('Elenco e Contratos', 'Squad and Contracts', 'Plantilla y Contratos')}
          overlayClassName="career-desk-overlay"
          panelClassName="career-desk-modal"
          onClose={() => setModal(null)}
          closeOnBackdrop
        >
          <div className="career-desk-modal-head">
            <h3 id={shell ? 'career-squad-title' : undefined}>
              📋 {L(`Elenco Profissional (${career.squad.length}/${MAX_CAREER_SQUAD_SIZE})`, `Senior Squad (${career.squad.length}/${MAX_CAREER_SQUAD_SIZE})`, `Plantilla Profesional (${career.squad.length}/${MAX_CAREER_SQUAD_SIZE})`)}
            </h3>
            <button type="button" className="btn ghost mini career-desk-close" aria-label={L('Fechar', 'Close', 'Cerrar')} onClick={() => setModal(null)}>✕</button>
          </div>
          <p className="career-desk-hint">
            {L(
              'Jovens ganham XP a cada rodada (mais rápido com treino Intenso e minutos em campo) e sobem +1 OVR ao atingir 100 XP! Vendas ficam liberadas nas janelas abertas.',
              'Young players earn XP each matchday (faster with Intense training and match minutes) and gain +1 OVR at 100 XP! Sales are enabled during open transfer windows.',
              '¡Los jóvenes ganan XP cada jornada y suben +1 OVR al llegar a 100 XP! Las ventas se habilitan con el mercado abierto.',
            )}
          </p>
          <div className="career-table-scroll" role="region" aria-label={L('Elenco Profissional', 'Senior Squad', 'Plantilla Profesional')} tabIndex={0}>
            <table className="career-desk-table">
              <thead>
                <tr>
                  <th>{L('Jogador', 'Player', 'Jugador')}</th>
                  <th>{L('Pos', 'Pos', 'Pos')}</th>
                  <th>OVR</th>
                  <th>XP</th>
                  <th>{L('Id./Pot.', 'Age/Pot.', 'Ed./Pot.')}</th>
                  <th>⚡</th>
                  <th>{L('Salário', 'Wage', 'Salario')}</th>
                  <th>{L('Contrato / Ações', 'Contract / Actions', 'Contrato / Acciones')}</th>
                </tr>
              </thead>
              <tbody>
                {career.squad.map((p) => {
                  const xp = Math.round(p.xp ?? 0)
                  const maxedPot = p.overall >= p.potential || p.age > 31
                  return (
                    <tr key={p.id}>
                      <th scope="row">
                        {p.name}
                        {p.injuredGames > 0 && <span className="career-desk-flag"> 🚑{p.injuredGames}</span>}
                        {p.suspendedGames > 0 && <span className="career-desk-flag"> ⛔{p.suspendedGames}</span>}
                      </th>
                      <td>{p.pos.join('/')}</td>
                      <td><strong>{p.overall}</strong></td>
                      <td>
                        {maxedPot ? (
                          <small className="career-desk-muted">—</small>
                        ) : (
                          <div className="career-desk-xp" title={`${xp}/100 XP`}>
                            <div className="career-desk-xp-bar"><span style={{ width: `${Math.min(100, xp)}%` }} /></div>
                            <small>{xp}%</small>
                          </div>
                        )}
                      </td>
                      <td>{p.age} · {p.potential}</td>
                      <td><EnergyBadge fatigue={p.fatigue} /></td>
                      <td>{money(p.monthlyWage)}</td>
                      <td>
                        <div className="career-desk-row-btns">
                          <span className={p.contractYears <= 1 ? 'is-expiring' : undefined}>
                            {p.contractYears}a
                          </span>
                          <button
                            type="button"
                            className="btn ghost mini"
                            disabled={p.contractYears >= 5}
                            onClick={() => onRenewPlayer(p.id)}
                          >
                            {p.contractYears >= 5 ? L('Máx', 'Max', 'Máx') : L('+2 anos', '+2 yrs', '+2 años')}
                          </button>
                          <button
                            type="button"
                            className="btn ghost mini"
                            disabled={!canSellCareerPlayer(career, p.id)}
                            title={!windowOpen ? L('Aguarde a janela abrir para vender', 'Wait for open transfer window to sell', 'Espera al mercado abierto para vender') : undefined}
                            onClick={() => onSellPlayer(p.id)}
                          >
                            {L('Vender', 'Sell', 'Vender')}
                          </button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </SeasonDialog>
      )}

      {/* 2. TRAINING & TACTICS MODAL */}
      {modal === 'training' && (
        <SeasonDialog
          sheet="career_training"
          titleId="career-training-title"
          ariaLabel={L('Treino e Tática', 'Training and Tactics', 'Entrenamiento y Táctica')}
          overlayClassName="career-desk-overlay"
          panelClassName="career-desk-modal"
          onClose={() => setModal(null)}
          closeOnBackdrop
        >
          <div className="career-desk-modal-head">
            <h3 id={shell ? 'career-training-title' : undefined}>
              🏋️ {L('Rotina Semanal de Treino & Tática', 'Weekly Training & Tactics', 'Rutina de Entrenamiento y Táctica')}
            </h3>
            <button type="button" className="btn ghost mini career-desk-close" aria-label={L('Fechar', 'Close', 'Cerrar')} onClick={() => setModal(null)}>✕</button>
          </div>
          <p className="career-desk-hint">
            {L(
              'O plano escolhido roda automaticamente após cada partida: Leve recupera -10 de fadiga e sobe moral; Normal equilibra evolução e entrosamento; Intenso acelera o XP dos jovens (+5 de fadiga).',
              'Your chosen plan runs automatically after every match: Light restores -10 fatigue & boosts morale; Normal balances growth & cohesion; Intense accelerates youth XP (+5 fatigue).',
              'El plan se aplica tras cada partido: Ligero recupera -10 de fatiga y sube moral; Normal equilibra; Intenso acelera el XP juvenil (+5 fatiga).',
            )}
          </p>

          <div className="career-desk-form-grid">
            <label>
              {L('Foco de treino semanal', 'Weekly training focus', 'Enfoque semanal')}
              <select
                value={career.training.focus}
                onChange={(e) => onTrainingChange({ ...career.training, focus: e.target.value as TrainingFocus })}
              >
                <option value="balanced">{L('Equilibrado (+Entrosamento)', 'Balanced (+Familiarity)', 'Equilibrado (+Cohesión)')}</option>
                <option value="attack">{L('Ataque (+XP para atacantes)', 'Attack (+XP for forwards)', 'Ataque (+XP delanteros)')}</option>
                <option value="midfield">{L('Meio-campo (+XP para meias/volantes)', 'Midfield (+XP for midfielders)', 'Mediocampo (+XP medios)')}</option>
                <option value="defense">{L('Defesa (+XP para defensores/goleiros)', 'Defense (+XP for defenders)', 'Defensa (+XP defensas)')}</option>
              </select>
            </label>
            <label>
              {L('Carga / Intensidade', 'Workload / Intensity', 'Intensidad')}
              <select
                value={career.training.intensity}
                onChange={(e) => onTrainingChange({ ...career.training, intensity: e.target.value as TrainingIntensity })}
              >
                <option value="light">{L('Leve / Regenerativo (-10 fadiga, +moral)', 'Light / Recovery (-10 fatigue, +morale)', 'Ligero (-10 fatiga, +moral)')}</option>
                <option value="normal">{L('Normal (Equilíbrio ideal)', 'Normal (Balanced)', 'Normal (Equilibrado)')}</option>
                <option value="intense">{L('Intenso (+55% XP, +5 fadiga)', 'Intense (+55% XP, +5 fatigue)', 'Intenso (+55% XP, +5 fatiga)')}</option>
              </select>
            </label>
          </div>

          {career.lastTrainingReport.length > 0 && (
            <div className="career-desk-banner">
              📈 <strong>{L('Últimos aumentos de OVR:', 'Recent OVR level-ups:', 'Últimas subidas de OVR:')}</strong>{' '}
              {career.lastTrainingReport.map((r) => `${r.playerName} (${r.fromOverall} → ${r.toOverall})`).join(', ')}
            </div>
          )}

          <hr className="career-desk-sep" />

          <h4>{L('Instruções Táticas do Time', 'Team Tactical Instructions', 'Instrucciones Tácticas')}</h4>
          <div className="career-desk-form-grid">
            <label>
              {L('Postura', 'Mentality', 'Mentalidad')}
              <select
                value={career.tactics.style}
                onChange={(e) => onTacticsChange({ style: e.target.value as PlayStyle })}
              >
                <option value="defensive">{L('Defensivo', 'Defensive', 'Defensivo')}</option>
                <option value="balanced">{L('Equilibrado', 'Balanced', 'Equilibrado')}</option>
                <option value="offensive">{L('Ofensivo', 'Offensive', 'Ofensivo')}</option>
              </select>
            </label>
            <label>
              {L('Pressão sem bola', 'Pressing', 'Presión')}
              <select
                value={career.tactics.pressing}
                onChange={(e) => onTacticsChange({ pressing: e.target.value as TacticalPressing })}
              >
                <option value="low">{L('Bloco baixo (poupa energia)', 'Low block (saves energy)', 'Bloque bajo')}</option>
                <option value="normal">{L('Normal', 'Normal', 'Normal')}</option>
                <option value="high">{L('Pressão alta (exige mais físico)', 'High press (higher fatigue)', 'Presión alta')}</option>
              </select>
            </label>
            <label>
              {L('Ritmo de passes', 'Tempo', 'Ritmo')}
              <select
                value={career.tactics.tempo}
                onChange={(e) => onTacticsChange({ tempo: e.target.value as TacticalTempo })}
              >
                <option value="patient">{L('Cadenciado', 'Patient', 'Pausado')}</option>
                <option value="balanced">{L('Equilibrado', 'Balanced', 'Equilibrado')}</option>
                <option value="direct">{L('Vertical / Direto', 'Direct', 'Directo')}</option>
              </select>
            </label>
            <label>
              {L('Função da Defesa', 'Defense role', 'Rol defensa')}
              <select
                value={career.tactics.roles.defense}
                onChange={(e) => onTacticsChange({ roles: { defense: e.target.value as CareerTactics['roles']['defense'] } })}
              >
                <option value="solid">{L('Zaga firme (+ZAG/GOL)', 'Solid line (+CB/GK)', 'Defensa sólida')}</option>
                <option value="ball-playing">{L('Laterais construtores (+LD/LE)', 'Ball-playing fullbacks (+FB)', 'Laterales ofensivos')}</option>
              </select>
            </label>
            <label>
              {L('Função do Meio', 'Midfield role', 'Rol medio')}
              <select
                value={career.tactics.roles.midfield}
                onChange={(e) => onTacticsChange({ roles: { midfield: e.target.value as CareerTactics['roles']['midfield'] } })}
              >
                <option value="anchor">{L('Cão de guarda (+VOL)', 'Anchor DM (+DM)', 'Pivote defensivo')}</option>
                <option value="box-to-box">{L('Box-to-box', 'Box-to-box', 'Box-to-box')}</option>
                <option value="playmaker">{L('Meia armador (+MEI)', 'Playmaker (+AM)', 'Enganche')}</option>
              </select>
            </label>
            <label>
              {L('Função do Ataque', 'Attack role', 'Rol ataque')}
              <select
                value={career.tactics.roles.attack}
                onChange={(e) => onTacticsChange({ roles: { attack: e.target.value as CareerTactics['roles']['attack'] } })}
              >
                <option value="poacher">{L('Camisa 9 de área (+CA)', 'Poacher (+ST)', 'Rematador')}</option>
                <option value="wing-play">{L('Pontas abertos (+PD/PE)', 'Wing play (+RW/LW)', 'Extremos abiertos')}</option>
                <option value="pressing-forward">{L('Pressão na saída (+ATA)', 'Pressing forward (+FW)', 'Presión alta')}</option>
              </select>
            </label>
          </div>
          <p className="career-desk-hint">
            {L('Entrosamento tático atual:', 'Current tactical familiarity:', 'Cohesión táctica actual:')} <strong>{career.tactics.familiarity}%</strong>
            {tacticalCohesionDelta(career.tactics, career.morale) > 0 && ` · ${L('Bônus ativo de coesão (+1 OVR)', 'Active cohesion bonus (+1 OVR)', 'Bono activo (+1 OVR)')}`}
          </p>
        </SeasonDialog>
      )}

      {/* 3. SCOUTS & TRANSFER MARKET MODAL */}
      {modal === 'market' && (
        <SeasonDialog
          sheet="career_market"
          titleId="career-market-title"
          ariaLabel={L('Olheiros e Mercado', 'Scouting and Market', 'Ojeadores y Mercado')}
          overlayClassName="career-desk-overlay"
          panelClassName="career-desk-modal"
          onClose={() => setModal(null)}
          closeOnBackdrop
        >
          <div className="career-desk-modal-head">
            <h3 id={shell ? 'career-market-title' : undefined}>
              🔭 {L('Rede de Olheiros & Janela de Transferências', 'Scouting Network & Transfer Window', 'Red de Ojeadores y Mercado')}
            </h3>
            <button type="button" className="btn ghost mini career-desk-close" aria-label={L('Fechar', 'Close', 'Cerrar')} onClick={() => setModal(null)}>✕</button>
          </div>

          <section className="career-desk-block">
            <div className="career-desk-split">
              <div>
                <h4>{L('Enviar Olheiro', 'Dispatch Scout', 'Enviar Ojeador')}</h4>
                <p className="career-desk-hint">
                  {L(
                    `Custo: ${money(SCOUT_MISSION_COST)} · Relatório com 3 nomes chega em ${SCOUT_MISSION_ROUNDS} rodadas (disponível o ano todo).`,
                    `Cost: ${money(SCOUT_MISSION_COST)} · Report with 3 targets arrives in ${SCOUT_MISSION_ROUNDS} matches (available anytime).`,
                    `Costo: ${money(SCOUT_MISSION_COST)} · Informe con 3 nombres llega en ${SCOUT_MISSION_ROUNDS} partidos.`,
                  )}
                </p>
              </div>
              <div className="career-desk-inline-controls">
                <select value={scoutSector} onChange={(e) => setScoutSector(e.target.value as ScoutSector)}>
                  <option value="all">{L('Todos setores', 'All sectors', 'Todos')}</option>
                  <option value="GOL">{L('Goleiros', 'Goalkeepers', 'Porteros')}</option>
                  <option value="DEF">{L('Defensores', 'Defenders', 'Defensas')}</option>
                  <option value="MID">{L('Meio-campo', 'Midfielders', 'Medios')}</option>
                  <option value="ATT">{L('Atacantes', 'Forwards', 'Delanteros')}</option>
                </select>
                <button
                  type="button"
                  className="btn ghost mini"
                  disabled={career.finances.cash < SCOUT_MISSION_COST || career.activeScoutMissions.length >= 3}
                  onClick={() => onSendScout(scoutSector)}
                >
                  {L('Enviar missão', 'Send scout', 'Enviar misión')}
                </button>
              </div>
            </div>

            {career.activeScoutMissions.length > 0 && (
              <div className="career-desk-missions">
                {career.activeScoutMissions.map((m) => (
                  <span key={m.id} className="career-desk-mission-chip">
                    🧭 {L('Setor', 'Sector', 'Sector')} <strong>{m.sector}</strong> · {L(
                      `chega em ${m.roundsLeft} ${m.roundsLeft === 1 ? 'jogo' : 'jogos'}`,
                      `arrives in ${m.roundsLeft} ${m.roundsLeft === 1 ? 'match' : 'matches'}`,
                      `llega en ${m.roundsLeft} ${m.roundsLeft === 1 ? 'partido' : 'partidos'}`,
                    )}
                  </span>
                ))}
              </div>
            )}

            {career.scouts.length > 0 && (
              <div className="career-desk-cards">
                {career.scouts.map((report) => (
                  <article key={report.id} className="career-desk-item">
                    <div className="career-desk-item-details">
                      <strong>{report.player.name} · {L('Nota', 'Grade', 'Nota')} {report.grade}</strong>
                      <span>{report.player.pos.join('/')} · {report.player.age}a · OVR {report.player.overall} · Pot. {report.player.potential}</span>
                      <small>{L('Estimativa:', 'Est.:', 'Est.:')} {money(report.estimatedFee)} · {money(report.estimatedWage)}/{L('mês', 'mo', 'mes')}</small>
                    </div>
                    <button type="button" className="btn ghost mini" onClick={() => onOpenScoutOffer(report.id)}>
                      {L('Levar ao mercado', 'Add to targets', 'Negociar')}
                    </button>
                  </article>
                ))}
              </div>
            )}
          </section>

          <hr className="career-desk-sep" />

          <section className="career-desk-block">
            <div className="career-desk-split">
              <div>
                <h4>
                  {windowOpen
                    ? `🪟 ${L('Janela de Transferências ABERTA', 'Transfer Window OPEN', 'Mercado ABIERTO')}`
                    : `🔒 ${L('Janela de Transferências FECHADA', 'Transfer Window CLOSED', 'Mercado CERRADO')}`}
                </h4>
                <p className="career-desk-hint">
                  {windowOpen
                    ? L(
                        `Orçamento p/ transferências: ${money(career.finances.transferBudget)} · Aberta nas rodadas 0–6 e 18–24.`,
                        `Transfer budget: ${money(career.finances.transferBudget)} · Open during matches 0–6 and 18–24.`,
                        `Presupuesto fichajes: ${money(career.finances.transferBudget)} · Abierto en partidos 0–6 y 18–24.`,
                      )
                    : `${nextWindowHint}. ${L('Você pode preparar alvos via olheiros para atacar assim que abrir!', 'Scout targets now so you are ready when it opens!', '¡Ojea objetivos ahora para fichar cuando abra!')}`}
                </p>
              </div>
              <button
                type="button"
                className="btn ghost mini"
                disabled={!windowOpen && !emergencyOpen}
                onClick={onRefreshMarket}
              >
                {L('Atualizar lista', 'Refresh list', 'Actualizar lista')}
              </button>
            </div>

            {career.marketOffers.length > 0 ? (
              <div className="career-desk-cards">
                {career.marketOffers.map((offer) => {
                  const negStatus = offer.negotiation?.status ?? 'open'
                  const canNegotiate = windowOpen && negStatus !== 'rejected' && negStatus !== 'accepted'
                  const canSign = canSignMarketOffer(career, offer)
                  return (
                    <article key={offer.id} className="career-desk-item">
                      <div className="career-desk-item-main">
                        <strong>{offer.player.name}</strong>
                        <span>{offer.player.pos.join('/')} · {offer.player.age}a · OVR {offer.player.overall} · Pot. {offer.player.potential} ({offer.player.club} {offer.player.year})</span>
                        <small>
                          {offer.fee === 0 ? L('Passe livre', 'Free agent', 'Agente libre') : `${L('Passe', 'Fee', 'Pase')}: ${money(offer.fee)}`}
                          {' · '}
                          {money(offer.monthlyWage)}/{L('mês', 'mo', 'mes')}
                        </small>
                        {negStatus === 'countered' && (
                          <small className="career-desk-status">{L('Contraproposta na mesa!', 'Counter-offer on the table!', '¡Contraoferta recibida!')}</small>
                        )}
                        {negStatus === 'accepted' && (
                          <small className="career-desk-status is-ok">{L('Proposta aceita!', 'Bid accepted!', '¡Oferta aceptada!')}</small>
                        )}
                        {negStatus === 'rejected' && (
                          <small className="career-desk-status is-bad">{L('Negociação recusada.', 'Negotiation rejected.', 'Negociación rechazada.')}</small>
                        )}
                        {biddingOfferId === offer.id && canNegotiate && (
                          <form className="career-desk-bid-form" onSubmit={(e) => submitBid(e, offer.id)}>
                            <label>
                              {L('Passe (R$)', 'Fee (BRL)', 'Pase (BRL)')}
                              <input type="number" min={0} step={10000} value={bidFee} onChange={(e) => setBidFee(e.target.value)} />
                            </label>
                            <label>
                              {L('Salário/mês', 'Wage/mo', 'Salario/mes')}
                              <input type="number" min={1000} step={1000} value={bidWage} onChange={(e) => setBidWage(e.target.value)} />
                            </label>
                            <div className="career-action-group career-desk-bid-btns">
                              <button type="submit" className="btn green mini">{L('Enviar', 'Send', 'Enviar')}</button>
                              <button type="button" className="btn ghost mini" onClick={() => setBiddingOfferId(null)}>{L('Cancelar', 'Cancel', 'Cancelar')}</button>
                            </div>
                          </form>
                        )}
                      </div>
                      <div className="career-action-group">
                        {canNegotiate && biddingOfferId !== offer.id && (
                          <button type="button" className="btn ghost mini" onClick={() => openBidForm(offer)}>
                            {L('Negociar', 'Negotiate', 'Negociar')}
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn green mini"
                          disabled={!canSign}
                          onClick={() => onSignMarketOffer(offer.id)}
                        >
                          {L('Contratar', 'Sign', 'Fichar')}
                        </button>
                      </div>
                    </article>
                  )
                })}
              </div>
            ) : (
              <p className="career-desk-muted">
                {windowOpen
                  ? L('Clique em "Atualizar lista" ou traga relatórios dos olheiros para negociar.', 'Click "Refresh list" or bring scout reports to negotiate.', 'Pulsa "Actualizar lista" o usa informes de ojeadores.')
                  : L('Nenhum alvo na lista no momento.', 'No targets listed right now.', 'Sin objetivos listados por ahora.')}
              </p>
            )}
          </section>
        </SeasonDialog>
      )}

      {/* 4. YOUTH ACADEMY MODAL */}
      {modal === 'youth' && (
        <SeasonDialog
          sheet="career_youth"
          titleId="career-youth-title"
          ariaLabel={L('Categorias de Base Sub-20', 'U-20 Youth Academy', 'Cantera Sub-20')}
          overlayClassName="career-desk-overlay"
          panelClassName="career-desk-modal"
          onClose={() => setModal(null)}
          closeOnBackdrop
        >
          <div className="career-desk-modal-head">
            <h3 id={shell ? 'career-youth-title' : undefined}>
              🌱 {L('Categorias de Base (Sub-20)', 'Youth Academy (U-20)', 'Cantera (Sub-20)')}
            </h3>
            <button type="button" className="btn ghost mini career-desk-close" aria-label={L('Fechar', 'Close', 'Cerrar')} onClick={() => setModal(null)}>✕</button>
          </div>
          <p className="career-desk-hint">
            {L(
              'Você pode subir joias da base a qualquer momento da temporada para compor o elenco profissional! Jovens até 22 anos que entram em campo ganham bônus extra de XP (+12 XP por partida).',
              'Promote youth prospects at any point in the season! Players aged 22 or under who play matches earn a +12 XP development bonus.',
              '¡Puedes subir juveniles en cualquier momento de la temporada! Los menores de 22 años que juegan ganan +12 XP extra.',
            )}
          </p>
          {career.academy.length > 0 ? (
            <div className="career-desk-cards">
              {career.academy.map((prospect) => (
                <article key={prospect.id} className="career-desk-item">
                  <div className="career-desk-item-details">
                    <strong>{prospect.name}</strong>
                    <span>{prospect.pos.join('/')} · {prospect.age} {L('anos', 'yrs', 'años')} · OVR {prospect.overall} · Pot. {prospect.potential} ★</span>
                    <small>{L('Salário profissional:', 'Senior wage:', 'Salario profesional:')} {money(prospect.monthlyWage)}/{L('mês', 'mo', 'mes')}</small>
                  </div>
                  <button
                    type="button"
                    className="btn green mini"
                    disabled={career.squad.length >= MAX_CAREER_SQUAD_SIZE}
                    onClick={() => onPromoteYouth(prospect.id)}
                  >
                    {L('Subir ao profissional', 'Promote to senior', 'Subir al primer equipo')}
                  </button>
                </article>
              ))}
            </div>
          ) : (
            <p className="career-desk-muted">
              {L('Todos os jovens desta fornada já subiram. Nova peneira chega na virada da temporada!', 'All prospects from this intake have been promoted. Next intake arrives next season!', '¡Todos los juveniles de esta camada ya subieron!')}
            </p>
          )}
        </SeasonDialog>
      )}

      {/* 5. CLUB NEWS & FINANCES MODAL */}
      {modal === 'news' && (
        <SeasonDialog
          sheet="career_news"
          titleId="career-news-title"
          ariaLabel={L('Bastidores e Notícias', 'Club Backstage & News', 'Vestuario y Noticias')}
          overlayClassName="career-desk-overlay"
          panelClassName="career-desk-modal"
          onClose={() => setModal(null)}
          closeOnBackdrop
        >
          <div className="career-desk-modal-head">
            <h3 id={shell ? 'career-news-title' : undefined}>
              📰 {L('Bastidores & Boletim Financeiro', 'Club News & Financial Bulletin', 'Noticias y Boletín Financiero')}
            </h3>
            <button type="button" className="btn ghost mini career-desk-close" aria-label={L('Fechar', 'Close', 'Cerrar')} onClick={() => setModal(null)}>✕</button>
          </div>
          {career.news.length > 0 ? (
            <ul className="career-desk-news-list">
              {career.news.map((item) => (
                <li key={item.id}>
                  <span className="career-desk-news-tag">T{item.seasonNumber}</span>
                  <span>{formatCareerNewsItem(item)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="career-desk-muted">{L('Nenhuma manchete registrada ainda.', 'No club headlines yet.', 'Sin titulares registrados aún.')}</p>
          )}
        </SeasonDialog>
      )}

      {/* 6. AUTOMATIC PRESS CONFERENCE / DRESSING ROOM DILEMMA MODAL */}
      {press && (
        <SeasonDialog
          sheet="career_press"
          titleId="career-press-title"
          ariaLabel={press.kicker}
          overlayClassName="career-desk-overlay"
          panelClassName="career-desk-modal career-press-modal"
          closeOnBackdrop={false}
        >
          <div className="career-press-head">
            <div className="career-press-meta">
              <span className="career-desk-kicker">🎙️ {press.kicker}</span>
              <span className="career-press-outlet">{press.outlet}</span>
            </div>
            <h3 id={shell ? 'career-press-title' : undefined}>{press.headline}</h3>
            <p>{press.question}</p>
          </div>
          <div className="career-press-choices">
            {press.choices.map((c) => (
              <button
                key={c.id}
                type="button"
                className="career-press-choice"
                onClick={() => onResolvePress(c.id)}
              >
                <span className="career-press-stance">{c.stance}</span>
                <strong>{c.label}</strong>
                <small>{c.hint}</small>
              </button>
            ))}
          </div>
        </SeasonDialog>
      )}
    </section>
  )
}

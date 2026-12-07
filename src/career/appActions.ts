import type { Dispatch, SetStateAction } from 'react'
import { LEGACY_CATALOG_REVISION } from '../../supabase/functions/_shared/catalogRevision'
import { confirmThen } from '../confirm'
import type { Squad } from '../data/types'
import type { DraftState, PickedPlayer, RosterDraftState } from '../engine/draft'
import { ENGINE_VERSION } from '../engine/engineVersion'
import { rngState, type Rng } from '../engine/rng'
import type { RosterPlayer } from '../engine/roster'
import type { SeasonState } from '../engine/season'
import type { XIEntry } from '../engine/sim'
import type { TeamInfo } from '../engine/team'
import type { L } from '../i18n'
import { ImpactStyle, nativeImpact } from '../nativeFeedback'
import { formatSaveTimestamp, saveGame, type SaveData } from '../persistence'
import type { GameConfig } from '../screens/Home'
import type { CareerDraftState } from './careerDraft'
import type { CareerOfferBid } from './market'
import type { CareerDivision, CareerPressChoiceId, CareerRegion, CareerState, CareerTactics, ScoutSector, TrainingPlan } from './types'

type Set<T> = Dispatch<SetStateAction<T>>
type Guard = () => boolean

interface CareerAppState {
  auth: { userId: string | null; paid: boolean }
  storageOwner: string | null | undefined
  config: GameConfig | null
  season: SeasonState | null
  roster: RosterPlayer[]
  savedLineup: (number | null)[] | undefined
  career: CareerState | null
  careerDraft: CareerDraftState | null
  careerDraftPool: readonly Squad[] | null
  allocateSoloCatalogRevision: (league: GameConfig['league'], stars: boolean) => GameConfig['catalogRevision']
  acquireStart: () => (() => void) | null
  isSeasonCompleted: (key: string) => boolean
  markSeasonCompleted: (key: string) => void
  careerOwnerGuard: () => Guard
  careerNavigationGuard: () => Guard
  restoreSavedGame: (save: SaveData, owner: string | null, stillCurrent: Guard) => Promise<boolean>
  navigateToScreen: (screen: 'draft' | 'season' | 'careerHub', options?: { careerRun?: boolean; replace?: boolean }) => void
  trackSeasonStart: (config: GameConfig) => void
  translate: typeof L
  setConfig: Set<GameConfig | null>
  setDraft: Set<DraftState | null>
  setRosterDraft: Set<RosterDraftState | null>
  setSeason: Set<SeasonState | null>
  setRoster: Set<RosterPlayer[]>
  setPicks: Set<PickedPlayer[]>
  setUserXI: Set<XIEntry[]>
  setUserTeam: Set<TeamInfo | null>
  setSavedLineup: Set<(number | null)[] | undefined>
  setSavedWorldCupDraft: Set<DraftState | null>
  setRng: Set<Rng | null>
  setCareer: Set<CareerState | null>
  setCareerDraft: Set<CareerDraftState | null>
  setCareerDraftPool: Set<readonly Squad[] | null>
  setCareerError: Set<string | null>
  setCareerLineupRev: Set<number>
  setCareerAdvancePending: Set<boolean>
}

export function createCareerActions(careerApi: typeof import('./runtime'), state: CareerAppState) {
  const {
    auth, storageOwner, config, season, roster, savedLineup, career, careerDraft, careerDraftPool,
    allocateSoloCatalogRevision, acquireStart, isSeasonCompleted, markSeasonCompleted, careerOwnerGuard, careerNavigationGuard, restoreSavedGame,
    navigateToScreen, trackSeasonStart, translate: L, setConfig, setDraft, setRosterDraft, setSeason, setRoster,
    setPicks, setUserXI, setUserTeam, setSavedLineup, setSavedWorldCupDraft, setRng, setCareer,
    setCareerDraft, setCareerDraftPool, setCareerError, setCareerLineupRev, setCareerAdvancePending,
  } = state

  const handleCreateCareer = (details: { managerName: string; clubName: string; division: CareerDivision; region: CareerRegion }) => {
    setCareerError(null)
    const seed = (Date.now() >>> 0)
    const created = careerApi.createCareer({
      managerName: details.managerName,
      clubName: details.clubName,
      division: details.division,
      region: details.region,
      seed,
    })
    if (!careerApi.saveCareer(created, storageOwner)) {
      setCareerError(L('Não foi possível salvar a carreira neste dispositivo.', 'Could not save the career on this device.', 'No se pudo guardar la carrera en este dispositivo.'))
      return
    }
    setCareer(created)
  }

  const handleStartCareerSeason = async (startGame: (config: GameConfig) => Promise<void>) => {
    const active = career
    if (!active || active.status !== 'ready') return
    const ownerStillCurrent = careerNavigationGuard()
    if (!ownerStillCurrent()) return
    setCareerError(null)
    const { newGameSeed } = await import('../gameFlow')
    if (!ownerStillCurrent()) return
    const seed = newGameSeed()

    // Season 1 onboarding: open the 22-player Free-Choice Career Draft!
    if (active.squad.length < careerApi.MIN_CAREER_SQUAD_SIZE) {
      try {
        const gameCfg = careerApi.careerGameConfig(active, seed)
        const { loadCatalogPool } = await import('../catalogPools')
        const pool = await loadCatalogPool(gameCfg.league, false, ENGINE_VERSION, LEGACY_CATALOG_REVISION)
        if (!ownerStillCurrent()) return
        const nextCareerDraft = careerApi.startCareerPlayerDraft(pool, seed, auth.paid ? 4 : 3)
        const draftingCareer = careerApi.beginCareerSeasonDraft(active, seed)
        if (!careerApi.saveCareerDraft(nextCareerDraft, storageOwner) || !careerApi.saveCareer(draftingCareer, storageOwner)) {
          setCareerError(L('Não foi possível salvar o draft da carreira.', 'Could not save the career draft.', 'No se pudo guardar el draft de carrera.'))
          return
        }
        setCareerDraftPool(pool)
        setCareerDraft(nextCareerDraft)
        setCareer(draftingCareer)
        setConfig(gameCfg)
        setDraft(null)
        setRosterDraft(null)
        setSeason(null)
        navigateToScreen('draft', { careerRun: true })
      } catch {
        if (!ownerStillCurrent()) return
        setCareerError(L('Não foi possível carregar os elencos do draft.', 'Could not load draft squads.', 'No se pudieron cargar las plantillas del draft.'))
      }
      return
    }

    void startGame(careerApi.careerGameConfig(active, seed))
  }

  const restoreCareerSeason = async (active: CareerState, stillCurrent: () => boolean) => {
    const save = careerApi.resumableCareerSeason(active, storageOwner)
    return save?.config.careerId === active.id && save.config.seed === active.activeSeed
      && await restoreSavedGame(save, auth.userId, stillCurrent)
  }

  const handleContinueCareerSeason = async () => {
    if (!career || career.status !== 'in-season') return
    const stillCurrent = careerNavigationGuard()
    if (!stillCurrent()) return
    setCareerError(null)
    try {
      if (await restoreCareerSeason(career, stillCurrent) && stillCurrent()) {
        navigateToScreen('season', { careerRun: true })
        return
      }
    } catch (error: unknown) {
      if (stillCurrent()) console.warn('[career] Saved season could not be resumed', error)
    }
    if (!stillCurrent()) return
    setCareerError(L('O progresso desta temporada não está disponível. A carreira foi preservada; nenhum resultado será reiniciado.', 'This season checkpoint is unavailable. Your career is preserved; no results will be restarted.', 'El progreso de esta temporada no está disponible. Se conserva la carrera sin reiniciar resultados.'))
  }

  const ensureCareerDraftPool = async (region = career?.region): Promise<readonly Squad[]> => {
    if (careerDraftPool && careerDraftPool.length > 0) return careerDraftPool
    const ownerStillCurrent = careerOwnerGuard()
    const { loadCatalogPool } = await import('../catalogPools')
    const league = careerApi.careerLeaguePoolFor(region)
    const pool = await loadCatalogPool(league, false, ENGINE_VERSION, LEGACY_CATALOG_REVISION)
    if (ownerStillCurrent()) setCareerDraftPool(pool)
    return pool
  }

  const restoreCareerDraft = async (active: CareerState, saved: CareerDraftState, stillCurrent: () => boolean) => {
    if (active.activeSeed !== saved.seed) return false
    await ensureCareerDraftPool(active.region)
    if (!stillCurrent()) return false
    setCareerDraft(saved)
    setConfig(careerApi.careerGameConfig(active, saved.seed))
    setDraft(null)
    setRosterDraft(null)
    setSeason(null)
    return true
  }

  const handleContinueCareerDraft = async () => {
    if (!career || career.status !== 'drafting') return
    const stillCurrent = careerNavigationGuard()
    if (!stillCurrent()) return
    setCareerError(null)
    const saved = careerDraft ?? careerApi.loadCareerDraft(storageOwner)
    try {
      if (saved && await restoreCareerDraft(career, saved, stillCurrent) && stillCurrent()) {
        navigateToScreen('draft', { careerRun: true })
        return
      }
    } catch {
      if (!stillCurrent()) return
      setCareerError(L('Não foi possível carregar os elencos do draft.', 'Could not load draft squads.', 'No se pudieron cargar las plantillas del draft.'))
      return
    }
    if (!stillCurrent()) return
    setCareerError(L('O draft salvo não está disponível. A carreira foi preservada.', 'The saved draft is unavailable. Your career is preserved.', 'El draft guardado no está disponible. Se conserva la carrera.'))
  }

  const persistCareerDraft = (next: CareerDraftState) => {
    if (!careerApi.saveCareerDraft(next, storageOwner)) {
      setCareerError(L(
        'Não foi possível salvar o draft da carreira. Tente a ação novamente.',
        'Could not save the career draft. Try the action again.',
        'No se pudo guardar el draft de carrera. Vuelve a intentar la acción.',
      ))
      return
    }
    setCareerError(null)
    setCareerDraft(next)
  }

  const handlePickCareerDraftPlayer = async (playerId: string) => {
    if (!careerDraft) return
    const ownerStillCurrent = careerOwnerGuard()
    if (!ownerStillCurrent()) return
    const pool = await ensureCareerDraftPool()
    if (!ownerStillCurrent()) return
    const next = careerApi.pickCareerDraftPlayer(careerDraft, pool, playerId)
    if (next === careerDraft) return
    persistCareerDraft(next)
  }

  const handleRerollCareerDraft = async () => {
    if (!careerDraft) return
    const ownerStillCurrent = careerOwnerGuard()
    if (!ownerStillCurrent()) return
    const pool = await ensureCareerDraftPool()
    if (!ownerStillCurrent()) return
    const next = careerApi.rerollCareerDraftOptions(careerDraft, pool)
    if (next === careerDraft) return
    persistCareerDraft(next)
  }

  const handleFinishCareerDraft = async () => {
    if (!career || !careerDraft || !careerApi.isCareerDraftDone(careerDraft)) return
    const ownerStillCurrent = careerOwnerGuard()
    if (!ownerStillCurrent()) return
    const release = acquireStart()
    if (!release) return
    const owner = auth.userId
    try {
      void nativeImpact(ImpactStyle.Medium)
      const seed = career.activeSeed ?? careerDraft.seed
      const [{ buildSeasonFlow, buildUserTeam, engineVersionForNewGame, newMatchRng }, { autoPickLineup, lineupToXI }, { FORMATIONS }, pool] = await Promise.all([
        import('../gameFlow'),
        import('../engine/roster'),
        import('../engine/formations'),
        ensureCareerDraftPool(),
      ])
      if (!ownerStillCurrent()) return
      const request = careerApi.careerGameConfig(career, seed)
      const engineVersion = engineVersionForNewGame(request)
      const gameCfg: GameConfig = {
        ...request,
        paid: auth.paid,
        engineVersion,
        catalogRevision: engineVersion === 8
          ? allocateSoloCatalogRevision(request.league, false)
          : undefined,
      }
      const formation = FORMATIONS.find((f) => f.id === gameCfg.formationId) ?? FORMATIONS[0]
      const startedCareer = careerApi.startCareerSeason(career, seed)
      const draftWageCap = Math.max(
        startedCareer.finances.wageBudget,
        Math.round((careerApi.monthlyWageBill(careerDraft.picked) * 1.1) / 10_000) * 10_000,
      )
      const withSquad: CareerState = {
        ...startedCareer,
        squad: careerDraft.picked,
        finances: { ...startedCareer.finances, wageBudget: draftWageCap },
        academy: startedCareer.academy.length > 0 ? startedCareer.academy : careerApi.youthIntakeFor(startedCareer),
      }
      const activeCareer: CareerState = {
        ...withSquad,
        marketOffers: careerApi.generateCareerMarketOffers(withSquad, pool),
      }
      const matchRoster = careerApi.applyCareerMatchPrep(activeCareer.squad, activeCareer.tactics, activeCareer.morale)
      const lineup = autoPickLineup(matchRoster, formation)
      const xi = lineupToXI(matchRoster, lineup, formation)
      const team = buildUserTeam(gameCfg, xi)
      const built = await buildSeasonFlow(gameCfg, team, xi, null, null)
      if (!ownerStillCurrent()) return

      const liveRng = built.liveRng ?? newMatchRng()
      if (!saveGame({
        config: gameCfg,
        season: built.season,
        roster: matchRoster,
        picks: [],
        userXI: xi,
        userTeam: team,
        lineup,
        rngState: rngState(liveRng) ?? undefined,
        savedAt: formatSaveTimestamp(),
      }, owner) || !careerApi.saveCareer(activeCareer, owner)) {
        setCareerError(L('Não foi possível salvar o estado da carreira.', 'Could not save the career state.', 'No se pudo guardar el estado de la carrera.'))
        return
      }
      careerApi.clearCareerDraft(owner)
      setCareer(activeCareer)
      setCareerDraft(null)
      setConfig(gameCfg)
      setRoster(matchRoster)
      setPicks([])
      setUserXI(xi)
      setUserTeam(team)
      setSavedLineup(lineup)
      setSavedWorldCupDraft(null)
      setRng(() => liveRng)
      setSeason(built.season)
      navigateToScreen('season', { replace: true, careerRun: true })
    } finally {
      release()
    }
  }

  const syncLiveCareerRoster = (nextCareer: CareerState) => {
    if (nextCareer.status !== 'in-season' || config?.careerId !== nextCareer.id) return
    setRoster(careerApi.applyCareerMatchPrep(nextCareer.squad, nextCareer.tactics, nextCareer.morale))
  }

  const handleRenewCareerPlayer = (playerId: string) => {
    if (!career) return
    const renewed = careerApi.renewCareerPlayer(career.squad, career.finances, playerId)
    if (!renewed) {
      setCareerError(L('A folha salarial não comporta esse reajuste. Ajuste o elenco antes de renovar.', 'The wage budget cannot cover this raise. Adjust the squad before renewing.', 'El presupuesto salarial no cubre el aumento. Ajusta la plantilla antes de renovar.'))
      return
    }
    const next = { ...career, ...renewed, morale: careerApi.adjustMorale(career.morale, 3) }
    if (!careerApi.saveCareer(next, storageOwner)) {
      setCareerError(L('Não foi possível salvar a renovação.', 'Could not save the contract renewal.', 'No se pudo guardar la renovación del contrato.'))
      return
    }
    setCareer(next)
    syncLiveCareerRoster(next)
  }

  const handleCareerTrainingChange = (training: TrainingPlan) => {
    if (!career || (career.status !== 'ready' && career.status !== 'in-season')) return
    const next = { ...career, training }
    if (!careerApi.saveCareer(next, storageOwner)) return
    setCareer(next)
  }

  const handleRunCareerTrainingWeek = () => {
    if (!career || career.status !== 'ready') return
    const next = careerApi.runCareerTrainingWeek(career)
    if (!next) return
    if (!careerApi.saveCareer(next, storageOwner)) {
      setCareerError(L('Não foi possível salvar a semana de treino.', 'Could not save the training week.', 'No se pudo guardar la semana de entrenamiento.'))
      return
    }
    setCareer(next)
  }

  const handleCareerTacticsChange = (patch: Partial<Omit<CareerTactics, 'familiarity' | 'roles'>> & { roles?: Partial<CareerTactics['roles']> }) => {
    if (!career || (career.status !== 'ready' && career.status !== 'in-season')) return
    const next = { ...career, tactics: careerApi.updateCareerTactics(career.tactics, patch) }
    if (!careerApi.saveCareer(next, storageOwner)) return
    setCareer(next)
    if (career.status === 'in-season' && config?.careerId === career.id) {
      if (patch.style) setConfig((prev) => (prev ? { ...prev, style: next.tactics.style } : prev))
      setRoster(careerApi.applyCareerMatchPrep(next.squad, next.tactics, next.morale))
    }
  }

  const careerCatalogActionGuard = (expected: CareerState, ownerStillCurrent: () => boolean) => {
    // The catalog can arrive after another action has saved, or after this slot was deleted.
    const snapshot = JSON.stringify(expected)
    return () => ownerStillCurrent() && JSON.stringify(careerApi.loadCareer(storageOwner)) === snapshot
  }

  const handleRunScoutMission = async (sector: ScoutSector) => {
    if (!career) return
    const ownerStillCurrent = careerOwnerGuard()
    if (!ownerStillCurrent()) return
    if (career.status === 'in-season') {
      const queued = careerApi.startDelayedScoutMission(career, sector)
      if (!queued) {
        setCareerError(L('Caixa insuficiente ou limite de 3 missões simultâneas atingido.', 'Not enough cash or limit of 3 active scout missions reached.', 'Caja insuficiente o límite de 3 misiones activas alcanzado.'))
        return
      }
      if (careerApi.saveCareer(queued, storageOwner)) setCareer(queued)
      return
    }
    if (career.status !== 'ready') return
    const careerStillCurrent = careerCatalogActionGuard(career, ownerStillCurrent)
    try {
      const { loadCatalogPool } = await import('../catalogPools')
      const pool = await loadCatalogPool(careerApi.careerLeaguePoolFor(career.region), false, ENGINE_VERSION, LEGACY_CATALOG_REVISION)
      if (!careerStillCurrent()) return
      const next = careerApi.runCareerScoutMission(career, pool, sector)
      if (!next) {
        setCareerError(L('Caixa insuficiente para enviar o olheiro.', 'Not enough cash to send a scout.', 'Caja insuficiente para enviar al ojeador.'))
        return
      }
      if (!careerApi.saveCareer(next, storageOwner)) {
        setCareerError(L('Não foi possível salvar o relatório do olheiro.', 'Could not save the scout report.', 'No se pudo guardar el informe del ojeador.'))
        return
      }
      setCareer(next)
    } catch {
      if (!careerStillCurrent()) return
      setCareerError(L('Os olheiros não estão disponíveis agora.', 'Scouting is unavailable right now.', 'Los ojeadores no están disponibles ahora.'))
    }
  }

  const handleOpenScoutedNegotiation = (reportId: string) => {
    if (!career || (career.status !== 'ready' && career.status !== 'in-season')) return
    const next = careerApi.openScoutedNegotiation(career, reportId)
    if (!next || !careerApi.saveCareer(next, storageOwner)) return
    setCareer(next)
  }

  const handlePromoteYouth = (prospectId: string) => {
    if (!career || (career.status !== 'ready' && career.status !== 'in-season')) return
    const next = careerApi.promoteYouthProspect(career, prospectId)
    if (!next) {
      setCareerError(L('A folha salarial ou o tamanho do elenco não permite promover esse jovem.', 'The wage budget or squad size does not allow this promotion.', 'El presupuesto salarial o el tamaño de la plantilla no permite promocionar a este joven.'))
      return
    }
    if (!careerApi.saveCareer(next, storageOwner)) {
      setCareerError(L('Não foi possível salvar a promoção.', 'Could not save the promotion.', 'No se pudo guardar la promoción.'))
      return
    }
    setCareer(next)
    syncLiveCareerRoster(next)
  }

  const handleRefreshCareerMarket = async () => {
    if (!career || (career.status !== 'ready' && career.status !== 'in-season') || career.squad.length < careerApi.MIN_CAREER_SQUAD_SIZE) return
    const ownerStillCurrent = careerOwnerGuard()
    if (!ownerStillCurrent()) return
    const careerStillCurrent = careerCatalogActionGuard(career, ownerStillCurrent)
    try {
      const { loadCatalogPool } = await import('../catalogPools')
      const pool = await loadCatalogPool(careerApi.careerLeaguePoolFor(career.region), false, ENGINE_VERSION, LEGACY_CATALOG_REVISION)
      if (!careerStillCurrent()) return
      const next = { ...career, marketOffers: careerApi.generateCareerMarketOffers(career, pool) }
      if (!careerApi.saveCareer(next, storageOwner)) {
        setCareerError(L('Não foi possível salvar as ofertas do mercado.', 'Could not save the market offers.', 'No se pudieron guardar las ofertas del mercado.'))
        return
      }
      setCareer(next)
    } catch {
      if (!careerStillCurrent()) return
      setCareerError(L('O mercado não está disponível agora. Tente novamente.', 'The transfer market is unavailable right now. Try again.', 'El mercado de fichajes no está disponible ahora. Inténtalo de nuevo.'))
    }
  }

  const handleSubmitCareerMarketBid = (offerId: string, bid: CareerOfferBid) => {
    if (!career) return
    const next = careerApi.submitCareerOfferBid(career, offerId, bid)
    if (!next) {
      setCareerError(L('Informe uma proposta válida (e certifique-se de que a janela está aberta).', 'Enter a valid offer (and make sure the transfer window is open).', 'Introduce una oferta válida (con el mercado abierto).'))
      return
    }
    if (!careerApi.saveCareer(next, storageOwner)) {
      setCareerError(L('Não foi possível salvar a negociação.', 'Could not save the negotiation.', 'No se pudo guardar la negociación.'))
      return
    }
    setCareer(next)
  }

  const handleSignCareerOffer = (offerId: string) => {
    if (!career) return
    const offer = career.marketOffers.find((entry) => entry.id === offerId)
    if (!offer || !careerApi.canSignMarketOffer(career, offer)) {
      setCareerError(L('Verifique orçamento, folha salarial, limite do elenco ou abertura da janela.', 'Check budget, wage cap, squad size, or transfer window status.', 'Revisa presupuesto, tope salarial, tamaño de plantilla o apertura del mercado.'))
      return
    }
    const next = careerApi.signCareerMarketOffer(career, offerId)
    if (!next || !careerApi.saveCareer(next, storageOwner)) {
      setCareerError(L('Não foi possível concluir a contratação.', 'Could not complete the signing.', 'No se pudo completar el fichaje.'))
      return
    }
    setCareer(next)
    syncLiveCareerRoster(next)
  }

  const handleSellCareerPlayer = (playerId: string) => {
    if (!career) return
    const removedIdx = career.squad.findIndex((p) => p.id === playerId)
    const next = careerApi.sellCareerPlayer(career, playerId)
    if (!next) {
      setCareerError(L('Para vender, a janela deve estar aberta e o elenco precisa manter ao menos 11 jogadores e 1 goleiro.', 'To sell, the transfer window must be open and the squad must keep at least 11 players and 1 goalkeeper.', 'Para vender, el mercado debe estar abierto y debes mantener al menos 11 jugadores y 1 portero.'))
      return
    }
    if (!careerApi.saveCareer(next, storageOwner)) {
      setCareerError(L('Não foi possível salvar a venda.', 'Could not save the sale.', 'No se pudo guardar la venta.'))
      return
    }
    setCareer(next)
    if (career.status === 'in-season' && config?.careerId === career.id && removedIdx >= 0) {
      setRoster(careerApi.applyCareerMatchPrep(next.squad, next.tactics, next.morale))
      setSavedLineup((prev) => prev?.map((v) => (v === removedIdx ? null : v !== null && v > removedIdx ? v - 1 : v)))
      setCareerLineupRev((r) => r + 1)
    }
  }

  const handleResolveCareerPress = (choice: CareerPressChoiceId) => {
    if (!career || !career.pendingPress) return
    const { career: next, formTargetName, formDelta } = careerApi.resolveCareerPressChoice(career, choice)
    if (!careerApi.saveCareer(next, storageOwner)) return
    setCareer(next)
    syncLiveCareerRoster(next)
    if (formDelta !== 0 && season && config?.careerId === next.id) {
      const nextForm = { ...season.playerForm }
      if (formTargetName) {
        nextForm[formTargetName] = Math.max(-3, Math.min(3, (nextForm[formTargetName] ?? 0) + formDelta))
      } else {
        for (const p of next.squad.slice(0, 6)) {
          nextForm[p.name] = Math.max(-3, Math.min(3, (nextForm[p.name] ?? 0) + formDelta))
        }
      }
      setSeason({ ...season, playerForm: nextForm })
    }
  }

  const handleDeleteCareer = () => {
    if (!career) return
    const owner = storageOwner
    const ownerStillCurrent = careerOwnerGuard()
    confirmThen({
      title: L(`Apagar a carreira no ${career.clubName}?`, `Delete the career at ${career.clubName}?`, `¿Borrar la carrera en ${career.clubName}?`),
      text: L('O histórico local será perdido.', 'Local career history will be lost.', 'Se perderá el historial local.'),
      danger: true, surface: 'career',
    }, () => {
      if (!ownerStillCurrent()) return
      careerApi.deleteCareer(owner)
      setCareerDraft(null)
      setCareer(null)
    })
  }

  const hydrateDraft = () => {
    if (!career || career.status !== 'drafting' || !careerDraft) return
    if (!config) setConfig(careerApi.careerGameConfig(career, career.activeSeed ?? careerDraft.seed))
    void ensureCareerDraftPool().catch(() => null)
  }

  const careerMatchOffset = config?.careerResults?.reduce((total, result) => total + result.matches, 0) ?? 0
  const careerCalendarEntries = career ? careerApi.careerCalendar(career) : []
  const activeCareerCompetition = config?.careerCompetition
  const nextCareerCompetition = activeCareerCompetition
    ? careerCalendarEntries[careerCalendarEntries.indexOf(activeCareerCompetition) + 1]
    : undefined
  const careerCompetitionDone = season !== null &&
    (season.phase === 'champion' || season.phase === 'eliminated' || season.phase === 'failed')
  const updateMatchdays = () => {
    if (!season || !config?.careerId || !career || career.id !== config.careerId || career.status !== 'in-season' ||
        career.activeSeed !== config.seed) return
    const startIdx = Math.max(0, career.matchesPlayedInSeason - careerMatchOffset)
    if (season.history.length <= startIdx) return

    const ownerStillCurrent = careerOwnerGuard()
    if (!ownerStillCurrent()) return
    let cancelled = false
    void (async () => {
      const targetLen = season.history.length
      const targetTotal = careerMatchOffset + targetLen
      const needsCatalog = career.activeScoutMissions.some((m) => m.roundsLeft <= targetLen - startIdx) ||
        (career.matchesPlayedInSeason < 18 && targetTotal >= 18)
      let pool: readonly Squad[] | undefined
      if (needsCatalog) {
        try {
          pool = await ensureCareerDraftPool()
        } catch {
          pool = undefined
        }
      }
      if (cancelled || !ownerStillCurrent()) return

      const playedIndices = new Set((savedLineup ?? []).filter((idx): idx is number => idx !== null))
      let updated = career
      for (let i = startIdx; i < targetLen; i++) {
        const m = season.history[i]
        const [gf, ga] = m.home ? [m.score.homeGoals, m.score.awayGoals] : [m.score.awayGoals, m.score.homeGoals]
        const recent = season.history.slice(Math.max(0, i - 2), i + 1).map((hm) => careerApi.userMatchOutcome(hm))
        updated = careerApi.advanceCareerMatchday(updated, {
          home: m.home,
          goalsFor: gf,
          goalsAgainst: ga,
          isKnockout: season.phase === 'playoffs' || m.pens !== undefined || m.aggregate !== undefined,
          recentResults: recent,
          playedIndices,
          seasonRoster: roster,
          catalogPool: pool,
        })
        if (updated.matchesPlayedInSeason === 18 && pool && pool.length > 0) {
          updated = { ...updated, marketOffers: careerApi.generateCareerMarketOffers(updated, pool) }
        }
      }
      if (careerApi.saveCareer(updated, storageOwner)) {
        setCareer(updated)
        setRoster(careerApi.applyCareerMatchPrep(updated.squad, updated.tactics, updated.morale))
      }
    })()
    return () => { cancelled = true }
  }

  const handleAdvanceCareerCompetition = async () => {
    if (!career || !config || !season || !careerCompetitionDone || !activeCareerCompetition || !nextCareerCompetition ||
        config.careerId !== career.id || career.status !== 'in-season' || config.seed === undefined ||
        career.activeSeed !== config.seed || career.matchesPlayedInSeason < careerMatchOffset + season.history.length) return
    const result = careerApi.careerCompetitionResult(activeCareerCompetition, season)
    if (!result) return
    const ownerStillCurrent = careerOwnerGuard()
    if (!ownerStillCurrent()) return
    const release = acquireStart()
    if (!release) return
    const owner = auth.userId
    setCareerAdvancePending(true)
    try {
      const [{ buildSeasonFlow, buildUserTeam, engineVersionForNewGame, newMatchRng }, { FORMATIONS }, { autoPickLineup, lineupToXI }] =
        await Promise.all([import('../gameFlow'), import('../engine/formations'), import('../engine/roster')])
      if (!ownerStillCurrent()) return
      const request = careerApi.careerGameConfig(career, config.seed, nextCareerCompetition, [...(config.careerResults ?? []), result])
      const engineVersion = engineVersionForNewGame(request)
      const gameCfg: GameConfig = {
        ...request,
        paid: config.paid,
        engineVersion,
        catalogRevision: engineVersion === 8
          ? allocateSoloCatalogRevision(request.league, false)
          : undefined,
      }
      const formation = FORMATIONS.find((item) => item.id === gameCfg.formationId) ?? FORMATIONS[0]
      const lineup = savedLineup?.length === formation.slots.length &&
        savedLineup.every((index) => index !== null && roster[index] !== undefined)
        ? savedLineup
        : autoPickLineup(roster, formation)
      const xi = lineupToXI(roster, lineup, formation)
      const team = buildUserTeam(gameCfg, xi)
      const built = await buildSeasonFlow(gameCfg, team, xi)
      if (!ownerStillCurrent()) return
      const nextSave: SaveData = {
        config: gameCfg,
        season: built.season,
        roster,
        picks: [],
        userXI: xi,
        userTeam: team,
        lineup,
        rngState: rngState(built.liveRng ?? newMatchRng()) ?? undefined,
        savedAt: formatSaveTimestamp(),
      }
      if (!saveGame(nextSave, owner)) throw new Error('career-competition-save-failed')
      await restoreSavedGame(nextSave, owner, ownerStillCurrent)
    } catch {
      if (ownerStillCurrent()) {
        setCareerError(L('Não foi possível abrir a próxima competição. Tente novamente.', 'Could not open the next competition. Try again.', 'No se pudo abrir la próxima competición. Inténtalo de nuevo.'))
      }
    } finally {
      setCareerAdvancePending(false)
      release()
    }
  }

  const completeSeason = () => {
    if (!config?.careerId || !season || !careerCompetitionDone || nextCareerCompetition) return
    if (!career || career.id !== config.careerId || career.status !== 'in-season' || config.seed === undefined ||
        career.activeSeed !== config.seed || career.matchesPlayedInSeason < careerMatchOffset + season.history.length) return
    const final = careerApi.careerCompetitionResult(activeCareerCompetition ?? 'league', season)
    if (!final) return
    const results = [...(config.careerResults ?? []), final]
    const leagueResult = results[0]
    const completionKey = `${career.id}:${config.seed}`
    if (isSeasonCompleted(completionKey)) return
    const next = careerApi.completeCareerSeason(career, {
      seed: config.seed,
      outcome: leagueResult.outcome,
      matches: careerMatchOffset + season.history.length,
      position: leagueResult.position ?? 20,
      ...(activeCareerCompetition ? { competitions: results } : {}),
      roster: career.squad.length >= careerApi.MIN_CAREER_SQUAD_SIZE ? career.squad : careerApi.mergeCareerRoster(career.seed, roster, career.squad),
    })
    if (!next || !careerApi.saveCareer(next, storageOwner)) {
      setCareerError(L('A temporada terminou, mas não foi possível salvar a carreira. Libere espaço no dispositivo e tente novamente.', 'The season ended, but the career could not be saved. Free some device storage and try again.', 'La temporada terminó, pero no se pudo guardar la carrera. Libera espacio en el dispositivo e inténtalo de nuevo.'))
      return
    }
    markSeasonCompleted(completionKey)
    setCareer(next)
    careerApi.clearCareerSeason(storageOwner)
    navigateToScreen('careerHub', { replace: true })
  }

  const resumeLocation = (stillCurrent: () => boolean) => {
    void (async () => {
      if (!stillCurrent()) return
      const active = careerApi.loadCareer(storageOwner) ?? null
      setCareer(active)
      try {
        if (active?.status === 'in-season') {
          if (await restoreCareerSeason(active, stillCurrent) && stillCurrent()) {
            navigateToScreen('season', { careerRun: true, replace: true })
            return
          }
        } else if (active?.status === 'drafting') {
          const saved = careerApi.loadCareerDraft(storageOwner)
          if (saved && await restoreCareerDraft(active, saved, stillCurrent) && stillCurrent()) {
            navigateToScreen('draft', { careerRun: true, replace: true })
            return
          }
        }
      } catch (error: unknown) {
        if (stillCurrent()) console.warn('[career] Saved game could not be resumed', error)
      }
      if (stillCurrent()) navigateToScreen('careerHub', { replace: true })
    })()
  }

  const startSavedSquad = async (gameCfg: GameConfig, ownerStillCurrent: () => boolean, minimumLoading: Promise<void>, replace: boolean) => {
    if (!gameCfg.careerId || gameCfg.seed === undefined) return false
    const { seed } = gameCfg
    const owner = auth.userId
    const storedCareer = careerApi.loadCareer(owner)
    const savedCareerSquad = storedCareer && storedCareer.id === gameCfg.careerId &&
      storedCareer.status === 'ready' && storedCareer.squad.length >= careerApi.MIN_CAREER_SQUAD_SIZE
      ? storedCareer
      : null

    if (!savedCareerSquad) return false
    const { buildSeasonFlow, buildUserTeam, newMatchRng } = await import('../gameFlow')
    const { autoPickLineup, lineupToXI } = await import('../engine/roster')
    const { FORMATIONS } = await import('../engine/formations')
    if (!ownerStillCurrent()) return true
    const formation = FORMATIONS.find((item) => item.id === gameCfg.formationId)!
    const { squad: trainedSquad, report: trainingReport } = careerApi.applyCareerTrainingDetailed(
      savedCareerSquad.squad,
      savedCareerSquad.training,
      savedCareerSquad.seed,
      savedCareerSquad.seasonNumber,
    )
    const careerRoster = trainedSquad.map((player) => ({
      ...player,
      yellowCards: 0,
      suspendedGames: 0,
      injuredGames: 0,
      fatigue: player.fatigue,
    }))
    const matchRoster = careerApi.applyCareerMatchPrep(careerRoster, savedCareerSquad.tactics, savedCareerSquad.morale)
    const lineup = autoPickLineup(matchRoster, formation)
    const xi = lineupToXI(matchRoster, lineup, formation)
    const team = buildUserTeam(gameCfg, xi)
    const built = await buildSeasonFlow(gameCfg, team, xi, null, null)
    if (!ownerStillCurrent()) return true
    await minimumLoading
    if (!ownerStillCurrent()) return true
    const activeCareer = careerApi.beginCareerSeasonFromSquad({
      ...savedCareerSquad,
      squad: careerRoster,
      lastTrainingReport: trainingReport.length > 0 ? trainingReport : savedCareerSquad.lastTrainingReport,
    }, seed)
    const liveRng = built.liveRng ?? newMatchRng()
    if (!saveGame({
      config: gameCfg,
      season: built.season,
      roster: matchRoster,
      picks: [],
      userXI: xi,
      userTeam: team,
      lineup,
      rngState: rngState(liveRng) ?? undefined,
      savedAt: formatSaveTimestamp(),
    }, owner) || !careerApi.saveCareer(activeCareer, owner)) {
      setCareerError(L('Não foi possível salvar o estado da carreira.', 'Could not save the career state.', 'No se pudo guardar el estado de la carrera.'))
      return true
    }
    setCareer(activeCareer)
    careerApi.clearCareerDraft(owner)
    setConfig(gameCfg)
    setRoster(matchRoster)
    setPicks([])
    setUserXI(xi)
    setUserTeam(team)
    setSavedLineup(lineup)
    setSavedWorldCupDraft(null)
    setRng(() => liveRng)
    setDraft(null)
    setRosterDraft(null)
    setSeason(built.season)
    trackSeasonStart(gameCfg)
    navigateToScreen('season', { replace, careerRun: true })
    return true
  }

  const saveStartedDraft = (gameCfg: GameConfig, seed: number) => {
    if (!gameCfg.careerId || career?.id !== gameCfg.careerId || career.status !== 'ready') return true
    const draftingCareer = careerApi.beginCareerSeasonDraft(career, seed)
    if (!careerApi.saveCareer(draftingCareer, auth.userId)) return false
    setCareer(draftingCareer)
    return true
  }

  const reportStartedDraftSaveFailure = () => setCareerError(L(
    'O draft começou, mas não foi possível salvar o estado da carreira.',
    'The draft started, but the career state could not be saved.',
    'El draft comenzó, pero no se pudo guardar el estado de la carrera.',
  ))

  const currentCareer = career && config?.careerId === career.id ? career : null
  const competitionLabel = currentCareer && activeCareerCompetition
    ? careerApi.careerCompetitionName(activeCareerCompetition, currentCareer)
    : undefined
  const nextCompetition = currentCareer && season && nextCareerCompetition && careerCompetitionDone
    ? {
        label: `${L('Próxima competição', 'Next competition', 'Próxima competición')} · ${careerApi.careerCompetitionName(nextCareerCompetition, currentCareer)}`,
        disabled: currentCareer.matchesPlayedInSeason < careerMatchOffset + season.history.length,
      }
    : undefined

  const clubActions = {
    onRenewPlayer: handleRenewCareerPlayer,
    onSellPlayer: handleSellCareerPlayer,
    onTrainingChange: handleCareerTrainingChange,
    onTacticsChange: handleCareerTacticsChange,
    onOpenScoutOffer: handleOpenScoutedNegotiation,
    onSubmitMarketBid: handleSubmitCareerMarketBid,
    onSignMarketOffer: handleSignCareerOffer,
    onPromoteYouth: handlePromoteYouth,
  }
  return {
    handleCreateCareer,
    handleStartCareerSeason,
    handleCareerTacticsChange,
    handleAdvanceCareerCompetition,
    activeCareerCompetition, nextCareerCompetition, careerCompetitionDone, careerMatchOffset, competitionLabel, nextCompetition,
    hydrateDraft, updateMatchdays, completeSeason, resumeLocation,
    startSavedSquad, saveStartedDraft, reportStartedDraftSaveFailure,
    hubProps: {
      ...clubActions,
      onContinueDraft: handleContinueCareerDraft,
      onContinueSeason: handleContinueCareerSeason,
      onRunTrainingWeek: handleRunCareerTrainingWeek,
      onRunScout: handleRunScoutMission,
      onRefreshMarket: handleRefreshCareerMarket,
      onDelete: handleDeleteCareer,
    },
    draftProps: {
      onPick: (id: string) => { void handlePickCareerDraftPlayer(id) },
      onReroll: () => { void handleRerollCareerDraft() },
      onFinish: () => { void handleFinishCareerDraft() },
    },
    deskProps: {
      ...clubActions,
      onSendScout: (sector: ScoutSector) => { void handleRunScoutMission(sector) },
      onRefreshMarket: () => { void handleRefreshCareerMarket() },
      onResolvePress: handleResolveCareerPress,
    },
  }
}

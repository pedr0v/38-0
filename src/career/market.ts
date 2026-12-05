import type { Squad } from '../data/types'
import { mulberry32, shuffle } from '../engine/rng'
import { adjustMorale, appendCareerNews } from './clubLife'
import { careerPlayersFromRoster, monthlyWageBill } from './economy'
import { isCareerTransferWindowOpen, isEmergencyFreeAgentAllowed } from './matchday'
import type { CareerMarketOffer, CareerPlayer, CareerState } from './types'

function rosterIdentity(squadId: string, name: string): string {
  return `${squadId}:${name}`.toLocaleLowerCase()
}

function rosterName(name: string): string {
  return name.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase().replace(/[^a-z0-9]/g, '')
}

const nearestTenThousand = (value: number) => Math.round(value / 10_000) * 10_000
const nearestThousand = (value: number) => Math.round(value / 1_000) * 1_000

export interface CareerOfferBid {
  fee: number
  monthlyWage: number
}

/** Build a small deterministic window from the public historical Brazilian squad pool. */
export function generateCareerMarketOffers(
  career: CareerState,
  squads: readonly Squad[],
  limit = 8,
): CareerMarketOffer[] {
  const ownedIds = new Set(career.squad.map((player) => rosterIdentity(player.squadId, player.name)))
  const ownedNames = new Set(career.squad.map((player) => rosterName(player.name)))
  const candidates = squads.flatMap((squad) => squad.players
    .filter((player) =>
      player.overall >= 60 &&
      !ownedIds.has(rosterIdentity(squad.id, player.name)) &&
      !ownedNames.has(rosterName(player.name)),
    )
    .map((player) => ({
      name: player.name,
      pos: player.pos,
      overall: player.overall,
      club: squad.club,
      year: squad.year,
      squadId: squad.id,
      legacy: player.facts.legado,
      yellowCards: 0,
      suspendedGames: 0,
      injuredGames: 0,
      fatigue: 0,
    })))
  if (!candidates.length) return []

  const windowSalt = career.matchesPlayedInSeason >= 18 ? 0x2c1b3c6d : 0
  const rng = mulberry32((career.seed ^ Math.imul(career.seasonNumber, 0x9e3779b1) ^ windowSalt) >>> 0)
  const byStrength = candidates.slice().sort((a, b) => b.overall - a.overall)
  const pots = [
    byStrength.filter((player) => player.overall < 70),
    byStrength.filter((player) => player.overall >= 70 && player.overall < 80),
    byStrength.filter((player) => player.overall >= 80),
  ].map((pot) => shuffle(pot, rng))
  const selected = [
    ...pots[0].slice(0, Math.ceil(limit * 0.25)),
    ...pots[1].slice(0, Math.ceil(limit * 0.5)),
    ...pots[2].slice(0, Math.max(1, Math.floor(limit * 0.25))),
  ]
  if (selected.length < limit) {
    const already = new Set(selected.map((player) => rosterIdentity(player.squadId, player.name)))
    selected.push(...shuffle(candidates.filter((player) => !already.has(rosterIdentity(player.squadId, player.name))), rng)
      .slice(0, limit - selected.length))
  }

  // Ensure a goalkeeper is available if the squad currently has none (e.g. after retirement/expiry).
  const needsKeeper = career.squad.length > 0 && !career.squad.some((player) => player.pos.includes('GOL'))
  if (needsKeeper && !selected.some((player) => player.pos.includes('GOL'))) {
    const keeper = shuffle(candidates.filter((player) => player.pos.includes('GOL')), rng)[0]
    if (keeper) selected[0] = keeper
  }

  const needsFreeAgents = career.squad.length > 0 && career.squad.length < 16
  const freeAgentSlots = needsFreeAgents ? Math.min(2, selected.length) : 0

  return careerPlayersFromRoster(career.seed ^ career.seasonNumber, selected.slice(0, limit)).map((player, index) => {
    const demand = 1.05 + rng() * 0.35
    const isFreeAgent = index < freeAgentSlots
    const fee = isFreeAgent ? 0 : nearestTenThousand(player.marketValue * demand)
    const monthlyWage = isFreeAgent
      ? Math.max(5_000, nearestThousand(player.monthlyWage * 0.7))
      : nearestThousand(player.monthlyWage * (1.05 + rng() * 0.15))
    return {
      id: `market:${career.seasonNumber}:${player.id}:${index}`,
      player,
      fee,
      monthlyWage,
      contractYears: Math.min(5, player.contractYears + 1),
      negotiation: {
        status: 'open',
        round: 0,
        askingFee: fee,
        askingWage: monthlyWage,
      },
    }
  })
}

export const MIN_CAREER_SQUAD_SIZE = 11
export const MAX_CAREER_SQUAD_SIZE = 25

function isMarketActiveForSigning(career: CareerState, offerFee: number): boolean {
  if (career.status === 'ready') return true
  if (career.status !== 'in-season') return false
  if (isCareerTransferWindowOpen(career.matchesPlayedInSeason)) return true
  return offerFee === 0 && isEmergencyFreeAgentAllowed(career.squad)
}

function isMarketActiveForNegotiationOrSale(career: CareerState): boolean {
  if (career.status === 'ready') return true
  return career.status === 'in-season' && isCareerTransferWindowOpen(career.matchesPlayedInSeason)
}

export function canSignMarketOffer(career: CareerState, offer: CareerMarketOffer): boolean {
  if (!isMarketActiveForSigning(career, offer.fee) || career.squad.length >= MAX_CAREER_SQUAD_SIZE) return false
  if (offer.negotiation?.status === 'rejected') return false
  if (career.squad.some((player) => player.id === offer.player.id || rosterName(player.name) === rosterName(offer.player.name))) return false
  if (offer.fee > career.finances.cash || offer.fee > career.finances.transferBudget) return false
  if (offer.fee === 0 && isEmergencyFreeAgentAllowed(career.squad)) return true
  return monthlyWageBill(career.squad) + offer.monthlyWage <= career.finances.wageBudget
}

export function submitCareerOfferBid(
  career: CareerState,
  offerId: string,
  bid: CareerOfferBid,
): CareerState | null {
  if (!isMarketActiveForNegotiationOrSale(career)) return null
  if (!Number.isFinite(bid.fee) || !Number.isFinite(bid.monthlyWage) || bid.fee < 0 || bid.monthlyWage <= 0) return null
  const index = career.marketOffers.findIndex((entry) => entry.id === offerId)
  if (index < 0) return null
  const offer = career.marketOffers[index]
  const current = offer.negotiation ?? {
    status: 'open' as const,
    round: 0,
    askingFee: offer.fee,
    askingWage: offer.monthlyWage,
  }
  if (current.status === 'rejected' || current.status === 'accepted') return null

  const bidFee = bid.fee === 0 ? 0 : nearestTenThousand(bid.fee)
  const bidWage = Math.max(1_000, nearestThousand(bid.monthlyWage))
  const feeRatio = current.askingFee === 0 ? 1 : bidFee / current.askingFee
  const wageRatio = current.askingWage === 0 ? 1 : bidWage / current.askingWage
  const nextRound = current.round + 1

  let updatedOffer: CareerMarketOffer
  if (feeRatio >= 0.96 && wageRatio >= 0.96) {
    updatedOffer = {
      ...offer,
      fee: bidFee,
      monthlyWage: bidWage,
      negotiation: {
        status: 'accepted',
        round: nextRound,
        askingFee: bidFee,
        askingWage: bidWage,
        lastBidFee: bidFee,
        lastBidWage: bidWage,
      },
    }
  } else if (current.round >= 2 || feeRatio < 0.75 || wageRatio < 0.8) {
    updatedOffer = {
      ...offer,
      negotiation: {
        ...current,
        status: 'rejected',
        round: nextRound,
        lastBidFee: bidFee,
        lastBidWage: bidWage,
      },
    }
  } else {
    const counterFee = current.askingFee === 0
      ? 0
      : Math.max(bidFee, nearestTenThousand(current.askingFee * 0.6 + bidFee * 0.4))
    const counterWage = Math.max(bidWage, nearestThousand(current.askingWage * 0.6 + bidWage * 0.4))
    updatedOffer = {
      ...offer,
      fee: counterFee,
      monthlyWage: counterWage,
      negotiation: {
        status: 'countered',
        round: nextRound,
        askingFee: counterFee,
        askingWage: counterWage,
        lastBidFee: bidFee,
        lastBidWage: bidWage,
      },
    }
  }

  const nextOffers = career.marketOffers.slice()
  nextOffers[index] = updatedOffer
  return { ...career, marketOffers: nextOffers }
}

export function canSellCareerPlayer(career: CareerState, playerId: string): boolean {
  if (!isMarketActiveForNegotiationOrSale(career) || career.squad.length <= MIN_CAREER_SQUAD_SIZE) return false
  const player = career.squad.find((entry) => entry.id === playerId)
  if (!player) return false
  if (player.pos.includes('GOL') && career.squad.filter((entry) => entry.pos.includes('GOL')).length <= 1) return false
  return true
}

export function signCareerMarketOffer(career: CareerState, offerId: string): CareerState | null {
  const offer = career.marketOffers.find((entry) => entry.id === offerId)
  if (!offer || !canSignMarketOffer(career, offer)) return null
  const player: CareerPlayer = {
    ...offer.player,
    monthlyWage: offer.monthlyWage,
    contractYears: offer.contractYears,
    yellowCards: 0,
    suspendedGames: 0,
    injuredGames: 0,
    fatigue: 0,
  }
  return {
    ...career,
    squad: [...career.squad, player],
    finances: {
      ...career.finances,
      cash: career.finances.cash - offer.fee,
      transferBudget: career.finances.transferBudget - offer.fee,
    },
    marketOffers: career.marketOffers.filter((entry) => entry.id !== offerId),
    morale: adjustMorale(career.morale, 3),
    news: appendCareerNews(career.news, {
      id: `news:${career.seasonNumber}:in:${player.id}:${career.news.length + 1}`,
      seasonNumber: career.seasonNumber,
      kind: 'transfer-in',
      subject: player.name,
      detail: `${offer.fee}`,
    }),
  }
}

export function sellCareerPlayer(career: CareerState, playerId: string): CareerState | null {
  if (!canSellCareerPlayer(career, playerId)) return null
  const player = career.squad.find((entry) => entry.id === playerId)!
  const fee = nearestTenThousand(player.marketValue * 0.65)
  const budgetShare = nearestTenThousand(fee * 0.75)
  const squad = career.squad.filter((entry) => entry.id !== playerId)
  return {
    ...career,
    squad,
    finances: {
      ...career.finances,
      cash: career.finances.cash + fee,
      transferBudget: Math.min(career.finances.cash + fee, career.finances.transferBudget + budgetShare),
    },
    morale: adjustMorale(career.morale, -4),
    news: appendCareerNews(career.news, {
      id: `news:${career.seasonNumber}:out:${player.id}:${career.news.length + 1}`,
      seasonNumber: career.seasonNumber,
      kind: 'transfer-out',
      subject: player.name,
      detail: `${fee}`,
    }),
  }
}

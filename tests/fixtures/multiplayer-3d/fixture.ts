import { DEFAULT_CLUB_IDENTITY } from '../../../src/clubIdentity'
import type { MultiplayerLiveFixture } from '../../../src/multiplayer'

export const fixture: MultiplayerLiveFixture = {
  id: 'fixture-final', homePlayerId: 'home', awayPlayerId: 'away',
  homeName: 'Northbank Athletic Club', awayName: 'Southridge Wanderers FC',
  homeGoals: 1, awayGoals: 1, duration: 120, winnerPlayerId: 'home',
  penaltyHomeGoals: 1, penaltyAwayGoals: 0,
  events: [{ minute: 42, team: 'home', scorer: 'Alex' }, { minute: 101, team: 'away', scorer: 'Sam' }],
  shootout: [{ team: 'home', taker: 'Alex', scored: true }, { team: 'away', taker: 'Sam', scored: false }],
}

export const broadcastProps = {
  fixture, clock: 101, clockLabel: '101′', duration: 120,
  final: false, shownKicks: 0, penaltyScore: { home: 0, away: 0 }, score: { home: 1, away: 1 },
  localizedRoundLabel: 'Final', localizedExitLabel: 'in the final', isFinal: true,
  hasMe: true, meId: 'away', perspectiveHome: false, mySide: 'away' as const,
  homeLabel: fixture.homeName, awayLabel: fixture.awayName, style: {}, incidentText: () => '',
}

export const white = { ...DEFAULT_CLUB_IDENTITY, kit: 'stripes' as const, kitPrimary: '#ffffff', kitSecondary: '#dddddd' }
export const green = { ...DEFAULT_CLUB_IDENTITY, kit: 'sash' as const, kitPrimary: '#00ff00', kitSecondary: '#006600' }

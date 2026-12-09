import type { MultiplayerLiveFixture } from './multiplayer'

export type GoalSound = 'roar' | 'groan'
type Side = 'home' | 'away'
type SoundFixture = Pick<MultiplayerLiveFixture, 'id' | 'events' | 'shootout'>

/**
 * Decides when the crowd reacts to the viewer's own match.
 *
 * On radio the roar or groan follows the room clock. While the 3D scene presents the match, the
 * broadcast holds each goal until the scene shows it, so the sound waits for the scene too: it
 * plays on the scene's reveal, once per goal, and shootout kicks wait until every goal before
 * them has been heard.
 */
export class MultiplayerGoalSounds {
  private round: string | null = null
  private heard = new Set<number>()
  private kicksHeard = 0
  private scene: string | null = null

  /** A new round, or a viewer arriving mid-round: what already happened is not announced. */
  begin(round: string, fixture: SoundFixture | undefined, clock: number, kicksShown: number) {
    if (round === this.round) return
    this.round = round
    this.heard = new Set()
    ;(fixture?.events ?? []).forEach((event, index) => { if (event.minute <= clock) this.heard.add(index) })
    this.kicksHeard = kicksShown
  }

  /** Goals the room clock crossed. None while the scene presents this match. */
  goalsOnClock(fixture: SoundFixture, mySide: Side, previous: number, clock: number): GoalSound[] {
    const scene = this.scene === fixture.id
    const sounds: GoalSound[] = []
    ;(fixture.events ?? []).forEach((event, index) => {
      if (event.minute <= previous || event.minute > clock || scene) return
      this.heard.add(index)
      sounds.push(event.team === mySide ? 'roar' : 'groan')
    })
    return sounds
  }

  /** Shootout kicks the room clock revealed. With the scene, they wait for its held goals. */
  kicksOnClock(fixture: SoundFixture, clock: number, previousKicks: number, kicksShown: number): GoalSound[] {
    if (kicksShown <= previousKicks) return []
    const scene = this.scene === fixture.id
    if (scene && this.goalsHeld(fixture, clock)) return []
    const start = scene ? Math.max(previousKicks, this.kicksHeard) : previousKicks
    this.kicksHeard = Math.max(this.kicksHeard, kicksShown)
    return (fixture.shootout ?? []).slice(start, kicksShown).map(kick => kick.scored ? 'roar' : 'groan')
  }

  /** The scene showed a goal of this match. */
  sceneGoal(fixture: SoundFixture, mySide: Side, index: number, clock: number, kicksShown: number): GoalSound[] {
    const event = fixture.events?.[index]
    const sounds: GoalSound[] = []
    if (event && !this.heard.has(index)) {
      this.heard.add(index)
      sounds.push(event.team === mySide ? 'roar' : 'groan')
    }
    return [...sounds, ...this.lastKick(fixture, clock, kicksShown)]
  }

  /**
   * The scene started or stopped presenting this match. When it stops (radio, a fallback, a hidden
   * page), the broadcast shows every held goal at once, so the crowd reacts once, to the latest.
   */
  scenePresenting(fixture: SoundFixture, mySide: Side, presenting: boolean, clock: number, kicksShown: number): GoalSound[] {
    if (presenting) {
      this.scene = fixture.id
      return []
    }
    if (this.scene !== fixture.id) return []
    this.scene = null
    let latest: Side | null = null
    for (const [index, event] of (fixture.events ?? []).entries()) {
      if (event.minute > clock || this.heard.has(index)) continue
      this.heard.add(index)
      latest = event.team
    }
    const sounds: GoalSound[] = latest ? [latest === mySide ? 'roar' : 'groan'] : []
    return [...sounds, ...this.lastKick(fixture, clock, kicksShown)]
  }

  private goalsHeld(fixture: SoundFixture, clock: number): boolean {
    return (fixture.events ?? []).some((event, index) => event.minute <= clock && !this.heard.has(index))
  }

  /** Kicks shown at once after held goals: one reaction, to the latest kick. */
  private lastKick(fixture: SoundFixture, clock: number, kicksShown: number): GoalSound[] {
    if (kicksShown <= this.kicksHeard || this.goalsHeld(fixture, clock)) return []
    const kick = fixture.shootout?.[kicksShown - 1]
    this.kicksHeard = kicksShown
    return kick ? [kick.scored ? 'roar' : 'groan'] : []
  }
}

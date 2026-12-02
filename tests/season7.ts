// The competitions of season 7 (supabase/functions/_shared/competitionLaunch.ts) open with engine
// v8. A test file about them, or about a screen that lists them, runs after that moment: it calls
// `beforeEach(openSeason7)`. Before the moment and the store-binary rule: tests/competition-launch.test.ts.
//
// The schedule is module state of src/engineSchedule.ts, so both helpers import it when they run: a
// test that calls vi.resetModules() opens the season again after it.

/** The server says that ENGINE_VERSION started long ago. */
export async function openSeason7(): Promise<void> {
  await noteStart('2026-01-01T03:00:00.000Z')
}

/** The server says that ENGINE_VERSION starts far ahead: the build still plays the previous version. */
export async function closeSeason7(): Promise<void> {
  await noteStart('2099-01-01T03:00:00.000Z')
}

async function noteStart(startsAt: string): Promise<void> {
  const [{ ENGINE_VERSION }, { noteServerEngineSchedule }] = await Promise.all([
    import('../src/engine/engineVersion'),
    import('../src/engineSchedule'),
  ])
  noteServerEngineSchedule({ version: ENGINE_VERSION, startsAt })
}

// The lock on the creation of a room (supabase/functions/_shared/multiplayerCreateLock.ts) starts and
// ends with the seasons. A screen test says which moment it is in, so that its answer does not
// change on the day a season starts: `beforeEach(() => setCreateLockClock(SEASON_7_EVE))`. Like the
// schedule above, the moment is module state: set it again after vi.resetModules().

/** The day before season 7: its seven competitions are Patrono rooms already, the Libertadores is a member room. */
export const SEASON_7_EVE = '2026-11-29T15:00:00.000Z'
/** A day of season 7: a Patrono creates the rooms of its seven competitions; the Libertadores is still a member room. */
export const SEASON_7_DAY = '2026-12-05T15:00:00.000Z'
/** A day of season 8: every creation follows the normal rule again. */
export const SEASON_8_DAY = '2026-12-26T15:00:00.000Z'

/** The lobby reads the lock at this moment; null gives it the clock back. */
export async function setCreateLockClock(moment: string | null): Promise<void> {
  const { setMultiplayerCreateLockNowForTests } = await import('../src/multiplayerCreateLock')
  setMultiplayerCreateLockNowForTests(moment === null ? null : Date.parse(moment))
}

// The Passport counts miles from season 7 on (src/multiplayerPass.ts). A screen with no server answer
// to read (the season help of the Ranking, the Passport of a visitor, the notice of the novelty in
// the notification center) follows the date: a test of one of them says its moment with
// `setPassNowForTests(Date.parse(SEASON_7_EVE))` from src/multiplayerPassLive, imported like the
// screen under test (statically, or from the new graph after vi.resetModules()).

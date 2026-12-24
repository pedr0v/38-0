// Server-authoritative Daily agenda.
//
// The anticheat argument this subsystem rests on: two app builds can disagree about what today's
// challenge is (publishing one curated duel re-indexes the fallback queue via scheduledDaysBefore),
// which yields two challenge_key values for one calendar day and lets the same person submit twice.
// The server's 422 stops that, at the cost of rejecting honest scores from stale builds.
//
// Publishing the agenda removes the disagreement. These tests pin the properties that make the
// replacement safe rather than merely different.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AGENDA_SKEW_NOTE,
  ENGINE_FINGERPRINT_NOTE,
  planTraceVerification,
} from '../supabase/functions/_shared/leaderboardVerifyPlan'

const root = resolve(import.meta.dirname, '..')
const read = (path: string) => readFileSync(resolve(root, path), 'utf8')

const supabaseMocks = vi.hoisted(() => ({ rpc: vi.fn(), getSupabase: vi.fn() }))
vi.mock('../src/lib/supabase', () => ({
  getSupabase: supabaseMocks.getSupabase,
  cloudEnabled: true,
}))

import {
  dailyAgendaConfirmed,
  dailyAgendaConflict,
  dailyAgendaEtag,
  loadDailyAgenda,
  resetDailyAgendaForTests,
} from '../src/dailyAgenda'

const ETAG = 'a'.repeat(64)

function agendaRow(slot: 'main' | 'extra', etag = ETAG) {
  return {
    challenge_date: '2026-08-06',
    slot,
    day_index: 51,
    daily_number: 51,
    pool: 'br',
    league: 'brasileirao',
    mode: 'roundRobin',
    formation_id: '4-3-3',
    style: 'balanced',
    seed: 12345,
    stars: false,
    encyclopedia: null,
    duel: null,
    etag,
  }
}

beforeEach(() => {
  resetDailyAgendaForTests()
  vi.clearAllMocks()
  supabaseMocks.getSupabase.mockResolvedValue({ rpc: supabaseMocks.rpc })
})

describe('daily agenda client', () => {
  it('carries the published etag once the server has answered', async () => {
    supabaseMocks.rpc.mockResolvedValue({ data: [agendaRow('main'), agendaRow('extra', 'b'.repeat(64))], error: null })

    const state = await loadDailyAgenda('2026-08-06')

    expect(state.status).toBe('published')
    expect(dailyAgendaConfirmed('main')).toBe(true)
    expect(dailyAgendaEtag('main', 51)).toBe(ETAG)
    expect(dailyAgendaEtag('extra', 51)).toBe('b'.repeat(64))
  })

  it('reports the agenda as unconfirmed when it fell back to the built-in one', async () => {
    // Unconfirmed, NOT blocked. The submission still goes up: the quota is day-scoped across pools
    // (0052_daily_challenge_extra_slot.sql), so a skew cannot produce two ranked entries anyway, and
    // withholding would break offline play that works today through the outbox. The server marks
    // such a row indeterminate:agenda-etag and accepts the score.
    for (const failure of [
      { data: null, error: { message: 'boom' } },
      { data: [], error: null },
    ]) {
      resetDailyAgendaForTests()
      supabaseMocks.rpc.mockResolvedValue(failure)
      const state = await loadDailyAgenda('2026-08-06')
      expect(state.status).toBe('fallback')
      expect(dailyAgendaConfirmed('main')).toBe(false)
      expect(dailyAgendaEtag('main', 51)).toBeNull()
    }
  })

  it('falls back rather than blocking the first paint on a slow network', async () => {
    // The Daily is computed during Home's render and used to be synchronous. A hung request must
    // cost a bounded pause, never a stuck boot.
    vi.useFakeTimers()
    try {
      supabaseMocks.rpc.mockReturnValue(new Promise(() => {}))
      const pending = loadDailyAgenda('2026-08-06')
      await vi.advanceTimersByTimeAsync(1600)
      const state = await pending
      expect(state).toEqual({ status: 'fallback', reason: 'timeout' })
      expect(dailyAgendaConfirmed('main')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('treats a missing cloud as fallback instead of throwing on boot', async () => {
    supabaseMocks.getSupabase.mockResolvedValue(null)
    await expect(loadDailyAgenda('2026-08-06')).resolves.toEqual({ status: 'fallback', reason: 'unavailable' })
    expect(dailyAgendaConfirmed('main')).toBe(false)
  })

  it('asks for the right day when the answer for the wrong one is what corrected the clock', async () => {
    supabaseMocks.rpc.mockImplementation(async (_name: string, { p_challenge_date }: { p_challenge_date: string }) => ({
      data: [{ ...agendaRow('main'), challenge_date: p_challenge_date, day_index: Number(p_challenge_date.slice(-2)) }],
      error: null,
    }))
    const wrongDay = loadDailyAgenda('2026-08-05')
    const sameDay = loadDailyAgenda('2026-08-05')
    const rightDay = loadDailyAgenda('2026-08-06')
    await Promise.all([wrongDay, sameDay, rightDay])
    expect(supabaseMocks.rpc.mock.calls.map(([, args]) => args.p_challenge_date)).toEqual(['2026-08-05', '2026-08-06'])
    expect(dailyAgendaEtag('main', 6)).toBe(ETAG)
  })

  it('ignores malformed rows rather than trusting a bad etag', async () => {
    supabaseMocks.rpc.mockResolvedValue({ data: [{ ...agendaRow('main'), etag: 'not-a-sha' }], error: null })
    const state = await loadDailyAgenda('2026-08-06')
    expect(state.status).toBe('fallback')
    expect(dailyAgendaConfirmed('main')).toBe(false)
  })
})

describe('the agenda client is actually wired in', () => {
  // This suite exists because the subsystem was once fully built and fully disconnected: the module
  // was imported by nothing, the etag was never sent, and the whole thing was a no-op that still
  // passed its own unit tests.
  it('loads the agenda through the shared Home snapshot for signed-in users', () => {
    const app = read('src/App.tsx')
    expect(app).toContain('loadDailyHomeSnapshot(')
    expect(app).toContain('loadDailyAgenda(')
    expect(read('src/screens/Home.tsx')).toContain('loadDailyHomeSnapshot(')
    expect(read('src/screens/Home.tsx')).not.toContain('loadDailyAgenda(')
  })

  it('keys the submitted etag on the submission own day, not on freshness', () => {
    const leaderboard = read('src/dailyLeaderboard.ts')
    expect(leaderboard).toContain('agendaEtag: etag')
    // The first version guarded on `engineVersion === ENGINE_VERSION`, which is not a freshness
    // test at all: an outbox entry queued yesterday by the same engine still passed it and attached
    // TODAY's etag to YESTERDAY's challenge_date. The server read that as skew and downgraded a
    // perfectly replayable score to permanently unverified.
    expect(leaderboard).toContain('challengeDayFromNumber(input.dailyNumber)')
    expect(leaderboard).not.toContain('engineVersion === ENGINE_VERSION')
  })

  it('refuses to start a run the server would not rank', () => {
    const home = read('src/screens/Home.tsx')
    expect(home).toContain('dailyHomeAgendaConflict(')
    expect(home).toContain('setDailyAgendaBlocked(true)')
    // Blocked BEFORE the attempt is charged, or the player loses a run for a versioning problem.
    const conflictIndex = home.indexOf('dailyHomeAgendaConflict(')
    const startIndex = home.indexOf('onStart({')
    expect(conflictIndex).toBeGreaterThan(-1)
    expect(conflictIndex).toBeLessThan(startIndex)
  })

  it('only blocks on a KNOWN disagreement, never on merely unverified', () => {
    // Offline and not-yet-loaded must fall through: the DB quota is day-scoped across pools, so a
    // skew cannot buy extra ranked entries, and blocking would regress offline play that works
    // today through the outbox.
    resetDailyAgendaForTests()
    const local = { pool: 'br', league: 'brasileirao', mode: 'roundRobin' }
    expect(dailyAgendaConflict('main', { dayIndex: 51, ...local })).toBe(false)
  })

  it('reports a conflict only when the published descriptor really differs', async () => {
    supabaseMocks.rpc.mockResolvedValue({ data: [agendaRow('main')], error: null })
    await loadDailyAgenda('2026-08-06')

    expect(dailyAgendaConflict('main', { dayIndex: 51, pool: 'br', league: 'brasileirao', mode: 'roundRobin' })).toBe(false)
    expect(dailyAgendaConflict('main', { dayIndex: 51, pool: 'en', league: 'english', mode: 'facup' })).toBe(true)
    // A slot with nothing published is not a conflict.
    expect(dailyAgendaConflict('extra', { dayIndex: 51, pool: 'en', league: 'english', mode: 'facup' })).toBe(false)
  })

  it('never reports a conflict against a row for a different day', async () => {
    // REGRESSION. Matching on the calendar date alone blocked the extra Daily for twelve hours of
    // every single day: between 03:00 and 15:00 UTC the extra slot is still on the previous day's
    // duel while the main slot has already rolled over, so the live challenge was compared against
    // the next day's published row and always disagreed. The same mismatch hit the main slot in any
    // session left open across 03:00, which pinned the boot row and killed the play button.
    //
    // A row for another day is not evidence of disagreement — it is the wrong row.
    supabaseMocks.rpc.mockResolvedValue({ data: [agendaRow('main'), agendaRow('extra', 'b'.repeat(64))], error: null })
    await loadDailyAgenda('2026-08-06')

    const totallyDifferent = { pool: 'en', league: 'english', mode: 'facup' }
    // Yesterday and tomorrow both say nothing, however different the descriptor looks.
    expect(dailyAgendaConflict('extra', { dayIndex: 50, ...totallyDifferent })).toBe(false)
    expect(dailyAgendaConflict('main', { dayIndex: 52, ...totallyDifferent })).toBe(false)
    // And the etag is withheld for a day it does not describe, so it cannot be attached to an
    // older submission and misread as skew.
    expect(dailyAgendaEtag('main', 50)).toBeNull()
    expect(dailyAgendaEtag('main', 51)).toBe(ETAG)
    // The real disagreement, on the matching day, still fires.
    expect(dailyAgendaConflict('main', { dayIndex: 51, ...totallyDifferent })).toBe(true)
  })
})

describe('agenda skew is fail-open, both at submit and in the cron', () => {
  it('leaves an agenda-skewed row alone instead of replaying it', () => {
    const trace = { formationId: '4-3-3', style: 'balanced', attempt: 1 }
    // The row carries a replayable trace at the current engine version — only the AGENDA differed.
    // Falling through would replay it against today's challenge and stamp verified = false on a
    // score the submit deliberately accepted.
    expect(planTraceVerification({ engineVersion: 5, trace }, AGENDA_SKEW_NOTE, 5))
      .toEqual({ action: 'leave', reason: 'agenda-skew' })
    expect(planTraceVerification(undefined, AGENDA_SKEW_NOTE, 5))
      .toEqual({ action: 'leave', reason: 'agenda-skew' })
    // The two skew axes stay distinct so the audit note says which one happened.
    expect(AGENDA_SKEW_NOTE).not.toBe(ENGINE_FINGERPRINT_NOTE)
  })

  it('shape-validates the etag so it cannot be used to skip verification', () => {
    const submit = read('supabase/functions/daily-challenge-submit/index.ts')
    // REGRESSION. The field was read with a bare `text(...)`, so ANY non-empty string that was not
    // the published etag set agendaSkew and skipped the deterministic replay entirely — a one-field
    // opt-out of anticheat. It now gets the same sha256 shape check as engineFingerprint.
    expect(submit).toContain('function agendaEtagText(')
    expect(submit).toContain('agendaEtagText(input.agendaEtag)')
    expect(submit).not.toContain('text(input.agendaEtag)')
  })

  it('only judges a client against the published agenda once that client has confirmed it', () => {
    const submit = read('supabase/functions/daily-challenge-submit/index.ts')
    // REGRESSION, and the one that defeated the whole feature. agendaSkew requires an etag, and a
    // build predating this feature never sends one — so the fail-open branch could not fire for an
    // actually-stale client, while identity WAS measured against the published descriptor. Old
    // clients were therefore rejected exactly as before, which is the problem this was meant to fix.
    // Now an etag-less client falls back to the bundle's own derivation: no better, no worse than
    // before, and the real cure for a stale native build is the OTA update.
    expect(submit).toContain('const agendaConfirmed = publishedAgenda !== null && clientAgendaEtag === publishedAgenda.etag')
    expect(submit).toContain('agendaConfirmed ? publishedAgenda.challenge : null')
  })

  it('validates identity and replays against the published descriptor', () => {
    const submit = read('supabase/functions/daily-challenge-submit/index.ts')
    // Threading the descriptor into BOTH is the point. Moving the agenda into a table while the
    // verifier still recomputes dailyChallengeFor from its own bundle just relocates the 422.
    expect(submit).toContain('validateDailyChallengeIdentity(row, authoritativeChallenge)')
    // The replay runs on the published descriptor when the etag is confirmed, and also when the
    // declared etag is one the server never published for the day (replayChallenge).
    expect(submit).toContain('let replayChallenge = authoritativeChallenge')
    expect(submit).toContain('replayChallenge = publishedAgenda.challenge')
    expect(submit).toContain('authoritativeChallenge: replayChallenge }')
    // A stale agenda skips the replay only while its etag is one the server published for that day.
    expect(submit).toContain("if (agendaStanding === 'published' || agendaStanding === 'unavailable') {")
    expect(submit).toContain('verifyNote = AGENDA_SKEW_NOTE')
    const begin = read('supabase/migrations/0103_daily_submit_rpc.sql')
    expect(submit).toContain("admin.rpc('begin_daily_challenge_submission'")
    expect(begin).toContain('from public.daily_agenda_for(v_date) agenda')
    expect(begin).toContain('public.claim_daily_challenge_replay(')
    // In the idempotency hash, conditionally, so outbox entries queued before the field existed
    // keep hashing the same.
    expect(submit).toContain('...(clientAgendaEtag ? { agendaEtag: clientAgendaEtag } : {})')
  })

  it('has the cron read the same published descriptor as the submit', () => {
    const verify = read('supabase/functions/leaderboard-verify/index.ts')
    const migration = read('supabase/migrations/0103_daily_submit_rpc.sql')
    expect(migration).toContain("'agenda', case when agenda.challenge_date is null")
    expect(verify).toContain('const agendaByScore = new Map(')
    expect(verify).toContain('authoritativeChallenge: agendaByScore.get(')
  })

  it('keeps the bundle verifier able to accept an authoritative descriptor', () => {
    const replay = read('src/engine/dailyReplay.ts')
    expect(replay).toContain('authoritative?: AuthoritativeDailyChallenge | null')
    expect(replay).toContain('const expected = authoritative ??')
    // The Deno shim is the only type surface the edge functions see.
    expect(read('supabase/functions/_shared/engineBundle.d.ts')).toContain('AuthoritativeDailyChallenge')
  })
})

describe('daily agenda migration', () => {
  const sql = read('supabase/migrations/0073_daily_agenda.sql')

  it('types every descriptor column and constrains the enums', () => {
    expect(sql).toContain("slot text not null check (slot in ('main', 'extra'))")
    expect(sql).toContain("check (pool in ('br', 'en', 'wc', 'lib', 'ch', 'euro', 'season', 'sbr', 'sen'))")
    expect(sql).toContain("check (style in ('defensive', 'balanced', 'offensive'))")
    expect(sql).toContain("etag text not null check (etag ~ '^[0-9a-f]{64}$')")
    expect(sql).toContain('primary key (challenge_date, slot)')
  })

  it('is publicly readable but service-role writable', () => {
    // A logged-out visitor sees today's duel on Home, so reads must be open; writes must not be.
    expect(sql).toContain('grant select on table public.daily_agenda to anon, authenticated')
    expect(sql).toContain('revoke execute on function public.publish_daily_agenda(jsonb) from public, anon, authenticated')
    expect(sql).toContain('grant execute on function public.publish_daily_agenda(jsonb) to service_role')
    expect(sql).toContain("raise exception 'service-role-only'")
  })

  it('never rewrites a day that has already opened', () => {
    // Players are mid-attempt against the descriptor they were served; changing it invalidates
    // their traces and their score.
    expect(sql).toContain("where a.challenge_date > (now() at time zone 'utc')::date")
  })
})

describe('agenda publisher', () => {
  const publisher = read('scripts/publish-daily-agenda.mjs')

  it('validates curated duels against the frozen replay pool, not the working tree', () => {
    // The deployed bundle and the uploaded snapshot can both lag the repo. A curated row naming a
    // squad the snapshot lacks makes resolveDailyDuel throw, which crashes Home and the draft.
    expect(publisher).toContain('replay-pools')
    expect(publisher).toContain('does not resolve against the frozen')
    expect(publisher).toContain('npm run replay-pools:upload')
    expect(publisher).toContain('refusing to publish')
  })

  it('hashes every field that changes what the player is asked to do', () => {
    for (const field of ['pool', 'league', 'mode', 'formation_id', 'style', 'seed', 'stars', 'encyclopedia', 'duel']) {
      expect(publisher).toContain(`${field}:`)
    }
  })

  it('starts from tomorrow so it cannot rewrite a live day', () => {
    expect(publisher).toContain('start.setUTCDate(start.getUTCDate() + 1)')
  })
})

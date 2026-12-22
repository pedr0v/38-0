import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import { abacatepayFallbackGrantKey } from '../supabase/functions/_shared/billing'
import {
  ENGINE_FINGERPRINT_NOTE,
  planTraceVerification,
  planVerificationBatch,
} from '../supabase/functions/_shared/leaderboardVerifyPlan'
import {
  applyVerificationVerdicts,
  fetchVerificationCandidates,
} from '../supabase/functions/_shared/leaderboardVerifyBatch'
import { catalogPoolPath, catalogPoolRef } from '../supabase/functions/_shared/catalogReplayPool'
import { LEGACY_CATALOG_REVISION } from '../supabase/functions/_shared/catalogRevision'
import { LEGACY_V8_DIGESTS } from '../supabase/functions/_shared/legacyCatalogV8.generated'
import { multiplayerReplayPoolPath } from '../supabase/functions/_shared/multiplayerAutoDrafts'
import { ENGINE_VERSION, SUPPORTED_ENGINE_VERSIONS } from '../src/engine/engineVersion'

const root = process.cwd()
const read = (path: string) => readFileSync(join(root, path), 'utf8')
const migration = () => read('supabase/migrations/0036_backend_security_integrity.sql')
const dailyRankingWindowsMigration = () => read('supabase/migrations/0046_daily_ranking_windows.sql')
const dailyExtraSlotMigration = () => read('supabase/migrations/0052_daily_challenge_extra_slot.sql')
const dailyEuroMigration = () => read('supabase/migrations/0065_daily_challenge_euro.sql')
const friendsAndDmsMigration = () => read('supabase/migrations/0088_friends_and_dms.sql')
const friendsPresenceMigration = () => read('supabase/migrations/0090_friends_presence.sql')
const dailySubmitRpcMigration = () => read('supabase/migrations/0103_daily_submit_rpc.sql')

describe('backend security boundary', () => {
  it('pins the Daily ranking windows and classic champion to sanitized public RPCs', () => {
    const sql = dailyRankingWindowsMigration()

    expect(sql.match(/security definer/g)).toHaveLength(2)
    expect(sql.match(/set search_path = public/g)).toHaveLength(2)
    expect(sql).toContain("date '2026-07-17' as era_start_sp")
    expect(sql).toContain('scores.challenge_date >= params.era_start_sp')
    expect(sql).toContain('scores.challenge_date < params.era_start_sp')
    expect(sql).toContain("date_trunc('week', now() at time zone 'America/Sao_Paulo')")
    expect(sql).toContain("date_trunc('month', now() at time zone 'America/Sao_Paulo')")
    expect(sql).toContain('revoke execute on function public.daily_challenge_overall_ranking(text, integer, uuid) from public;')
    expect(sql).toContain('grant execute on function public.daily_challenge_overall_ranking(text, integer, uuid) to anon, authenticated;')
    expect(sql).toContain('revoke execute on function public.daily_challenge_classic_champion() from public;')
    expect(sql).toContain('grant execute on function public.daily_challenge_classic_champion() to anon, authenticated;')
  })

  it('provisions safe profiles and removes browser-owned profile creation', () => {
    const sql = migration()
    expect(sql).toContain('create_safe_profile_after_signup')
    expect(sql).toContain('after insert on auth.users')
    expect(sql).toContain('insert into public.profiles (id)')
    expect(sql).toContain('drop policy if exists "profiles insert own"')
    expect(sql).toContain('revoke insert on table public.profiles from anon, authenticated')
  })

  it('removes multiplayer WAL publication and every browser base-table read', () => {
    const sql = migration()
    const friendsAndDmsSql = friendsAndDmsMigration()
    const friendsPresenceSql = friendsPresenceMigration()
    expect(sql).toContain("'multiplayer_rooms', 'multiplayer_players', 'multiplayer_chat_messages'")
    expect(sql).toContain("alter publication supabase_realtime drop table public.%I")
    expect(sql).toContain('revoke select on table public.multiplayer_rooms from anon, authenticated')
    expect(sql).toContain('revoke select on table public.multiplayer_players from anon, authenticated')
    expect(sql).toContain('revoke select on table public.multiplayer_chat_messages from anon, authenticated')
    expect(sql).toContain('revoke select on table public.multiplayer_results from anon, authenticated')
    expect(sql).not.toContain('create policy "multiplayer rooms public or participant read"')

    for (const table of ['friendships', 'user_blocks', 'direct_messages', 'dm_reads']) {
      expect(friendsAndDmsSql).toContain(`alter table public.${table} enable row level security`)
      expect(friendsAndDmsSql).toContain(`revoke all on table public.${table} from anon, authenticated`)
      expect(friendsAndDmsSql).toContain(`grant all on table public.${table} to service_role`)
    }
    for (const table of ['user_presence']) {
      expect(friendsPresenceSql).toContain(`alter table public.${table} enable row level security`)
      expect(friendsPresenceSql).toContain(`revoke all on table public.${table} from anon, authenticated`)
      expect(friendsPresenceSql).toContain(`grant all on table public.${table} to service_role`)
    }
  })

  it('makes Daily submission canonical, replay-bound, atomic and service-only', () => {
    const sql = migration()
    const batchSql = dailySubmitRpcMigration()
    const fn = read('supabase/functions/daily-challenge-submit/index.ts')
    expect(sql).toContain("new.challenge_key <> (new.challenge_date::text || ':' || new.pool)")
    expect(sql).toContain("new.daily_number <> (new.challenge_date - date '2026-06-16') + 1")
    expect(sql).toContain('revoke insert, update on table public.daily_challenge_scores from authenticated')
    expect(sql).toContain('revoke insert, update on table public.daily_challenge_traces from authenticated')
    expect(sql).toContain('create or replace function public.submit_daily_challenge_score')
    expect(sql).toContain('is_service_role and exact_stored_score')
    expect(sql).toContain('if v_current_exists and v_current.verified is false then')
    expect(sql).toContain('delete from public.daily_challenge_scores where id = v_current.id')
    expect(sql).toContain('scores.verified is distinct from false')
    expect(sql).toContain('create or replace function public.claim_daily_challenge_replay')
    expect(sql).toContain('v_recent_global >= 12 or v_recent_key >= 6')
    expect(sql).toContain('create table if not exists public.daily_challenge_submission_quota')
    expect(sql).toContain('submission id reused with different replay')
    expect(sql).toContain('create or replace function public.completed_daily_challenge_submission')
    expect(sql).toContain('jsonb_array_length(v_quota.submissions) >= v_submission_limit')
    expect(sql).toContain('create or replace function public.prune_daily_challenge_security_state')
    expect(batchSql).toContain('perform public.prune_daily_challenge_security_state(1000)')
    expect(batchSql).toContain("raise warning 'daily security-state prune failed: %'")
    expect(sql).toContain("scores.challenge_key <> (scores.challenge_date::text || ':' || scores.pool)")
    expect(fn).toContain('verifyDailyChallengeReplay')
    expect(fn).toContain('MAX_BODY_BYTES = 32 * 1024')
    expect(fn).toContain('Number(raw[1]) <= 63')
    expect(fn).toContain('p_request_fingerprint: requestFingerprint')
    expect(fn).toContain('text(input.expectedUserId) !== authData.user.id')
    expect(fn).toContain("admin.rpc('begin_daily_challenge_submission'")
    expect(batchSql).toContain('from public.completed_daily_challenge_submission(')
    expect(batchSql.indexOf('from public.completed_daily_challenge_submission('))
      .toBeLessThan(batchSql.indexOf('public.claim_daily_challenge_replay('))
    expect(fn).toContain('idempotent: true')
    expect(fn).not.toContain("'sbr', 'sen'")
    expect(fn).toContain("admin.rpc('submit_daily_challenge_score'")
    expect(fn).not.toContain('input.displayName')
    expect(fn).not.toContain('input.isMember')
  })

  it('serves the Daily compatibility probe publicly and without cache/auth/quota side effects', () => {
    const fn = read('supabase/functions/daily-challenge-submit/index.ts')
    const parsedInput = fn.indexOf('const input = record(parsedInput)')
    const probe = fn.indexOf("if (text(input.action) === 'client_probe') return clientProbeResponse(answeredEngineFingerprint)")
    const auth = fn.indexOf('const token = bearer(req)')
    const quota = fn.indexOf("admin.rpc('begin_daily_challenge_submission'")

    expect(fn).toContain("from '../../../src/clientBuild.ts'")
    expect(fn).toContain('clientBuildId: CLIENT_BUILD_ID')
    expect(fn).toContain("'Cache-Control': 'no-store, max-age=0'")
    expect(parsedInput).toBeGreaterThan(-1)
    expect(probe).toBeGreaterThan(parsedInput)
    expect(probe).toBeLessThan(auth)
    expect(probe).toBeLessThan(quota)
  })

  it('keeps Daily verification fail-open: only a proven replay contradiction rejects', () => {
    const fn = read('supabase/functions/daily-challenge-submit/index.ts')
    // A proven deterministic replay contradiction is the only verification rejection.
    expect(fn).toContain("error: 'replay-mismatch'")
    // Technical outcomes never bounce the submission: they commit with verified = null and an
    // audit note so leaderboard-verify can settle them later.
    expect(fn).not.toContain('replay-verifier-unavailable')
    expect(fn).not.toContain('replay-verifier-indeterminate')
    expect(fn).not.toContain('server-pool-unavailable')
    expect(fn).toContain("'indeterminate:replay-pool-unavailable'")
    expect(read('supabase/functions/_shared/dailyEngineVersionPolicy.ts')).toContain('indeterminate:engine-version-')
    expect(fn).toContain('indeterminate:${verification.reason}')
    expect(fn).toContain('p_verified: verified')
    expect(fn).toContain('p_verify_note: verifyNote')
    // A run of the other engine version, around the switch, skips the replay instead of being
    // rejected (tests/daily-engine-version.test.ts has the rule), and both the fingerprint and the
    // stored trace keep the engine version that actually recorded the trace.
    // The version a Daily is judged on is the one of its day (engine v8 starts on a day boundary).
    expect(fn).toContain('ruleDailyEngineVersion(clientEngineVersion, dailyDayIndex, dailyEngineVersion)')
    expect(fn).toContain('const dailyDayIndex = Math.floor(Date.parse(`${row.challenge_date}T00:00:00Z`) / DAY_MS)')
    expect(fn).toContain('const dailyVersion = dailyEngineVersion(dailyDayIndex)')
    expect(fn).toContain('engineVersion: clientEngineVersion')
    // The trace is kept under the version it can be replayed on: the declared one when the run was
    // accepted as a run of that version, else the version of the Daily's day.
    expect(fn).toContain("p_engine_version: versionRuling.action === 'accept-unverified' ? clientEngineVersion : dailyVersion,")
    // The pre-start build gate never retroactively rejects a completion that was already played.
    expect(fn).not.toContain('client-build-stale')
    // The RPC accepts unverified (null) commits and still refuses explicit rejections.
    const failOpen = read('supabase/migrations/0040_daily_submit_fail_open.sql')
    expect(failOpen).toContain('or p_verified is false')
    expect(failOpen).not.toContain('or p_verified is not true')
  })

  it('binds Daily Duel choice to replay, storage, global daily quota, and the public result RPC', () => {
    const sql = read('supabase/migrations/0045_daily_duel.sql')
    const submit = read('supabase/functions/daily-challenge-submit/index.ts')
    const verifier = read('supabase/functions/leaderboard-verify/index.ts')

    expect(sql).toContain('add column if not exists duel_side text')
    expect(sql).toContain("challenge_date >= date '2026-07-17' and duel_side in ('A', 'B')")
    expect(sql).toContain("p_duel_side is null or p_duel_side not in ('A', 'B')")
    expect(sql).toContain("p_trace->>'u' is distinct from p_duel_side")
    expect(sql).toContain('perform pg_advisory_xact_lock(hashtext(p_user_id::text), hashtext(v_quota_scope))')
    expect(sql).toContain("split_part(quota.challenge_key, ':', 1) = p_challenge_date::text")
    expect(sql).toContain('create or replace function public.daily_duel_result(p_day_index integer)')
    expect(sql).toContain('security definer\nset search_path = public')
    expect(sql).toContain('scores.verified is distinct from false')
    expect(sql).toContain('grant execute on function public.daily_duel_result(integer) to anon, authenticated')

    expect(submit).toContain("const TRACE_KEYS = new Set(['v', 'f', 's', 'a', 'e', 'u', 'd', 'w'])")
    expect(submit).toContain("trace.u !== 'A' && trace.u !== 'B'")
    expect(submit).toContain('trace.u !== duelSide')
    // Now validated against the published descriptor when the server has one, so a client on an
    // older agenda is judged against what was actually published instead of being rejected.
    expect(submit).toContain('validateDailyChallengeIdentity(row, authoritativeChallenge)')
    expect(submit).toContain('const replayInput = { ...row, duelSide }')
    expect(submit).toContain('verifyDailyChallengeReplay(\n          replayInput,')
    expect(submit).toContain('...(duelSide ? { duelSide } : {}),\n      ...score')
    expect(submit).toContain('p_duel_side: duelSide')
    expect(submit).toContain("'multi-brasileirao2026'")

    expect(verifier).toContain("duel_side: 'A' | 'B' | null")
    expect(verifier).toContain('duelSide: row.duel_side')
    expect(verifier).toContain("'multi-brasileirao2026'")
    expect(verifier).toContain('verifyDailyChallengeReplay(\n        replayRow(plan.row),\n        plan.trace,')
  })

  it('isolates the extra Daily slot while preserving default main-slot RPC behavior', () => {
    const sql = dailyExtraSlotMigration()
    const submit = read('supabase/functions/daily-challenge-submit/index.ts')

    expect(sql).toContain('begin;')
    expect(sql.trimEnd().endsWith('commit;')).toBe(true)
    expect(sql).toContain("new.challenge_date::text || ':' || new.pool || ':x'")
    expect(sql).toContain("submitted_extra_utc_date date := ((submitted_at - interval '15 hours') at time zone 'utc')::date")
    expect(sql).toContain("v_key text := coalesce(nullif(btrim(p_challenge_key), ''), v_main_key)")
    expect(sql).toContain("when v_is_extra_slot then p_challenge_date::text || ':x'")
    expect(sql).toContain("right(quota.challenge_key, 2) = ':x'")
    expect(sql).toContain("right(quota.challenge_key, 2) <> ':x'")
    expect(sql).toContain('drop function if exists public.daily_duel_result(integer)')
    expect(sql).toContain("p_slot text default 'main'")
    expect(sql).toContain("params.slot = 'main'")
    expect(sql).toContain("params.slot = 'x'")
    expect(sql).toContain('grant execute on function public.daily_duel_result(integer, text) to anon, authenticated')
    expect(sql).toContain('No daily_challenge_attempts_used replacement is needed')
    expect(sql).toContain('No pool CHECK change is needed')

    expect(submit).toContain('const EXTRA_ROLLOVER_MS = 15 * 60 * 60 * 1000')
    expect(submit).toContain('const requestedChallengeKey = text(input.challengeKey)')
    expect(submit).toContain("const isExtraSlot = row.challenge_key.endsWith(':x')")
    expect(submit).toContain('? challengeMs !== extraTodayUtcMs')
    expect(submit).toContain("...(isExtraSlot ? { p_challenge_key: row.challenge_key } : {})")

    // Engine-content skew is fail-open, exactly like engine-version skew: it may only route a
    // submission around the replay, never into a rejection, and only while it is a fingerprint the
    // server published (tests/daily-published-values.test.ts). A malformed fingerprint reads as absent.
    expect(submit).toContain('const fingerprintSkew = clientEngineFingerprint !== null && clientEngineFingerprint !== ENGINE_FINGERPRINT')
    expect(submit).toContain("} else if (fingerprintStanding === 'published' || fingerprintStanding === 'unavailable') {")
    expect(submit).toContain('verifyNote = ENGINE_FINGERPRINT_NOTE')
    expect(submit).toContain('/^[0-9a-f]{64}$/.test(value)')
    // The skew check sits inside the same fail-open ladder, never before the identity/quota gates.
    expect(submit).toContain("} else if (versionRuling.action === 'accept-unverified') {")
    // Binding the fingerprint into the idempotency hash keeps two engines' submissions distinct,
    // while the conditional spread preserves the hash of outbox entries queued before it existed.
    expect(submit).toContain('...(clientEngineFingerprint ? { engineFingerprint: clientEngineFingerprint } : {})')
  })

  it('never lets the verify cron downgrade an informative indeterminate audit note', () => {
    // A trace recorded by another engine version exists: the row stays untouched, keeping
    // its `indeterminate:engine-version-N` note as the diagnosis (fail-open, re-verifiable).
    expect(planTraceVerification({ engineVersion: 2, trace: { attempt: 1 } }, 'indeterminate:engine-version-2', 3))
      .toEqual({ action: 'leave', reason: 'engine-version-mismatch' })
    // Even with no note at all, an old-version trace is never mistaken for a missing one.
    expect(planTraceVerification({ engineVersion: 2, trace: { attempt: 1 } }, null, 3))
      .toEqual({ action: 'leave', reason: 'engine-version-mismatch' })
    // No trace and no informative note: `missing-trace` is the correct verdict (idempotent).
    expect(planTraceVerification(undefined, null, 3)).toEqual({ action: 'mark-missing-trace' })
    expect(planTraceVerification(undefined, 'missing-trace', 3)).toEqual({ action: 'mark-missing-trace' })
    // No trace but a specific submission-time note: the note is never overwritten.
    expect(planTraceVerification(undefined, 'indeterminate:replay-pool-unavailable', 3))
      .toEqual({ action: 'leave', reason: 'informative-note' })
    expect(planTraceVerification(undefined, 'indeterminate:engine-version-2', 3))
      .toEqual({ action: 'leave', reason: 'informative-note' })
    // A trace from the running engine version verifies normally, even over an old note.
    const trace = { formationId: '4-3-3', style: 'balanced', attempt: 1 }
    expect(planTraceVerification({ engineVersion: 3, trace }, 'indeterminate:replay-pool-unavailable', 3))
      .toEqual({ action: 'verify', trace })

    // Engine-content skew at the SAME version: the trace is replayable by this bundle's rules but
    // was produced by different engine code (a result-affecting edit without a version bump, or an
    // OTA bundle mid-rollout). The submit accepted it fail-open; the cron must not overturn that.
    expect(planTraceVerification({ engineVersion: 3, trace }, ENGINE_FINGERPRINT_NOTE, 3))
      .toEqual({ action: 'leave', reason: 'engine-fingerprint-mismatch' })
    // The note wins even with no stored trace, so a re-run cannot downgrade it to missing-trace.
    expect(planTraceVerification(undefined, ENGINE_FINGERPRINT_NOTE, 3))
      .toEqual({ action: 'leave', reason: 'engine-fingerprint-mismatch' })

    const batch = planVerificationBatch(
      [
        { challenge_key: '2026-09-02:wc', user_id: 'current', verify_note: null },
        { challenge_key: '2026-09-02:wc', user_id: 'missing', verify_note: null },
        { challenge_key: '2026-09-02:wc', user_id: 'stale', verify_note: 'indeterminate:engine-version-2' },
      ],
      [
        { challenge_key: '2026-09-02:wc', user_id: 'current', engine_version: 3, trace },
        { challenge_key: '2026-09-02:wc', user_id: 'stale', engine_version: 2, trace },
      ],
      [{ id: 'current', paid: true }],
      3,
    )
    expect(batch.map((verdict) => verdict.action)).toEqual(['replay', 'apply', 'leave'])
    expect(batch[0]).toMatchObject({ action: 'replay', profile: { id: 'current', paid: true }, trace })
    expect(batch[1]).toMatchObject({ action: 'apply', verified: null, verifyNote: 'missing-trace' })
    expect(batch[2]).toMatchObject({ action: 'leave', reason: 'engine-version-mismatch' })

    const fn = read('supabase/functions/leaderboard-verify/index.ts')
    // The cron routes every row through the plan and no longer hides other-version traces
    // behind a bundle-version filter on the trace query.
    expect(fn).toContain('planVerificationBatch')
    // Fingerprint-skewed rows stay out of the per-pool top-20 budget for the same reason.
    // Pinned as written (a template reference), so the note string keeps its single definition.
    const batchSql = dailySubmitRpcMigration()
    expect(batchSql).toContain("'indeterminate:engine-fingerprint'")
    expect(fn).not.toContain(".eq('engine_version', ENGINE_VERSION)")
    // Rows pinned to another engine version stay out of the per-pool top-20 budget.
    expect(batchSql).toContain("scores.verify_note not like 'indeterminate:engine-version-%'")
    expect(batchSql).toContain("'indeterminate:engine-version-' || p_engine_version::text")
    // One batch per engine version of the dates (the day v8 starts has a v7 yesterday).
    expect(fn).toContain('fetchVerificationCandidates(admin, versionDates, maxRows(), engineVersion)')
    expect(fn).toContain('const engineVersion = challengeDateEngineVersion(date)')
    expect(fn).toContain('applyVerificationVerdicts(admin, verdicts)')
    expect(fn).toContain("verify_note: 'indeterminate:replay-pool-unavailable'")
    expect(fn).toContain('verify_note: `indeterminate:${result.reason}`.slice(0, 160)')
  })

  it('keeps each verifier run to two database RPCs', async () => {
    const rpc = async (functionName: string) => ({
      data: functionName === 'daily_verify_candidates' ? [] : 0,
      error: null,
    })
    const client = { rpc: vi.fn(rpc) }

    const candidates = await fetchVerificationCandidates(client, ['2026-09-02'], 240, ENGINE_VERSION)
    await applyVerificationVerdicts(client, [])

    expect(candidates).toEqual([])
    expect(client.rpc).toHaveBeenCalledTimes(2)
    expect(client.rpc.mock.calls.map(([name]) => name)).toEqual([
      'daily_verify_candidates',
      'daily_apply_verdicts',
    ])
    expect(client.rpc).toHaveBeenNthCalledWith(1, 'daily_verify_candidates', {
      p_dates: ['2026-09-02'],
      p_limit: 240,
      p_engine_version: ENGINE_VERSION,
    })
    expect(client.rpc.mock.calls.length).toBeLessThanOrEqual(4)
  })

  it('derives multiplayer drafts and rounds on the server and isolates room sessions', () => {
    const fn = read('supabase/functions/multiplayer-room/index.ts')
    // The result rows of a finished room are built in a shared module (also used by the sweeper).
    const resultRows = read('supabase/functions/_shared/multiplayerResultRows.ts')
    const roomSession = read('supabase/functions/_shared/multiplayerRoomSession.ts')
    const sql = migration()
    expect(fn).toContain('buildAuthoritativeMultiplayerAutoDrafts')
    expect(fn).toContain('verifyMultiplayerDraftTrace')
    expect(fn).toContain('buildAuthoritativeMultiplayerLiveRound')
    expect(fn).toContain("body.speed === 'fast'")
    // Which pool file a room drafts from: the shell both room runtimes run.
    const autoDrafts = read('supabase/functions/_shared/multiplayerAutoDrafts.ts')
    expect(fn).toContain('const group = multiplayerReplayPoolGroup(room.competition)')
    expect(autoDrafts).toContain("if (key === 'worldcup') return 'multi-selecoes'")
    expect(autoDrafts).toContain('return `multi-${key}`')
    expect(fn).toContain('multiplayerReplayPoolCache.delete(key)')
    // A room plays the pool of its own engine version.
    expect(fn).toContain('const engineVersion = int(room.engine_version) ?? ENGINE_VERSION')
    // One cache entry per pool file, and never one for two files. A v8 room's entry is the
    // immutable object of the catalog pinned to the room (revision, group and content in its
    // path), and a v8 room without one reads nothing rather than the bare alias of its version.
    // Another generation keeps the file of its own version and group. The keys themselves are
    // compared in the next test.
    expect(fn).toContain('const selected = engineVersion === 8 ? ref === undefined ? roomCatalog(room, group) : ref : null')
    expect(fn).toContain('if (engineVersion === 8 && !selected) return Promise.resolve(null)')
    expect(fn).toContain('const key = selected?.path ?? multiplayerReplayPoolPath(group, engineVersion)')
    expect(fn).toContain('let cached = multiplayerReplayPoolCache.get(key)')
    expect(fn).toContain('multiplayerReplayPoolCache.set(key, cached)')
    expect(fn).not.toContain('const key = `${engineVersion}:${group}`')
    expect(roomSession).toContain("String(candidate.guest_token_hash ?? '') === guestTokenHash")
    expect(roomSession).toContain("throw new Error('session-owner-mismatch')")
    expect(fn).toContain('body._authUserId = actor.id')
    expect(fn).toContain('redactDraftSnapshot')
    // xi/average are wiped for non-viewers while drafting; draft_ops is stripped in every status.
    expect(fn).toContain('redacted.xi = null')
    expect(fn).toContain('redacted.average = null')
    expect(fn).toContain('delete redacted.draft_ops')
    // Spectators/get_room share the redaction, and every XI is public after the draft.
    expect(fn).toContain('return redactDraftSnapshot(snapshot, null)')
    expect(fn).toContain('simulationClaim: { round: expectedRound, token: claimToken, claimedAt: claimAt }')
    expect(fn).toContain("admin.rpc('merge_multiplayer_live_ready'")
    expect(fn).toContain("admin.rpc('reconcile_multiplayer_room_presence'")
    expect(fn).toContain(".rpc('complete_multiplayer_draft_initialization'")
    expect(fn).toContain("admin.rpc('rollback_multiplayer_draft_initialization'")
    expect(fn).toContain("admin.rpc('finalize_expired_multiplayer_draft'")
    expect(fn).toContain("admin.rpc('commit_multiplayer_draft_confirmation'")
    expect(fn).toContain("p_expected_round: expectedRound")
    expect(fn).toContain("throw new Error('draft-initializing')")
    expect(sql).toContain("v_room.settings ? 'draftInitialization'")
    expect(sql).toContain("p_now - interval '15 minutes'")
    expect(sql).toContain("settings = (coalesce(settings, '{}'::jsonb) - 'draftInitialization' - 'lobbyReadyAt')")
    expect(sql).toContain('create or replace function public.commit_multiplayer_draft_confirmation')
    expect(sql).toContain("v_room.settings ? 'simulationClaim'")
    expect(fn).toContain('PUBLIC_SPECTATOR_WINDOW_MAX_KEYS = 5000')
    expect(fn).not.toContain('average: int(body.average)')
    expect(sql).toContain('results.server_verified is true and results.engine_version >= 2')
    expect(resultRows).toContain('server_verified: true')
  })

  // multiplayerReplayPool keeps the pools an instance read under `selected?.path ??
  // multiplayerReplayPoolPath(group, engineVersion)` (pinned above). These are those keys, from the
  // functions that build them.
  it('keys the multiplayer pool cache by engine version, group and catalog revision', () => {
    const groups = Object.keys(LEGACY_V8_DIGESTS)
    expect(groups.length).toBeGreaterThanOrEqual(27)
    const otherRevision = 'v8-fixture-b'
    const otherHash = 'f'.repeat(64)
    const keys: string[] = []
    for (const group of groups) {
      const legacy = catalogPoolRef(group, LEGACY_CATALOG_REVISION)
      expect(legacy, group).toEqual({
        revision: LEGACY_CATALOG_REVISION,
        group,
        contentHash: LEGACY_V8_DIGESTS[group],
        path: catalogPoolPath(LEGACY_CATALOG_REVISION, group, LEGACY_V8_DIGESTS[group]),
      })
      keys.push(legacy!.path)
      // A second revision of the group has a key of its own, with other squads and with the very
      // squads of the first: a key without the revision would hand its rooms the pool read for A.
      keys.push(catalogPoolPath(otherRevision, group, otherHash), catalogPoolPath(otherRevision, group, legacy!.contentHash))
      // The same revision with other squads, too (a manifest edited in place).
      keys.push(catalogPoolPath(LEGACY_CATALOG_REVISION, group, otherHash))
      // A generation without catalogs: the file of its version and group. The v8 one is the alias
      // old functions read; no v8 room is cached under it.
      for (const engineVersion of SUPPORTED_ENGINE_VERSIONS) keys.push(multiplayerReplayPoolPath(group, engineVersion))
    }
    expect(keys).toHaveLength(groups.length * (4 + SUPPORTED_ENGINE_VERSIONS.length))
    expect(new Set(keys).size).toBe(keys.length)
    expect(catalogPoolPath(otherRevision, 'multi-english', otherHash)).toBe(`v8/revisions/${otherRevision}/multi-english-${otherHash}.json`)
    // No key at all for a revision or a group the function does not know: nothing to share.
    expect(catalogPoolRef('multi-english', otherRevision)).toBeNull()
    expect(catalogPoolRef('multi-unknown', LEGACY_CATALOG_REVISION)).toBeNull()
  })

  // Skipped in the public repository: it pins sentences of the private README.
  it.skip('documents the versioned multiplayer pool deployment prerequisite', () => {
    const docs = read('README.md')
    expect(docs).toContain('multi-brasileirao2026.json')
    expect(docs).toContain('multi-english.json')
    expect(docs).toContain('multi-champions.json')
    expect(docs).toContain('multi-libertadores.json')
    expect(docs).toContain('npm run replay-pools:upload')
    expect(docs).toContain('new drafts fail closed')
  })

  it('exports the full season replay closure and competition-scoped multiplayer pools', () => {
    const build = read('scripts/build-engine-bundle.mjs')
    const replay = read('src/engine/dailyReplay.ts')
    const season = replay.slice(replay.indexOf('season: ['), replay.indexOf("'multi-brasileirao': ["))
    // buildSeasonOpponents in engineBundle.entry.ts draws from every one of these groups; a
    // missing group throws MissingReplayPool and downgrades every season Daily to indeterminate.
    expect(season).toContain("{ league: 'brasileirao', mode: 'season' }")
    expect(season).toContain("{ league: 'english', mode: 'season' }")
    expect(replay).toContain("{ league, isCup: true }")
    expect(replay).toContain("{ league: continental, isCup: false }")
    expect(replay).toContain("{ league: 'wc2026', isCup: false }")
    expect(build).toContain("'multi-wc2026'")
    expect(build).toContain("'multi-english'")
    expect(replay).toContain("'multi-english': [{ league: 'english', mode: 'roundRobin' }]")
    expect(build).toContain("'multi-champions'")
    expect(build).toContain("'multi-libertadores'")
  })

  it('allows Euro Daily scores through the database and both Edge Function allowlists', () => {
    const migration = dailyEuroMigration()
    const submit = read('supabase/functions/daily-challenge-submit/index.ts')
    const batchSql = dailySubmitRpcMigration()

    expect(migration).toContain('drop constraint if exists daily_challenge_scores_pool_check')
    expect(migration).toContain("'lib', 'ch', 'euro', 'season'")
    expect(submit).toContain("new Set(['br', 'en', 'wc', 'lib', 'ch', 'euro', 'season'])")
    expect(submit).toContain("pool === 'euro' && league === 'euro' && mode === 'euro'")
    expect(batchSql).toContain("array['br', 'en', 'wc', 'lib', 'ch', 'euro', 'season']")
  })

  it('serializes billing grants and applies Stripe lifecycle events monotonically', () => {
    const sql = migration()
    const asaas = read('supabase/functions/asaas-webhook/index.ts')
    const abacate = read('supabase/functions/abacatepay-webhook/index.ts')
    const stripe = read('supabase/functions/stripe-webhook/index.ts')
    expect(sql).toContain('create or replace function public.grant_billing_entitlement')
    expect(sql).toContain('where id = p_user_id for update')
    expect(sql.indexOf('insert into public.billing_webhook_events')).toBeLessThan(sql.indexOf('v_paid_until := greatest'))
    expect(asaas).toContain('if (!WEBHOOK_TOKEN)')
    expect(asaas).toContain('applyBillingEvent')
    expect(abacate).toContain('applyBillingEvent')
    expect(abacate).toContain("if (!HMAC_KEY) return new Response('missing webhook HMAC key', { status: 500 })")
    expect(abacate).toContain("const HMAC_KEY = Deno.env.get('ABACATEPAY_HMAC_KEY')")
    expect(abacate).not.toContain("Deno.env.get('ABACATEPAY_HMAC_KEY') ??")
    expect(stripe).toContain('applyBillingEvent')
    expect(stripe).toContain('await stripe.subscriptions.retrieve(sub.id)')
    expect(stripe).toContain("if (!stripe) return new Response('missing Stripe secret key', { status: 500 })")
    expect(stripe).toContain("if (!webhookSecret) return new Response('missing Stripe webhook secret', { status: 500 })")
    expect(stripe).not.toContain("Deno.env.get('STRIPE_SECRET_KEY')!")
    expect(stripe).not.toContain("Deno.env.get('STRIPE_WEBHOOK_SECRET')!")
  })

  it('grants on a completed Stripe checkout unless the subscription proves the payment dead', () => {
    const stripe = read('supabase/functions/stripe-webhook/index.ts')
    // checkout.session.completed is proof of payment: indeterminate subscription state (missing id,
    // failed retrieve, transient status) must grant. Only explicit negative proof denies.
    expect(stripe).not.toContain('const active = !!sub && ACTIVE.has(sub.status)')
    expect(stripe).toContain("const NEGATIVE = new Set(['canceled', 'incomplete_expired', 'unpaid'])")
    expect(stripe).toContain('const paid = !(sub && NEGATIVE.has(sub.status))')
    expect(stripe).toContain('granting on payment proof')
    // The lifecycle events keep their own state re-query and revocation path untouched.
    expect(stripe).toContain('await stripe.subscriptions.retrieve(sub.id)')
  })

  it('never blocks a Stripe grant on the one-second tiebreak when the profile is unpaid', () => {
    const sql = read('supabase/migrations/0042_billing_fail_open.sql')
    expect(sql).toContain('create or replace function public.apply_stripe_entitlement')
    // Anti-replay stays: strictly older events never apply.
    expect(sql).toContain('if v_last is not null and p_event_created < v_last then return false; end if;')
    // The 0036 fail-closed tie guard (grants always lose) is gone; ties apply state changes only.
    expect(sql).not.toContain('v_current_paid is false or p_paid is true')
    expect(sql).toContain('if v_current_paid is true then return false; end if;')
    expect(sql).toContain('if v_current_paid is not true then return false; end if;')
    expect(sql).toContain('grant execute on function public.apply_stripe_entitlement(uuid, bigint, boolean, timestamptz, text)')
  })

  it('provisions a missing profile row instead of looping a paid webhook on profile-not-found', () => {
    const sql = read('supabase/migrations/0042_billing_fail_open.sql')
    expect(sql).toContain('create or replace function public.grant_billing_entitlement')
    expect(sql).toContain('create or replace function public.relink_discord_account')
    // Mirrors create_safe_profile_for_auth_user, then re-locks and continues with the grant.
    expect(sql).toContain('insert into public.profiles (id) values (p_user_id) on conflict (id) do nothing;')
    // Locking, the (provider, grant_key) idempotency claim and outbox generations are preserved.
    expect(sql).toContain('where id = p_user_id for update')
    expect(sql).toContain('insert into public.billing_webhook_events')
    expect(sql).toContain('on conflict (provider, grant_key) do nothing;')
    expect(sql).toContain('generation = public.discord_role_outbox.generation + 1')
  })

  it('credits an Abacate event without stable ids via a deterministic digest grant key', async () => {
    const webhook = read('supabase/functions/abacatepay-webhook/index.ts')
    expect(webhook).not.toContain('missing-stable-grant-id')
    expect(webhook).toContain('abacatepayFallbackGrantKey')
    const first = await abacatepayFallbackGrantKey({
      event: 'subscription.renewed', subscriptionId: 'sub_1', customerId: 'cus_1', amount: 10,
    })
    const replayed = await abacatepayFallbackGrantKey({
      event: 'subscription.renewed', subscriptionId: 'sub_1', customerId: 'cus_1', amount: 10,
    })
    // pg_net / provider redelivery of the same payload must map to the same idempotency key.
    expect(replayed).toBe(first)
    expect(first).toMatch(/^digest:[0-9a-f]{64}$/)
    const otherSubscription = await abacatepayFallbackGrantKey({
      event: 'subscription.renewed', subscriptionId: 'sub_2', customerId: 'cus_1', amount: 10,
    })
    expect(otherSubscription).not.toBe(first)
    const otherRenewal = await abacatepayFallbackGrantKey({
      event: 'subscription.renewed', subscriptionId: 'sub_1', customerId: 'cus_1', amount: 10,
      nextBilling: '2026-08-09T00:00:00.000Z',
    })
    expect(otherRenewal).not.toBe(first)
  })

  it('delivers the Discord role at link time while keeping the outbox worker protocol', () => {
    const callback = read('supabase/functions/discord-callback/index.ts')
    const discord = read('supabase/functions/_shared/discord.ts')
    // Enqueue first (durable), then a best-effort immediate delivery that never breaks the redirect.
    expect(callback.indexOf("admin.rpc('relink_discord_account'"))
      .toBeLessThan(callback.indexOf('processDiscordRoleOutboxEntryNow('))
    expect(callback).toContain('cron will retry')
    // The immediate path mirrors discord-revalidate: conditional claim, stale-generation
    // compensation, and the same settle predicate, so the cron can always take over.
    expect(discord).toContain('export async function processDiscordRoleOutboxEntryNow')
    expect(discord).toContain("update({ status: 'processing', attempts, next_attempt_at: leaseUntil, updated_at: claimedAt })")
    expect(discord).toContain('generation: latestGeneration + 1')
    expect(discord).toContain(".eq('status', 'processing').eq('attempts', attempts)")
    expect(discord).toContain('attempts: priorAttempts')
  })

  it('queues external side effects and purges multiplayer identity before account deletion', () => {
    const sql = migration()
    const email = read('supabase/functions/email-automation/index.ts')
    const deletion = read('supabase/functions/delete-account/index.ts')
    expect(sql).toContain('create table if not exists public.discord_role_outbox')
    expect(sql).toContain("status in ('pending', 'processing', 'sent', 'failed')")
    expect(sql).toContain('create or replace function public.relink_discord_account')
    expect(sql).toContain('create or replace function public.prepare_account_deletion')
    expect(sql).toContain('before delete on auth.users')
    expect(sql).toContain('generation = public.discord_role_outbox.generation + 1')
    expect(sql).toContain('create table if not exists public.discord_role_worker_leases')
    expect(sql).toContain('create or replace function public.claim_discord_role_worker_lease')
    expect(sql).toContain("display_name = 'Deleted player'")
    expect(sql).toContain('xi = null')
    expect(sql).toContain('create or replace function public.claim_email_send')
    expect(email).toContain("admin.rpc('claim_email_send'")
    expect(email).toContain("'Idempotency-Key': args.idempotencyKey")
    expect(email).toContain("admin.rpc('complete_email_send'")
    expect(deletion).toContain('await admin.auth.admin.deleteUser(user.id)')
    expect(deletion).not.toContain("admin.rpc('prepare_account_deletion'")
    const worker = read('supabase/functions/discord-revalidate/index.ts')
    const discord = read('supabase/functions/_shared/discord.ts')
    expect(worker).toContain("status: 'processing'")
    expect(worker).toContain(".in('status', ['pending', 'failed', 'processing'])")
    expect(worker).toContain(".eq('generation', generation)")
    expect(worker).toContain(".eq('status', 'processing').eq('attempts', attempts)")
    expect(worker).toContain('MAX_RUNTIME_MS = 45_000')
    expect(worker).toContain('if (Date.now() >= deadlineMs - PROVIDER_SETTLE_MARGIN_MS) break')
    expect(worker).toContain("admin.rpc('claim_discord_role_worker_lease'")
    expect(worker).toContain('generation: latestGeneration + 1')
    expect(worker).toContain('if (result.deadlineExceeded)')
    expect(worker).toContain('attempts: priorAttempts')
    expect(discord).toContain('DISCORD_FETCH_TIMEOUT_MS = 7_000')
    expect(discord).toContain('DISCORD_MAX_ATTEMPTS = 3')
    expect(discord).toContain('DISCORD_MAX_RETRY_AFTER_MS = 4_000')
    expect(discord).toContain("error: 'deadline-exceeded'")
  })

  it('keeps the optional legacy helper revoke safe on a clean database', () => {
    const sql = read('supabase/migrations/0022_revoke_rls_auto_enable_execute.sql')
    expect(sql).toContain("to_regprocedure('public.rls_auto_enable()') is not null")
  })

  it('keeps multiplayer write and maintenance RPCs service-only', () => {
    const writes = read('supabase/migrations/0100_multiplayer_write_rpcs.sql')
    const maintenance = read('supabase/migrations/0101_multiplayer_cron_prune.sql')
    const writeFunctions = [
      ['record_multiplayer_draft_progress', 'uuid, uuid, text, integer, jsonb, integer'],
      ['multiplayer_presence_beat', 'uuid, uuid, text, boolean, integer, timestamptz'],
      ['multiplayer_chat_send', 'uuid, uuid, text, text, text, timestamptz'],
    ] as const
    const maintenanceFunctions = [
      ['list_public_multiplayer_rooms', 'timestamptz'],
      ['reconcile_stale_public_multiplayer_rooms', 'timestamptz'],
      ['prune_multiplayer_rooms', 'timestamptz'],
      ['award_multiplayer_season_rewards', ''],
      ['award_multiplayer_daily_arena_champions', 'date'],
      ['award_multiplayer_arena_season_rewards', ''],
    ] as const

    for (const [name, signature] of writeFunctions) {
      const start = writes.indexOf(`create or replace function public.${name}(`)
      const block = writes.slice(start, writes.indexOf('$$;', start) + 3)
      expect(start).toBeGreaterThan(-1)
      expect(block).toContain('security definer')
      expect(block).toContain("set search_path = ''")
      expect(writes).toContain(`revoke all on function public.${name}(`)
      expect(writes).toContain(`${signature}\n) from public, anon, authenticated;`)
      expect(writes).toContain(`grant execute on function public.${name}(`)
      expect(writes).toContain(`${signature}\n) to service_role;`)
    }
    for (const [name, signature] of maintenanceFunctions) {
      const start = maintenance.indexOf(`create or replace function public.${name}(`)
      const block = maintenance.slice(start, maintenance.indexOf('$$;', start) + 3)
      expect(start).toBeGreaterThan(-1)
      expect(block).toContain('security definer')
      expect(block).toContain("set search_path = ''")
      expect(maintenance).toContain(`revoke all on function public.${name}(${signature})`)
      expect(maintenance).toContain(`grant execute on function public.${name}(${signature})`)
      expect(maintenance).toContain('to service_role;')
    }

    const listStart = maintenance.indexOf('create or replace function public.list_public_multiplayer_rooms')
    const listEnd = maintenance.indexOf('revoke all on function public.list_public_multiplayer_rooms', listStart)
    const listBlock = maintenance.slice(listStart, listEnd)
    expect(listBlock).not.toMatch(/\b(update|insert|delete)\b/)
    expect(listBlock).not.toContain('for update')
    expect(listBlock).not.toContain('pg_advisory_xact_lock')
  })

  it('connects the settlement writer through its own pooler secret, one connection per isolate', () => {
    const code = (path: string) => read(path).split('\n').filter((line) => !line.trim().startsWith('//')).join('\n')
    const postgres = code('supabase/functions/_shared/mpSettlement/postgres.ts')
    expect(postgres).toContain("export const MP_SETTLEMENT_DB_URL = 'MP_SETTLEMENT_DB_URL'")
    expect(postgres).toContain('Deno.env.get(MP_SETTLEMENT_DB_URL)')
    expect(postgres).toContain("if (!url) throw new Error('mp-settlement-no-db-url')")
    expect(postgres).toContain('client = connectSettlementSql(url, 1)')
    expect(postgres).toContain('prepare: false,')
    expect(postgres).not.toMatch(/console\./)
    // No fallback to the hosted direct connection, anywhere the writer runs.
    for (const path of [
      'supabase/functions/_shared/mpSettlement/postgres.ts',
      'supabase/functions/_shared/mpSettlement/writer.ts',
      'supabase/functions/_shared/mpSettlement/sweep.ts',
      'supabase/functions/multiplayer-settlement/index.ts',
      'supabase/functions/multiplayer-room/index.ts',
      'scripts/mp-refactor/standings-backfill.ts',
      'scripts/mp-refactor/standings-compare.ts',
      'scripts/mp-refactor/standings-recover-rooms.ts',
    ]) {
      const source = code(path)
      expect(source, path).not.toContain('SUPABASE_DB_URL')
      // The connection string carries the password: never pass it to a log.
      expect(source, path).not.toMatch(/console\.\w+\([^)]*\burl\b/)
    }
    for (const path of ['scripts/mp-refactor/standings-backfill.ts', 'scripts/mp-refactor/standings-compare.ts', 'scripts/mp-refactor/standings-recover-rooms.ts']) {
      expect(code(path), path).toContain('Deno.env.get(MP_SETTLEMENT_DB_URL)')
    }
  })

  // Skipped in the public repository: it reads the agent instruction file, which the owner adds after the bootstrap.
  it.skip('authorizes the settlement sweeper before any work and keeps its JWT verification', () => {
    const fn = read('supabase/functions/multiplayer-settlement/index.ts')
    const handler = fn.slice(fn.indexOf('Deno.serve('))
    const gate = handler.indexOf('if (!authorized(req)) return json(')
    expect(gate).toBeGreaterThan(-1)
    for (const work of ['standingsWriteMode(', 'req.json(', 'settlementSql(', 'sweepSettlements(']) {
      expect(handler.indexOf(work), work).toBeGreaterThan(gate)
    }
    expect(fn).toContain("timingSafeEqual(req.headers.get('x-cron-secret') ?? '', secret)")
    expect(fn).toContain('return isCronAuthorizedRequest(req)')
    expect(fn).not.toContain('no-verify-jwt')
    const agents = read('AGENTS.md')
    const noVerifyList = agents.slice(agents.indexOf('**Externally-called functions deploy with `--no-verify-jwt`**'), agents.indexOf('Everything else keeps JWT verification.'))
    expect(noVerifyList).toContain('stripe-webhook')
    expect(noVerifyList).not.toContain('multiplayer-settlement')
    expect(noVerifyList).not.toContain('multiplayer-room')
  })

  it('lets the sweeper apply Weekend rooms only for editions still to be paid, and pay nobody', () => {
    const sweep = read('supabase/functions/_shared/mpSettlement/sweep.ts')
    // One definition of "still to be paid", the one of the gate of 0244 and of the operator's query.
    expect(sweep).toContain('const EDITIONS_TO_PAY = `edition.enabled and edition.settled_at is null and edition.starts_at <= now()`')
    const gate = read('supabase/migrations/0244_multiplayer_standings_read_switch.sql')
    expect(gate).toMatch(/where edition\.enabled\n\s+and edition\.settled_at is null\n\s+and edition\.starts_at <= p_now\n/)
    // Both reads of the step (the rooms to apply, and what is left) go through the gaps of 0244 and that filter.
    expect(sweep.split('cross join lateral public.weekend_league_standings_gaps(edition.id) gap').length - 1).toBe(2)
    expect(sweep.split('where ${EDITIONS_TO_PAY}').length - 1).toBe(2)
    // It applies standings with the writer's transaction 2 and never touches a prize.
    const code = sweep.split('\n').filter((line) => !line.trim().startsWith('//') && !line.trim().startsWith('*') && !line.trim().startsWith('/*')).join('\n')
    const step = code.slice(code.indexOf('for (const roomId of await weekendGapRooms(sql, limit))'))
    expect(step).toContain('await applyRoomStandings(sql, roomId, { log })')
    expect(code).not.toMatch(/settle_weekend_league|weekend_league_rewards|multiplayer_medal_awards|weekend_league_prize_time|\bprofiles\b/)
    expect(code).not.toMatch(/\b(insert into|delete from)\b/i)
    expect([...code.matchAll(/\bupdate\s+(public\.\w+)/gi)].map((match) => match[1]))
      .toEqual(['public.multiplayer_weekend_recovery_cursor'])
    // The report carries counts, an age and edition ids.
    expect(step).toContain("log('mp-settlement-weekend-gaps-left', {")
    expect(step.slice(step.indexOf("log('mp-settlement-weekend-gaps-left', {"), step.indexOf('} catch (error) {\n    log(')))
      .not.toMatch(/user|name|email/i)
    // The runbook names the signal and the list that can hold rooms already counted.
    const runbook = read('supabase/rollout/weekend-settle-pending.sql')
    expect(runbook).toContain('`mp-settlement-weekend-gaps-left`')
    expect(runbook).toContain('applying a room already counted writes nothing')
    expect(runbook).toContain('settle_weekend_league does not read the age, it waits while any player has any gap')
  })

  it('closes the multiplayer standings tables to anon and authenticated', () => {
    const sql = read('supabase/migrations/0166_multiplayer_standings.sql')
    const tables = [
      'multiplayer_room_settlements',
      'multiplayer_season_standings',
      'multiplayer_season_family_standings',
      'multiplayer_arena_standings',
      'multiplayer_user_daily_stats',
      'multiplayer_competition_daily_standings',
      'weekend_league_standings',
      'multiplayer_standings_read_gate',
      'multiplayer_standings_compare_mismatches',
    ]
    const created = [...sql.matchAll(/create table public\.(\w+)/g)].map((match) => match[1])
    expect(created.sort()).toEqual([...tables].sort())
    const loopStart = sql.indexOf('foreach v_table in array array[')
    const loop = sql.slice(loopStart, sql.indexOf('end loop;', loopStart))
    for (const table of tables) expect(loop).toContain(`'${table}'`)
    expect(loop).toContain("execute format('alter table public.%I enable row level security', v_table);")
    expect(loop).toContain("execute format('revoke all on public.%I from public, anon, authenticated', v_table);")
    expect(loop).toContain("execute format('grant all on public.%I to service_role', v_table);")
    expect(sql).not.toMatch(/create policy/i)
    expect(sql).not.toMatch(/grant [^;]* to [^;]*\b(anon|authenticated)\b/i)
    // The table revoke does not reach an identity sequence: each one is revoked by name.
    const identities = [...sql.matchAll(/create table public\.(\w+) \(\s*(\w+) bigint generated always as identity/g)]
      .map((match) => `${match[1]}_${match[2]}_seq`)
    expect(identities).toEqual(['multiplayer_standings_read_gate_id_seq', 'multiplayer_standings_compare_mismatches_id_seq'])
    for (const sequence of identities) {
      expect(sql).toContain(`revoke all on sequence public.${sequence} from public, anon, authenticated;`)
      expect(sql).toContain(`grant all on sequence public.${sequence} to service_role;`)
    }
  })

  it('gates the read switch migration before it replaces any ranking read', () => {
    const sql = read('supabase/migrations/0244_multiplayer_standings_read_switch.sql')
    const gateCall = sql.indexOf('\nselect public.multiplayer_standings_read_gate_check();\n')
    expect(gateCall).toBeGreaterThan(0)
    const firstChange = sql.search(/^create (or replace )?function public\.(?!multiplayer_standings_read_gate_check\b|weekend_league_standings_gaps\b)/m)
    expect(firstChange).toBeGreaterThan(gateCall)
    // The gate reads the gaps of the Weekend editions to be paid: created first, read-only.
    const gaps = sql.indexOf('\ncreate or replace function public.weekend_league_standings_gaps(')
    expect(gaps).toBeGreaterThan(0)
    expect(gaps).toBeLessThan(gateCall)
    expect(sql).toContain('revoke all on function public.weekend_league_standings_gaps(text) from public, anon, authenticated;')
    // The release table is written by the compare before 0244 exists in the database.
    expect(read('supabase/migrations/0166_multiplayer_standings.sql')).toContain('create table public.multiplayer_standings_read_gate (')
    const code = sql.replace(/--.*$/gm, '')
    expect([...code.matchAll(/create table (?:if not exists )?(public\.\w+)/gi)].map((match) => match[1]))
      .toEqual(['public.multiplayer_weekend_recovery_cursor'])
    expect(code.indexOf('create table')).toBeGreaterThan(code.indexOf('select public.multiplayer_standings_read_gate_check();'))
    expect(code).not.toMatch(/\bdrop\s/i)
    expect(code).not.toMatch(/grant [^;]* to [^;]*\b(anon|authenticated)\b/i)
    expect(sql).toContain('revoke all on function public.multiplayer_standings_read_gate_check(timestamptz) from public, anon, authenticated;')
    expect(read('scripts/mp-refactor/standings-compare.ts')).toContain('await recordRelease(sql, withExplainedUsers(summary, explanation.userIds), { legacySchema, note: args.note })')
  })
})

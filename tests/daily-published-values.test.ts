// What a Daily submission declares about its build, against what the server published
// (supabase/functions/_shared/dailyPublishedValues.ts). The function itself runs in
// tests/daily-challenge-submit-behavior.test.ts and the two histories in
// supabase/tests/daily-published-values.sql.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DAILY_PUBLISHED_VALUE_WINDOW_DAYS,
  agendaEtagStanding,
  agendaEtagStandingFrom,
  engineFingerprintStanding,
  fingerprintStanding,
  publishedFingerprintsFrom,
  publishedRecently,
  refreshPublishedEngineFingerprints,
  resetPublishedValuesForTests,
  type PublishedValuesRpc,
} from '../supabase/functions/_shared/dailyPublishedValues'

const DAY_MS = 86_400_000
const NOW = Date.parse('2026-12-10T15:00:00Z')
const iso = (ms: number) => new Date(ms).toISOString()
const OWN = 'a'.repeat(64)
const BEFORE = 'b'.repeat(64)
const OLD = 'c'.repeat(64)
const INVENTED = 'd'.repeat(64)

describe('the window of a value the server published', () => {
  it('is 7 days from the moment the server replaced the value', () => {
    expect(DAILY_PUBLISHED_VALUE_WINDOW_DAYS).toBe(7)
    // Still the published one.
    expect(publishedRecently(null, NOW)).toBe(true)
    expect(publishedRecently(NOW - 1, NOW)).toBe(true)
    expect(publishedRecently(NOW - 7 * DAY_MS + 1, NOW)).toBe(true)
    expect(publishedRecently(NOW - 7 * DAY_MS, NOW)).toBe(false)
    expect(publishedRecently(NOW - 30 * DAY_MS, NOW)).toBe(false)
    // The clock of the database a little ahead of the function's.
    expect(publishedRecently(NOW + 5_000, NOW)).toBe(true)
  })
})

describe('the engine fingerprints the function published', () => {
  const answer = [
    { fingerprint: OWN, replaced_at: null },
    { fingerprint: BEFORE, replaced_at: iso(NOW - 2 * DAY_MS) },
    // PostgREST writes a timestamptz with microseconds and an offset.
    { fingerprint: OLD, replaced_at: '2026-12-01T12:00:00.123456+00:00' },
  ]

  it('reads the answer of publish_daily_engine_fingerprint', () => {
    const fingerprints = publishedFingerprintsFrom(answer)
    expect([...fingerprints.keys()]).toEqual([OWN, BEFORE, OLD])
    expect(fingerprints.get(OWN)).toBeNull()
    expect(fingerprints.get(BEFORE)).toBe(NOW - 2 * DAY_MS)
    expect(fingerprints.get(OLD)).toBe(Date.parse('2026-12-01T12:00:00.123Z'))
    expect(publishedFingerprintsFrom([]).size).toBe(0)
  })

  it('takes no part of a malformed answer', () => {
    for (const malformed of [
      null, undefined, 'x', {}, { fingerprint: OWN },
      [null], [{ fingerprint: 'abc', replaced_at: null }], [{ fingerprint: OWN.toUpperCase(), replaced_at: null }],
      [{ fingerprint: OWN, replaced_at: 'yesterday' }], [{ fingerprint: OWN, replaced_at: 12 }],
      [...answer, { replaced_at: null }],
    ]) {
      expect(() => publishedFingerprintsFrom(malformed), JSON.stringify(malformed)).toThrow()
    }
  })

  it('counts a fingerprint as published only while it is on record and inside the window', () => {
    const fingerprints = publishedFingerprintsFrom(answer)
    expect(fingerprintStanding(fingerprints, OWN, NOW)).toBe('published')
    expect(fingerprintStanding(fingerprints, BEFORE, NOW)).toBe('published')
    expect(fingerprintStanding(fingerprints, BEFORE, NOW + 5 * DAY_MS - 1)).toBe('published')
    expect(fingerprintStanding(fingerprints, BEFORE, NOW + 5 * DAY_MS)).toBe('not-published')
    expect(fingerprintStanding(fingerprints, OLD, NOW)).toBe('not-published')
    expect(fingerprintStanding(fingerprints, INVENTED, NOW)).toBe('not-published')
    // No history at all is not the same as "not in the history".
    expect(fingerprintStanding(null, INVENTED, NOW)).toBe('unavailable')
    expect(fingerprintStanding(new Map(), INVENTED, NOW)).toBe('not-published')
  })

  describe('the history an instance keeps', () => {
    let warn: ReturnType<typeof vi.spyOn>
    beforeEach(() => {
      resetPublishedValuesForTests()
      warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    })
    afterEach(() => {
      resetPublishedValuesForTests()
      warn.mockRestore()
    })

    const database = (results: Array<{ data: unknown; error: { message: string } | null }>) => {
      const rpc = vi.fn(async (name: string, args: unknown) => {
        void name
        void args
        return results.length > 1 ? results.shift()! : results[0]
      })
      return { rpc, db: { rpc } as unknown as PublishedValuesRpc }
    }

    it('is unavailable until the first answer', () => {
      expect(engineFingerprintStanding(INVENTED, NOW)).toBe('unavailable')
      expect(engineFingerprintStanding(OWN, NOW)).toBe('unavailable')
    })

    it('publishes the fingerprint of its own bundle and keeps the answer for five minutes', async () => {
      const { rpc, db } = database([{ data: answer, error: null }])
      await refreshPublishedEngineFingerprints(db, OWN, NOW)
      expect(rpc.mock.calls).toEqual([['publish_daily_engine_fingerprint', { p_fingerprint: OWN }]])
      expect(engineFingerprintStanding(BEFORE, NOW)).toBe('published')
      expect(engineFingerprintStanding(INVENTED, NOW)).toBe('not-published')

      await refreshPublishedEngineFingerprints(db, OWN, NOW + 5 * 60_000 - 1)
      expect(rpc).toHaveBeenCalledTimes(1)
      await refreshPublishedEngineFingerprints(db, OWN, NOW + 5 * 60_000)
      expect(rpc).toHaveBeenCalledTimes(2)
    })

    it('makes one call for the requests that arrive together', async () => {
      const { rpc, db } = database([{ data: answer, error: null }])
      await Promise.all([
        refreshPublishedEngineFingerprints(db, OWN, NOW),
        refreshPublishedEngineFingerprints(db, OWN, NOW),
        refreshPublishedEngineFingerprints(db, OWN, NOW),
      ])
      expect(rpc).toHaveBeenCalledTimes(1)
    })

    it('never throws: without an answer the history stays unavailable, and it asks again a minute later', async () => {
      for (const failure of [
        { data: null, error: { message: 'function public.publish_daily_engine_fingerprint(text) does not exist' } },
        { data: null, error: null },
        { data: [{ fingerprint: 'abc' }], error: null },
      ]) {
        resetPublishedValuesForTests()
        warn.mockClear()
        const { rpc, db } = database([failure])
        await expect(refreshPublishedEngineFingerprints(db, OWN, NOW)).resolves.toBeUndefined()
        expect(engineFingerprintStanding(INVENTED, NOW)).toBe('unavailable')
        expect(warn).toHaveBeenCalledTimes(1)
        expect(String(warn.mock.calls[0][0])).toContain('engine fingerprint history unavailable')
        await refreshPublishedEngineFingerprints(db, OWN, NOW + 59_999)
        expect(rpc).toHaveBeenCalledTimes(1)
        await refreshPublishedEngineFingerprints(db, OWN, NOW + 60_000)
        expect(rpc).toHaveBeenCalledTimes(2)
      }
      const rejecting = { rpc: vi.fn(async () => { throw new Error('network') }) } as unknown as PublishedValuesRpc
      resetPublishedValuesForTests()
      await expect(refreshPublishedEngineFingerprints(rejecting, OWN, NOW)).resolves.toBeUndefined()
      expect(engineFingerprintStanding(INVENTED, NOW)).toBe('unavailable')
    })

    it('keeps the last good answer when a later read fails', async () => {
      const { db } = database([{ data: answer, error: null }, { data: null, error: { message: 'timeout' } }])
      await refreshPublishedEngineFingerprints(db, OWN, NOW)
      await refreshPublishedEngineFingerprints(db, OWN, NOW + 5 * 60_000)
      expect(warn).toHaveBeenCalledTimes(1)
      expect(engineFingerprintStanding(BEFORE, NOW + 5 * 60_000)).toBe('published')
      expect(engineFingerprintStanding(INVENTED, NOW + 5 * 60_000)).toBe('not-published')
      // The window still closes on the kept answer.
      expect(engineFingerprintStanding(BEFORE, NOW + 5 * DAY_MS)).toBe('not-published')
    })
  })
})

describe('the agenda etags a day had', () => {
  it('reads the answer of daily_agenda_etag_history', () => {
    expect(agendaEtagStandingFrom({ published: false }, NOW)).toBe('not-published')
    expect(agendaEtagStandingFrom({ published: true, replaced_at: null }, NOW)).toBe('published')
    expect(agendaEtagStandingFrom({ published: true, replaced_at: iso(NOW - 7 * DAY_MS + 1) }, NOW)).toBe('published')
    expect(agendaEtagStandingFrom({ published: true, replaced_at: iso(NOW - 7 * DAY_MS) }, NOW)).toBe('not-published')
    expect(agendaEtagStandingFrom({ published: true, replaced_at: '2026-11-01T00:00:00.000000+00:00' }, NOW)).toBe('not-published')
    for (const malformed of [null, undefined, [], 'x', {}, { published: 'true' }, { published: true, replaced_at: 'soon' }, [{ published: false }]]) {
      expect(() => agendaEtagStandingFrom(malformed, NOW), JSON.stringify(malformed)).toThrow()
    }
  })

  it('asks about one day, slot and etag, and never throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const rpc = vi.fn(async () => ({ data: { published: true, replaced_at: iso(NOW - DAY_MS) } as unknown, error: null as { message: string } | null }))
      const db = { rpc } as unknown as PublishedValuesRpc
      expect(await agendaEtagStanding(db, '2026-12-10', 'extra', INVENTED, NOW)).toBe('published')
      expect(rpc.mock.calls).toEqual([['daily_agenda_etag_history', { p_challenge_date: '2026-12-10', p_slot: 'extra', p_etag: INVENTED }]])
      expect(warn).not.toHaveBeenCalled()

      rpc.mockResolvedValueOnce({ data: null, error: { message: 'timeout' } })
      expect(await agendaEtagStanding(db, '2026-12-10', 'main', INVENTED, NOW)).toBe('unavailable')
      rpc.mockResolvedValueOnce({ data: null, error: null })
      expect(await agendaEtagStanding(db, '2026-12-10', 'main', INVENTED, NOW)).toBe('unavailable')
      rpc.mockRejectedValueOnce(new Error('network'))
      expect(await agendaEtagStanding(db, '2026-12-10', 'main', INVENTED, NOW)).toBe('unavailable')
      expect(warn).toHaveBeenCalledTimes(3)
      expect(String(warn.mock.calls[0][0])).toContain('agenda etag history unavailable')
    } finally {
      warn.mockRestore()
    }
  })
})

describe('daily-challenge-submit and the history of what the server published', () => {
  const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')
  const fn = read('supabase/functions/daily-challenge-submit/index.ts')

  it('publishes its own fingerprint before the probe answers and before a submission is judged', () => {
    const publish = fn.indexOf('refreshPublishedEngineFingerprints(admin as unknown as PublishedValuesRpc, ENGINE_FINGERPRINT)')
    const awaited = fn.indexOf('await publishedFingerprints')
    expect(publish).toBeGreaterThan(-1)
    expect(awaited).toBeGreaterThan(publish)
    expect(awaited).toBeLessThan(fn.indexOf("if (text(input.action) === 'client_probe') return clientProbeResponse(answeredEngineFingerprint)"))
  })

  it('skips the replay for a declared fingerprint or etag only on its standing', () => {
    // The two notes are written in one place each, behind the standing of the declared value.
    expect(fn.split('verifyNote = ENGINE_FINGERPRINT_NOTE').length - 1).toBe(1)
    expect(fn.split('verifyNote = AGENDA_SKEW_NOTE').length - 1).toBe(1)
    expect(fn).toContain("if (agendaStanding === 'published' || agendaStanding === 'unavailable') {")
    expect(fn).toContain("} else if (fingerprintStanding === 'published' || fingerprintStanding === 'unavailable') {")
    // A value off the record does not refuse anything by itself: the only refusal of the ladder is
    // the one of the replay.
    const ladder = fn.slice(fn.indexOf('let replayChallenge = authoritativeChallenge'), fn.indexOf("admin.rpc('submit_daily_challenge_score'"))
    expect(ladder.split('return json(').length - 1).toBe(1)
    expect(ladder).toContain("return json({ ok: false, error: 'replay-mismatch', reason: verification.reason }, 422)")
  })

  it('logs when the history could not be read and what the server did not take before a replay', () => {
    expect(fn).toContain("console.warn('[daily-challenge-submit] published-values-unavailable'")
    const mismatch = fn.slice(fn.indexOf("console.warn('[daily-challenge-submit] replay-mismatch'"), fn.indexOf("return json({ ok: false, error: 'replay-mismatch'"))
    expect(mismatch).toContain('unaccepted,')
  })

  it('leaves the two notes out of what leaderboard-verify judges, as before', () => {
    // A run accepted on a published value is not replayed later either: the cron reads these notes.
    const candidates = read('supabase/migrations/0103_daily_submit_rpc.sql')
    expect(candidates).toContain("'indeterminate:engine-fingerprint',")
    expect(candidates).toContain("'indeterminate:agenda-etag'")
  })

  it('keeps both histories for the service role only', () => {
    const migration = read('supabase/migrations/0226_daily_published_values.sql')
    for (const table of ['daily_engine_fingerprints', 'daily_agenda_etags']) {
      expect(migration).toContain(`alter table public.${table} enable row level security;`)
      expect(migration).toContain(`revoke all on table public.${table} from public, anon, authenticated;`)
    }
    expect(migration).not.toMatch(/create policy/i)
    expect(migration).not.toMatch(/to (anon|authenticated)/)
  })
})

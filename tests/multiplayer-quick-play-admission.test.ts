// "Jogar agora": the catalog admission of a new lobby of the queue (migration 0264,
// supabase/functions/_shared/multiplayerQuickPlayAdmission.ts).
//
// The rules of the module, and what ties its three sides together as text: the migration (policy
// row, trigger, claim), the room function (decision before the insert, every seat through one
// claim) and the rollback file. The behaviour is in tests/multiplayer-room-behavior.test.ts
// ('"Jogar agora": the Bundesliga lobby on E'), supabase/tests/quick-play-catalog-admission.sql and
// tests/deno/quickPlayCatalogAdmissionDb.ts; the room from its lobby to its results in
// tests/multiplayer-quick-play-e-room.test.ts.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MULTIPLAYER_CATALOG_CAPABILITIES } from '../src/multiplayerCatalog'
import { catalogPoolRef } from '../supabase/functions/_shared/catalogReplayPool'
import {
  BUNDESLIGA_HISTORY_CATALOG_REVISION, BUNDESLIGA_POSITIONS_CATALOG_REVISION as E, LEGACY_CATALOG_REVISION, POSITION_CATALOG_REVISION,
} from '../supabase/functions/_shared/catalogRevision'
import { multiplayerReplayPoolGroup } from '../supabase/functions/_shared/multiplayerAutoDrafts'
import {
  QUICK_PLAY_ADMISSION_KEY,
  QUICK_PLAY_CATALOG_POLICY_SELECT,
  QUICK_PLAY_CATALOG_POLICY_TABLE,
  QUICK_PLAY_OBJECT_UNAVAILABLE,
  quickPlayAdmissionMoved,
  quickPlayAdmissionPlan,
  quickPlayAdmissionRefused,
  quickPlayAdmissionWord,
  quickPlayCatalogPolicy,
  readableCatalogRevisions,
  type QuickPlayCatalogPolicy,
} from '../supabase/functions/_shared/multiplayerQuickPlayAdmission'

const ROOT = process.cwd()
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')
const MIGRATION = read('supabase/migrations/0264_quick_play_catalog_admission.sql')
const ROLLBACK = read('supabase/rollback/quick_play_catalog_admission.sql')
const CLAIM_0075 = read('supabase/migrations/0075_multiplayer_guest_token_reclaim.sql')
const ROUTER = read('supabase/functions/multiplayer-room/index.ts')
const eRef = catalogPoolRef('multi-bundesliga', E)!
const row = (extra: Record<string, unknown> = {}) => ({
  competition: 'bundesliga', engine_version: 8, catalog_revision: E, pool_group: 'multi-bundesliga', pool_digest: eRef.contentHash, enabled: true, generation: 3, ...extra,
})
const policy = (extra: Partial<QuickPlayCatalogPolicy> = {}): QuickPlayCatalogPolicy => ({ ...quickPlayCatalogPolicy(row())!, ...extra })
/** The text of one function of a SQL file, from its `create` to the end of its body. */
function sqlFunction(sql: string, head: string, from = 0): string {
  const start = sql.indexOf(head, from)
  expect(start, head).toBeGreaterThanOrEqual(0)
  return sql.slice(start, sql.indexOf('\n$$;', start) + 4)
}
/** The body of a top-level function of the router. */
function routerFunction(name: string): string {
  const start = ROUTER.indexOf(`async function ${name}(`)
  expect(start, name).toBeGreaterThanOrEqual(0)
  return ROUTER.slice(start, ROUTER.indexOf('\n}\n', start) + 3)
}

describe('"Jogar agora" catalog policy: the row the room function reads', () => {
  it('reads a row of the table, and nothing else', () => {
    expect(quickPlayCatalogPolicy(row())).toEqual({ competition: 'bundesliga', engineVersion: 8, revision: E, group: 'multi-bundesliga', digest: eRef.contentHash, enabled: true, generation: 3 })
    for (const bad of [null, undefined, [], 'x', {}, row({ enabled: 'true' }), row({ generation: 0 }), row({ generation: '3x' }), row({ generation: 1.5 }),
      row({ catalog_revision: 'V8 E' }), row({ catalog_revision: null }), row({ pool_group: 7 }), row({ pool_digest: null }), row({ competition: null }), row({ engine_version: 'eight' })]) {
      expect(quickPlayCatalogPolicy(bad), JSON.stringify(bad)).toBeNull()
    }
    // Every column of the select is one the reader needs.
    expect(QUICK_PLAY_CATALOG_POLICY_SELECT.split(',').sort()).toEqual(Object.keys(row()).sort())
  })

  it('plans the opening from the policy alone: none, A, the revision, or nothing to open', () => {
    expect(quickPlayAdmissionPlan(null, 'bundesliga', 'multi-bundesliga')).toEqual({ kind: 'none' })
    expect(quickPlayAdmissionPlan(policy({ enabled: false }), 'bundesliga', 'multi-bundesliga')).toEqual({ kind: 'legacy', generation: 3 })
    expect(quickPlayAdmissionPlan(policy(), 'bundesliga', 'multi-bundesliga')).toEqual({ kind: 'revision', generation: 3, ref: eRef })
    // A policy this function cannot stand behind: no fallback to A, no lobby.
    for (const [name, value, league, group] of [
      ['another digest', policy({ digest: 'f'.repeat(64) }), 'bundesliga', 'multi-bundesliga'],
      ['an unknown revision', policy({ revision: 'v8-next' }), 'bundesliga', 'multi-bundesliga'],
      ['A as a revision', policy({ revision: LEGACY_CATALOG_REVISION }), 'bundesliga', 'multi-bundesliga'],
      ['a league E has no catalog for', policy(), 'ligue1', 'multi-ligue1'],
      ['another group', policy({ group: 'multi-champions' }), 'bundesliga', 'multi-bundesliga'],
      ['a competition with no group', policy(), 'bundesliga', null],
      ['C under the digest of E', policy({ revision: BUNDESLIGA_HISTORY_CATALOG_REVISION }), 'bundesliga', 'multi-bundesliga'],
    ] as const) {
      expect(quickPlayAdmissionPlan(value, league, group).kind, name).toBe('unknown')
    }
    // Off, the row is not judged: every lobby is on A whatever it names.
    expect(quickPlayAdmissionPlan(policy({ enabled: false, revision: 'v8-next' }), 'bundesliga', 'multi-bundesliga').kind).toBe('legacy')
  })

  it('writes the word of an insert and reads the refusals of the trigger', () => {
    expect(quickPlayAdmissionWord(3, E)).toEqual({ generation: 3, revision: E })
    expect(quickPlayAdmissionWord(3, LEGACY_CATALOG_REVISION, QUICK_PLAY_OBJECT_UNAVAILABLE)).toEqual({ generation: 3, revision: LEGACY_CATALOG_REVISION, reason: 'object-unavailable' })
    expect(['MPQ01', 'MPQ02', 'MPQ03', '23505', 'P0001', undefined].map((code) => [quickPlayAdmissionMoved({ code }), quickPlayAdmissionRefused({ code })]))
      .toEqual([[true, true], [true, true], [false, true], [false, false], [false, false], [false, false]])
    expect(quickPlayAdmissionRefused(null)).toBe(false)
  })

  it('tells the claim what the app reads, as the room function judges a capability', () => {
    const protocol = { catalogRevisionProtocol: 1 }
    // The app of this tree.
    expect(readableCatalogRevisions({ ...protocol, catalogRevisionCapability: POSITION_CATALOG_REVISION, catalogRevisionCapabilities: [...MULTIPLAYER_CATALOG_CAPABILITIES] }))
      .toEqual([...MULTIPLAYER_CATALOG_CAPABILITIES])
    expect(MULTIPLAYER_CATALOG_CAPABILITIES).toContain(E)
    // The release of B names B in the old field only; before it, nothing.
    expect(readableCatalogRevisions({ ...protocol, catalogRevisionCapability: POSITION_CATALOG_REVISION })).toEqual([POSITION_CATALOG_REVISION])
    expect(readableCatalogRevisions(protocol)).toEqual([])
    expect(readableCatalogRevisions({})).toEqual([])
    // Without the protocol a list is not a capability; the old field never names another revision.
    expect(readableCatalogRevisions({ catalogRevisionCapabilities: [E] })).toEqual([])
    expect(readableCatalogRevisions({ catalogRevisionProtocol: 2, catalogRevisionCapabilities: [E] })).toEqual([])
    expect(readableCatalogRevisions({ ...protocol, catalogRevisionCapability: E })).toEqual([])
    expect(readableCatalogRevisions({ ...protocol, catalogRevisionCapabilities: [E, E, 7, null, 'NOT A REVISION', { revision: E }] })).toEqual([E])
    expect(readableCatalogRevisions({ ...protocol, catalogRevisionCapabilities: E })).toEqual([])
    // The same answer as supportsCatalogRevision of the room function, which this list replaces in the claim.
    const supports = ROUTER.slice(ROUTER.indexOf('function supportsCatalogRevision('), ROUTER.indexOf('\n}\n', ROUTER.indexOf('function supportsCatalogRevision(')))
    expect(supports).toContain('if (!hasCatalogProtocol(body.catalogRevisionProtocol)) return false')
    expect(supports).toContain('if (revision === POSITION_CATALOG_REVISION && body.catalogRevisionCapability === POSITION_CATALOG_REVISION) return true')
    expect(supports).toContain('return Array.isArray(body.catalogRevisionCapabilities) && body.catalogRevisionCapabilities.includes(revision)')
  })
})

describe('"Jogar agora" catalog admission: the migration, the room function and the rollback agree', () => {
  it('seeds the Bundesliga on E with the digest of this tree, switched off', () => {
    expect(multiplayerReplayPoolGroup('bundesliga')).toBe('multi-bundesliga')
    expect(MIGRATION).toContain(`values ('bundesliga', 8, '${E}', 'multi-bundesliga', '${eRef.contentHash}')`)
    expect(MIGRATION).toContain('enabled boolean not null default false')
    expect(MIGRATION).toContain(`create table public.${QUICK_PLAY_CATALOG_POLICY_TABLE} (`)
    // The switch is the only writer of the policy, and the trigger the only writer of an admission.
    expect(MIGRATION.match(/grant [a-z, ]+ on table public\.multiplayer_quick_play_[a-z_]+ to [a-z_, ]+;/g)).toEqual([
      'grant select on table public.multiplayer_quick_play_catalog_policy to service_role;',
      'grant select on table public.multiplayer_quick_play_admissions to service_role;',
    ])
  })

  it('speaks the words of the module: the key, the reason and the codes', () => {
    expect(MIGRATION).toContain(`new.settings->'${QUICK_PLAY_ADMISSION_KEY}'`)
    expect(MIGRATION).toContain(`new.settings := new.settings - '${QUICK_PLAY_ADMISSION_KEY}';`)
    expect(MIGRATION).toContain(`(v_word->>'reason') is distinct from '${QUICK_PLAY_OBJECT_UNAVAILABLE}'`)
    expect(MIGRATION).toContain(`'${LEGACY_CATALOG_REVISION}'`)
    for (const [message, code] of [['quick-play-admission-required', 'MPQ01'], ['quick-play-admission-stale', 'MPQ02'], ['quick-play-admission-invalid', 'MPQ03']] as const) {
      expect(MIGRATION).toContain(`raise exception '${message}' using errcode = '${code}';`)
      expect(quickPlayAdmissionRefused({ code }), code).toBe(true)
    }
    // The insert reads the policy under the lock the switch takes.
    const guard = sqlFunction(MIGRATION, 'create or replace function public.guard_multiplayer_quick_play_admission()')
    expect(guard).toMatch(/where policy\.competition = new\.competition\s+and policy\.engine_version = new\.engine_version\s+for share;/)
    expect(sqlFunction(MIGRATION, 'create or replace function public.set_multiplayer_quick_play_catalog_admission(')).toMatch(/where policy\.competition = p_competition\s+for update;/)
  })

  it('judges the admission of a lobby in the claim under the lock of the room, before any seat is written', () => {
    const claim = sqlFunction(MIGRATION, 'create or replace function public.claim_multiplayer_room_seat(')
    expect(claim).toContain('p_catalog_revisions text[]')
    const lock = claim.indexOf('perform pg_advisory_xact_lock(hashtext(p_room_id::text), 3800);')
    const started = claim.indexOf("raise exception 'room-already-started';")
    const outdated = claim.indexOf("raise exception 'quick-play-writer-outdated';")
    const update = claim.indexOf("raise exception 'app-update-required';")
    const firstWrite = Math.min(claim.indexOf('update public.multiplayer_players'), claim.indexOf('insert into public.multiplayer_players'))
    expect(lock).toBeGreaterThan(0)
    expect([lock < started, started < outdated, outdated < update, update < firstWrite]).toEqual([true, true, true, true])
    // The function older functions and the Weekend League call is that claim with no list.
    const second = MIGRATION.indexOf('create or replace function public.claim_multiplayer_room_seat(', MIGRATION.indexOf(claim) + claim.length)
    const older = sqlFunction(MIGRATION, 'create or replace function public.claim_multiplayer_room_seat(', second)
    expect(older).toContain('p_now timestamptz default now()\n)')
    expect(older).toMatch(/from public\.claim_multiplayer_room_seat\(\s+p_room_id, p_auth_user_id, p_display_name, p_formation_id, p_guest_token_hash,\s+p_is_member, p_is_admin, p_now, null::text\[\]\s+\);/)
    expect(older.slice(older.indexOf('\nbegin\n'))).not.toMatch(/multiplayer_players|multiplayer_rooms|pg_advisory/)
    // Without the admission check, the new claim is the claim of 0075, statement by statement.
    const original = sqlFunction(CLAIM_0075, 'create or replace function public.claim_multiplayer_room_seat(')
    const body = (sql: string) => sql.slice(sql.indexOf('\nbegin\n'))
    const check = claim.slice(claim.indexOf('  -- A lobby of the queue born on a revision after A (0264)'), claim.indexOf('  select *\n  into v_existing'))
    expect(check).toContain('from public.multiplayer_quick_play_admissions admission')
    expect(body(claim).replace(check, '')).toBe(body(original))
  })

  it('rolls back to the claim of 0075 to the letter, and drops no table', () => {
    const original = CLAIM_0075.slice(CLAIM_0075.indexOf('create or replace function public.claim_multiplayer_room_seat('))
    expect(ROLLBACK.endsWith(original)).toBe(true)
    expect(ROLLBACK).toContain('drop function if exists public.claim_multiplayer_room_seat(uuid, uuid, text, text, text, boolean, boolean, timestamptz, text[]);')
    expect(ROLLBACK).toContain('drop trigger if exists guard_multiplayer_quick_play_admission_insert on public.multiplayer_rooms;')
    expect(ROLLBACK).toContain('drop trigger if exists guard_multiplayer_quick_play_admission_update on public.multiplayer_rooms;')
    expect(ROLLBACK).not.toMatch(/drop table|truncate|delete from|alter table/i)
    // Replayable in a transaction (tests/deno/quickPlayCatalogAdmissionDb.ts applies it in one).
    expect(ROLLBACK).not.toMatch(/^\s*(begin|commit|rollback)\s*;/im)
    expect(MIGRATION).not.toMatch(/^\s*(begin|commit|rollback)\s*;/im)
  })

  it('takes every seat of the room function through the claim that says what the app reads', () => {
    const helper = routerFunction('claimRoomSeat')
    expect(helper).toContain("admin.rpc('claim_multiplayer_room_seat', { ...claim, p_catalog_revisions: readableCatalogRevisions(body) }).single()")
    // The claim of 0075 only against a database without the function (PGRST202).
    expect(helper).toContain("if (result.error?.code !== 'PGRST202') return result")
    expect(ROUTER.split("rpc('claim_multiplayer_room_seat'").length - 1).toBe(2)
    expect(ROUTER.replace(helper, '')).not.toContain("rpc('claim_multiplayer_room_seat'")
    expect(ROUTER.split('await claimRoomSeat(admin, body, {').length - 1).toBe(4)
  })

  it('decides the catalog of a queue lobby before its insert: the policy, then the object, then the app', () => {
    const decide = routerFunction('quickPlayCatalogAdmission')
    const order = ['.from(QUICK_PLAY_CATALOG_POLICY_TABLE)', 'quickPlayAdmissionPlan(', 'await multiplayerReplayPool(admin, { competition, engine_version: engineVersion }, plan.ref)',
      'quickPlayAdmissionWord(plan.generation, LEGACY_CATALOG_REVISION, QUICK_PLAY_OBJECT_UNAVAILABLE)', "if (!supportsCatalogRevision(body, plan.ref.revision)) throw new Error('app-update-required')",
      'quickPlayAdmissionWord(plan.generation, plan.ref.revision)'].map((text) => decide.indexOf(text))
    expect(order.every((index) => index >= 0)).toBe(true)
    expect([...order].sort((left, right) => left - right)).toEqual(order)
    // The entrant's plan never reaches the decision.
    expect(decide).not.toMatch(/isPatron|isMember|identity|clientPlatform|clientStoreVersion/)
    const create = routerFunction('createRoom')
    const decided = create.indexOf('let quickAdmission = quickPlay && !room ? await quickPlayCatalogAdmission(admin, body, competition, league, engineVersion) : null')
    const insert = create.indexOf(".from('multiplayer_rooms')\n      .insert({")
    const claim = create.indexOf('await claimRoomSeat(admin, body, {')
    expect([decided > 0, decided < insert, insert < claim]).toEqual([true, true, true])
    expect(create).toContain('...(quickAdmission?.word ? { [QUICK_PLAY_ADMISSION_KEY]: quickAdmission.word } : {}),')
    // A refusal of the trigger is never a taken code, and never a lobby on another code.
    expect(create.indexOf('else if (quickPlay && quickPlayAdmissionRefused(error)) {')).toBeLessThan(create.indexOf("else if (error?.code !== '23505') throw new Error(error?.message ?? 'create-room-failed')"))
    expect(create).toContain("if (!quickPlayAdmissionMoved(error) || admissionTries++ >= QUICK_PLAY_ADMISSION_RETRIES) throw new Error('quick-play-policy-unavailable')")
  })

  it('keeps an app back from a lobby being opened, and looks again at one it passed over', () => {
    const enter = routerFunction('enterQuickRoom')
    expect(enter).toContain('const result = await enter(lobby.room, lobby.present > 0 || (lobby.humans === 0 && quickLobbyOpening(lobby.room, [])))')
    expect(enter).toContain('if (forming && passedOver.has(code) && await quickLobbyHoldsSomeone(admin, room)) updateRequired = true')
    expect(enter).toMatch(/if \(message === 'app-update-required'\) \{\s+if \(forming\) updateRequired = true\s+else passedOver\.add\(code\)\s+return null\s+\}/)
    // An app asked to update opens nothing.
    expect(enter).toContain("if (updateRequired) throw new Error('app-update-required')")
  })
})

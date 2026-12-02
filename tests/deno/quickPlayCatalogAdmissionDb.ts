// "Jogar agora": the catalog admission of a lobby of the queue (0264), on the db:verify database.
//
// Run by scripts/verify-migrations.mjs right after the migrations, like tests/deno/quickPlayPruneAnchorDb.ts:
//   MP_SETTLEMENT_DB_URL=postgres://...@127.0.0.1:<port>/postgres \
//     deno test --allow-net --allow-env --allow-read --allow-import tests/deno/quickPlayCatalogAdmissionDb.ts
// Not a Vitest file (no .test.ts suffix): it needs Deno and a database.
//
// supabase/tests/quick-play-catalog-admission.sql covers what one connection can show. Here, on
// several connections and with the decision of the room function itself
// (_shared/multiplayerQuickPlayAdmission.ts):
//   - the row of the policy is one this function reads (revision, group and digest of its manifest);
//   - an insert and a switch of the policy never overlap: a lobby an older function inserted before
//     the switch is a lobby on A, and after the switch that function inserts none;
//   - a function that decided before a switch decides again, on either side;
//   - a burst of entrants on one code of the chain, older and new functions mixed, with the policy
//     on: one lobby, born on E; its seats go to the apps that read E, the lowest free seat each,
//     and neither an app without E nor the claim of 0075 gets one;
//   - a kickoff nobody finished comes back to the same lobby on E (reconcile_multiplayer_room_presence);
//   - the prune closes and deletes a lobby with an admission as any other;
//   - the rollback file gives back the claim of 0075 and deletes nothing.
// Everything it commits is deleted at the end, and the policy is left off.
import { assert, assertEquals } from 'jsr:@std/assert@1'
import { connectSettlementSql } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import type { SqlClient, SqlTx } from '../../supabase/functions/_shared/mpSettlement/writer.ts'
import { quickPlayLobbyCode } from '../../supabase/functions/_shared/multiplayerQuickPlayLobbyCode.ts'
import { BUNDESLIGA_POSITIONS_CATALOG_REVISION, LEGACY_CATALOG_REVISION } from '../../supabase/functions/_shared/catalogRevision.ts'
import {
  QUICK_PLAY_ADMISSION_KEY,
  QUICK_PLAY_ADMISSION_RETRIES,
  QUICK_PLAY_CATALOG_POLICY_SELECT,
  QUICK_PLAY_CATALOG_POLICY_TABLE,
  QUICK_PLAY_OBJECT_UNAVAILABLE,
  quickPlayAdmissionMoved,
  quickPlayAdmissionPlan,
  quickPlayAdmissionWord,
  quickPlayCatalogPolicy,
  readableCatalogRevisions,
} from '../../supabase/functions/_shared/multiplayerQuickPlayAdmission.ts'

const url = Deno.env.get('MP_SETTLEMENT_DB_URL')
const TAG = `QCA${Date.now().toString(36).toUpperCase().slice(-5)}`
const SECRET = 'quick-play-catalog-admission-test'
const WAIT_MS = 10_000
const E = BUNDESLIGA_POSITIONS_CATALOG_REVISION
const E_DIGEST = '106c6bc3fbf9ca26ee725cdf6950e2ed4c6dc16d862152f179d144904a46d080'
const MARK = { key: 'quick:2026-12-01T06:00:00.000Z', version: 2, competition: 'champions' }
// What the app of a request says about the catalogs it reads (src/multiplayerClient.ts).
const READS_E = { catalogRevisionProtocol: 1, catalogRevisionCapability: 'v8-league-positions', catalogRevisionCapabilities: ['v8-league-positions', 'v8-bundesliga-history', 'v8-sudamericana-expansion', E] }
const READS_C = { catalogRevisionProtocol: 1, catalogRevisionCapability: 'v8-league-positions', catalogRevisionCapabilities: ['v8-league-positions', 'v8-bundesliga-history'] }
const NO_PROTOCOL = {}

type Row = Record<string, unknown>
type Db = SqlClient | SqlTx

function within<T>(promise: PromiseLike<T>, label: string): Promise<T> {
  let stop = () => {}
  const late = new Promise<never>((_, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}: no answer in ${WAIT_MS} ms`)), WAIT_MS)
    stop = () => clearTimeout(timer)
  })
  return Promise.race([Promise.resolve(promise), late]).finally(stop)
}

class Rollback extends Error {}
/** Runs `work` in a transaction that is always rolled back. */
async function rolledBack<T>(client: SqlClient, work: (tx: SqlTx) => Promise<T>): Promise<T> {
  let value: T | undefined
  try {
    await client.begin(async (tx) => {
      value = await work(tx)
      throw new Rollback('rollback')
    })
  } catch (error) {
    if (!(error instanceof Rollback)) throw error
  }
  return value as T
}

const settled = <T>(promise: PromiseLike<T>) => Promise.resolve(promise).then((value) => ({ value, error: null as null }), (error: unknown) => ({ value: null as null, error }))
const codeOf = (error: unknown) => String((error as { code?: unknown } | null)?.code ?? '')
const messageOf = (error: unknown) => String((error as { message?: unknown } | null)?.message ?? '')

const INSERT = `insert into public.multiplayer_rooms (code, visibility, competition, league, mode, capacity, seed, engine_version, settings)
  values ($1, 'public', 'bundesliga', 'bundesliga', 'roundRobin', 18, 1, 8, $2::text::jsonb)
  returning id::text as id, code, settings::text as settings`

/** The insert of a function from before 0264: the mark, and no word. */
const olderInsert = (db: Db, code: string) => db.unsafe(INSERT, [code, JSON.stringify({ quickPlay: MARK, roundSpeed: 'fast' })])

const readPolicy = async (db: Db) => {
  const rows = await db.unsafe(`select ${QUICK_PLAY_CATALOG_POLICY_SELECT} from public.${QUICK_PLAY_CATALOG_POLICY_TABLE} where competition = 'bundesliga' and engine_version = 8`)
  // PostgREST answers a bigint as a number; postgres.js as text.
  return quickPlayCatalogPolicy(rows[0] ? { ...rows[0], generation: Number(rows[0].generation) } : null)
}

/** What quickPlayCatalogAdmission of the room function decides, from the same plan. */
async function decide(db: Db, app: Row, objectReadable = true): Promise<{ word: Row | null; admitted: string | null; refused?: string }> {
  const plan = quickPlayAdmissionPlan(await readPolicy(db), 'bundesliga', 'multi-bundesliga')
  if (plan.kind === 'none') return { word: null, admitted: null }
  if (plan.kind === 'legacy') return { word: quickPlayAdmissionWord(plan.generation, LEGACY_CATALOG_REVISION), admitted: null }
  if (plan.kind === 'unknown') return { word: null, admitted: null, refused: 'quick-play-policy-unavailable' }
  if (!objectReadable) return { word: quickPlayAdmissionWord(plan.generation, LEGACY_CATALOG_REVISION, QUICK_PLAY_OBJECT_UNAVAILABLE), admitted: null }
  if (!readableCatalogRevisions(app).includes(plan.ref.revision)) return { word: null, admitted: null, refused: 'app-update-required' }
  return { word: quickPlayAdmissionWord(plan.generation, plan.ref.revision), admitted: plan.ref.revision }
}

const wordInsert = (db: Db, code: string, decision: { word: Row | null; admitted: string | null }) => db.unsafe(INSERT, [code, JSON.stringify({
  ...(decision.admitted ? { catalogAdmission: decision.admitted } : {}),
  quickPlay: MARK,
  ...(decision.word ? { [QUICK_PLAY_ADMISSION_KEY]: decision.word } : {}),
  roundSpeed: 'fast',
})])

/** The opening of createRoom: decide, insert, and decide again when the policy moved under it. */
async function open(db: Db, code: string, app: Row, objectReadable = true): Promise<{ outcome: string; decisions: number }> {
  for (let tries = 0; ; tries++) {
    const decision = await decide(db, app, objectReadable)
    if (decision.refused) return { outcome: decision.refused, decisions: tries + 1 }
    const { error } = await settled(wordInsert(db, code, decision))
    if (!error) return { outcome: 'opened', decisions: tries + 1 }
    if (codeOf(error) === '23505') return { outcome: 'quick-lobby-taken', decisions: tries + 1 }
    if (!quickPlayAdmissionMoved(error) || tries >= QUICK_PLAY_ADMISSION_RETRIES) return { outcome: codeOf(error) || messageOf(error), decisions: tries + 1 }
  }
}

const switchPolicy = async (db: Db, enabled: boolean) => {
  const [row] = await db.unsafe(`select public.set_multiplayer_quick_play_catalog_admission('bundesliga', $1::boolean)::text as policy`, [enabled])
  return JSON.parse(String(row.policy)) as { enabled: boolean; generation: number }
}

const roomsLike = async (db: Db, code: string) => await db.unsafe(
  `select room.code, room.settings::text as settings, admission.catalog_revision, admission.reason, admission.pool_digest, admission.generation::text as generation
   from public.multiplayer_rooms room left join public.multiplayer_quick_play_admissions admission on admission.room_id = room.id
   where room.code = $1`, [code])

const CLAIM = `select slot_number from public.claim_multiplayer_room_seat($1::uuid, $2::uuid, 'Entrant', '4-3-3', $3, false, false, now()`
const claim = (db: Db, roomId: string, user: string, app: Row) =>
  db.unsafe(`${CLAIM}, array(select jsonb_array_elements_text($4::text::jsonb)))`, [roomId, user, `token-${user}`, JSON.stringify(readableCatalogRevisions(app))])
const olderClaim = (db: Db, roomId: string, user: string) => db.unsafe(`${CLAIM})`, [roomId, user, `token-${user}`])

Deno.test({
  name: '"Jogar agora": the catalog admission of a lobby of the queue',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn(t) {
    const sql = connectSettlementSql(url!, 1)
    const older = connectSettlementSql(url!, 1)
    const newer = connectSettlementSql(url!, 1)
    const operator = connectSettlementSql(url!, 1)
    const crowd = connectSettlementSql(url!, 8)
    const committed: string[] = []
    const users: string[] = []
    const open_: Array<() => Promise<void>> = []
    const pidOf = async (db: Db) => Number((await db.unsafe('select pg_backend_pid() as pid'))[0].pid)
    /** Waits until the backend `pid` is blocked by the backend `holder`. */
    const blockedBy = async (pid: number, holder: number, label: string) => {
      const deadline = Date.now() + WAIT_MS
      for (;;) {
        const [row] = await sql.unsafe('select $2::int = any(pg_blocking_pids($1::int)) as blocked', [pid, holder])
        if (row.blocked === true) return
        if (Date.now() > deadline) throw new Error(`${label}: never waited`)
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
    }
    /** A transaction on `client` that runs `work` and stays open until `commit()`. */
    const held = async <T>(client: SqlClient, label: string, work: (tx: SqlTx) => PromiseLike<T>) => {
      let commitNow = () => {}
      const gate = new Promise<void>((resolve) => { commitNow = resolve })
      let done: (result: { pid: number; value: T }) => void = () => {}
      const ran = new Promise<{ pid: number; value: T }>((resolve) => { done = resolve })
      const transaction = Promise.resolve(client.begin(async (tx) => {
        const pid = await pidOf(tx)
        done({ pid, value: await work(tx) })
        await gate
      }))
      transaction.catch(() => {})
      const commit = async () => { commitNow(); await within(transaction, `${label} commit`) }
      open_.push(commit)
      const { pid, value } = await within(Promise.race([ran, transaction.then(() => { throw new Error(`${label} ended early`) })]), label)
      return { pid, value, commit: async () => { await commit(); open_.splice(open_.indexOf(commit), 1) } }
    }
    const code = (suffix: string) => { const value = `${TAG}${suffix}`; committed.push(value); return value }
    // A failed step must not leave a transaction open: each client has one connection, and the next
    // step would queue behind it forever.
    const step = (name: string, fn: () => Promise<void>) => t.step(name, async () => {
      try {
        await fn()
      } finally {
        for (const close of open_.splice(0)) await close().catch(() => {})
      }
    })

    try {
      await switchPolicy(operator, false)

      await step('the row of the policy is one the room function reads', async () => {
        const off = await readPolicy(sql)
        assert(off, 'the Bundesliga has a row')
        assertEquals(quickPlayAdmissionPlan(off, 'bundesliga', 'multi-bundesliga'), { kind: 'legacy', generation: off.generation })
        const plan = quickPlayAdmissionPlan({ ...off, enabled: true }, 'bundesliga', 'multi-bundesliga')
        // The digest of the row is the one of this tree's manifest of E: the function opens E, and
        // the trigger pins it, on the same object.
        assert(plan.kind === 'revision', `plan ${plan.kind}`)
        assertEquals(plan.ref.revision, E)
        assertEquals(plan.ref.contentHash, E_DIGEST)
        assertEquals(off.digest, E_DIGEST)
        assertEquals(plan.ref.path, `v8/revisions/${E}/multi-bundesliga-${E_DIGEST}.json`)
        // A row this function has no manifest for, or of another league or group: nothing to open.
        assertEquals(quickPlayAdmissionPlan({ ...off, enabled: true, digest: 'f'.repeat(64) }, 'bundesliga', 'multi-bundesliga').kind, 'unknown')
        assertEquals(quickPlayAdmissionPlan({ ...off, enabled: true, revision: 'v8-next' }, 'bundesliga', 'multi-bundesliga').kind, 'unknown')
        assertEquals(quickPlayAdmissionPlan({ ...off, enabled: true }, 'ligue1', 'multi-ligue1').kind, 'unknown')
        assertEquals(quickPlayAdmissionPlan(null, 'bundesliga', 'multi-bundesliga'), { kind: 'none' })
      })

      await step('a lobby an older function inserts before the switch is on A; after it, that function inserts none', async () => {
        const first = code('A1')
        // The older function has inserted and not committed when the operator switches the policy on.
        const insert = await held(older, 'older insert', (tx) => olderInsert(tx, first))
        const operatorPid = await pidOf(operator)
        const switching = settled(switchPolicy(operator, true))
        await blockedBy(operatorPid, insert.pid, 'the switch behind the insert')
        assertEquals((await readPolicy(sql))?.enabled, false, 'the switch has not happened while the insert is open')
        await insert.commit()
        const switched = await within(switching, 'switch on')
        assertEquals(switched.error, null)
        assertEquals(switched.value?.enabled, true)
        // Born before the switch: a lobby on A, as every lobby until then, with no admission row.
        const [row] = await roomsLike(sql, first)
        assertEquals(JSON.parse(String(row.settings)), { quickPlay: MARK, roundSpeed: 'fast' })
        assertEquals(row.catalog_revision, null)
        // From the switch on, the same insert is refused and writes nothing.
        const refused = await settled(olderInsert(older, code('A2')))
        assertEquals([codeOf(refused.error), messageOf(refused.error)], ['MPQ01', 'quick-play-admission-required'])
        assertEquals((await roomsLike(sql, `${TAG}A2`)).length, 0)
      })

      await step('inserts that reach the database during the switch are judged after it', async () => {
        await switchPolicy(operator, false)
        const target = code('B1')
        // The function of 0264 decided with the policy off; an older function is on its way too.
        const before = await decide(newer, READS_E)
        assertEquals(before.admitted, null)
        const switching = await held(operator, 'switch on', (tx) => switchPolicy(tx, true))
        const olderPid = await pidOf(older)
        const newerPid = await pidOf(newer)
        const olderAttempt = settled(olderInsert(older, target))
        const newerAttempt = settled(wordInsert(newer, target, before))
        await blockedBy(olderPid, switching.pid, 'the older insert behind the switch')
        await blockedBy(newerPid, switching.pid, 'the decided insert behind the switch')
        await switching.commit()
        const [olderResult, newerResult] = await within(Promise.all([olderAttempt, newerAttempt]), 'inserts after the switch')
        assertEquals(codeOf(olderResult.error), 'MPQ01', 'the older function opens no lobby on A once the policy is on')
        assertEquals(codeOf(newerResult.error), 'MPQ02', 'a decision made before the switch is not written after it')
        assertEquals((await roomsLike(sql, target)).length, 0)
        // The function decides again, under the policy of now: the lobby is born on E.
        assertEquals(await open(newer, target, READS_E), { outcome: 'opened', decisions: 1 })
        const [row] = await roomsLike(sql, target)
        assertEquals(row.catalog_revision, E)
        assertEquals(row.pool_digest, E_DIGEST)
        assertEquals(JSON.parse(String(row.settings)), { catalogAdmission: E, quickPlay: MARK, roundSpeed: 'fast' })
      })

      await step('the switch off waits for a lobby being born on E; the next one is born on A', async () => {
        await switchPolicy(operator, true)
        const born = code('C1')
        const decision = await decide(newer, READS_E)
        assertEquals(decision.admitted, E)
        const insert = await held(newer, 'E insert', (tx) => wordInsert(tx, born, decision))
        const operatorPid = await pidOf(operator)
        const switching = settled(switchPolicy(operator, false))
        await blockedBy(operatorPid, insert.pid, 'the switch off behind the insert')
        await insert.commit()
        assertEquals((await within(switching, 'switch off')).value?.enabled, false)
        assertEquals((await roomsLike(sql, born))[0].catalog_revision, E, 'the lobby that took the lock first was born on E')
        // A decision for E made before the switch off is not written; decided again, it is A.
        const stale = await settled(wordInsert(newer, code('C2'), decision))
        assertEquals(codeOf(stale.error), 'MPQ02')
        const next = code('C3')
        assertEquals(await open(newer, next, READS_E), { outcome: 'opened', decisions: 1 })
        const [row] = await roomsLike(sql, next)
        assertEquals([row.catalog_revision, row.reason], [LEGACY_CATALOG_REVISION, 'policy-off'])
        assertEquals(JSON.parse(String(row.settings)), { quickPlay: MARK, roundSpeed: 'fast' })
        // And the older function opens lobbies on A again.
        assertEquals((await settled(olderInsert(older, code('C4')))).error, null)
      })

      await step('an opening that meets a switch in the middle decides again and opens one lobby', async () => {
        await switchPolicy(operator, false)
        const target = code('D1')
        const switching = await held(operator, 'switch on', (tx) => switchPolicy(tx, true))
        const newerPid = await pidOf(newer)
        // Reads the policy off (the switch is not committed), inserts behind the lock, is refused
        // as stale, reads again, and opens on E.
        const opening = settled(open(newer, target, READS_E))
        await blockedBy(newerPid, switching.pid, 'the opening behind the switch')
        await switching.commit()
        assertEquals((await within(opening, 'opening')).value, { outcome: 'opened', decisions: 2 })
        assertEquals((await roomsLike(sql, target))[0].catalog_revision, E)
        // The same for an app without E: it decides again and is asked to update. Nothing is written.
        await switchPolicy(operator, false)
        const other = code('D2')
        const again = await held(operator, 'switch on again', (tx) => switchPolicy(tx, true))
        const refused = settled(open(newer, other, READS_C))
        await blockedBy(newerPid, again.pid, 'the opening of the old app behind the switch')
        await again.commit()
        assertEquals((await within(refused, 'opening of the old app')).value, { outcome: 'app-update-required', decisions: 2 })
        assertEquals((await roomsLike(sql, other)).length, 0)
      })

      await step('with the object of E unreadable the lobby is born on A, for every app', async () => {
        await switchPolicy(operator, true)
        for (const [index, app] of [READS_E, READS_C, NO_PROTOCOL].entries()) {
          const target = code(`F${index}`)
          assertEquals(await open(newer, target, app, false), { outcome: 'opened', decisions: 1 })
          const [row] = await roomsLike(sql, target)
          assertEquals([row.catalog_revision, row.reason, row.pool_digest], [LEGACY_CATALOG_REVISION, 'object-unavailable', null])
          assertEquals(JSON.parse(String(row.settings)), { quickPlay: MARK, roundSpeed: 'fast' })
        }
        // With the object readable, an app without E opens nothing.
        for (const [index, app] of [READS_C, NO_PROTOCOL].entries()) {
          const target = code(`G${index}`)
          assertEquals(await open(newer, target, app), { outcome: 'app-update-required', decisions: 1 })
          assertEquals((await roomsLike(sql, target)).length, 0)
        }
      })

      await step('a burst on one code, older and new functions mixed: one lobby on E, seats only for apps that read E', async () => {
        await switchPolicy(operator, true)
        // The code that follows the newest room of the queue, as enterQuickRoom reads it.
        const target = await quickPlayLobbyCode(SECRET, `${TAG}C4`)
        committed.push(target)
        const attempts = await within(Promise.all([
          ...Array.from({ length: 6 }, () => settled(olderInsert(crowd, target)).then((result) => `older:${codeOf(result.error) || 'opened'}`)),
          ...Array.from({ length: 8 }, () => open(crowd, target, READS_E).then((result) => `new:${result.outcome}`)),
          ...Array.from({ length: 4 }, () => open(crowd, target, READS_C).then((result) => `old-app:${result.outcome}`)),
        ]), 'burst of openings')
        const count = (label: string) => attempts.filter((attempt) => attempt === label).length
        assertEquals(count('older:MPQ01'), 6, `older functions: ${attempts.filter((a) => a.startsWith('older')).join(' ')}`)
        assertEquals(count('new:opened'), 1, `new functions: ${attempts.filter((a) => a.startsWith('new')).join(' ')}`)
        assertEquals(count('new:quick-lobby-taken'), 7)
        assertEquals(count('old-app:app-update-required'), 4)
        const rows = await roomsLike(sql, target)
        assertEquals(rows.length, 1, 'one lobby for the burst')
        assertEquals(rows[0].catalog_revision, E)
        const [{ id: roomId }] = await sql.unsafe('select id::text as id from public.multiplayer_rooms where code = $1', [target])

        // The entrants: 10 apps that read E, 5 that do not, and 5 requests still served by a
        // function from before 0264 (the claim of 0075), all at the same moment.
        const accounts = Array.from({ length: 20 }, () => crypto.randomUUID())
        users.push(...accounts)
        await sql.unsafe(`insert into auth.users (id, email) select id::uuid, 'qca-' || id || '@example.invalid' from jsonb_array_elements_text($1::text::jsonb) as account(id)`, [JSON.stringify(accounts)])
        const claims = await within(Promise.all(accounts.map((account, index) => {
          const attempt = index < 10 ? claim(crowd, String(roomId), account, READS_E)
            : index < 13 ? claim(crowd, String(roomId), account, READS_C)
            : index < 15 ? claim(crowd, String(roomId), account, NO_PROTOCOL)
            : olderClaim(crowd, String(roomId), account)
          return settled(attempt).then((result) => result.error ? messageOf(result.error) : `seat ${result.value?.[0]?.slot_number}`)
        })), 'burst of claims')
        assertEquals(claims.slice(0, 10).map((answer) => Number(answer.replace('seat ', ''))).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
          'the apps that read E take the ten lowest seats, one each')
        assertEquals(claims.slice(10, 15), Array(5).fill('app-update-required'))
        assertEquals(claims.slice(15), Array(5).fill('quick-play-writer-outdated'))
        const seats = await sql.unsafe(`select auth_user_id::text as account, slot_number from public.multiplayer_players where room_id = $1::uuid order by slot_number`, [roomId])
        assertEquals(seats.map((seat) => Number(seat.slot_number)), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
        assertEquals(seats.map((seat) => String(seat.account)).sort(), accounts.slice(0, 10).sort(), 'no account of an app without E holds a seat')
      })

      await step('a kickoff nobody finished comes back to the same lobby on E', async () => {
        await switchPolicy(operator, true)
        const target = code('K1')
        assertEquals((await open(newer, target, READS_E)).outcome, 'opened')
        const [{ id: roomId }] = await sql.unsafe('select id::text as id from public.multiplayer_rooms where code = $1', [target])
        const accounts = users.slice(0, 2)
        for (const account of accounts) await claim(sql, String(roomId), account, READS_E)
        // The CAS of start_draft (pin, digest and token together), by a process that then died.
        await sql.unsafe(
          `update public.multiplayer_rooms set status = 'drafting', started_at = now() - interval '16 minutes', updated_at = now() - interval '16 minutes', replay_pool_hash = $2,
             settings = settings || jsonb_build_object('catalogRevision', $3::text, 'draftInitialization', jsonb_build_object('token', 'dead', 'claimedAt', now() - interval '16 minutes'))
           where id = $1::uuid`, [roomId, E_DIGEST, E])
        // The presence reconciliation of the room function, 16 minutes later, with both entrants there.
        await sql.begin(async (tx) => {
          await tx.unsafe(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`)
          await tx.unsafe(`update public.multiplayer_players set last_seen_at = now() where room_id = $1::uuid`, [roomId])
          await tx.unsafe(
            `select public.reconcile_multiplayer_room_presence($1::uuid, now() - interval '2 minutes', now() - interval '2 minutes', now(), null, 2)`, [roomId])
        })
        const [room] = await sql.unsafe(`select status, replay_pool_hash, settings::text as settings from public.multiplayer_rooms where id = $1::uuid`, [roomId])
        const settings = JSON.parse(String(room.settings)) as Row
        assertEquals(room.status, 'lobby', 'the expired kickoff is a lobby again')
        assertEquals([settings.catalogAdmission, settings.catalogRevision, room.replay_pool_hash, settings.quickPlay], [E, E, E_DIGEST, MARK])
        assertEquals(settings.draftInitialization, undefined)
        // The reopened lobby is still E for a seat, with the policy off too.
        await switchPolicy(operator, false)
        const late = await settled(claim(sql, String(roomId), users[12], READS_C))
        assertEquals(messageOf(late.error), 'app-update-required')
        assertEquals(messageOf((await settled(olderClaim(sql, String(roomId), users[16]))).error), 'quick-play-writer-outdated')
        assertEquals(Number((await claim(sql, String(roomId), users[2], READS_E))[0].slot_number), 3)
      })

      await step('the prune closes and deletes a lobby with an admission as any other', async () => {
        await rolledBack(sql, async (tx) => {
          await switchPolicy(tx, true)
          const idle = `${TAG}P1`
          const anchor = `${TAG}P2`
          for (const target of [idle, anchor]) assertEquals((await open(tx, target, READS_E)).outcome, 'opened')
          // Rolled back: the rooms of the database would take the anchor or a place in a batch.
          await tx.unsafe(`delete from public.multiplayer_rooms where code not in ($1, $2)`, [idle, anchor])
          await tx.unsafe(`update public.multiplayer_rooms set created_at = now() - interval '8 hours', updated_at = now() - interval '7 hours' where code = $1`, [idle])
          await tx.unsafe(`set constraints all immediate`)
          await tx.unsafe(`select public.prune_multiplayer_rooms(now())`)
          const [closed] = await tx.unsafe(`select status, settings::text as settings from public.multiplayer_rooms where code = $1`, [idle])
          assertEquals([closed.status, JSON.parse(String(closed.settings))], ['finished', { quickPlay: MARK }], 'closed with its mark alone, as 0258 closes a room of the queue')
          await tx.unsafe(`select public.prune_multiplayer_rooms(now() + interval '1 hour')`)
          assertEquals((await roomsLike(tx, idle)).length, 0, 'deleted by the next prune')
          const [{ left }] = await tx.unsafe(`select count(*)::integer as left from public.multiplayer_quick_play_admissions admission where not exists (select 1 from public.multiplayer_rooms room where room.id = admission.room_id)`)
          assertEquals(Number(left), 0, 'no admission outlives its room')
          assertEquals((await roomsLike(tx, anchor))[0].catalog_revision, E, 'the anchor of the chain stays, with its admission')
        })
      })

      await step('the rollback file gives back the claim of 0075 and deletes nothing', async () => {
        await switchPolicy(operator, false)
        const rollback = Deno.readTextFileSync(new URL('../../supabase/rollback/quick_play_catalog_admission.sql', import.meta.url))
        const migration0075 = Deno.readTextFileSync(new URL('../../supabase/migrations/0075_multiplayer_guest_token_reclaim.sql', import.meta.url))
        const claim8 = `'public.claim_multiplayer_room_seat(uuid, uuid, text, text, text, boolean, boolean, timestamptz)'::regprocedure`
        const describe = (tx: SqlTx) => tx.unsafe(
          `select pg_get_functiondef(p.oid) as definition, p.proacl::text as acl, p.proowner::regrole::text as owner, p.prosecdef, p.proconfig::text as config
           from pg_proc p where p.oid = ${claim8}`)
        await rolledBack(sql, async (tx) => {
          const [counts] = await tx.unsafe(`select (select count(*) from public.multiplayer_quick_play_admissions)::integer as admissions, (select count(*) from public.multiplayer_quick_play_catalog_policy)::integer as policies`)
          assert(Number(counts.admissions) > 0)
          await tx.unsafe(rollback)
          const [after] = await describe(tx)
          // The definition the file leaves is the one of 0075, to the letter.
          await tx.unsafe(migration0075)
          const [original] = await describe(tx)
          assertEquals(after, original)
          assert(String(after.definition).includes('for update;') && !String(after.definition).includes('multiplayer_quick_play_admissions'))
          const [left] = await tx.unsafe(
            `select (select count(*) from pg_trigger where tgrelid = 'public.multiplayer_rooms'::regclass and tgname like 'guard_multiplayer_quick_play_admission%')::integer as triggers,
               (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'claim_multiplayer_room_seat')::integer as claims,
               (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'guard_multiplayer_quick_play_admission')::integer as guards,
               (select count(*) from public.multiplayer_quick_play_admissions)::integer as admissions,
               (select count(*) from public.multiplayer_quick_play_catalog_policy)::integer as policies`)
          assertEquals(left, { triggers: 0, claims: 1, guards: 0, admissions: counts.admissions, policies: counts.policies })
          // The pins of the rooms are theirs: the lobby reopened above is still pinned on E.
          const [pinned] = await tx.unsafe(`select settings->>'catalogRevision' as pin, replay_pool_hash from public.multiplayer_rooms where code = $1`, [`${TAG}K1`])
          assertEquals([pinned.pin, pinned.replay_pool_hash], [E, E_DIGEST])
          // And the queue is the one from before 0264: the insert of an older function, the claim of 0075.
          const [room] = await olderInsert(tx, `${TAG}R1`)
          assertEquals(JSON.parse(String(room.settings)), { quickPlay: MARK, roundSpeed: 'fast' })
          assertEquals(Number((await olderClaim(tx, String(room.id), users[19]))[0].slot_number), 1)
        })
        // Rolled back: 0264 is in place again.
        const [{ triggers }] = await sql.unsafe(`select count(*)::integer as triggers from pg_trigger where tgrelid = 'public.multiplayer_rooms'::regclass and tgname like 'guard_multiplayer_quick_play_admission%'`)
        assertEquals(Number(triggers), 2)
      })
    } finally {
      for (const close of open_.splice(0)) await close().catch(() => {})
      await switchPolicy(operator, false).catch(() => {})
      const codes = JSON.stringify(committed)
      await sql.unsafe(`delete from public.multiplayer_rooms where code like $1 or code = any(array(select jsonb_array_elements_text($2::text::jsonb)))`, [`${TAG}%`, codes])
      if (users.length > 0) await sql.unsafe(`delete from auth.users where id = any(array(select jsonb_array_elements_text($1::text::jsonb)::uuid))`, [JSON.stringify(users)])
      const [left] = await sql.unsafe(
        `select (select count(*) from public.multiplayer_rooms where code like $1 or code = any(array(select jsonb_array_elements_text($2::text::jsonb))))::integer as rooms,
           (select count(*) from public.multiplayer_quick_play_admissions admission where not exists (select 1 from public.multiplayer_rooms room where room.id = admission.room_id))::integer as admissions,
           (select enabled from public.multiplayer_quick_play_catalog_policy where competition = 'bundesliga') as enabled`, [`${TAG}%`, codes])
      for (const client of [sql, older, newer, operator, crowd]) await (client as unknown as { end(): Promise<void> }).end()
      assertEquals(left, { rooms: 0, admissions: 0, enabled: false }, 'rooms, admissions or the policy left behind')
    }
  },
})

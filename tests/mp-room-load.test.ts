import { EventEmitter } from 'node:events'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { formatDoComparison } from '../scripts/mp-refactor/room-load-do.mjs'
import {
  LEGACY_PRODUCTION_REF,
  NOT_MEASURED,
  STAGING_NOT_MEASURED,
  StagingSqlError,
  api,
  assertLocalApi,
  collectServerSide,
  legacyTarget,
  localProbe,
  main,
  openStagingSql,
  stagingDatabaseOptions,
  stagingProbe,
  formatComparison,
  formatResult,
  parseEnvFile,
  parseRequestLogLine,
  resetStatements,
  phaseAt,
  summarizeRequests,
  countKongConnectionReuse,
  kongWorkerConnections,
  summarizeLostRequestLines,
  summarizeRuntimeLines,
  summarizeServerLogs,
  summarizeTransitions,
  summarizeRealtimeRecoveries,
  trackRealtimeRecovery,
  verdict,
} from '../scripts/mp-refactor/room-load.mjs'

const marks = [
  { phase: 'lobby', at: 1_000 },
  { phase: 'draft', at: 2_000 },
  { phase: 'matches', at: 3_000 },
  { phase: 'end', at: 4_000 },
]

function request(action: string, at: number, ms: number, error: string | null = null, bytes = 100) {
  return { type: 'request', at, client: 0, action, ms, status: error ? 500 : 200, bytes, ok: !error, error }
}

function resultWith(overrides: Record<string, unknown> = {}) {
  const requests = [request('get_room', 1_500, 40), request('get_room', 3_500, 60), request('start_draft', 1_900, 80, 'arena-waiting')]
  return {
    config: { clients: 2, competition: 'worldcup2026', label: 'unit' },
    outcome: { finished: true, finalStatus: 'finished', finalRound: 8, joined: 2, resultRows: 2, wallSeconds: 300 },
    phaseSeconds: { lobby: 1, draft: 1, matches: 1, end: 1 },
    generator: { cpuCores: 0.1, loopDelayP99Ms: 21, rssMb: 300 },
    client: summarizeRequests(requests, marks),
    server: summarizeServerLogs([], marks),
    runtime: summarizeRuntimeLines([]),
    errorLogLines: 0,
    cpu: {},
    edgeCpuMsPerRequest: null,
    realtime: { phases: {}, sentByEvent: {}, disconnectedAtEnd: 0 },
    transitions: [],
    statements: [],
    screenErrors: {},
    ...overrides,
  }
}

describe('multiplayer room load test (scripts/mp-refactor/room-load.mjs)', () => {
  it('only accepts an API on this machine', () => {
    expect(assertLocalApi('http://127.0.0.1:54321')).toBe('http://127.0.0.1:54321')
    expect(assertLocalApi('http://localhost:54321')).toBe('http://localhost:54321')
    expect(() => assertLocalApi('https://abcdefgh.supabase.co')).toThrow(/only runs against a local stack/)
    expect(() => assertLocalApi('https://38zero.com.br')).toThrow(/only runs against a local stack/)
    // A host that only starts like a local one is still remote.
    expect(() => assertLocalApi('http://127.0.0.1.example.com')).toThrow(/only runs against a local stack/)
    expect(() => assertLocalApi('http://localhost.example.com')).toThrow(/only runs against a local stack/)
    expect(() => assertLocalApi('')).toThrow(/not a URL/)
  })

  it('cuts the established local socket and waits for a subscription on a replacement', () => {
    class Socket extends EventEmitter {
      readyState = 0
      closeRequested = false

      constructor(readonly url: URL, readonly protocols: string[], readonly options: object) {
        super()
      }

      terminate() {
        this.readyState = 2
        this.closeRequested = true
      }
    }
    let time = 100
    const host = 'ws://127.0.0.1:54321/realtime/v1/websocket'
    const recovery = trackRealtimeRecovery(Socket, 'http://127.0.0.1:54321', () => time)
    expect(() => new recovery.Transport('ws://localhost:54321/realtime/v1/websocket', [])).toThrow(/outside the local endpoint/)
    expect(() => new recovery.Transport('ws://127.0.0.1:54321/functions/v1/websocket', [])).toThrow(/outside the local endpoint/)

    const socket = new recovery.Transport(host, ['test'])
    expect(socket.options).toEqual({ followRedirects: false })
    expect(socket.protocols).toEqual(['test'])
    socket.readyState = 1
    expect(recovery.drop()).toBe(false)
    recovery.onRealtimeStatus(true)
    expect(recovery.drop()).toBe(true)
    expect(socket.closeRequested).toBe(true)
    expect(recovery.drop()).toBe(false)
    socket.emit('close')
    recovery.onRealtimeStatus(false)
    const replacement = new recovery.Transport(host, ['test'])
    replacement.readyState = 1
    expect(recovery.measurement.recoveredAt).toBeNull()
    time = 325
    recovery.onRealtimeStatus(true)

    const report = summarizeRealtimeRecoveries(1, [recovery.measurement], 350)
    expect(report.drop).toEqual({ planned: 1, cut: 1 })
    expect(report.rows).toMatchObject([{ count: 1, recovered: 1, notRecovered: 0, p50: 225, p95: 225, max: 225 }])
    expect(verdict(resultWith({ reconnects: report }))).toEqual({ pass: true, reasons: [] })
  })

  it('fails the scenario for missing cuts, closes or timely resubscriptions', () => {
    const report = summarizeRealtimeRecoveries(4, [
      { performed: true, closedAt: 200, recoveredAt: 550 },
      { performed: true, closedAt: 220, recoveredAt: 300 },
      { performed: true, closedAt: 500, recoveredAt: null },
    ], 500)
    expect(report.drop).toEqual({ planned: 4, cut: 3 })
    expect(report.rows).toMatchObject([{ count: 2, recovered: 1, notRecovered: 1, p95: 80 }])
    expect(verdict(resultWith({ reconnects: report }))).toEqual({
      pass: false,
      reasons: [
        '3 of 4 planned socket cuts were performed',
        '2 of 3 performed socket cuts closed before the run ended',
        '1 of 2 closed sockets resubscribed before the run ended',
      ],
    })
  })

  it('reads the `supabase status -o env` file', () => {
    expect(parseEnvFile('API_URL="http://127.0.0.1:1"\nANON_KEY=abc\n# note\n\nbroken line')).toEqual({
      API_URL: 'http://127.0.0.1:1',
      ANON_KEY: 'abc',
    })
  })

  it('puts a moment in the phase that had started by then', () => {
    expect(phaseAt(marks, 500)).toBeNull()
    expect(phaseAt(marks, 1_000)).toBe('lobby')
    expect(phaseAt(marks, 2_999)).toBe('draft')
    expect(phaseAt(marks, 9_000)).toBe('end')
  })

  it('summarizes requests per action and per phase, and keeps expected answers apart from failures', () => {
    const rows = summarizeRequests([
      request('get_room', 1_100, 10, null, 1_000),
      request('get_room', 1_200, 30, null, 3_000),
      request('get_room', 3_100, 500, 'request-timeout'),
      request('start_draft', 1_300, 20, 'arena-waiting'),
    ], marks)
    const all = rows.find((row) => row.action === 'get_room' && row.phase === 'all')
    expect(all).toMatchObject({ calls: 3, p50: 30, p95: 500, max: 500, maxBytes: 3_000, errors: 1, unexpectedErrors: 1 })
    expect(all?.errorCodes).toEqual({ 'request-timeout': 1 })
    expect(rows.find((row) => row.action === 'get_room' && row.phase === 'lobby')).toMatchObject({ calls: 2, p95: 30, meanBytes: 2_000 })
    expect(rows.find((row) => row.action === 'get_room' && row.phase === 'matches')).toMatchObject({ calls: 1, errors: 1 })
    // A seat that asks to start before the room is full gets a normal "wait" answer.
    expect(rows.find((row) => row.action === 'start_draft' && row.phase === 'all')).toMatchObject({ errors: 1, unexpectedErrors: 0 })
  })

  it('reads the function log lines of `docker logs -t`', () => {
    const line = '2026-11-20T00:24:38.755492113Z {"tag":"mp-request","action":"get_room","status":200,"ok":true,"error":null,"latencyMs":42,"sql":7,"auth":0,"storage":0}'
    expect(parseRequestLogLine(line)).toEqual({
      at: Date.parse('2026-11-20T00:24:38.755Z'),
      entry: expect.objectContaining({ action: 'get_room', latencyMs: 42, sql: 7 }),
    })
    expect(parseRequestLogLine('2026-11-20T00:24:38Z serving the request with /tmp/x')).toBeNull()
    expect(parseRequestLogLine('2026-11-20T00:24:38Z {"tag":"mp-request","action":"get_ro')).toBeNull()

    const failed = line.replace('"ok":true,"error":null', '"ok":false,"error":"room-not-found"').replace('"latencyMs":42', '"latencyMs":90')
    const rows = summarizeServerLogs([line, failed, 'noise'], [{ phase: 'lobby', at: 0 }])
    expect(rows.find((row) => row.phase === 'all')).toMatchObject({
      action: 'get_room', calls: 2, p50: 42, p95: 90, sqlPerRequest: 7, authPerRequest: 0, errorCodes: { 'room-not-found': 1 },
    })
  })

  it('counts retired and killed workers apart', () => {
    const runtime = summarizeRuntimeLines([
      '2026-11-20T00:24:38Z CPU time soft limit reached: isolate: 5f14fffa-dbf7-42b0-95ce-9372801e9be9',
      '2026-11-20T00:24:38Z early termination has been triggered: isolate: 5f14fffa-dbf7-42b0-95ce-9372801e9be9',
      '2026-11-20T00:24:39Z CPU time hard limit reached: isolate: 22afc995-b5b4-4da3-b7f5-7308baad9aaf',
      '2026-11-20T00:24:40Z {"code":"WORKER_LIMIT"}',
    ])
    expect(runtime).toMatchObject({ cpuSoftLimit: 1, earlyTermination: 1, cpuHardLimit: 1, workerErrors: 1, isolatesNamed: 2, killed: 2 })
  })

  it('counts the requests the local stack lost, by cause, and reads the connections of Kong', () => {
    const lost = summarizeLostRequestLines([
      '2026-11-20T04:55:45.958Z user worker failed to respond: request cannot be handled because the worker has already retired',
      '2026-11-20T04:55:45.964Z [functions] worker error WorkerAlreadyRetired: request cannot be handled because the worker has already retired',
      '2026-11-20T04:00:51.119Z [Error] [multiplayer-room] TypeError: error sending request from 172.18.0.8:56742 for http://kong:8000/rest/v1/multiplayer_players?id=eq.x (172.18.0.3:8000): client error (SendRequest): connection closed before message completed',
      '2026-11-20T04:00:51.193Z [Error] TypeError: error sending request from 172.18.0.8:36900 for http://kong:8000/auth/v1/user (172.18.0.3:8000): client error (SendRequest): connection error: Connection reset by peer (os error 104)',
      '2026-11-20T04:00:51.193Z Caused by Error: Connection reset by peer (os error 104)',
      '2026-11-20T04:00:51.193Z [Error] [multiplayer-room] draft-abandoned',
    ])
    expect(lost).toEqual({ onRetiredWorker: 1, gatewayConnectionLost: 2 })

    // The CLI template sets no worker_connections: nginx's default applies.
    expect(kongWorkerConnections('worker_processes 1;\nevents {\n    multi_accept on;\n}\nhttp {\n}\n')).toBe(512)
    expect(kongWorkerConnections('events {\n    multi_accept on;\n    worker_connections 4096;\n}\n')).toBe(4096)
    expect(countKongConnectionReuse([
      '2026/11/20 11:22:19 [warn] 10495#0: 384 worker_connections are not enough, reusing connections',
      '2026/11/20 11:22:20 [warn] 10495#0: *4609 a client request body is buffered to a temporary file',
    ])).toBe(1)
  })

  it('measures how long a room change takes to reach the other players', () => {
    const rows = summarizeTransitions([
      { key: 'lobby:0', at: 1_000 },
      { key: 'live:1', at: 5_000 },
      { key: 'live:1', at: 5_200 },
      { key: 'live:1', at: 9_000 },
      { key: 'ready:1', at: 12_000 },
    ], 3)
    expect(rows.map((row) => row.key)).toEqual(['live:1', 'ready:1'])
    expect(rows[0]).toMatchObject({ reached: 3, missing: 0, p50: 200, max: 4_000 })
    expect(rows[1]).toMatchObject({ reached: 1, missing: 2, max: 0 })
  })

  it('passes only a room that ended with no failure and every p95 under one second', () => {
    expect(verdict(resultWith())).toEqual({ pass: true, reasons: [] })
    expect(verdict(resultWith({ outcome: { finished: false, finalStatus: 'live', finalRound: 3, joined: 2, resultRows: 0, wallSeconds: 1 } })).reasons)
      .toEqual(['room ended as "live", not finished'])
    expect(verdict(resultWith({ outcome: { finished: true, finalStatus: 'finished', finalRound: 8, joined: 1, resultRows: 1, wallSeconds: 1 } })).reasons)
      .toEqual(['1 players never got a seat'])
    expect(verdict(resultWith({ client: summarizeRequests([request('get_room', 1_500, 1_200)], marks) })).reasons)
      .toEqual(['p95 over 1000 ms: get_room 1200 ms'])
    expect(verdict(resultWith({ client: summarizeRequests([request('heartbeat', 1_500, 50, 'http-546')], marks) })).reasons)
      .toEqual(['1 failed requests'])
    expect(verdict(resultWith({ runtime: summarizeRuntimeLines(['CPU time hard limit reached: isolate: x']) })).reasons)
      .toEqual(['1 worker kill or error lines in the Edge log'])
  })

  it('writes the report of one run and the comparison of several', () => {
    const report = formatResult(resultWith())
    expect(report).toContain('## 2 players, worldcup2026 (unit)')
    expect(report).toContain('Result: **pass**.')
    expect(report).toContain('| get_room | 2 | 40 | 60 | 60 | 100 B | 100 B | - |')
    expect(report).toContain('| start_draft | 1 | 80 | 80 | 80 | 100 B | 100 B | arena-waiting ×1 |')
    const comparison = formatComparison([resultWith(), resultWith({ config: { clients: 48, competition: 'worldcup2026', label: '' } })])
    expect(comparison).toContain('| | 2 unit | 48 |')
    expect(comparison).toContain('| get_room p95 ms (calls) | 60 (2) | 60 (2) |')
  })
})

// A made-up staging ref: the real one does not exist yet and comes in by --staging-ref.
const STAGING = 'stagingrefabcdefghij'
const PROD = LEGACY_PRODUCTION_REF
const STAGING_URL = `https://${STAGING}.supabase.co`

class FakeSocket extends EventEmitter {
  readyState = 0

  constructor(readonly url: URL, readonly protocols: string[], readonly options: object) {
    super()
  }

  terminate() {
    this.readyState = 2
  }
}

function stagingResult(overrides: Record<string, unknown> = {}) {
  return resultWith({
    target: 'staging',
    server: null,
    runtime: null,
    lostRequests: null,
    kong: null,
    errorLogLines: null,
    cpu: null,
    edgeCpuMsPerRequest: null,
    statements: null,
    realtime: { phases: { lobby: { sent: null, sentPerSecond: null, delivered: 12, deliveredPerSecond: 1.5, peakDelivered: 4 } }, sentByEvent: null, disconnectedAtEnd: 0 },
    notMeasured: { ...STAGING_NOT_MEASURED, statements: 'staging SQL failed (42501)', realtimeSent: 'staging SQL failed (42501)' },
    ...overrides,
  })
}

describe('legacy room load test against staging (scripts/mp-refactor/room-load.mjs)', () => {
  const dirs: string[] = []
  afterEach(() => {
    vi.restoreAllMocks()
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })
  const scratch = () => {
    const dir = mkdtempSync(join(tmpdir(), 'room-load-staging-'))
    dirs.push(dir)
    return dir
  }
  const secretFile = (dir: string, name: string, text: string, mode = 0o600) => {
    const file = join(dir, name)
    writeFileSync(file, text)
    chmodSync(file, mode)
    return file
  }

  it('stays local without a staging target, and takes only https://<ref>.supabase.co with one', () => {
    expect(legacyTarget({ apiUrl: 'http://127.0.0.1:54321' })).toEqual({ kind: 'local', apiUrl: 'http://127.0.0.1:54321' })
    expect(() => legacyTarget({ apiUrl: STAGING_URL })).toThrow(/only runs against a local stack/)
    expect(legacyTarget({ apiUrl: STAGING_URL, target: 'staging', stagingRef: STAGING })).toEqual({ kind: 'staging', apiUrl: STAGING_URL, ref: STAGING })
    expect(legacyTarget({ apiUrl: `${STAGING_URL}/`, target: 'staging', stagingRef: STAGING }).apiUrl).toBe(STAGING_URL)
    // Each half alone is refused: the target needs its ref, the ref needs the target.
    expect(() => legacyTarget({ apiUrl: STAGING_URL, target: 'staging' })).toThrow(/needs --staging-ref/)
    expect(() => legacyTarget({ apiUrl: 'http://127.0.0.1:54321', stagingRef: STAGING })).toThrow(/--staging-ref needs --target staging/)
    expect(() => legacyTarget({ apiUrl: 'http://127.0.0.1:54321', target: 'staging', stagingRef: STAGING })).toThrow(/staging is https only/)
    expect(() => legacyTarget({ apiUrl: STAGING_URL, target: 'production' })).toThrow(/--target is local or staging/)
    expect(() => legacyTarget({ apiUrl: STAGING_URL, target: 'staging', stagingRef: 'Staging' })).toThrow(/20 lowercase letters/)
  })

  it('refuses production in every combination', () => {
    const prodUrl = `https://${PROD}.supabase.co`
    for (const input of [
      { apiUrl: prodUrl },
      { apiUrl: prodUrl, target: 'staging', stagingRef: PROD },
      { apiUrl: prodUrl, target: 'staging', stagingRef: STAGING },
      { apiUrl: STAGING_URL, target: 'staging', stagingRef: PROD },
      { apiUrl: `https://${PROD.toUpperCase()}.supabase.co`, target: 'staging', stagingRef: STAGING },
      { apiUrl: `${STAGING_URL}/?project=${PROD}`, target: 'staging', stagingRef: STAGING },
      { apiUrl: `http://127.0.0.1:54321/${PROD}` },
    ]) {
      expect(() => legacyTarget(input), JSON.stringify(input)).toThrow(/production/)
    }
  })

  it('refuses http, ports, user info, paths and look-alike hosts for staging', () => {
    const refused = [
      `http://${STAGING}.supabase.co`,
      `https://${STAGING}.supabase.co:8443`,
      `https://${STAGING}.supabase.co:443`,
      `https://user:pass@${STAGING}.supabase.co`,
      `https://${STAGING}.supabase.co/functions/v1`,
      `https://${STAGING}.supabase.co?x=1`,
      `https://${STAGING}.supabase.co#x`,
      `https://${STAGING}.supabase.co.example.com`,
      `https://${STAGING}.supabase.com`,
      `https://${STAGING}.supabase.co.`,
      `https://x.${STAGING}.supabase.co`,
      `https://${STAGING}-supabase.co`,
      `https://${STAGING.toUpperCase()}.supabase.co`,
      'https://otherrefabcdefghijkl.supabase.co',
      'https://mp-staging.38zero.com.br',
      ` ${STAGING_URL}`,
      'not a url',
    ]
    for (const apiUrl of refused) {
      expect(() => legacyTarget({ apiUrl, target: 'staging', stagingRef: STAGING }), apiUrl).toThrow(/refusing API_URL for staging/)
    }
  })

  it('cuts Realtime sockets on staging only on its own endpoint, and never builds one for production', () => {
    const recovery = trackRealtimeRecovery(FakeSocket, STAGING_URL, () => 0, { target: 'staging', stagingRef: STAGING })
    const socket = new recovery.Transport(`wss://${STAGING}.supabase.co/realtime/v1/websocket?vsn=1.0.0`, [])
    expect(socket.options).toEqual({ followRedirects: false })
    expect(() => new recovery.Transport(`wss://${PROD}.supabase.co/realtime/v1/websocket`, [])).toThrow(/outside the staging endpoint/)
    expect(() => new recovery.Transport(`ws://${STAGING}.supabase.co/realtime/v1/websocket`, [])).toThrow(/outside the staging endpoint/)

    const Base = vi.fn()
    expect(() => trackRealtimeRecovery(Base, `https://${PROD}.supabase.co`, Date.now, { target: 'staging', stagingRef: STAGING })).toThrow(/production/)
    expect(() => trackRealtimeRecovery(Base, STAGING_URL, Date.now, { target: 'staging', stagingRef: PROD })).toThrow(/production/)
    // Without a target it is the local check it always was.
    expect(() => trackRealtimeRecovery(Base, STAGING_URL)).toThrow(/only runs against a local stack/)
    expect(Base).not.toHaveBeenCalled()
  })

  it('reads the staging database URL only for the staging project', () => {
    const direct = `postgresql://postgres:s3cr%40t@db.${STAGING}.supabase.co:5432/postgres`
    expect(stagingDatabaseOptions(`${direct}\n`, STAGING)).toEqual({ host: `db.${STAGING}.supabase.co`, port: 5432, user: 'postgres', password: 's3cr@t', database: 'postgres' })
    expect(stagingDatabaseOptions(`postgres://postgres.${STAGING}:pw@aws-0-sa-east-1.pooler.supabase.com:6543/postgres?sslmode=require`, STAGING))
      .toMatchObject({ host: 'aws-0-sa-east-1.pooler.supabase.com', port: 6543, user: `postgres.${STAGING}` })

    for (const [url, why] of [
      [`postgresql://postgres:pw@db.${PROD}.supabase.co:5432/postgres`, /production/],
      [`postgres://postgres.${PROD}:pw@aws-0-sa-east-1.pooler.supabase.com:6543/postgres`, /production/],
      [`postgres://postgres.%71rmhjbpautuaccksglhs:pw@aws-0-sa-east-1.pooler.supabase.com:6543/postgres`, /production/],
      ['postgresql://postgres:pw@db.otherrefabcdefghijkl.supabase.co:5432/postgres', /another project/],
      [`postgres://postgres.otherrefabcdefghijkl:pw@aws-0-sa-east-1.pooler.supabase.com:6543/postgres`, /another project/],
      [`postgres://postgres:pw@aws-0-sa-east-1.pooler.supabase.com:6543/postgres`, /postgres\.<ref>/],
      [`postgresql://postgres:pw@db.${STAGING}.supabase.co.example.com:5432/postgres`, /the host is/],
      [`postgres://postgres.${STAGING}:pw@aws-0-x.pooler.supabase.com.example.com:6543/postgres`, /the host is/],
      [`postgres://postgres.${STAGING}sufixo:pw@aws-0-sa-east-1.pooler.supabase.com:6543/postgres`, /postgres\.<ref>/],
      [`postgresql://postgres:pw@db.${STAGING}.supabase.co:5432/postgres?sslmode=verify-full`, /sslmode=require/],
      [`postgresql://postgres:pw@127.0.0.1:5432/postgres`, /the host is/],
      [`postgresql://postgres@db.${STAGING}.supabase.co:5432/postgres`, /user and a password/],
      [`postgresql://postgres:pw@db.${STAGING}.supabase.co:5433/postgres`, /the port/],
      [`postgresql://postgres:pw@db.${STAGING}.supabase.co:5432/other`, /database is postgres/],
      [`postgresql://postgres:pw@db.${STAGING}.supabase.co:5432/postgres?host=elsewhere`, /sslmode=require/],
      [`postgresql://admin:pw@db.${STAGING}.supabase.co:5432/postgres`, /direct connection/],
      [`https://db.${STAGING}.supabase.co`, /postgres:\/\//],
      [`${direct}\n${direct}`, /one URL/],
    ] as const) {
      expect(() => stagingDatabaseOptions(url, STAGING), url).toThrow(why)
    }
    expect(() => stagingDatabaseOptions(direct, PROD)).toThrow(/production/)
    // The password never comes back in a refusal.
    expect(() => stagingDatabaseOptions(`postgresql://postgres:hunter2@db.otherrefabcdefghijkl.supabase.co:5432/postgres`, STAGING)).toThrow(/^(?!.*hunter2)/)
  })

  it('opens the staging database only from a chmod 600 file with the staging URL, before any connection', async () => {
    const dir = scratch()
    const good = `postgresql://postgres:pw@db.${STAGING}.supabase.co:5432/postgres`
    const connect = vi.fn()
    await expect(openStagingSql(secretFile(dir, 'open', good, 0o644), STAGING, { connect })).rejects.toThrow(/chmod 600/)
    await expect(openStagingSql(secretFile(dir, 'prod', `postgresql://postgres:pw@db.${PROD}.supabase.co:5432/postgres`), STAGING, { connect })).rejects.toThrow(/production/)
    await expect(openStagingSql(dir, STAGING, { connect })).rejects.toThrow(/not a file/)
    expect(connect).not.toHaveBeenCalled()

    const unsafe = vi.fn()
      .mockResolvedValueOnce([{ coalesce: [{ second: 1, event: 'room_status', sent: 2 }] }])
      .mockResolvedValueOnce([{ count: '3' }])
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(Object.assign(new Error('permission denied for table messages, password=pw'), { code: '42501' }))
    const end = vi.fn()
    connect.mockReturnValue({ unsafe, end })
    const database = await openStagingSql(secretFile(dir, 'good', `${good}\n`), STAGING, { connect })
    expect(connect).toHaveBeenCalledWith(expect.objectContaining({ host: `db.${STAGING}.supabase.co`, port: 5432, user: 'postgres', password: 'pw', database: 'postgres', ssl: 'require', prepare: false }))
    expect(JSON.parse(await database.query('select json'))).toEqual([{ second: 1, event: 'room_status', sent: 2 }])
    expect(await database.query('select count(*)')).toBe('3')
    expect(await database.query('select nothing')).toBe('')
    const failure = await database.query('select x').catch((error: Error) => error)
    expect(failure).toBeInstanceOf(StagingSqlError)
    expect((failure as Error).message).toBe('staging SQL failed (42501)')
    await database.end()
    expect(end).toHaveBeenCalled()
  })

  it('collects the staging side over SQL only, never Docker, and writes the gaps as not measured', async () => {
    const sql = vi.fn(async (statement: string) => {
      if (statement.includes('pg_stat_statements')) return '[{"rolname":"authenticated","calls":4,"total_exec_time":12,"mean_exec_time":3,"rows":4,"query":"select 1"}]'
      if (statement.includes('realtime.messages')) throw new StagingSqlError({ code: '42501' })
      return '5'
    })
    const probe = stagingProbe({ query: sql, end: vi.fn() })
    // The staging probe has no Docker reader at all: every Docker read of the local probe is null here.
    expect(probe).toEqual({
      local: false,
      ready: expect.any(Function),
      kongConf: expect.any(Function),
      cpuSample: null,
      edgeLogs: null,
      kongLogs: null,
      sql: expect.any(Function),
      end: expect.any(Function),
    })
    expect(await probe.kongConf()).toBeNull()
    await probe.ready()
    const side = await collectServerSide(probe, { startedIso: '2026-12-16T00:00:00.000Z', marks, stoppedAt: 5_000, cpuSamples: [{ at: 1_000 }, { at: 6_000 }], roomId: 'room-1' })
    expect(side).toMatchObject({ logLines: null, server: null, runtime: null, lostRequests: null, kong: null, errorLogLines: null, cpu: null, edgeCpuMsPerRequest: null, sentRows: null, resultRows: 5 })
    expect(side.statements).toHaveLength(1)
    expect(side.notMeasured).toEqual({ ...STAGING_NOT_MEASURED, realtimeSent: 'staging SQL failed (42501)' })

    const unreset = await collectServerSide(probe, { startedIso: '2026-12-16T00:00:00.000Z', marks, stoppedAt: 5_000, cpuSamples: [], roomId: null, statementsReset: false })
    expect(unreset.statements).toBeNull()
    expect(unreset.notMeasured.statements).toMatch(/could not be reset/)
    expect(unreset.resultRows).toBe(0)
  })

  it('keeps the local side on the Docker containers it always read', async () => {
    const run = vi.fn(async (_command: string, args: string[]) => {
      if (args[0] === 'logs' && args.includes('-t')) return { stdout: '2026-12-16T00:00:01.500Z {"tag":"mp-request","action":"get_room","ok":true,"latencyMs":40,"sql":3}\n2026-12-16T00:00:02Z [Error] [multiplayer-room] x', stderr: '' }
      if (args[0] === 'logs') return { stdout: '[warn] 512 worker_connections are not enough, reusing connections', stderr: '' }
      if (args.includes('psql')) {
        const statement = args.at(-1) ?? ''
        return { stdout: statement.includes('multiplayer_results') ? '2\n' : '[]\n', stderr: '' }
      }
      return { stdout: 'usage_usec 2000000\n', stderr: '' }
    })
    const probe = localProbe('demo', run)
    await probe.ready()
    expect(run).toHaveBeenLastCalledWith('docker', ['inspect', '--format', '{{.State.Running}}', 'supabase_db_demo', 'supabase_edge_runtime_demo'])
    expect(await probe.cpuSample('db')).toBe(2)
    expect(run).toHaveBeenLastCalledWith('docker', ['exec', 'supabase_db_demo', 'cat', '/sys/fs/cgroup/cpu.stat'])
    const side = await collectServerSide(probe, { startedIso: '2026-12-16T00:00:00.000Z', marks: [{ phase: 'lobby', at: 0 }], stoppedAt: 10_000, cpuSamples: [], roomId: 'room-1', kongConnections: 512 })
    expect(side.server).toMatchObject([{ action: 'get_room', phase: 'all', calls: 1 }, { action: 'get_room', phase: 'lobby', calls: 1 }])
    expect(side).toMatchObject({ errorLogLines: 1, kong: { workerConnections: 512, connectionsReused: 1 }, statements: [], sentRows: [], resultRows: 2, cpu: {}, notMeasured: {} })
    expect(run).toHaveBeenCalledWith('docker', ['logs', '-t', '--since', '2026-12-16T00:00:00.000Z', 'supabase_edge_runtime_demo'], { maxBuffer: 512 * 1024 * 1024 })
    expect(run).toHaveBeenCalledWith('docker', expect.arrayContaining(['exec', '-i', 'supabase_db_demo', 'psql', '-U', 'supabase_admin']), { maxBuffer: 64 * 1024 * 1024 })

    // A local read that fails still ends the run.
    const broken = localProbe('demo', vi.fn(async () => { throw new Error('no such container') }))
    await expect(collectServerSide(broken, { startedIso: 'x', marks, stoppedAt: 0, cpuSamples: [], roomId: null })).rejects.toThrow(/no such container/)
  })

  it('ends a local run whose statement reset fails, and lets staging go on without its statements', async () => {
    const refused = vi.fn(async () => { throw new Error('reset refused') })
    await expect(resetStatements({ local: true, sql: refused })).rejects.toThrow(/reset refused/)
    expect(await resetStatements({ local: false, sql: refused })).toBe(false)
    expect(await resetStatements({ local: true, sql: vi.fn(async () => '') })).toBe(true)
    expect(refused).toHaveBeenCalledWith('select extensions.pg_stat_statements_reset()')
  })

  it('reports what staging cannot show as not measured, never as zero', () => {
    const result = stagingResult()
    expect(verdict(result)).toEqual({ pass: true, reasons: [] })
    const report = formatResult(result)
    expect(report).toContain('Target: the staging Supabase project. Not measured there: edgeLogs')
    expect(report).toContain(`Not measured: ${STAGING_NOT_MEASURED.edgeLogs}. Edge workers: ${NOT_MEASURED}.`)
    expect(report).toContain(`Not measured: ${STAGING_NOT_MEASURED.cpu}. Edge runtime CPU per request: ${NOT_MEASURED}.`)
    expect(report).toContain('Not measured: staging SQL failed (42501).')
    expect(report).toContain(`| lobby | ${NOT_MEASURED} | - | 12 | 1.5 | 4 |`)
    expect(report).toContain(`Sent by event: ${NOT_MEASURED}.`)
    expect(report).not.toMatch(/Edge workers: 0|0\.0 s \(/)
    expect(formatResult(stagingResult({ outcome: { finished: true, finalStatus: 'finished', finalRound: 8, joined: 2, resultRows: null, wallSeconds: 300 } })))
      .toContain(`result rows ${NOT_MEASURED}`)

    const comparison = formatComparison([resultWith({ label: 'local' }), result])
    expect(comparison).toContain(`| Workers retired at the CPU soft limit | 0 | ${NOT_MEASURED} |`)
    expect(comparison).toContain(`| Workers killed or failed | 0 | ${NOT_MEASURED} |`)
    const stagingOnly = formatComparison([resultWith(), stagingResult()])
    expect(stagingOnly).toContain(`| Workers retired at the CPU soft limit | 0 | ${NOT_MEASURED} |`)
    expect(stagingOnly).toContain(`| Workers killed or failed | 0 | ${NOT_MEASURED} |`)
    expect(comparison).toContain(`| Edge CPU s (peak cores) | - | ${NOT_MEASURED} |`)
    expect(comparison).toContain(`| Edge CPU ms per request | - | ${NOT_MEASURED} |`)
  })

  it('keeps the side-by-side report of room-load-do.mjs working with a staging legacy result', () => {
    const table = formatDoComparison([resultWith(), stagingResult()])
    expect(table).toContain('| Runtime | legacy (Edge Function) | legacy (Edge Function, staging) |')
    expect(table).toContain('| Result | pass | pass |')
  })

  it('refuses production and bad files in `run` before any request', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const dir = scratch()
    const stagingEnv = secretFile(dir, 'staging.env', `API_URL=${STAGING_URL}\nANON_KEY=a\nSERVICE_ROLE_KEY=b\n`)
    const prodEnv = secretFile(dir, 'prod.env', `API_URL=https://${PROD}.supabase.co\nANON_KEY=a\nSERVICE_ROLE_KEY=b\n`)
    const openEnv = secretFile(dir, 'open.env', `API_URL=${STAGING_URL}\nANON_KEY=a\nSERVICE_ROLE_KEY=b\n`, 0o644)
    const prodDb = secretFile(dir, 'prod.db', `postgresql://postgres:pw@db.${PROD}.supabase.co:5432/postgres`)
    const stagingDb = secretFile(dir, 'staging.db', `postgresql://postgres:pw@db.${STAGING}.supabase.co:5432/postgres`)
    const staging = (env: string, db: string, ref = STAGING) => ['run', '--target', 'staging', '--staging-ref', ref, '--env-file', env, '--db-url-file', db, '--pools-dir', dir, '--out', dir]

    await expect(main(staging(stagingEnv, stagingDb, PROD))).rejects.toThrow(/production/)
    await expect(main(staging(prodEnv, stagingDb))).rejects.toThrow(/production/)
    await expect(main(staging(stagingEnv, prodDb))).rejects.toThrow(/production/)
    await expect(main(staging(openEnv, stagingDb))).rejects.toThrow(/chmod 600/)
    await expect(main(['run', '--env-file', prodEnv, '--project-id', 'demo', '--pools-dir', dir])).rejects.toThrow(/production/)
    await expect(main(['run', '--env-file', stagingEnv, '--project-id', 'demo', '--pools-dir', dir])).rejects.toThrow(/only runs against a local stack/)
    await expect(main(['run', '--staging-ref', STAGING, '--env-file', stagingEnv, '--project-id', 'demo', '--pools-dir', dir])).rejects.toThrow(/needs --target staging/)
    await expect(main(['run', '--db-url-file', stagingDb, '--env-file', stagingEnv, '--project-id', 'demo', '--pools-dir', dir])).rejects.toThrow(/needs --target staging/)
    await expect(main(['run', '--target', 'staging', '--env-file', stagingEnv, '--db-url-file', stagingDb, '--pools-dir', dir])).rejects.toThrow(/needs --staging-ref/)
    await expect(main(['seed-season', '--target', 'staging', '--staging-ref', STAGING, '--env-file', stagingEnv, '--project-id', 'demo'])).rejects.toThrow(/seed-season only runs on a local stack/)
    await expect(main(['seed-season', '--env-file', stagingEnv, '--project-id', 'demo'])).rejects.toThrow(/only runs against a local stack/)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('never follows a redirect on an API call', async () => {
    const fetchImpl = vi.fn(async () => new Response('{"ok":true}', { status: 200 }))
    await api({ API_URL: STAGING_URL, SERVICE_ROLE_KEY: 'key' }, '/rest/v1/x', { fetchImpl })
    expect(fetchImpl).toHaveBeenCalledWith(`${STAGING_URL}/rest/v1/x`, expect.objectContaining({ redirect: 'error' }))
  })
})


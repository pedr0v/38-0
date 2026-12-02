import { describe, expect, it } from 'vitest'

import {
  assertLocalApi,
  formatComparison,
  formatResult,
  parseEnvFile,
  parseRequestLogLine,
  phaseAt,
  summarizeRequests,
  countKongConnectionReuse,
  kongWorkerConnections,
  summarizeLostRequestLines,
  summarizeRuntimeLines,
  summarizeServerLogs,
  summarizeTransitions,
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

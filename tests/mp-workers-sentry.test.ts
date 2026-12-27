// Both multiplayer Workers in workerd with SENTRY_DSN set, pointing at a stand-in ingest on
// 127.0.0.1 (a made-up key and project: nothing leaves the machine). The routes and RoomDO must
// answer what tests/mp-workers-runtime.test.ts gets without the SDK, and what reaches the ingest
// must carry no token, ticket, account id or room code.
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestHarness } from 'wrangler'
import { ENGINE_FINGERPRINT } from '../src/engine/engineFingerprint.generated'
import { createTestSigner, supabaseClaims, TEST_USER_ID } from './mp-api-jwt'
import type { TestSigner } from './mp-api-jwt'
import { newRoomTicketNonce, signRoomTicket } from '../supabase/functions/_shared/mpCore/roomTicket.ts'
import { ROOM_ID, U, actor } from './mpRoomHarness'

const rootDir = resolve(import.meta.dirname, '..')
const WORKERS_SECRET = 'test-secret-workers-0123456789-abcdefgh'
const ROOM_CODE = 'SNT2345'
// The reader binding, pointing at a port nothing listens on: every read of mp-api fails.
const NO_DATABASE = { connectionString: 'postgres://nobody:db-password-synthetic@127.0.0.1:1/none' }

describe('multiplayer Workers in workerd with Sentry on', () => {
  let signer: TestSigner
  let server: Server
  let supabaseUrl = ''
  const envelopes: string[] = []
  const fixtureEnvelopes: string[] = []
  const tunnels: string[] = []
  let refused = false
  let api: ReturnType<typeof createTestHarness>
  let rooms: ReturnType<ReturnType<typeof createTestHarness>['getWorker']>
  let token = ''
  let ticket = ''

  beforeAll(async () => {
    signer = await createTestSigner()
    // The JWKS of Supabase Auth and the envelope endpoint of the ingest, on one local server.
    server = createServer((req, res) => {
      if (req.url === '/auth/v1/.well-known/jwks.json') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(signer.jwks))
        return
      }
      if (req.url?.startsWith('/tunnel')) tunnels.push(req.url)
      if (req.method === 'POST' && req.url?.startsWith('/api/')) {
        const target = req.url.startsWith('/api/1/') ? envelopes : fixtureEnvelopes
        const chunks: Buffer[] = []
        req.on('data', (chunk: Buffer) => chunks.push(chunk))
        req.on('end', () => {
          const body = Buffer.concat(chunks)
          target.push((req.headers['content-encoding'] === 'gzip' ? gunzipSync(body) : body).toString('utf8'))
          res.writeHead(refused && target === fixtureEnvelopes ? 503 : 200, { 'content-type': 'application/json' })
          res.end('{}')
        })
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    const origin = `127.0.0.1:${(server.address() as AddressInfo).port}`
    supabaseUrl = `http://${origin}`
    const sentry = { SENTRY_DSN: `http://publickey@${origin}/1`, SENTRY_ENVIRONMENT: 'test', SENTRY_RELEASE: 'test-release', SENTRY_TRACES_SAMPLE_RATE: '1' }

    api = createTestHarness({
      workers: [
        { configPath: resolve(rootDir, 'workers/mp-api/wrangler.jsonc'), env: 'staging', vars: { SUPABASE_URL: supabaseUrl, MP_TICKET_SECRET: WORKERS_SECRET, HYPERDRIVE: NO_DATABASE, ...sentry } },
        { configPath: resolve(rootDir, 'workers/mp-rooms/wrangler.jsonc'), env: 'staging', vars: { MP_TICKET_SECRET: WORKERS_SECRET, ...sentry } },
      ],
    })
    await api.listen()
    rooms = api.getWorker('mp-rooms-staging')
    const flags = (await api.getWorker<{ FLAGS: KVNamespace }>().getEnv()).FLAGS
    await flags.put('MP_ROOM_RUNTIME', 'do-staff')
    await flags.put('MP_ROOM_STAFF', TEST_USER_ID)
  })

  afterAll(async () => {
    await api?.close()
    await new Promise<void>((done) => server.close(() => done()))
  })

  it('mp-api answers the probe, a token and a missing token as it does without the SDK', async () => {
    const probe = await api.fetch(`/v1/probe?engineFingerprint=${ENGINE_FINGERPRINT}`)
    expect(probe.status).toBe(200)
    expect(probe.headers.get('cache-control')).toBe('no-store')
    expect(await probe.json()).toMatchObject({ ok: true, service: 'mp-api', env: 'staging', engineFingerprint: ENGINE_FINGERPRINT })

    token = await signer.sign(supabaseClaims(`${supabaseUrl}/auth/v1`, Date.now()))
    const whoami = await api.fetch('/v1/whoami?email=someone@example.com', { headers: { authorization: `Bearer ${token}` } })
    expect(whoami.status).toBe(200)
    expect(await whoami.json()).toMatchObject({ ok: true, userId: TEST_USER_ID, isAnonymous: false })

    const missing = await api.fetch('/v1/whoami')
    expect(missing.status).toBe(401)
    expect(await missing.json()).toEqual({ ok: false, error: 'missing-token' })
  })

  it('mp-rooms still exposes no route', async () => {
    const response = await rooms.fetch('/')
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ ok: false, error: 'not-found' })
  })

  it('the instrumented RoomDO takes its create RPC and welcomes a signed ticket through mp-api', async () => {
    const env = await api.getWorker<{ ROOMS: DurableObjectNamespace }>().getEnv()
    const room = env.ROOMS.getByName(ROOM_CODE) as unknown as { create(init: unknown): Promise<{ committed: boolean; error: string | null }> }
    const init = { id: ROOM_ID, code: ROOM_CODE, visibility: 'public', competition: 'brasileirao', league: 'brasileirao', mode: 'roundRobin', capacity: 4, seed: 7, engineVersion: 8, settings: {}, creator: actor('creator') }
    expect(await room.create(init)).toMatchObject({ committed: true, error: null })

    const { url } = await api.listen()
    const iat = Math.floor(Date.now() / 1000)
    ticket = await signRoomTicket({ userId: U.bia, code: ROOM_CODE, iat, exp: iat + 3600, nonce: newRoomTicketNonce(), displayName: 'Bia', member: false, admin: false, mod: false, chatBan: null, formationId: null, authVersion: 0 }, WORKERS_SECRET)
    const socket = new WebSocket(new URL(`/v1/rooms/${ROOM_CODE}/ws`, url).toString().replace(/^http/, 'ws'))
    const frames: Record<string, unknown>[] = []
    socket.addEventListener('message', (event) => { frames.push(JSON.parse(String(event.data)) as Record<string, unknown>) })
    await new Promise<void>((done, fail) => {
      socket.addEventListener('open', () => done())
      socket.addEventListener('error', () => fail(new Error('socket error')))
    })
    socket.send(JSON.stringify({ type: 'hello', v: 1, ticket, clientBuildId: 'build-test', engineVersion: 8, engineFingerprint: '0'.repeat(64) }))
    const deadline = Date.now() + 10_000
    while (frames.length === 0 && Date.now() < deadline) await new Promise((done) => setTimeout(done, 50))
    expect(frames[0]).toMatchObject({ type: 'welcome', role: 'spectator' })
    socket.close(1000, 'done')
  })

  it.each(['off', 'default', 'zero', 'refused'])('checks the final SDK envelopes and response with collector %s', async (mode) => {
    fixtureEnvelopes.length = 0
    refused = mode === 'refused'
    const fixture = createTestHarness({
      workers: [{
        configPath: resolve(rootDir, 'tests/fixtures/sentry-worker/wrangler.json'),
        vars: {
          SENTRY_DSN: mode === 'off' ? '' : supabaseUrl.replace('http://', 'http://fixture@') + '/2',
          SENTRY_TUNNEL: supabaseUrl + '/tunnel',
          SENTRY_TRACES_SAMPLE_RATE: mode === 'zero' ? '0' : '',
          SENTRY_RELEASE: 'test-release', SENTRY_ENVIRONMENT: 'test',
        },
      }],
    })
    const parent = '1234567890abcdef1234567890abcdef'
    try {
      await fixture.listen()
      const response = await fixture.fetch('/multi/BCDFGH?account=account-synthetic#fragment-synthetic', {
        headers: {
          'sentry-trace': parent + '-1234567890abcdef-1',
          baggage: 'sentry-sample_rand=0,sentry-transaction=baggage-synthetic,sentry-release=baggage-synthetic',
          cookie: 'id=cookie-synthetic',
        },
      })
      expect(response.status).toBe(202)
      expect(response.headers.get('x-fixture')).toBe('unchanged')
      expect(await response.text()).toBe('fixture response')
      if (mode !== 'off') {
        const expected = mode === 'zero' ? ['event', 'log'] : ['event', 'log', 'transaction']
        await expect.poll(() => fixtureEnvelopes.map(body => (JSON.parse(body.split('\n')[1]) as { type: string }).type).sort(), { timeout: 10000 }).toEqual(expected)
      }
    } finally {
      await fixture.close()
    }
    expect(tunnels).toHaveLength(0)
    if (mode === 'off') expect(fixtureEnvelopes).toHaveLength(0)
    for (const body of fixtureEnvelopes) {
      const [header, item, payload] = body.split('\n')
      expect(JSON.parse(header)).not.toHaveProperty('trace')
      if ((JSON.parse(item) as { type: string }).type === 'transaction') {
        expect(JSON.parse(payload)).toMatchObject({ spans: [expect.objectContaining({ op: 'http.client' })] })
      }
    }
    const sent = fixtureEnvelopes.join('\n')
    expect(sent).not.toContain(parent)
    expect(sent).not.toMatch(/BCDFGH|synthetic|password=|ticket=|cookie=/)
    if (mode === 'zero') expect(sent).not.toContain('"type":"transaction"')
    if (mode !== 'off') {
      expect(sent).toContain('TypeError')
      expect(sent).toContain('test-release')
      expect(sent).toContain('/multi/:id')
    }
  }, 30000)

  it('a warn line of the cron reaches the ingest as a log, and nothing sent names an account, a token, a ticket or a room', async () => {
    const result = await api.getWorker().scheduled({ cron: '* * * * *', scheduledTime: new Date() })
    expect(result.outcome).toBe('ok')
    const deadline = Date.now() + 15_000
    while (!envelopes.some((body) => body.includes('mp-room-account-deletions'))) {
      if (Date.now() > deadline) throw new Error('the warn line of the cron never reached the ingest')
      await new Promise((done) => setTimeout(done, 100))
    }
    // The volume check of the same run could not read the database: an event, not only a log line.
    const events = () => envelopes
      .map((body) => body.split('\n'))
      .filter((lines) => (JSON.parse(lines[1]) as { type: string }).type === 'event')
      .map((lines) => JSON.parse(lines[2]) as Record<string, unknown>)
      .filter((event) => event.message === 'mp-room-writer-volume-unmeasured')
    await expect.poll(() => events().length, { timeout: 15_000 }).toBe(1)
    expect(events()[0]).toMatchObject({ level: 'error', tags: { surface: 'worker', worker: 'mp-api' } })
    const sent = envelopes.join('\n')
    expect(sent).toContain('"surface":{"value":"worker"')
    for (const secret of [token, ticket, WORKERS_SECRET, TEST_USER_ID, U.bia, ROOM_ID, ROOM_CODE, 'someone@example.com', 'db-password-synthetic']) {
      expect(secret.length).toBeGreaterThan(0)
      expect(sent).not.toContain(secret)
    }
  })
})

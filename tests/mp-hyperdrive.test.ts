// npm run mp:hyperdrive (scripts/mp-workers.mjs): the Hyperdrive config of the read API is created
// with its query cache off, and the password of mp_api_reader reaches the Cloudflare API without
// ever sitting in a command line, the environment, the output or wrangler's log.
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  hyperdrive, hyperdriveEnv, hyperdrivePlan, passwordFileProblem, WRANGLER_TESTED_VERSION, wranglerVersionProblem,
} from '../scripts/mp-workers.mjs'

const rootDir = resolve(import.meta.dirname, '..')
const base = ['--env', 'staging', '--host', 'db.project-ref.supabase.co', '--password-file', 'secret']

describe('mp:hyperdrive plan', () => {
  it('creates mp-api-<env> with caching off, on port 5432, as mp_api_reader, with no password in the arguments', () => {
    const plan = hyperdrivePlan({ args: base })
    expect(plan).toEqual({
      ok: true,
      passwordFile: resolve('secret'),
      command: [
        'hyperdrive', 'create', 'mp-api-staging',
        '--caching-disabled',
        '--origin-host', 'db.project-ref.supabase.co',
        '--origin-port', '5432',
        '--database', 'postgres',
        '--origin-user', 'mp_api_reader',
      ],
    })
    const pooler = hyperdrivePlan({
      args: ['--env', 'production', '--host', 'aws-0-sa-east-1.pooler.supabase.com', '--user', 'mp_api_reader.projectref', '--password-file', '/x/y'],
    })
    expect(pooler.ok && pooler.command).toEqual([
      'hyperdrive', 'create', 'mp-api-production',
      '--caching-disabled',
      '--origin-host', 'aws-0-sa-east-1.pooler.supabase.com',
      '--origin-port', '5432',
      '--database', 'postgres',
      '--origin-user', 'mp_api_reader.projectref',
    ])
  })

  it('creates mp-api-writer-<env> as mp_api_writer with --role writer, and keeps each role to its own user', () => {
    const plan = hyperdrivePlan({ args: [...base, '--role', 'writer'] })
    expect(plan).toEqual({
      ok: true,
      passwordFile: resolve('secret'),
      command: [
        'hyperdrive', 'create', 'mp-api-writer-staging',
        '--caching-disabled',
        '--origin-host', 'db.project-ref.supabase.co',
        '--origin-port', '5432',
        '--database', 'postgres',
        '--origin-user', 'mp_api_writer',
      ],
    })
    const pooler = hyperdrivePlan({ args: ['--env', 'production', '--role', 'writer', '--host', 'aws-0-sa-east-1.pooler.supabase.com', '--user', 'mp_api_writer.projectref', '--password-file', '/x/y'] })
    expect(pooler.ok && pooler.command!.slice(2, 3).concat(pooler.command!.slice(-1))).toEqual(['mp-api-writer-production', 'mp_api_writer.projectref'])
    expect(hyperdrivePlan({ args: [...base, '--role', 'reader'] })).toEqual(hyperdrivePlan({ args: base }))
    // A role takes its own user only, and only the two roles exist.
    expect(hyperdrivePlan({ args: [...base, '--role', 'writer', '--user', 'mp_api_reader'] })).toEqual({
      ok: false, error: 'The Hyperdrive user is mp_api_writer (or mp_api_writer.<project-ref> on the session pooler).',
    })
    expect(hyperdrivePlan({ args: [...base, '--user', 'mp_api_writer'] }).ok).toBe(false)
    expect(hyperdrivePlan({ args: [...base, '--role', 'writer', '--user', 'mp_api_writer.'] }).ok).toBe(false)
    expect(hyperdrivePlan({ args: [...base, '--role', 'writer', '--user', 'mp_api_writer.ref;drop'] }).ok).toBe(false)
    expect(hyperdrivePlan({ args: [...base, '--user', 'mp_api_readerx'] }).ok).toBe(false)
    for (const role of ['admin', 'constructor', '', 'Writer']) {
      expect(hyperdrivePlan({ args: [...base, '--role', role] })).toEqual({ ok: false, error: 'Pass --role reader or --role writer.' })
    }
  })

  it('refuses a password or a connection string on the command line', () => {
    for (const extra of [
      ['--origin-password', 'x'], ['--origin-password=x'], ['--password', 'x'], ['--password=x'],
      ['--connection-string', 'postgres://u:p@h:5432/d'], ['--connection-string=postgres://u:p@h:5432/d'],
    ]) {
      expect(hyperdrivePlan({ args: [...base, ...extra] }).ok).toBe(false)
    }
  })

  it('refuses a missing environment, host or password file, another user and the transaction pooler', () => {
    expect(hyperdrivePlan({ args: base.slice(2) }).ok).toBe(false)
    expect(hyperdrivePlan({ args: ['--env', 'constructor', ...base.slice(2)] }).ok).toBe(false)
    expect(hyperdrivePlan({ args: ['--env', 'staging', '--password-file', 'secret'] }).ok).toBe(false)
    expect(hyperdrivePlan({ args: base.slice(0, 4) }).ok).toBe(false)
    for (const host of ['postgres://db.example.com', 'user@db.example.com', 'db.example.com:5432']) {
      expect(hyperdrivePlan({ args: ['--env', 'staging', '--host', host, '--password-file', 'secret'] }).ok).toBe(false)
    }
    // A host starting with `-` would read as a flag to wrangler.
    for (const host of ['-db.example.com', '--origin-host', '-']) {
      expect(hyperdrivePlan({ args: ['--env', 'staging', '--host', host, '--password-file', 'secret'] })).toEqual({
        ok: false, error: 'Pass --host <database host> (a host name, no scheme, user or port).',
      })
    }
    expect(hyperdrivePlan({ args: [...base, '--port', '6543'] }).ok).toBe(false)
    expect(hyperdrivePlan({ args: [...base, '--user', 'postgres'] }).ok).toBe(false)
    expect(hyperdrivePlan({ args: [...base, '--user', 'mp_api_reader;drop'] }).ok).toBe(false)
  })

  it('takes only a non-empty regular file that no one else can read', () => {
    const file = (mode: number, size = 65) => ({ isFile: () => true, mode: 0o100000 | mode, size })
    expect(passwordFileProblem(file(0o600))).toBeNull()
    expect(passwordFileProblem(file(0o400))).toBeNull()
    expect(passwordFileProblem(file(0o640))).not.toBeNull()
    expect(passwordFileProblem(file(0o604))).not.toBeNull()
    expect(passwordFileProblem(file(0o600, 0))).not.toBeNull()
    expect(passwordFileProblem({ isFile: () => false, mode: 0o40700, size: 64 })).not.toBeNull()
    expect(passwordFileProblem(null)).not.toBeNull()
  })
})

describe('mp:hyperdrive guards', () => {
  it('runs only the wrangler version it was tested with, and that is the installed one', () => {
    expect(wranglerVersionProblem(WRANGLER_TESTED_VERSION)).toBeNull()
    for (const version of ['4.111.0', '4.109.9', '5.0.0', '4.110.0-beta.1', '', null, undefined, 4110]) {
      expect(wranglerVersionProblem(version)).toContain(`tested with wrangler ${WRANGLER_TESTED_VERSION} only`)
    }
    // A bump of wrangler fails here first: re-run this file on the new version, then update the constant.
    const installed = JSON.parse(readFileSync(resolve(rootDir, 'node_modules/wrangler/package.json'), 'utf8')).version
    expect(installed).toBe(WRANGLER_TESTED_VERSION)
  })

  it('turns off error reports, telemetry and unsanitized logs in wrangler, whatever the operator set', () => {
    const env = hyperdriveEnv({
      PATH: '/bin',
      WRANGLER_SEND_ERROR_REPORTS: 'true',
      WRANGLER_SEND_METRICS: 'true',
      WRANGLER_LOG_SANITIZE: 'false',
      MP_HYPERDRIVE_PASSWORD_FILE: '/elsewhere',
    }, '/run/secret-file')
    expect(env).toEqual({
      PATH: '/bin',
      WRANGLER_SEND_ERROR_REPORTS: 'false',
      WRANGLER_SEND_METRICS: 'false',
      WRANGLER_LOG_SANITIZE: 'true',
      MP_HYPERDRIVE_PASSWORD_FILE: '/run/secret-file',
    })
  })

  describe('on an untested wrangler', () => {
    const password = 'not-a-real-password-0123456789abcdef'
    let dir: string
    let errors: string[]
    const fakeWrangler = (version: string | null) => {
      const wranglerDir = mkdtempSync(join(dir, 'wrangler-'))
      if (version !== null) writeFileSync(join(wranglerDir, 'package.json'), JSON.stringify({ name: 'wrangler', version }))
      mkdirSync(join(wranglerDir, 'wrangler-dist'))
      // Leaves a mark when it runs, and nothing of its arguments.
      writeFileSync(
        join(wranglerDir, 'wrangler-dist', 'cli.js'),
        `require('node:fs').writeFileSync(${JSON.stringify(join(wranglerDir, 'ran'))}, String(process.argv.some((a) => a.startsWith('--origin-password='))))\n`,
      )
      return wranglerDir
    }

    beforeAll(() => {
      dir = mkdtempSync(join(tmpdir(), 'mp-hyperdrive-guard-'))
    })
    afterAll(() => {
      rmSync(dir, { recursive: true, force: true })
      vi.restoreAllMocks()
    })

    function call(wranglerDir: string, passwordFile: string) {
      errors = []
      const spy = vi.spyOn(console, 'error').mockImplementation((...parts: unknown[]) => { errors.push(parts.join(' ')) })
      try {
        return hyperdrive(['--env', 'staging', '--host', 'db.project-ref.supabase.co', '--password-file', passwordFile], { wranglerDir })
      } finally {
        spy.mockRestore()
      }
    }

    it('stops before the password file and before wrangler, fail-closed', () => {
      const file = join(dir, 'secret')
      writeFileSync(file, `${password}\n`)
      chmodSync(file, 0o600)
      for (const version of ['4.111.0', '4.109.0', null]) {
        const wranglerDir = fakeWrangler(version)
        // A missing password file would be refused too: the version comes first.
        for (const passwordFile of [file, join(dir, 'missing')]) {
          expect(call(wranglerDir, passwordFile)).toBe(1)
          expect(errors).toHaveLength(1)
          expect(errors[0]).toContain(`tested with wrangler ${WRANGLER_TESTED_VERSION} only`)
          expect(errors[0]).not.toContain(password)
        }
        expect(existsSync(join(wranglerDir, 'ran'))).toBe(false)
      }
    })

    it('runs the tested version with the password injected by the preload', () => {
      const file = join(dir, 'secret-ok')
      writeFileSync(file, `${password}\n`)
      chmodSync(file, 0o600)
      const wranglerDir = fakeWrangler(WRANGLER_TESTED_VERSION)
      expect(call(wranglerDir, file)).toBe(0)
      expect(errors).toEqual([])
      expect(readFileSync(join(wranglerDir, 'ran'), 'utf8')).toBe('true')
    })
  })
})

// A real `npm run mp:hyperdrive` against a stand-in for the Cloudflare API on 127.0.0.1.
describe('mp:hyperdrive with wrangler', () => {
  const password = 'f00dfeedc0ffee4b1d0e9a7c3b2a19181716151413121110' + 'abcdef0123456789'
  let dir: string
  let server: ReturnType<typeof createServer>
  let apiBase: string
  const requests: { method?: string; url?: string; body: string; processes: string }[] = []
  // CONNECT requests through the stand-in as https proxy: where an error report to Sentry would go.
  const tunnels: string[] = []
  let answer: 'created' | 'no-origin' = 'created'

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mp-hyperdrive-'))
    server = createServer((req: IncomingMessage, res: ServerResponse) => {
      let body = ''
      req.on('data', (chunk) => { body += chunk })
      req.on('end', () => {
        // Every command line on the machine while wrangler is waiting for this answer.
        const processes = spawnSync('ps', ['-A', '-ww', '-o', 'args='], { encoding: 'utf8' }).stdout
        requests.push({ method: req.method, url: req.url, body, processes })
        res.setHeader('content-type', 'application/json')
        if (answer === 'no-origin') {
          // A config with no origin: wrangler crashes on it with a TypeError, a bug it would report.
          res.end(JSON.stringify({ success: true, errors: [], messages: [], result: { id: 'hyperdrive-test-id' } }))
        } else if (req.method === 'POST' && req.url === '/client/v4/accounts/test-account/hyperdrive/configs') {
          const sent = JSON.parse(body)
          // The API never sends the password back.
          const origin = { ...sent.origin }
          delete origin.password
          res.end(JSON.stringify({
            success: true, errors: [], messages: [],
            result: { id: 'hyperdrive-test-id', name: sent.name, origin, caching: sent.caching },
          }))
        } else {
          res.statusCode = 404
          res.end(JSON.stringify({ success: false, errors: [{ code: 7003, message: 'not here' }], messages: [], result: null }))
        }
      })
    })
    server.on('connect', (req: IncomingMessage, socket) => {
      tunnels.push(String(req.url))
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    apiBase = `http://127.0.0.1:${(server.address() as AddressInfo).port}/client/v4`
  })

  afterAll(async () => {
    await new Promise<void>((done) => server.close(() => done()))
    rmSync(dir, { recursive: true, force: true })
  })

  function run(args: string[], extraEnv: Record<string, string> = {}) {
    const home = join(dir, 'home')
    return new Promise<{ code: number | null; output: string }>((done) => {
      const child = spawn(process.execPath, [resolve(rootDir, 'scripts/mp-workers.mjs'), 'hyperdrive', ...args], {
        cwd: rootDir,
        env: {
          PATH: process.env.PATH,
          HOME: home,
          XDG_CONFIG_HOME: join(home, '.config'),
          CLOUDFLARE_API_BASE_URL: apiBase,
          CLOUDFLARE_API_TOKEN: 'test-token-not-real',
          CLOUDFLARE_ACCOUNT_ID: 'test-account',
          WRANGLER_LOG_PATH: join(dir, 'logs'),
          // The most a person could turn on: the body must still stay out of the log.
          WRANGLER_LOG: 'debug',
          WRANGLER_LOG_SANITIZE: 'false',
          CI: '1',
          ...extraEnv,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let output = ''
      child.stdout.on('data', (chunk) => { output += chunk })
      child.stderr.on('data', (chunk) => { output += chunk })
      child.on('close', (code) => done({ code, output }))
    })
  }

  it('sends the password from the file to the API, and nowhere else', async () => {
    const file = join(dir, 'mp-api-reader-staging')
    writeFileSync(file, `${password}\n`)
    chmodSync(file, 0o600)

    const result = await run(['--env', 'staging', '--host', 'db.project-ref.supabase.co', '--password-file', file])
    expect(result.output).toContain('hyperdrive-test-id')
    expect(result.code).toBe(0)

    const create = requests.find((request) => request.method === 'POST')
    expect(create).toBeDefined()
    const sent = JSON.parse(create!.body)
    expect(sent).toMatchObject({
      name: 'mp-api-staging',
      origin: {
        scheme: 'postgresql', host: 'db.project-ref.supabase.co', port: 5432,
        database: 'postgres', user: 'mp_api_reader', password,
      },
      caching: { disabled: true },
    })
    // The wrangler process was alive and waiting while `ps` ran.
    expect(create!.processes).toContain('hyperdrive create mp-api-staging')
    expect(create!.processes).not.toContain(password)
    expect(result.output).not.toContain(password)
    const logs = join(dir, 'logs')
    const logFiles = statSync(logs).isDirectory() ? readdirSync(logs).map((name) => join(logs, name)) : [logs]
    expect(logFiles.length).toBeGreaterThan(0)
    for (const log of logFiles) expect(readFileSync(log, 'utf8')).not.toContain(password)
  }, 60_000)

  function logText() {
    const logs = join(dir, 'logs')
    return readdirSync(logs).map((name) => readFileSync(join(logs, name), 'utf8')).join('\n')
  }

  it('sends no error report when wrangler fails, even if the operator asks for them', async () => {
    const file = join(dir, 'mp-api-reader-reports')
    writeFileSync(file, `${password}\n`)
    chmodSync(file, 0o600)
    answer = 'no-origin'
    try {
      const before = requests.length
      const result = await run(['--env', 'staging', '--host', 'db.project-ref.supabase.co', '--password-file', file], {
        WRANGLER_SEND_ERROR_REPORTS: 'true',
        // A report would have to go through the stand-in, which refuses it and records it.
        https_proxy: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      })
      expect(result.code).toBe(1)
      expect(requests.length).toBeGreaterThan(before)
      // wrangler reached its error reporter (WRANGLER_LOG=debug prints it) and was told not to send.
      expect(result.output).toContain('Sentry: Reporting disabled')
      expect(result.output).not.toContain('Sentry: Capturing exception')
      expect(tunnels).toEqual([])
      expect(result.output).not.toContain(password)
      expect(logText()).not.toContain(password)
      for (const request of requests.slice(before)) expect(request.processes).not.toContain(password)
    } finally {
      answer = 'created'
    }
  }, 60_000)

  it('stops before wrangler on a password file holding only a line break, without printing it', async () => {
    for (const [name, content] of [['only-lf', '\n'], ['only-crlf', '\r\n']]) {
      const file = join(dir, name)
      writeFileSync(file, content)
      chmodSync(file, 0o600)
      const before = requests.length
      const result = await run(['--env', 'staging', '--host', 'db.project-ref.supabase.co', '--password-file', file])
      expect(result.code).toBe(1)
      expect(result.output.trim()).toBe('The password file is empty (it holds only a line break).')
      expect(requests.length).toBe(before)
    }
  }, 60_000)

  it('stops before wrangler when the file is readable by others', async () => {
    const file = join(dir, 'open-file')
    writeFileSync(file, password)
    chmodSync(file, 0o644)
    const before = requests.length
    const result = await run(['--env', 'staging', '--host', 'db.project-ref.supabase.co', '--password-file', file])
    expect(result.code).toBe(1)
    expect(result.output).toContain('chmod 600')
    expect(requests.length).toBe(before)
  }, 60_000)
})

import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const SCRIPT = resolve(process.cwd(), 'scripts/assert-production-env.mjs')
const SUPABASE_URL = 'https://preflight-project.supabase.co'
const ANON_KEY = 'test-anon-key-that-must-not-be-printed'

function runPreflight(cwd: string, args: string[] = []) {
  const env = { ...process.env }
  delete env.VITE_SUPABASE_URL
  delete env.VITE_SUPABASE_ANON_KEY
  delete env.VITE_POSTHOG_KEY
  delete env.VITE_SENTRY_DSN
  delete env.VITE_NATIVE_APP

  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd,
    encoding: 'utf8',
    env,
  })
}

async function withTempProject(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), '38zero-production-env-'))
  try {
    await run(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function writeValidEnv(root: string, extra = '') {
  await writeFile(
    join(root, '.env'),
    `VITE_SUPABASE_URL=${SUPABASE_URL}\nVITE_SUPABASE_ANON_KEY=${ANON_KEY}\n${extra}`,
  )
}

const POSTHOG_KEY = 'phc_productionKey123456'

async function writeValidDist(root: string, { phJs = 'export {}' as string | null, extra = '' } = {}) {
  await mkdir(join(root, 'dist', 'assets'), { recursive: true })
  await writeFile(join(root, 'dist', 'assets', 'index-test.js'), `const config = '${SUPABASE_URL}|${ANON_KEY}';${extra}`)
  if (phJs !== null) await writeFile(join(root, 'dist', 'ph.js'), phJs)
}

describe('production Supabase environment preflight', () => {
  it('blocks a production build when the public Supabase environment is missing', async () => {
    await withTempProject(async (root) => {
      const result = runPreflight(root)

      expect(result.status).toBe(1)
      expect(result.stderr).toContain('missing VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY')
    })
  })

  describe('candidate web build opt-in', () => {
    const allow = ['--allow-unconfigured']
    const url = `VITE_SUPABASE_URL=${SUPABASE_URL}\n`
    const key = `VITE_SUPABASE_ANON_KEY=${ANON_KEY}\n`

    it('allows only the opted-in web build to run with neither Supabase variable set', async () => {
      await withTempProject(async (root) => {
        expect(runPreflight(root, allow).status).toBe(0)
        expect(runPreflight(root, ['--dist']).status).toBe(1)
        await writeFile(join(root, '.env.production'), 'VITE_NATIVE_APP=1\n')
        expect(runPreflight(root, allow).status).toBe(1)
      })
    })

    it.each([
      [url, 'missing VITE_SUPABASE_ANON_KEY'],
      [key, 'missing VITE_SUPABASE_URL'],
      ['VITE_SUPABASE_URL=\nVITE_SUPABASE_ANON_KEY=\n', 'missing VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY'],
      [`VITE_SUPABASE_URL=not-a-url\n${key}`, 'not a valid URL'],
      [`VITE_SUPABASE_URL=file:///tmp\n${key}`, 'must use http or https'],
    ])('still rejects supplied but incomplete or invalid configuration (%#)', async (env, message) => {
      await withTempProject(async (root) => {
        await writeFile(join(root, '.env.production'), env)
        for (const args of [allow, [...allow, '--dist']]) {
          const result = runPreflight(root, args)
          expect(result.status).toBe(1)
          expect(result.stderr).toContain(message)
          expect(`${result.stdout}${result.stderr}`).not.toContain(ANON_KEY)
        }
      })
    })

    it('still checks JavaScript assets and the PostHog loader without Supabase', async () => {
      await withTempProject(async (root) => {
        const args = [...allow, '--dist']
        expect(runPreflight(root, args).stderr).toContain('dist/assets does not exist')
        await mkdir(join(root, 'dist', 'assets'), { recursive: true })
        expect(runPreflight(root, args).stderr).toContain('contains no JavaScript bundles')
        await writeFile(join(root, 'dist', 'assets', 'index-test.js'), 'export {}')
        expect(runPreflight(root, args).stderr).toContain('dist/ph.js')
        await writeFile(join(root, 'dist', 'ph.js'), `init('${POSTHOG_KEY}')`)
        expect(runPreflight(root, args).stderr).toContain('PostHog project key other than VITE_POSTHOG_KEY')
        await writeFile(join(root, '.env.production'), `VITE_POSTHOG_KEY=${POSTHOG_KEY}\n`)
        expect(runPreflight(root, args).status).toBe(0)
      })
    })

    it('still checks the configured project and key in the built assets', async () => {
      await withTempProject(async (root) => {
        const args = [...allow, '--dist']
        await writeValidEnv(root)
        await writeValidDist(root)
        expect(runPreflight(root, allow).status).toBe(0)
        expect(runPreflight(root, args).status).toBe(0)
        await writeFile(join(root, 'dist', 'assets', 'index-test.js'), 'export {}')
        expect(runPreflight(root, args).stderr).toContain('does not contain the configured Supabase project reference')
        await writeFile(join(root, 'dist', 'assets', 'index-test.js'), `const url = '${SUPABASE_URL}'`)
        expect(runPreflight(root, args).stderr).toContain('does not contain the configured Supabase anonymous key')
      })
    })
  })

  it('accepts a complete production environment without printing the anonymous key', async () => {
    await withTempProject(async (root) => {
      await writeValidEnv(root)
      const result = runPreflight(root)

      expect(result.status).toBe(0)
      expect(result.stdout).toContain('preflight-project')
      expect(`${result.stdout}${result.stderr}`).not.toContain(ANON_KEY)
    })
  })

  it('blocks a dist bundle that omitted the anonymous key', async () => {
    await withTempProject(async (root) => {
      await writeValidEnv(root)
      await mkdir(join(root, 'dist', 'assets'), { recursive: true })
      await writeFile(join(root, 'dist', 'assets', 'index-test.js'), `const url = '${SUPABASE_URL}'`)
      const result = runPreflight(root, ['--dist'])

      expect(result.status).toBe(1)
      expect(result.stderr).toContain('does not contain the configured Supabase anonymous key')
      expect(`${result.stdout}${result.stderr}`).not.toContain(ANON_KEY)
    })
  })

  it('accepts a dist bundle containing the configured project and anonymous key', async () => {
    await withTempProject(async (root) => {
      await writeValidEnv(root)
      await writeValidDist(root)
      const result = runPreflight(root, ['--dist'])

      expect(result.status).toBe(0)
      expect(result.stdout).toContain('Supabase dist check passed')
      expect(`${result.stdout}${result.stderr}`).not.toContain(ANON_KEY)
    })
  })

  it('blocks a web dist without the static pages PostHog loader', async () => {
    await withTempProject(async (root) => {
      await writeValidEnv(root)
      await writeValidDist(root, { phJs: null })
      const result = runPreflight(root, ['--dist'])

      expect(result.status).toBe(1)
      expect(result.stderr).toContain('dist/ph.js')
    })
  })

  it('does not require the static pages PostHog loader in a native build', async () => {
    await withTempProject(async (root) => {
      await writeValidEnv(root, 'VITE_NATIVE_APP=1\n')
      await writeValidDist(root, { phJs: null })
      const result = runPreflight(root, ['--dist'])

      expect(result.status).toBe(0)
    })
  })

  it('accepts only the configured PostHog project key in dist', async () => {
    await withTempProject(async (root) => {
      await writeValidEnv(root, `VITE_POSTHOG_KEY=${POSTHOG_KEY}\n`)
      await writeValidDist(root, { phJs: `init('${POSTHOG_KEY}')`, extra: `init('${POSTHOG_KEY}')` })
      expect(runPreflight(root, ['--dist']).status).toBe(0)

      await writeFile(join(root, 'dist', 'ph.js'), "init('phc_someOtherProjectKey99')")
      const result = runPreflight(root, ['--dist'])
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('ph.js has a PostHog project key other than VITE_POSTHOG_KEY')
    })
  })

  it('blocks any hardcoded PostHog project key when none is configured', async () => {
    await withTempProject(async (root) => {
      await writeValidEnv(root)
      await writeValidDist(root, { extra: "init('phc_hardcodedTestKey123')" })
      const result = runPreflight(root, ['--dist'])

      expect(result.status).toBe(1)
      expect(result.stderr).toContain('index-test.js has a PostHog project key other than VITE_POSTHOG_KEY')
    })
  })

  describe('Sentry in dist', () => {
    // Made-up DSNs on a reserved domain: never a real project.
    const DSN = 'https://0123456789abcdef0123456789abcdef@o1.ingest.example.invalid/42'
    const OTHER_DSN = 'https://fedcba9876543210fedcba9876543210@o2.ingest.example.invalid/7'

    it('accepts only the configured DSN, without printing any DSN', async () => {
      await withTempProject(async (root) => {
        await writeValidEnv(root, `VITE_SENTRY_DSN=${DSN}\n`)
        await writeValidDist(root, { extra: `init({dsn:'${DSN}'})` })
        expect(runPreflight(root, ['--dist']).status).toBe(0)

        await writeFile(join(root, 'dist', 'assets', 'sentry-test.js'), `init({dsn:"${OTHER_DSN}"})`)
        const result = runPreflight(root, ['--dist'])
        expect(result.status).toBe(1)
        expect(result.stderr).toContain('sentry-test.js has a Sentry DSN other than VITE_SENTRY_DSN')
        expect(`${result.stdout}${result.stderr}`).not.toContain(DSN)
        expect(`${result.stdout}${result.stderr}`).not.toContain(OTHER_DSN)
      })
    })

    it('blocks any hardcoded DSN when none is configured', async () => {
      await withTempProject(async (root) => {
        await writeValidEnv(root)
        await writeValidDist(root, { extra: `init({dsn:'${DSN}'})` })
        const result = runPreflight(root, ['--dist'])
        expect(result.status).toBe(1)
        expect(result.stderr).toContain('index-test.js has a Sentry DSN other than VITE_SENTRY_DSN')
      })
    })

    it('blocks a sourcemap left anywhere in dist', async () => {
      await withTempProject(async (root) => {
        await writeValidEnv(root)
        await writeValidDist(root)
        await mkdir(join(root, 'dist', 'assets', 'nested'), { recursive: true })
        await writeFile(join(root, 'dist', 'assets', 'nested', 'chunk-test.js.map'), '{}')
        const result = runPreflight(root, ['--dist'])
        expect(result.status).toBe(1)
        expect(result.stderr).toContain('chunk-test.js.map is a sourcemap')
      })
    })
  })
})

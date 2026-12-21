// Runs a real Edge Function entrypoint (supabase/functions/<name>/index.ts) inside vitest. The source
// is transpiled to CommonJS and every import comes from an explicit module map, so a new dependency of
// the function fails the test ("Unexpected dependency") instead of loading something unplanned.
// `Deno.env` reads `env`, and `Deno.serve` hands over the handler the function registers.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import ts from 'typescript'
import * as sentry from '../supabase/functions/_shared/sentry'

export type EdgeHandler = (request: Request) => Promise<Response>

export function loadEdgeFunction(
  name: string,
  modules: Record<string, unknown>,
  env: Record<string, string | undefined>,
): EdgeHandler {
  let handler: EdgeHandler | undefined
  const source = readFileSync(resolve(__dirname, '..', 'supabase', 'functions', name, 'index.ts'), 'utf8')
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  new Function('require', 'exports', 'Deno', compiled)(
    (dependency: string) => {
      const available: Record<string, unknown> = { '../_shared/sentry.ts': sentry, ...modules }
      if (!(dependency in available)) throw new Error(`Unexpected dependency ${dependency}`)
      return available[dependency]
    },
    {},
    { env: { get: (key: string) => env[key] }, serve: (value: EdgeHandler) => { handler = value } },
  )
  if (!handler) throw new Error(`${name} never called Deno.serve`)
  return handler
}

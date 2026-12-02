import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')

function run(label, args) {
  console.log(`\n## ${label}`)
  console.log(`$ npm ${args.join(' ')}`)
  const result = spawnSync('npm', args, {
    cwd: root,
    stdio: 'inherit',
    shell: false,
  })
  return result.status ?? 1
}

const preflightChecks = [
  ['Apple handoff', ['run', 'app:apple-ready']],
  ['Google Play handoff', ['run', 'app:google-ready']],
  ['Store submission manifest', ['run', 'app:submission']],
  ['Production compatibility', ['run', 'app:production-ready']],
]

const failures = []
for (const [label, args] of preflightChecks) {
  const status = run(label, args)
  if (status !== 0) failures.push(label)
}

if (failures.length) {
  console.error([
    '',
    'Native release readiness failed before native build validation.',
    `Failed checks: ${failures.join(', ')}`,
    'Fix the handoff inputs or production mismatch, then rerun: npm run app:release-ready',
  ].join('\n'))
  process.exit(1)
}

const nativeStatus = run('Native release gate', ['run', 'app:check'])
if (nativeStatus !== 0) process.exit(nativeStatus)

console.log('\nNative release readiness passed.')

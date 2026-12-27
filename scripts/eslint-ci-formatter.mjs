// ESLint takes one formatter: this one prints what the default one prints, and records where each
// rule failed, without the messages, for scripts/ci-metrics.mjs.
import { relative } from 'node:path'
import { ESLint } from 'eslint'
import { writeRaw } from './ci-metrics-raw.mjs'

const ruleOf = message => message.ruleId ?? (message.fatal ? 'parse-error' : 'unused-directive')

export const findings = (results, cwd = process.cwd()) => results.flatMap(({ filePath, messages }) => messages.map(message => ({
  file: relative(cwd, filePath),
  rule: ruleOf(message),
  severity: message.severity === 2 ? 'error' : 'warning',
  line: message.line ?? null,
  column: message.column ?? null,
})))

export default async function format(results, context) {
  writeRaw('eslint', findings(results))
  const stylish = await new ESLint().loadFormatter('stylish')
  return stylish.format(results, context)
}

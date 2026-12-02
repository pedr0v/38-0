// Every string of src that the screens can show: literals, templates (each `${…}` reads as X) and
// JSX text of the TS/TSX files, plus every string value of the JSON data. A sweep of the native
// competition names (NATIVE_COMPETITION_NAMES.md) runs the catalog over them.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import ts from 'typescript'

export const SRC = join(__dirname, '..', 'src')

// The strings of one JSON value, at any depth.
export function jsonStrings(value: unknown, keep: (text: string) => void): void {
  if (typeof value === 'string') keep(value)
  else if (Array.isArray(value)) for (const item of value) jsonStrings(item, keep)
  else if (value && typeof value === 'object') for (const item of Object.values(value)) jsonStrings(item, keep)
}

// Each string and the first file (relative to src) that holds it. `only` keeps the strings that match.
export function sourceStrings(only?: RegExp): Map<string, string> {
  const found = new Map<string, string>()
  const wanted = (text: string) => !only || only.test(text)
  const visit = (node: ts.Node, keep: (text: string) => void): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isJsxText(node)) keep(node.text)
    else if (ts.isTemplateExpression(node)) keep(node.head.text + node.templateSpans.map((span) => `X${span.literal.text}`).join(''))
    ts.forEachChild(node, (child) => visit(child, keep))
  }
  for (const entry of readdirSync(SRC, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const file = join(entry.parentPath, entry.name)
    // The catalog spells the aliases themselves.
    if (file === join(SRC, 'competitionBranding.ts')) continue
    const data = /\.json$/.test(file)
    if (!data && (!/\.tsx?$/.test(file) || file.endsWith('.d.ts'))) continue
    const source = readFileSync(file, 'utf8')
    if (!wanted(source)) continue
    const keep = (text: string) => { if (wanted(text) && !found.has(text)) found.set(text, relative(SRC, file)) }
    if (data) jsonStrings(JSON.parse(source), keep)
    else visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS), keep)
  }
  return found
}

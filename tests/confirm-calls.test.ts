// The browser's confirm() and alert() are called in one place, src/confirm.ts: there the app shell
// puts its own sheet. A direct call elsewhere would open the browser's box over the game.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { SRC } from './source-strings'

const BROWSER_BOXES = new Set(['confirm', 'alert'])
const GLOBALS = new Set(['window', 'globalThis', 'self'])

/** The lines of `source` that reach the browser's confirm() or alert(): a bare call, or the name read from window. */
function directCalls(source: string, file = 'probe.tsx'): number[] {
  if (!/\b(?:confirm|alert)\b/.test(source)) return []
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const lines: number[] = []
  const visit = (node: ts.Node): void => {
    const bareCall = ts.isCallExpression(node) && ts.isIdentifier(node.expression) && BROWSER_BOXES.has(node.expression.text)
    const fromWindow = ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)
      && GLOBALS.has(node.expression.text) && BROWSER_BOXES.has(node.name.text)
    const byKey = ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression) && GLOBALS.has(node.expression.text)
      && ts.isStringLiteralLike(node.argumentExpression) && BROWSER_BOXES.has(node.argumentExpression.text)
    if (bareCall || fromWindow || byKey) lines.push(tree.getLineAndCharacterOfPosition(node.getStart()).line + 1)
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return lines
}

describe('the browser boxes', () => {
  it('are opened only by src/confirm.ts', () => {
    const found: string[] = []
    let files = 0
    for (const entry of readdirSync(SRC, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.tsx?$/.test(entry.name) || entry.name.endsWith('.d.ts')) continue
      const file = join(entry.parentPath, entry.name)
      files += 1
      for (const line of directCalls(readFileSync(file, 'utf8'), file)) found.push(`${relative(SRC, file)}:${line}`)
    }
    expect(files).toBeGreaterThan(300)
    expect(found.filter((at) => !at.startsWith('confirm.ts:')), 'ask with askConfirm() or tell with showNotice(), from src/confirm.ts').toEqual([])
    // The scan sees the two calls that are allowed.
    expect(found).toHaveLength(2)
  })

  it('the scan finds each way to open one, and leaves the rest alone', () => {
    for (const call of ['confirm("a")', 'alert("a")', 'window.confirm("a")', 'globalThis.alert("a")', 'self["confirm"]("a")', 'const ask = window.confirm', 'window?.alert("a")']) {
      expect(directCalls(call), call).toEqual([1])
    }
    for (const fine of ['askConfirm({ title: "a" })', 'const a = <p role="alert">confirm(1)</p>', '// confirm("a")', 'sheet.confirm()', 'const { alert } = props; show(alert)']) {
      expect(directCalls(fine), fine).toEqual([])
    }
  })
})

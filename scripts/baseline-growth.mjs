// The record of every time a frozen list grew. scripts/dead-code.mjs and scripts/lint-baseline.mjs
// let a change to the tool's configuration add entries to a frozen list, in files the change does not
// touch. A warning in a green run is easy to miss, so the same change must also declare the growth in
// baseline-growth.json: which list, how many entries and why. Without it the check fails.
//
// Only declarations that the base does not have count, so an old one never covers a new growth.
export const GROWTH_FILE = 'baseline-growth.json'
export const GROWTH_LISTS = ['.knip-suppressions.json', 'import-cycles.json', 'eslint-suppressions.json']

export class GrowthError extends Error {}

/**
 * The declarations of baseline-growth.json, given its text (null when the file does not exist).
 * @param {string | null} text
 * @returns {Array<{ list: string, added: number, reason: string }>}
 */
export function growthDeclarations(text) {
  if (text === null) return []
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new GrowthError(`${GROWTH_FILE} is not valid JSON: ${error.message}`)
  }
  if (!Array.isArray(parsed?.growth)) throw new GrowthError(`${GROWTH_FILE} needs a "growth" list.`)
  return parsed.growth.map((entry, index) => {
    const at = `${GROWTH_FILE}: growth[${index}]`
    if (!GROWTH_LISTS.includes(entry?.list)) throw new GrowthError(`${at} needs a "list" that is one of ${GROWTH_LISTS.join(', ')}.`)
    if (!Number.isInteger(entry.added) || entry.added < 1) throw new GrowthError(`${at} needs "added", the number of new entries.`)
    if (typeof entry.reason !== 'string' || !entry.reason.trim()) throw new GrowthError(`${at} needs a "reason".`)
    return { list: entry.list, added: entry.added, reason: entry.reason.trim() }
  })
}

/**
 * The declarations that the base does not have.
 * @param {string | null} baseText
 * @param {string | null} currentText
 */
export function newDeclarations(baseText, currentText) {
  const old = growthDeclarations(baseText).map(entry => JSON.stringify(entry))
  return growthDeclarations(currentText).filter(entry => {
    const at = old.indexOf(JSON.stringify(entry))
    if (at === -1) return true
    old.splice(at, 1)
    return false
  })
}

/**
 * Compares the growth of each list with what the change declares, which must be the same number.
 * @param {Record<string, number>} grown list -> new entries that the config change may explain
 * @param {Array<{ list: string, added: number, reason: string }>} declared
 */
export function checkDeclared(grown, declared) {
  const lines = []
  let failed = false
  for (const [list, added] of Object.entries(grown)) {
    const own = declared.filter(entry => entry.list === list)
    const total = own.reduce((n, entry) => n + entry.added, 0)
    if (total === added) {
      for (const entry of own) lines.push(`Declared in ${GROWTH_FILE}: ${list} +${entry.added}, ${entry.reason}`)
      continue
    }
    failed = true
    lines.push(`${list} has ${added} new entries that a config change may explain, but this change declares ${total} in ${GROWTH_FILE}.`)
    if (added) {
      lines.push(
        'How to fix it: if the config change does not cause them, fix them in the code. If it does,',
        `declare them in "growth" of ${GROWTH_FILE}, next to the earlier ones, and say why:`,
        `  { "list": "${list}", "added": ${added}, "reason": "" }`,
      )
    } else {
      lines.push(`How to fix it: take the new declaration out of ${GROWTH_FILE}.`)
    }
  }
  return { failed, lines }
}

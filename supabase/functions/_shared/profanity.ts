export const PROFANITY_WORDS = [
  'arrombado',
  'assediador',
  'assediadora',
  'asshole',
  'bicha',
  'coon',
  'crioulo',
  'cuck',
  'cunt',
  'dyke',
  'escroto',
  'estupro',
  'estuprador',
  'estupradora',
  'estuprar',
  'estrupo',
  'estrupador',
  'estrupadora',
  'estrupar',
  'faggot',
  'fagot',
  'fascista',
  'gook',
  'higgers',
  'hitler',
  'joto',
  'kike',
  'ku klux',
  'macaco',
  'marica',
  'maricón',
  'molestador',
  'molestadora',
  'molester',
  'mongoloide',
  'nazismo',
  'nazista',
  'nazi',
  'neonazi',
  'nigga',
  'nigger',
  'paedophile',
  'pedofilia',
  'pedófila',
  'pedófilo',
  'pederasta',
  'piranha',
  'puta',
  'puto',
  'racismo',
  'racista',
  'rape',
  'rapist',
  'retard',
  'retardado',
  'retrasado',
  'sapatão',
  'sapatona',
  'slut',
  'spic',
  'sudaca',
  'tranny',
  'traveco',
  'viado',
  'violación',
  'violador',
  'violadora',
  'violar',
  'wetback',
  'whore',
  'xenófobo',
  'zorra',
] as const

// Common swears are masked in rendered chat, but do not block chat sends or display names.
export const CHAT_MASK_WORDS = [
  // Portuguese
  'cu',
  'cuzao',
  'caralho',
  'karalho',
  'krl',
  'crlh',
  'porra',
  'merda',
  'bosta',
  'buceta',
  'boceta',
  'foda',
  'fodase',
  'foder',
  'fudido',
  'fdp',
  'pqp',
  'vsf',
  'vtnc',
  'cacete',
  'babaca',
  // English
  'fuck',
  'fucking',
  'shit',
  'bitch',
  'dick',
  'pussy',
  'cock',
  'motherfucker',
  'bastard',
  'ass',
  // Spanish
  'mierda',
  'joder',
  'coño',
  'pendejo',
  'cabron',
  'verga',
  'chingar',
  'gilipollas',
  'culero',
  'polla',
] as const

export function sanitizeDisplayName(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/[\p{Cf}\p{Cc}\p{Co}]/gu, '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[^A-Za-z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

const LEET: Record<string, string> = {
  '0': 'o',
  '1': 'i',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '@': 'a',
}

type NormalizedText = {
  tokens: string[]
  compact: string
  boundaries: Set<number>
  spans: Array<{ start: number; end: number }>
}

const stripAccents = (value: string) =>
  value.normalize('NFD').replace(/[\u0300-\u036f]/g, '')

function normalizedChar(ch: string): string {
  return LEET[ch] ?? ch
}

function charKind(ch: string): 'alpha' | 'digit' | 'other' {
  if (ch >= 'a' && ch <= 'z') return 'alpha'
  if (ch >= '0' && ch <= '9') return 'digit'
  return 'other'
}

export function normalizeProfanityText(value: string): NormalizedText {
  const tokens: string[] = []
  const boundaries = new Set<number>([0])
  const spans: Array<{ start: number; end: number }> = []
  let raw: Array<{ value: string; start: number; end: number }> = []
  let compact = ''
  const flush = () => {
    if (raw.length === 0) return
    const collapsed: typeof raw = []
    for (let i = 0; i < raw.length;) {
      let end = i + 1
      while (end < raw.length && raw[end].value === raw[i].value) end += 1
      if (end - i >= 3) {
        collapsed.push({ value: raw[i].value, start: raw[i].start, end: raw[end - 1].end })
      } else {
        collapsed.push(...raw.slice(i, end))
      }
      i = end
    }
    raw = []
    const token = collapsed.map((unit) => unit.value).join('')
    const offset = compact.length
    tokens.push(token)
    compact += token
    spans.push(...collapsed.map(({ start, end }) => ({ start, end })))
    for (let i = 1; i < token.length; i++) {
      const before = charKind(token[i - 1])
      const after = charKind(token[i])
      if (before !== after && before !== 'other' && after !== 'other') boundaries.add(offset + i)
    }
    boundaries.add(compact.length)
  }

  const originalUnits: Array<{ value: string; start: number; end: number }> = []
  let offset = 0
  for (const ch of value) {
    const start = offset
    offset += ch.length
    if (/^[\u0300-\u036f]$/.test(ch) && originalUnits.length > 0) {
      const previous = originalUnits[originalUnits.length - 1]
      previous.value += ch
      previous.end = offset
    } else {
      originalUnits.push({ value: ch, start, end: offset })
    }
  }

  for (const unit of originalUnits) {
    const normalized = stripAccents(unit.value.toLowerCase())
    for (const ch of normalized) {
      const mapped = normalizedChar(ch)
      if ((mapped >= 'a' && mapped <= 'z') || (mapped >= '0' && mapped <= '9')) {
        raw.push({ value: mapped, start: unit.start, end: unit.end })
      } else {
        flush()
      }
    }
  }
  flush()
  return { tokens, compact, boundaries, spans }
}

function xPhoneticMatch(value: string, term: string): boolean {
  if (!value.startsWith('x')) return false
  const tail = value.slice(1)
  return `es${tail}` === term || `s${tail}` === term
}

function compactTermMatches(
  normalized: NormalizedText,
  term: string,
  allowXPhonetic = true,
): Array<{ start: number; end: number }> {
  const { compact, boundaries } = normalized
  const matches: Array<{ start: number; end: number }> = []
  for (const start of boundaries) {
    if (
      compact.startsWith(term, start) &&
      boundaries.has(start + term.length)
    ) {
      matches.push({ start, end: start + term.length })
    }
    if (!allowXPhonetic || compact[start] !== 'x') continue
    for (const prefix of ['es', 's']) {
      if (!term.startsWith(prefix)) continue
      const rest = term.slice(prefix.length)
      const end = start + 1 + rest.length
      if (compact.slice(start + 1, end) === rest && boundaries.has(end)) matches.push({ start, end })
    }
  }
  return matches
}

// Mechanical suffixing can cross languages and create unrelated clean words. Exclude English
// cues/spices, Portuguese/Spanish fagotes (bassoons), Spanish jota/jotas (letter or dance),
// conos (cones; coños normalizes identically), rapes (monkfish), retardes (delay), and the
// Portuguese verb form violares. Natural unsafe inflections such as puto -> putas stay enabled.
const INFLECTED_PROFANITY_EXCLUSIONS = new Set([
  'conos',
  'cues',
  'fagotes',
  'jota',
  'jotas',
  'rapes',
  'retardes',
  'spices',
  'violares',
])

// A generic final-o -> u swap is too broad: puto -> Putu collides with a clean Balinese
// name/Indonesian food, and other terms cross languages. Keep the audited racism-tier evasions
// explicit instead. macacu(s) is production-observed; criolu(s) mirrors crioulo(s), while the
// legitimate Cape Verdean spelling Kriolu stays distinct because normalization does not map k->c.
const FINAL_O_TO_U_EVASIONS: Readonly<Record<string, readonly string[]>> = {
  crioulo: ['criolu', 'criolus'],
  macaco: ['macacu', 'macacus'],
}

// `extraExclusions` are clean words the suffixing would create from a list other than the two of
// this file (the name filter: carajo -> Carajás).
export function normalizedTermsWithInflections(
  words: readonly string[],
  extraExclusions: readonly string[] = [],
): string[] {
  const baseTerms = words
    .map((word) => normalizeProfanityText(word).compact)
    .filter(Boolean)
  const terms = new Set(baseTerms)
  const addInflection = (term: string) => {
    if (!INFLECTED_PROFANITY_EXCLUSIONS.has(term) && !extraExclusions.includes(term)) terms.add(term)
  }

  for (const term of baseTerms) {
    if (term.endsWith('s')) continue
    addInflection(`${term}s`)
    addInflection(`${term}es`)
    if (term.endsWith('o')) {
      const stem = term.slice(0, -1)
      addInflection(`${stem}a`)
      addInflection(`${stem}as`)
    }
    for (const evasion of FINAL_O_TO_U_EVASIONS[term] ?? []) addInflection(evasion)
  }
  return Array.from(terms).sort()
}

const NORMALIZED_PROFANITY_WORDS = normalizedTermsWithInflections(PROFANITY_WORDS)

const NORMALIZED_MASK_WORDS = normalizedTermsWithInflections([
  ...PROFANITY_WORDS,
  ...CHAT_MASK_WORDS,
])

// Applying the s + x phonetic shortcut to these terms would mask clean phrases such as
// "X hit" and "X hits". Direct matches for both terms remain maskable.
const X_PHONETIC_MASK_EXCLUSIONS = new Set(['shit', 'shits'])

export function profanityWordCount(): number {
  return NORMALIZED_PROFANITY_WORDS.length
}

export function isProfaneDisplayName(value: string): boolean {
  const normalized = normalizeProfanityText(value)
  if (!normalized.compact) return false
  for (const term of NORMALIZED_PROFANITY_WORDS) {
    if (normalized.tokens.some((token) => token === term || xPhoneticMatch(token, term))) return true
    if (compactTermMatches(normalized, term).length > 0) return true
  }
  return false
}

export function maskProfanity(value: string): string {
  const normalized = normalizeProfanityText(value)
  if (!normalized.compact) return value
  const masked = new Uint8Array(value.length)
  for (const term of NORMALIZED_MASK_WORDS) {
    for (const match of compactTermMatches(normalized, term, !X_PHONETIC_MASK_EXCLUSIONS.has(term))) {
      for (let i = match.start; i < match.end; i += 1) {
        const span = normalized.spans[i]
        if (!span) continue
        masked.fill(1, span.start, span.end)
      }
    }
  }
  if (!masked.some(Boolean)) return value
  let result = ''
  let offset = 0
  for (const ch of value) {
    const end = offset + ch.length
    let shouldMask = false
    for (let i = offset; i < end; i += 1) shouldMask ||= masked[i] === 1
    result += shouldMask ? '*'.repeat(ch.length) : ch
    offset = end
  }
  return result
}

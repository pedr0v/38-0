// Trilingual layer (PT-BR / EN / ES). Strings live inline at the call site via L(pt, en, es?):
// no key bookkeeping, and because getLang() reads a module-level value, every L()
// re-evaluates when the React tree re-renders (the language toggle lives in App and
// flips app state, re-rendering everything below it). Spanish is optional per call — where it's
// missing the string falls back to English, so the app never breaks while strings are translated.

import type { LocalizedText } from './data/types'

export const LANGS = ['pt', 'en', 'es'] as const
export type Lang = typeof LANGS[number]

const LOCALIZED_TEXT_REF_KEY = '__38_0_localized_text_ref__'
type LocalizedTextRef = Exclude<LocalizedText, string> & { [LOCALIZED_TEXT_REF_KEY]: string }
// undefined: this build has no text behind the reference (a squad that left the pool after a save,
// a draft snapshot or a World Cup draft kept it). tr() then shows a neutral text instead.
type LocalizedTextRefResolver = (ref: string, lang: Lang) => string | undefined

let localizedTextRefResolver: LocalizedTextRefResolver | undefined

type DisplayTextTransform = (text: string, lang: Lang) => string
let displayTextTransform: DisplayTextTransform | undefined

export function registerDisplayTextTransform(transform: DisplayTextTransform): () => void {
  const previous = displayTextTransform
  displayTextTransform = transform
  return () => { displayTextTransform = previous }
}

export function displayText(text: string): string {
  return displayTextTransform ? displayTextTransform(text, current) : text
}

const LANG_KEY = '38-0:lang'

// Default by domain: the Brazilian site opens in Portuguese. On the international domain we honour
// the browser language for Spanish speakers (lots of Mexican players), else English. Saved wins.
function detectLang(): Lang {
  try {
    const saved = localStorage.getItem(LANG_KEY)
    if (saved === 'pt' || saved === 'en' || saved === 'es') return saved
  } catch { /* no storage, fall through */ }
  if (typeof location !== 'undefined' && /\.com\.br$/i.test(location.hostname)) return 'pt'
  if (typeof navigator !== 'undefined' && /^es/i.test(navigator.language || '')) return 'es'
  return 'en'
}

let current: Lang = detectLang()

export function getLang(): Lang {
  return current
}

export function setLang(l: Lang): void {
  current = l
  try {
    localStorage.setItem(LANG_KEY, l)
  } catch { /* ignore */ }
  if (typeof document !== 'undefined') {
    document.documentElement.lang = l === 'pt' ? 'pt-BR' : l
    document.title = displayText(l === 'pt'
      ? '38-0 — Jogo de Draft do Brasileirão | A Campanha Perfeita'
      : l === 'es'
        ? '38-0 — Juego de Draft de Fútbol | La Campaña Perfecta'
        : '38-0 — Football Draft Game | The Perfect Season')
  }
}

// True the very first time the app loads on this device (no saved language yet),
// so we can also pick the default competition from the domain.
export function hasSavedLang(): boolean {
  try {
    return localStorage.getItem(LANG_KEY) !== null
  } catch {
    return false
  }
}

// The workhorse: pick the string for the current language. Spanish falls back to English.
export function L(pt: string, en: string, es?: string): string {
  if (current === 'pt') return displayText(pt)
  if (current === 'es') return displayText(es ?? en)
  return displayText(en)
}

// Locale-aware number formatting (e.g. 2.981 vs 2,981).
export function fmtNum(n: number): string {
  return n.toLocaleString(current === 'pt' ? 'pt-BR' : current === 'es' ? 'es-MX' : 'en-US')
}

// Pool chunks serialize these small references instead of all three translations. The squad loader
// registers the resolver; it may suspend rendering while the newly selected language chunk loads.
export function createLocalizedTextRef(ref: string): LocalizedText {
  return { pt: '', en: '', es: '', [LOCALIZED_TEXT_REF_KEY]: ref } as LocalizedTextRef
}

export function registerLocalizedTextRefResolver(resolver: LocalizedTextRefResolver): () => void {
  const previous = localizedTextRefResolver
  localizedTextRefResolver = resolver
  return () => {
    if (localizedTextRefResolver === resolver) localizedTextRefResolver = previous
  }
}

// What a reference with no text behind it shows when the caller has nothing of its own record to
// put there (see `missing` in tr()).
const MISSING_SQUAD_TEXT: Record<Lang, string> = {
  pt: 'Elenco fora do jogo',
  en: 'Squad no longer in the game',
  es: 'Plantel fuera del juego',
}

// Localized squad text (title / curiosity): a plain string shows as-is (legacy, pre-migration);
// a translation map picks the current language, falling back to English then Portuguese.
// `missing` is what a reference the resolver cannot read shows (a squad removed from the pool):
// text from the caller's own record, such as the club and year it stored. Without it, a neutral
// label in the current language.
export function tr(t: LocalizedText, missing?: string): string {
  if (typeof t === 'string') return displayText(t)
  const ref = (t as Partial<LocalizedTextRef>)[LOCALIZED_TEXT_REF_KEY]
  if (ref && localizedTextRefResolver) {
    return displayText(localizedTextRefResolver(ref, current) ?? missing ?? MISSING_SQUAD_TEXT[current])
  }
  return displayText(t[current] ?? t.en ?? t.pt)
}

// Nation names: the squad data stores the English name (Brazil, France, South Korea…). For the
// World Cup pools these are countries, so PT/ES users see the translated name. Club names from the
// other pools aren't in this table, so they pass straight through — safe to apply to any squad.
export const NATION_NAMES: Record<string, { pt: string; es: string }> = {
  Algeria: { pt: 'Argélia', es: 'Argelia' },
  Argentina: { pt: 'Argentina', es: 'Argentina' },
  Australia: { pt: 'Austrália', es: 'Australia' },
  Austria: { pt: 'Áustria', es: 'Austria' },
  Belgium: { pt: 'Bélgica', es: 'Bélgica' },
  Bolivia: { pt: 'Bolívia', es: 'Bolivia' },
  'Bosnia and Herzegovina': { pt: 'Bósnia e Herzegovina', es: 'Bosnia y Herzegovina' },
  Brazil: { pt: 'Brasil', es: 'Brasil' },
  Bulgaria: { pt: 'Bulgária', es: 'Bulgaria' },
  Cameroon: { pt: 'Camarões', es: 'Camerún' },
  Canada: { pt: 'Canadá', es: 'Canadá' },
  'Cape Verde': { pt: 'Cabo Verde', es: 'Cabo Verde' },
  Chile: { pt: 'Chile', es: 'Chile' },
  Colombia: { pt: 'Colômbia', es: 'Colombia' },
  'Costa Rica': { pt: 'Costa Rica', es: 'Costa Rica' },
  Croatia: { pt: 'Croácia', es: 'Croacia' },
  Curacao: { pt: 'Curaçao', es: 'Curazao' },
  'Czech Republic': { pt: 'República Tcheca', es: 'República Checa' },
  Czechia: { pt: 'Tchéquia', es: 'Chequia' },
  Czechoslovakia: { pt: 'Tchecoslováquia', es: 'Checoslovaquia' },
  'DR Congo': { pt: 'RD Congo', es: 'RD Congo' },
  Denmark: { pt: 'Dinamarca', es: 'Dinamarca' },
  Ecuador: { pt: 'Equador', es: 'Ecuador' },
  Egypt: { pt: 'Egito', es: 'Egipto' },
  England: { pt: 'Inglaterra', es: 'Inglaterra' },
  'FR Yugoslavia': { pt: 'RF Iugoslávia', es: 'RF Yugoslavia' },
  France: { pt: 'França', es: 'Francia' },
  Georgia: { pt: 'Geórgia', es: 'Georgia' },
  Germany: { pt: 'Alemanha', es: 'Alemania' },
  Ghana: { pt: 'Gana', es: 'Ghana' },
  Greece: { pt: 'Grécia', es: 'Grecia' },
  Haiti: { pt: 'Haiti', es: 'Haití' },
  Honduras: { pt: 'Honduras', es: 'Honduras' },
  Hungary: { pt: 'Hungria', es: 'Hungría' },
  Iceland: { pt: 'Islândia', es: 'Islandia' },
  Iran: { pt: 'Irã', es: 'Irán' },
  Iraq: { pt: 'Iraque', es: 'Irak' },
  Italy: { pt: 'Itália', es: 'Italia' },
  'Ivory Coast': { pt: 'Costa do Marfim', es: 'Costa de Marfil' },
  Japan: { pt: 'Japão', es: 'Japón' },
  Jordan: { pt: 'Jordânia', es: 'Jordania' },
  Mexico: { pt: 'México', es: 'México' },
  Morocco: { pt: 'Marrocos', es: 'Marruecos' },
  Netherlands: { pt: 'Holanda', es: 'Países Bajos' },
  'New Zealand': { pt: 'Nova Zelândia', es: 'Nueva Zelanda' },
  Nigeria: { pt: 'Nigéria', es: 'Nigeria' },
  'North Korea': { pt: 'Coreia do Norte', es: 'Corea del Norte' },
  'Northern Ireland': { pt: 'Irlanda do Norte', es: 'Irlanda del Norte' },
  Norway: { pt: 'Noruega', es: 'Noruega' },
  Panama: { pt: 'Panamá', es: 'Panamá' },
  Paraguay: { pt: 'Paraguai', es: 'Paraguay' },
  Peru: { pt: 'Peru', es: 'Perú' },
  Poland: { pt: 'Polônia', es: 'Polonia' },
  Portugal: { pt: 'Portugal', es: 'Portugal' },
  Qatar: { pt: 'Catar', es: 'Catar' },
  'Republic of Ireland': { pt: 'Irlanda', es: 'Irlanda' },
  Romania: { pt: 'Romênia', es: 'Rumanía' },
  Russia: { pt: 'Rússia', es: 'Rusia' },
  'Saudi Arabia': { pt: 'Arábia Saudita', es: 'Arabia Saudita' },
  Scotland: { pt: 'Escócia', es: 'Escocia' },
  Senegal: { pt: 'Senegal', es: 'Senegal' },
  Slovakia: { pt: 'Eslováquia', es: 'Eslovaquia' },
  Slovenia: { pt: 'Eslovênia', es: 'Eslovenia' },
  'South Africa': { pt: 'África do Sul', es: 'Sudáfrica' },
  'South Korea': { pt: 'Coreia do Sul', es: 'Corea del Sur' },
  'Soviet Union': { pt: 'União Soviética', es: 'Unión Soviética' },
  Spain: { pt: 'Espanha', es: 'España' },
  Sweden: { pt: 'Suécia', es: 'Suecia' },
  Switzerland: { pt: 'Suíça', es: 'Suiza' },
  Tunisia: { pt: 'Tunísia', es: 'Túnez' },
  Turkey: { pt: 'Turquia', es: 'Turquía' },
  Ukraine: { pt: 'Ucrânia', es: 'Ucrania' },
  'United States': { pt: 'Estados Unidos', es: 'Estados Unidos' },
  Uruguay: { pt: 'Uruguai', es: 'Uruguay' },
  Uzbekistan: { pt: 'Uzbequistão', es: 'Uzbekistán' },
  Venezuela: { pt: 'Venezuela', es: 'Venezuela' },
  Wales: { pt: 'País de Gales', es: 'Gales' },
  'West Germany': { pt: 'Alemanha Ocidental', es: 'Alemania Occidental' },
  Yugoslavia: { pt: 'Iugoslávia', es: 'Yugoslavia' },
}

export function nationName(club: string): string {
  if (current === 'en') return club
  const n = NATION_NAMES[club]
  if (!n) return club
  return current === 'pt' ? n.pt : n.es
}

// A squad's display name: localized nation/club + year. The 2026 World Cup pool drops the year —
// every team is 2026, so "South Korea 2026" is just noise; show "South Korea".
export function teamLabel(club: string, year: number): string {
  return year === 2026 ? nationName(club) : `${nationName(club)} ${year}`
}

// All three languages of a squad's display name at once. The multiplayer server stores this
// object on CPU seats (it has no idea what language each client uses); the client then renders
// it through tr(). Clubs outside NATION_NAMES pass through identical in every language.
export function teamLabelLocalized(club: string, year: number): { pt: string; en: string; es: string } {
  const nation = NATION_NAMES[club]
  const names = { pt: nation?.pt ?? club, en: club, es: nation?.es ?? club }
  if (year === 2026) return names
  return { pt: `${names.pt} ${year}`, en: `${names.en} ${year}`, es: `${names.es} ${year}` }
}

// Position abbreviations: Brazilian codes stay in PT, mapped to English / Spanish football codes.
const POS_EN: Record<string, string> = {
  GOL: 'GK', LD: 'RB', ZAG: 'CB', LE: 'LB', VOL: 'DM', MEI: 'CM', PD: 'RW', PE: 'LW', CA: 'ST',
}
const POS_ES: Record<string, string> = {
  GOL: 'POR', LD: 'LD', ZAG: 'DFC', LE: 'LI', VOL: 'MCD', MEI: 'MC', PD: 'ED', PE: 'EI', CA: 'DC',
}

export function posLabel(pos: string): string {
  if (current === 'en') return POS_EN[pos] ?? pos
  if (current === 'es') return POS_ES[pos] ?? pos
  return pos
}

export function posList(posns: string[]): string {
  return posns.map(posLabel).join('/')
}

// Campaign outcomes are stored as stable internal keys (in Portuguese); display localized.
const OUTCOME_EN: Record<string, string> = {
  PERFEITO: 'PERFECT',
  'CAMPEÃO INVICTO': 'UNBEATEN CHAMPIONS',
  CAMPEÃO: 'CHAMPIONS',
  ELIMINADO: 'KNOCKED OUT',
  'INVICTO SEM TAÇA': 'UNBEATEN, NO TROPHY',
  'SEM TÍTULO': 'NO TITLE',
}
const OUTCOME_ES: Record<string, string> = {
  PERFEITO: 'PERFECTO',
  'CAMPEÃO INVICTO': 'CAMPEÓN INVICTO',
  CAMPEÃO: 'CAMPEÓN',
  ELIMINADO: 'ELIMINADO',
  'INVICTO SEM TAÇA': 'INVICTO SIN TÍTULO',
  'SEM TÍTULO': 'SIN TÍTULO',
}

export function outcomeLabel(outcome: string): string {
  if (current === 'en') return OUTCOME_EN[outcome] ?? outcome
  if (current === 'es') return OUTCOME_ES[outcome] ?? outcome
  return outcome
}

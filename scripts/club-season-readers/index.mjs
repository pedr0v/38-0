// Registry of club-season readers, one module per Wikipedia language.
// To add a language: write `<lang>.mjs` with `lang` and `readSquad(wikitext)` (see en.mjs) and list it here.
import * as en from './en.mjs'

export const READERS = { [en.lang]: en }

export function readerFor(lang) {
  const reader = READERS[lang]
  if (!reader) throw new Error(`No club-season reader for Wikipedia language "${lang}" (available: ${Object.keys(READERS).join(', ')})`)
  return reader
}

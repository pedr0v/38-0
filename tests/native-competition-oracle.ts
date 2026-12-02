// The oracle of the native competition names (NATIVE_COMPETITION_NAMES.md): a text is an official
// name when the native transform would still rename it, since the transform leaves generic names alone.
import { genericCompetitionText } from '../src/competitionBranding'

const NAME_ATTRIBUTES = ['aria-label', 'aria-description', 'aria-valuetext', 'title', 'placeholder', 'alt']

// The official competition names left under `root`, in its text and in its accessible names.
export function officialNames(root: HTMLElement, lang: 'pt' | 'en' | 'es'): string[] {
  const found = new Set<string>()
  const check = (raw: string | null | undefined) => {
    const text = raw?.replace(/\s+/g, ' ').trim()
    if (text && genericCompetitionText(text, lang) !== text) found.add(text)
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) check(node.textContent)
  for (const element of Array.from(root.querySelectorAll('*'))) {
    for (const attribute of NAME_ATTRIBUTES) check(element.getAttribute(attribute))
  }
  const whole = root.textContent ?? ''
  if (!found.size && genericCompetitionText(whole, lang) !== whole) found.add('(a name split across elements)')
  return [...found]
}

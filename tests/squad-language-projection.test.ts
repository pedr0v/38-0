import { describe, expect, it, vi } from 'vitest'

import { SQUADS as brasileirao } from '../src/data/squadsData.brasileirao'
import { SQUADS as brasileirao2026 } from '../src/data/squadsData.brasileirao2026'
import { SQUADS as champions } from '../src/data/squadsData.champions'
import { SQUADS as cup } from '../src/data/squadsData.cup'
import { SQUADS as english } from '../src/data/squadsData.english'
import { SQUADS as englishcup } from '../src/data/squadsData.englishcup'
import { SQUADS as euro } from '../src/data/squadsData.euro'
import { SQUADS as libertadores } from '../src/data/squadsData.libertadores'
import { SQUADS as selecoes } from '../src/data/squadsData.selecoes'
import { SQUADS as wc2026 } from '../src/data/squadsData.wc2026'
import type { LocalizedText, Squad } from '../src/data/types'
import { hasV7Edition } from '../src/data/squadEditions'
import {
  createLocalizedTextRef,
  getLang,
  LANGS,
  registerLocalizedTextRefResolver,
  setLang,
  tr,
  type Lang,
} from '../src/i18n'
import {
  JSON_BACKED_POOLS,
  projectSquadLanguage,
  type LanguageProjectedSquad,
} from '../vite.squad-language-pools'
import { ENGINE_VERSION } from '../src/engine/engineVersion'

const sourceSquads = [
  ...brasileirao,
  ...brasileirao2026,
  ...champions,
  ...cup,
  ...english,
  ...englishcup,
  ...euro,
  ...libertadores,
  ...selecoes,
  ...wc2026,
]

function localizedValue(text: LocalizedText, lang: Lang): string {
  return typeof text === 'string' ? text : text[lang] ?? text.en ?? text.pt
}

function matchRelevantJson(squad: Squad | LanguageProjectedSquad): string {
  return JSON.stringify(Object.fromEntries(
    Object.entries(squad).filter(([key]) => key !== 'title' && key !== 'curiosity'),
  ))
}

describe('build-time squad language projection', () => {
  it('registers every JSON-backed squad chunk in the language plugin', () => {
    const chunks = Object.keys(import.meta.glob('../src/data/squadsData.*.ts'))
    expect(chunks.length).toBeGreaterThan(0)

    for (const path of chunks) {
      // squadsData.<pool>.v7.ts is the frozen v7 edition of a pool (src/data/squadEditions.ts).
      const [, chunk, edition] = path.match(/squadsData\.([^.]+)(\.v7)?\.ts$/)!
      if (chunk === 'champions') continue
      expect(JSON_BACKED_POOLS.has(chunk), `Unregistered squad pool: ${chunk}`).toBe(true)
      if (edition) expect(hasV7Edition(chunk), `No v7 edition of ${chunk}`).toBe(true)
    }
  })

  it('changes only title and curiosity for every source squad and language', () => {
    for (const squad of sourceSquads) {
      const sourceJson = JSON.stringify(squad)
      const matchRelevant = matchRelevantJson(squad)

      for (const lang of LANGS) {
        const projected = projectSquadLanguage(squad, lang)
        expect(matchRelevantJson(projected), `${squad.id} (${lang})`).toBe(matchRelevant)
        expect(projected.title).toBe(localizedValue(squad.title, lang))
        expect(projected.curiosity).toBe(localizedValue(squad.curiosity, lang))
      }

      expect(JSON.stringify(squad), `${squad.id} source mutation`).toBe(sourceJson)
    }
  })

  it('keeps tr() language switching intact for projected localization references', () => {
    const original = getLang()
    const values: Record<Lang, string> = {
      pt: 'campeão',
      en: 'champion',
      es: 'campeón',
    }
    const restoreResolver = registerLocalizedTextRefResolver((_ref, lang) => values[lang])
    const text = createLocalizedTextRef('test:squad:title')
    const restoredText = JSON.parse(JSON.stringify(text)) as LocalizedText

    try {
      for (const lang of LANGS) {
        setLang(lang)
        expect(tr(text)).toBe(values[lang])
        expect(tr(restoredText)).toBe(values[lang])
      }
    } finally {
      restoreResolver()
      setLang(original)
    }
  })

  it('loads missing pool lore on demand when the language changes mid-session', async () => {
    const original = getLang()
    vi.stubEnv('SSR', false)

    try {
      const { getPool, loadPool } = await import('../src/data/squads')
      setLang('pt')
      await loadPool('selecoes', false, ENGINE_VERSION)
      const squad = getPool('selecoes', false, ENGINE_VERSION).find((candidate) => candidate.id === '1954-west-germany')
      expect(squad).toBeDefined()
      expect(tr(squad!.title)).toBe('Campeões Mundiais de 1954')

      setLang('en')
      let pending: unknown
      try {
        tr(squad!.title)
      } catch (error) {
        pending = error
      }
      expect(pending).toBeInstanceOf(Promise)
      await pending
      expect(tr(squad!.title)).toBe('1954 World Champions')
    } finally {
      setLang(original)
      vi.unstubAllEnvs()
    }
  })
})

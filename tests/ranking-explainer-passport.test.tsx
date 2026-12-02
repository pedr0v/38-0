// @vitest-environment jsdom
import './dom-setup'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { createElement } from 'react'
import { RankingExplainer } from '../src/components/RankingExplainer'
import { closeSeason7, openSeason7, SEASON_7_DAY, SEASON_7_EVE, SEASON_8_DAY } from './season7'
import { setLang, type Lang } from '../src/i18n'
import { passStartsAtMs } from '../src/multiplayerPass'
import { passSeasonLive } from '../src/multiplayerPassLive'
import { multiplayerCompetitionLabel } from '../src/multiplayer'
import {
  MULTIPLAYER_PASSPORT_COMPETITIONS,
  PASSPORT_BONUS_EXCLUDED_COMPETITIONS,
  passportBonusCompetitionCount,
  passportBonusExcludedNote,
} from '../src/multiplayerPassport'
import { PASSPORT_FAMILIES } from '../supabase/functions/_shared/mpScoring/index'
import { PASSPORT_BONUS_EXCLUDED_FAMILIES } from '../supabase/functions/_shared/multiplayerPassportBonus'

const migrationsDir = resolve(__dirname, '../supabase/migrations')

function latestMigrationWith(...patterns: RegExp[]): string {
  const files = readdirSync(migrationsDir).filter((file) => file.endsWith('.sql')).sort()
  for (const file of files.reverse()) {
    const sql = readFileSync(resolve(migrationsDir, file), 'utf8')
    if (patterns.every((pattern) => pattern.test(sql))) return sql
  }
  throw new Error(`no migration matches ${patterns.join(', ')}`)
}

/**
 * The newest migration that defines the rule of the 36 stamps in the season ranking (0225: the
 * `stamps_complete` of multiplayer_season_portfolio_rows_for_users, the complete Passport and the
 * x1.10 of the seasons before the miles).
 */
function latestPassportCompleteMigration(): string {
  return latestMigrationWith(/as passport_complete/, /required_families/)
}

/** The newest migration that defines the Passport pages (multiplayer_passport_status). */
function latestPassportPagesMigration(): string {
  return latestMigrationWith(/create or replace function public\.multiplayer_passport_status\(\)/, /families\(family\) as \(/)
}

// The season 7 competitions are open in this file (tests/season7.ts).
beforeEach(openSeason7)

/** The help reads the date: only `Date` is faked, so the timers of the screen stay real. */
function setClock(moment: string | number): void {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(typeof moment === 'string' ? Date.parse(moment) : moment)
}

afterEach(() => {
  cleanup()
  setLang('pt')
  vi.useRealTimers()
})

function seasonHelp(): string {
  const { container } = render(createElement(RankingExplainer, { variant: 'multiplayer-season' }))
  return container.querySelector('details > p')?.textContent ?? ''
}

describe('season explainer: the ×1.10 Passport bonus count', () => {
  // The text of the stamps is the one of the seasons before the miles: the day before season 7.
  beforeEach(() => setClock(SEASON_7_EVE))

  it.each<[Lang, string]>([
    ['pt', 'A temporada dura 21 dias. Só contam salas concluídas com pelo menos 4 humanos. Cada campanha válida soma pontos. Em cada competição e estilo, a melhor campanha vale inteira e as seguintes valem progressivamente menos. Uma sala Enciclopédia + Estrelas conta em um estilo só, sempre o de maior total. Carimbe os 3 estilos nas 12 competições e o total recebe ×1,10. Estas páginas rendem carimbos e pontos, mas ficam fora do bônus: Bundesliga, Serie A, Ligue 1, Liga MX, Campeonato Argentino, MLS, Copa Sul-Americana e Liga do Fim de Semana. Cair cedo ainda rende poucos pontos.'],
    ['en', 'The season lasts 21 days. Only completed rooms with at least 4 humans count. Every valid campaign adds points. Within each competition and style, the best campaign counts in full and the following ones count progressively less. An Encyclopedia + Stars room counts in one style only, always the one with the highest total. Stamp all 3 styles in all 12 competitions and the total gets ×1.10. These pages earn stamps and points but stay out of the bonus: Bundesliga, Serie A, Ligue 1, Liga MX, Argentine League, MLS, Copa Sudamericana and Weekend League. An early exit still earns a few points.'],
    ['es', 'La temporada dura 21 días. Solo cuentan salas terminadas con al menos 4 humanos. Cada campaña válida suma puntos. En cada competición y estilo, la mejor campaña vale completa y las siguientes valen progresivamente menos. Una sala Enciclopedia + Estrellas cuenta en un solo estilo, siempre el de mayor total. Sella los 3 estilos en las 12 competiciones y el total recibe ×1,10. Estas páginas dan sellos y puntos, pero quedan fuera del bono: Bundesliga, Serie A, Ligue 1, Liga MX, Campeonato Argentino, MLS, Copa Sudamericana y Liga del Fin de Semana. Caer temprano aún da pocos puntos.'],
  ])('keeps the whole text of the stamps until the miles start (%s)', (lang, body) => {
    setLang(lang)
    expect(passSeasonLive()).toBe(false)
    expect(seasonHelp()).toBe(body)
    expect(seasonHelp()).not.toMatch(/milhas|miles|millas/)
  })

  it('matches the server rule in passport_complete', () => {
    const sql = latestPassportCompleteMigration()
    const required = sql.match(/else\s+(\d+)::bigint\s+end as required_families/)
    expect(required, 'current required_families').not.toBeNull()
    expect(passportBonusCompetitionCount()).toBe(Number(required![1]))

    // `mastered and family <> 'weekend'` or `mastered and family not in ('weekend', 'sudamericana', ...)`.
    const excluded = [
      ...[...sql.matchAll(/mastered and family <> '([a-z0-9_]+)'/g)].map((match) => match[1]),
      ...[...sql.matchAll(/mastered and family not in \(([^)]*)\)/g)].flatMap((match) => [...match[1].matchAll(/'([a-z0-9_]+)'/g)].map((name) => name[1])),
    ]
    // The rule is read once (stamps_complete, which gives passport_complete and the ×1.10 of
    // total_points before season 7), with the same list in the same order as the list the client
    // and the scoring port share.
    expect(excluded).toEqual([...PASSPORT_BONUS_EXCLUDED_COMPETITIONS])
    expect([...PASSPORT_BONUS_EXCLUDED_COMPETITIONS]).toEqual([...PASSPORT_BONUS_EXCLUDED_FAMILIES])
    expect([...PASSPORT_BONUS_EXCLUDED_COMPETITIONS]).toEqual(['weekend', 'sudamericana', 'bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls'])
    expect(passportBonusCompetitionCount()).toBe(12)

    const pagesSql = latestPassportPagesMigration()
    const pages = pagesSql.match(/families\(family\) as \(\s*values([\s\S]*?\))\s*\)\s*,/)
    expect(pages, 'Passport pages list').not.toBeNull()
    const serverPages = [...pages![1].matchAll(/\('([a-z0-9_]+)'\)/g)].map((match) => match[1])
    expect([...serverPages].sort()).toEqual([...MULTIPLAYER_PASSPORT_COMPETITIONS].sort())
    expect(serverPages).toHaveLength(20)
    // The scoring port lists the pages as the server does, and the page order CASE numbers that list.
    expect(serverPages).toEqual([...PASSPORT_FAMILIES])
    const order = [...pagesSql.matchAll(/when '([a-z0-9_]+)' then (\d+)\n/g)]
      .filter((match) => serverPages.includes(match[1]))
      .slice(0, serverPages.length)
    expect(order.map((match) => [match[1], Number(match[2])])).toEqual(serverPages.map((family, index) => [family, index + 1]))
    // The six league pages sit where the client lists them: after the Premier League, before the
    // Champions League, in the same order.
    const leagues = ['bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls']
    const between = (list: readonly string[]) => list.slice(list.indexOf('english'), list.indexOf('champions') + 1)
    expect(between(serverPages)).toEqual(['english', ...leagues, 'champions'])
    expect(between(MULTIPLAYER_PASSPORT_COMPETITIONS)).toEqual(['english', ...leagues, 'champions'])
  })

  it.each<[Lang, RegExp]>([
    ['pt', /nas (\d+) competições/],
    ['en', /in all (\d+) competitions/],
    ['es', /en las (\d+) competiciones/],
  ])('says the same count and names the page left out (%s)', (lang, pattern) => {
    setLang(lang)
    const { container } = render(createElement(RankingExplainer, { variant: 'multiplayer-season' }))
    const text = container.textContent ?? ''
    const said = text.match(pattern)
    expect(said, text).not.toBeNull()
    expect(Number(said![1])).toBe(passportBonusCompetitionCount())
    for (const family of PASSPORT_BONUS_EXCLUDED_COMPETITIONS) {
      expect(text).toContain(multiplayerCompetitionLabel(family))
    }
    expect(text).toContain(passportBonusExcludedNote())
  })

  it.each<[Lang, string]>([
    ['pt', 'Carimbe os 3 estilos nas 12 competições e o total recebe ×1,10. Estas páginas rendem carimbos e pontos, mas ficam fora do bônus: Bundesliga, Serie A, Ligue 1, Liga MX, Campeonato Argentino, MLS, Copa Sul-Americana e Liga do Fim de Semana. Cair cedo ainda rende poucos pontos.'],
    ['en', 'Stamp all 3 styles in all 12 competitions and the total gets ×1.10. These pages earn stamps and points but stay out of the bonus: Bundesliga, Serie A, Ligue 1, Liga MX, Argentine League, MLS, Copa Sudamericana and Weekend League. An early exit still earns a few points.'],
    ['es', 'Sella los 3 estilos en las 12 competiciones y el total recibe ×1,10. Estas páginas dan sellos y puntos, pero quedan fuera del bono: Bundesliga, Serie A, Ligue 1, Liga MX, Campeonato Argentino, MLS, Copa Sudamericana y Liga del Fin de Semana. Caer temprano aún da pocos puntos.'],
  ])('writes the sentence of the pages outside the bonus (%s)', (lang, sentence) => {
    setLang(lang)
    const { container } = render(createElement(RankingExplainer, { variant: 'multiplayer-season' }))
    expect(container.textContent).toContain(sentence)
  })

  it.each<[Lang, string]>([
    ['pt', 'e o total recebe ×1,10. Esta página rende carimbos e pontos, mas fica fora do bônus: Liga do Fim de Semana. Cair cedo'],
    ['en', 'and the total gets ×1.10. This page earns stamps and points but stays out of the bonus: Weekend League. An early exit'],
    ['es', 'y el total recibe ×1,10. Esta página da sellos y puntos, pero queda fuera del bono: Liga del Fin de Semana. Caer temprano'],
  ])('names no competition of season 7 before its date (%s)', async (lang, sentence) => {
    await closeSeason7()
    setLang(lang)
    const { container } = render(createElement(RankingExplainer, { variant: 'multiplayer-season' }))
    const text = container.textContent ?? ''
    expect(text).toContain(sentence)
    for (const family of ['sudamericana', 'bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls'] as const) {
      expect(text, family).not.toContain(multiplayerCompetitionLabel(family))
    }
  })
})

describe('season explainer: the Passport miles from season 7 on', () => {
  const STEPS: Record<Lang, string> = {
    pt: 'nível 10 ×1,02, nível 20 ×1,05 e nível 30 ×1,10',
    en: 'level 10 ×1.02, level 20 ×1.05 and level 30 ×1.10',
    es: 'nivel 10 ×1,02, nivel 20 ×1,05 y nivel 30 ×1,10',
  }

  it('turns on at the start of season 7 by the season calendar', () => {
    const startsAt = passStartsAtMs()
    expect(startsAt).toBe(Date.parse('2026-11-30T03:00:00.000Z'))
    expect(passSeasonLive(startsAt! - 1)).toBe(false)
    expect(passSeasonLive(startsAt!)).toBe(true)
    expect(passSeasonLive(Date.parse(SEASON_7_EVE))).toBe(false)
    expect(passSeasonLive(Date.parse(SEASON_7_DAY))).toBe(true)
    // The miles stay in the seasons after the first.
    expect(passSeasonLive(Date.parse(SEASON_8_DAY))).toBe(true)

    // With no moment given it reads the clock.
    setClock(startsAt! - 1)
    expect(passSeasonLive()).toBe(false)
    vi.setSystemTime(startsAt!)
    expect(passSeasonLive()).toBe(true)
  })

  it.each<[Lang, string]>([
    ['pt', 'A temporada dura 21 dias. Só contam salas concluídas com pelo menos 4 humanos. Cada campanha válida soma pontos. Em cada competição e estilo, a melhor campanha vale inteira e as seguintes valem progressivamente menos. Uma sala Enciclopédia + Estrelas conta em um estilo só, sempre o de maior total. O Passaporte multiplica o total pelo nível das milhas: nível 10 ×1,02, nível 20 ×1,05 e nível 30 ×1,10. Cada sala rende milhas, e jogar competições diferentes sobe mais rápido. Cair cedo ainda rende poucos pontos.'],
    ['en', 'The season lasts 21 days. Only completed rooms with at least 4 humans count. Every valid campaign adds points. Within each competition and style, the best campaign counts in full and the following ones count progressively less. An Encyclopedia + Stars room counts in one style only, always the one with the highest total. The Passport multiplies the total by your miles level: level 10 ×1.02, level 20 ×1.05 and level 30 ×1.10. Every room earns miles, and playing different competitions levels you up faster. An early exit still earns a few points.'],
    ['es', 'La temporada dura 21 días. Solo cuentan salas terminadas con al menos 4 humanos. Cada campaña válida suma puntos. En cada competición y estilo, la mejor campaña vale completa y las siguientes valen progresivamente menos. Una sala Enciclopedia + Estrellas cuenta en un solo estilo, siempre el de mayor total. El Pasaporte multiplica el total por el nivel de las millas: nivel 10 ×1,02, nivel 20 ×1,05 y nivel 30 ×1,10. Cada sala da millas, y jugar competiciones distintas sube más rápido. Caer temprano aún da pocos puntos.'],
  ])('explains the three steps of the bonus in place of the stamps (%s)', (lang, body) => {
    setClock(SEASON_7_DAY)
    setLang(lang)
    const text = seasonHelp()
    expect(text).toContain(STEPS[lang])
    expect(text).toBe(body)
    // The stamps no longer decide the bonus, so the help names neither them nor the pages outside it.
    expect(text).not.toMatch(/Carimbe|Stamp all|Sella los/)
    expect(text).not.toContain(passportBonusExcludedNote())
    for (const family of PASSPORT_BONUS_EXCLUDED_COMPETITIONS) {
      expect(text, family).not.toContain(multiplayerCompetitionLabel(family))
    }
  })

  it('changes the text at the first instant of season 7, not before', () => {
    const startsAt = passStartsAtMs()!
    setClock(startsAt - 1)
    expect(seasonHelp()).toContain('Carimbe os 3 estilos nas 12 competições e o total recebe ×1,10.')
    cleanup()
    vi.setSystemTime(startsAt)
    expect(seasonHelp()).toContain(`O Passaporte multiplica o total pelo nível das milhas: ${STEPS.pt}.`)
  })

  it('leaves the other helps as they are', () => {
    setClock(SEASON_7_DAY)
    const { container } = render(createElement(RankingExplainer, { variant: 'multiplayer-competition' }))
    expect(container.textContent).not.toMatch(/milhas/)
  })
})

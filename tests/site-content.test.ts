// The English guide pages of 38nil.fun (scripts/site-content.mjs): the pages that the build writes
// into dist/, the guide links on the other English pages, the sitemap entries and the English copy
// the edge writes on the Home.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  GUIDE_LINKS,
  HOME_STATIC_PATH,
  SITEMAP_START,
  SITE_NAV_PAGES,
  SITE_NAV_START,
  SITE_ORIGIN,
  SITE_PAGE_SLUGS,
  sitePages,
  syncSiteContent,
  withoutSiteNav,
} from '../scripts/site-content.mjs'
import { SQUAD_HUB, SQUAD_PAGES } from '../scripts/site-content/squads.mjs'
import { STATIC_POSTHOG_SNIPPET } from '../scripts/static-posthog.mjs'
import { guideLinks } from '../src/siteLinks'
import { AD_BLOCKED_HOSTS } from '../src/ads'
import { CLUB_WORLD_CUP_CAMPAIGNS } from '../src/data/clubWorldCupPool'
import { getPool } from '../src/data/squads'
import { competitionAccess, dailyChallengeAccess } from '../src/entitlements'
import { DAILY_GROUPS, DAILY_MODIFIER_FIRST_DAY_INDEX, dailyChallengeFor } from '../src/engine/daily'
import { ENGINE_VERSION, ENGINE_VERSION_STARTS_AT_MS } from '../src/engine/engineVersion'
import { buildUserTeam, draftPoolForConfig } from '../src/engine/dailyReplay'
import { splitPots } from '../src/engine/draft'
import type { League, Mode } from '../src/engine/sim'
import { xiEntries } from '../src/engine/team'
import { buildSeasonFlow, preloadPoolForConfig } from '../src/gameFlow'
import { everySoloCompetition } from '../src/soloCompetitions'
import { MIN_MULTIPLAYER_HUMANS } from '../src/multiplayer'
import { WEEKEND_DRAFT_OPTIONS, WEEKEND_FORMATS, WEEKEND_ROTATION_CAPACITY } from '../src/weekendRotation'
import { MULTIPLAYER_DAILY_MIN_HUMANS } from '../supabase/functions/_shared/multiplayerDaily'
import { setLang } from '../src/i18n'
import { EN_NOSCRIPT_HTML, EN_SHELL_COPY } from '../functions/_home-static.generated'

const root = resolve(__dirname, '..')
const read = (path: string) => readFileSync(resolve(root, path), 'utf8')
const pages = sitePages()
const page = (slug: string) => pages.find((candidate) => candidate.slug === slug)!.html

function visibleText(html: string): string {
  return html
    .slice(html.indexOf('<body'))
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z]+;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function internalLinks(html: string): string[] {
  return Array.from(html.matchAll(/<a\b[^>]*\bhref="(\/[^"]*)"/g), (match) => match[1])
}

// A site path resolves when it is an app route ("/", "/multi"), a page the build writes, or a file
// of public/ (public/<path>.html, linked with or without the extension).
function resolves(href: string): boolean {
  const path = href.split(/[?#]/)[0].replace(/\.html$/, '')
  return path === '/' || path === '/multi' || SITE_PAGE_SLUGS.includes(path.slice(1))
    || existsSync(resolve(root, `public${path}.html`))
}

function poolSquads(pool: string): { id: string; curiosity: { en: string } }[] {
  const dir = resolve(root, 'src/data/squads', pool)
  return readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => JSON.parse(readFileSync(resolve(dir, name), 'utf8')))
}

afterEach(() => setLang('pt'))

describe('English guide pages', () => {
  it('keeps the committed blocks equal to the generator output (run `npm run site-content:sync`)', () => {
    expect(syncSiteContent()).toEqual([])
  })

  it('is built into dist by the Vite build, never committed to public/', () => {
    for (const slug of SITE_PAGE_SLUGS) expect(existsSync(resolve(root, `public/${slug}.html`)), slug).toBe(false)
    const config = read('vite.config.ts')
    expect(config).toContain('siteContentPages(!nativeBuild)')
    expect(read('vite.site-content.ts')).toContain('this.emitFile({ type: \'asset\', fileName: `${page.slug}.html`, source: page.html })')
  })

  it('gives every page its own title, description, canonical URL and one h1', () => {
    expect(pages.map((page) => page.slug)).toEqual(SITE_PAGE_SLUGS)
    expect(SITE_PAGE_SLUGS).toEqual([
      'how-to-play', 'competitions', 'faq', 'contact', 'historic-squads',
      ...SQUAD_PAGES.map((page) => page.slug),
    ])
    expect(new Set(pages.map((page) => page.title)).size).toBe(pages.length)
    expect(new Set(pages.map((page) => page.description)).size).toBe(pages.length)

    for (const page of pages) {
      const html = page.html
      expect(html, page.slug).toContain('<html lang="en">')
      expect(html, page.slug).toContain(`<link rel="canonical" href="${SITE_ORIGIN}/${page.slug}" />`)
      expect(html.match(/<h1\b/g), page.slug).toHaveLength(1)
      expect(page.title.length, page.slug).toBeLessThanOrEqual(70)
      expect(page.description.length, page.slug).toBeGreaterThanOrEqual(110)
      expect(page.description.length, page.slug).toBeLessThanOrEqual(180)
      expect(html, page.slug).not.toMatch(/\{\{[^}]*\}\}/)
      // The same analytics as the pages of public/: the deferred Google tag and the PostHog loader.
      expect(html, page.slug).toContain('<script type="module" src="/google-tag.js"></script>')
      expect(html, page.slug).not.toContain('googletagmanager.com/gtag/js')
      expect(html.split(STATIC_POSTHOG_SNIPPET).length - 1, page.slug).toBe(1)
      expect(html.indexOf(STATIC_POSTHOG_SNIPPET), page.slug).toBeLessThan(html.indexOf('</head>'))
    }
  })

  it('has real text on every page, in English', () => {
    const minimumWords: Record<string, number> = { contact: 350, faq: 900, 'historic-squads': 500 }
    for (const page of pages) {
      const text = visibleText(page.html)
      expect(text.split(' ').length, page.slug).toBeGreaterThanOrEqual(minimumWords[page.slug] ?? 1200)
      // Words that only a Portuguese sentence has, and the "(vice)" and "Copa 2026" of the squad data.
      expect(text, page.slug).not.toMatch(/\b(você|não|também|seleção|seleções|campeão|grátis|jogador)\b|\(vice\)|\bCopa 2026\b/i)
    }
  })

  // Layout cannot be measured in jsdom: these rules were sized in Chrome from 320 to 480 px, with the
  // web fonts and with the wider fallback fonts. The test keeps them in the page, and keeps every
  // table inside the wrapper that scrolls instead of the page.
  it('keeps the phone rules of the headline and the tables', () => {
    for (const { slug, html } of pages) {
      const style = html.match(/<style>([\s\S]*?)<\/style>/)![1]
      const rules = (query: string) => style.match(new RegExp(`@media \\(max-width: ${query}\\) \\{([\\s\\S]*?)\\n    \\}`))?.[1].replace(/\s+/g, ' ').trim()
      expect(style, slug).toContain('h1 { overflow-wrap: break-word; }')
      expect(rules('480px'), slug).toBe('h1 { font-size: 32px; } table { font-size: 14px; } th, td { padding: 5px 6px; } th { font-size: 11px; letter-spacing: 0; }')
      expect(rules('360px'), slug).toBe('th, td { padding: 5px 4px; }')
      const tables = html.match(/<table\b/g)?.length ?? 0
      expect(html.match(/<div class="table-wrap">\s*<table\b/g)?.length ?? 0, slug).toBe(tables)
    }
    expect(page('competitions')).toContain('<div class="table-wrap">')
  })

  it('links only to pages that exist, and links every page to the guides', () => {
    for (const page of pages) {
      const links = internalLinks(page.html)
      for (const href of links) expect(resolves(href), `${page.slug} -> ${href}`).toBe(true)
      for (const guide of GUIDE_LINKS) expect(links, page.slug).toContain(guide.href)
      for (const href of ['/', '/about', '/contact', '/privacy-policy', '/terms']) expect(links, page.slug).toContain(href)
    }
  })

  it('lists every squad of a pool exactly once, with the note of the game data', () => {
    for (const squadPage of SQUAD_PAGES) {
      const html = page(squadPage.slug)
      const squads = squadPage.pools.flatMap(poolSquads)
      expect(html.match(/<div class="squad" id="/g), squadPage.slug).toHaveLength(squads.length)
      for (const squad of squads) {
        expect(html.split(`<div class="squad" id="${squad.id}">`).length - 1, squad.id).toBe(1)
      }
      // The ratings stay in the game: the player line has names only.
      for (const line of html.matchAll(/<p class="stars">[^\n]*<\/p>/g)) {
        expect(line[0], squadPage.slug).not.toMatch(/\b\d{2}\b/)
      }
    }
    const brazil1970 = poolSquads('selecoes').find((squad) => squad.id === '1970-brazil')!
    expect(page('world-cup-squads')).toContain(brazil1970.curiosity.en)
  })

  it('features on the hub a squad that the linked page lists', () => {
    const hub = page('historic-squads')
    for (const squadPage of SQUAD_PAGES) {
      const featured = SQUAD_HUB.featured[squadPage.slug as keyof typeof SQUAD_HUB.featured]
      expect(page(squadPage.slug), squadPage.slug).toContain(`<div class="squad" id="${featured}">`)
      const note = page(squadPage.slug).split(`<div class="squad" id="${featured}">`)[1].match(/<p>([^\n]*)<\/p>/)![1]
      expect(hub, squadPage.slug).toContain(note)
    }
  })

  it('keeps the FAQ structured data equal to the questions on the page', () => {
    const html = page('faq')
    const structured = JSON.parse(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)![1])
    const faq = structured['@graph'].find((node: { '@type': string }) => node['@type'] === 'FAQPage')
    const questions = Array.from(html.matchAll(/<div class="faq">[\s\S]*?<\/div>/g))
      .flatMap((section) => Array.from(section[0].matchAll(/<h3>([^<]+)<\/h3>/g), (match) => match[1]))
    expect(questions.length).toBeGreaterThanOrEqual(20)
    expect(faq.mainEntity.map((entity: { name: string }) => entity.name)).toEqual(questions)
    for (const entity of faq.mainEntity) expect(entity.acceptedAnswer.text).not.toMatch(/<|\{\{/)
  })

  it('adds every page to the sitemap, once', () => {
    const sitemap = read('public/sitemap.xml')
    expect(sitemap.split(SITEMAP_START).length - 1).toBe(1)
    for (const page of pages) {
      expect(sitemap.split(`<loc>${SITE_ORIGIN}/${page.slug}</loc>`).length - 1, page.slug).toBe(1)
    }
    // Every English URL of the sitemap has a page behind it.
    for (const match of sitemap.matchAll(/<loc>https:\/\/38nil\.fun(\/[^<]*)<\/loc>/g)) {
      expect(resolves(match[1]), match[1]).toBe(true)
    }
  })
})

// The guides state rules of the game in prose. These tests read the rule from the code, so a change
// of the rule fails here until the sentence is rewritten.
describe('guide sentences that follow the code', () => {
  const howToPlay = visibleText(page('how-to-play'))
  const competitions = visibleText(page('competitions'))
  const faq = visibleText(page('faq'))

  // The two days the pages write for the Libertadores, read from the start of engine v8 (0h in
  // Brasília): the last day anyone starts a solo campaign and the first day it is a member cup.
  function libertadoresMemberDates(locale: string, options: Intl.DateTimeFormatOptions) {
    const start = ENGINE_VERSION_STARTS_AT_MS
    const day = new Intl.DateTimeFormat(locale, { timeZone: 'America/Sao_Paulo', ...options })
    return { start, lastFreeDay: day.format(start - 1), firstMemberDay: day.format(start) }
  }

  it('describes the Club World Cup pool as more than the finalists', () => {
    const results = new Set(CLUB_WORLD_CUP_CAMPAIGNS.map((campaign) => campaign.result))
    for (const result of ['third-place', 'fourth-place', 'quarterfinal', 'round-of-16'] as const) expect(results).toContain(result)
    expect(CLUB_WORLD_CUP_CAMPAIGNS.filter((campaign) => campaign.edition === 2025 && campaign.result !== 'champion' && campaign.result !== 'runner-up')).toHaveLength(2)
    expect(competitions).toContain('together with a few Club World Cup campaigns that stopped before the final, such as third and fourth places and two runs of the 2025 edition')
    for (const text of [competitions, visibleText(page('historic-squads'))]) {
      expect(text).toContain('Club World Cup campaigns that stopped before the final')
      expect(text).not.toMatch(/clubs that played a world final/)
    }
  })

  it('describes the Weekend League as a draw of draft and format', () => {
    expect(WEEKEND_DRAFT_OPTIONS.map((option) => `${option.draftKind}:${option.pool}`)).toEqual(['classic:full', 'classic:clubs', 'classic:nations', 'live:full'])
    expect(WEEKEND_FORMATS).toEqual(['knockout16', 'league16', 'groups16', 'champions16'])
    expect(WEEKEND_ROTATION_CAPACITY).toBe(16)
    expect(howToPlay).toContain('A weekend event in rooms of 16 managers, played in single matches. Every room draws its own mode before it starts. The draft can be a Classic draft (full pool, clubs only or national teams only) or a live draft')
    expect(howToPlay).toContain('The format can be a 16-team knockout, a league, four groups of four or a 16-team Champions League.')
    expect(howToPlay).not.toMatch(/event played with a live draft/)
  })

  it('never tells the reader to re-roll a squad that has nobody for the open slots', () => {
    expect(howToPlay).toContain('A squad with no player for any of your open slots is never offered: the draw moves on to the next squad and no re-roll is spent.')
    expect(howToPlay).not.toMatch(/offers nothing for your open positions/)
  })

  it('counts the solo competitions that need a membership', () => {
    const solo: [League, Mode][] = [
      ['brasileirao', 'roundRobin'], ['libertadores', 'libertadores'], ['english', 'roundRobin'], ['selecoes', 'worldcup'],
      ['brasileirao', 'copadobrasil'], ['english', 'facup'], ['champions', 'champions'], ['copaamerica', 'copaamerica'],
      ['clubworldcup', 'clubworldcup'], ['euro', 'euro'], ['brasileirao', 'season'], ['english', 'season'],
    ]
    // The Libertadores becomes a member cup in solo play when engine v8 starts (src/entitlements.ts).
    // A page built before that moment stays online after it, so the pages write both dates and the
    // test asks about both moments with fixed instants, never the clock of the day it runs.
    const { start, lastFreeDay, firstMemberDay } = libertadoresMemberDates('en-US', { dateStyle: 'long' })
    expect([lastFreeDay, firstMemberDay]).toEqual(['November 29, 2026', 'November 30, 2026'])
    const membersAt = (now: number) => solo.filter(([league, mode]) => competitionAccess(league, mode, false, now).requiresMembership)
    const expectTheOthersFree = (now: number) => {
      const members = membersAt(now)
      for (const [league, mode] of solo.filter((entry) => !members.includes(entry))) {
        expect(competitionAccess(league, mode, false, now).canEnter, `${league}/${mode}`).toBe(true)
      }
    }

    expect(membersAt(start - 1)).toEqual([['euro', 'euro'], ['brasileirao', 'season'], ['english', 'season']])
    expect(competitionAccess('libertadores', 'libertadores', false, start - 1).canEnter).toBe(true)
    expectTheOthersFree(start - 1)

    expect(membersAt(start)).toEqual([['libertadores', 'libertadores'], ['euro', 'euro'], ['brasileirao', 'season'], ['english', 'season']])
    expect(competitionAccess('libertadores', 'libertadores', false, start).canEnter).toBe(false)
    expect(competitionAccess('libertadores', 'libertadores', true, start).canEnter).toBe(true)
    expectTheOthersFree(start)
    // Eight are free on both sides of the date: the twelve less the four members from the start.
    expect(solo.length - membersAt(start).length).toBe(8)

    // The Daily Challenge of the Libertadores is free on both sides of the date.
    expect(DAILY_GROUPS).toContain('lib')
    for (const now of [start - 1, start]) {
      const daily = dailyChallengeAccess('libertadores', 'libertadores', false, now)
      expect([daily.canEnter, daily.requiresMembership]).toEqual([true, false])
    }

    expect(howToPlay).toContain(`eight of the twelve competitions are free to play solo. A ninth, the Copa Libertadores, is free until ${lastFreeDay} and a member competition from ${firstMemberDay}.`)
    expect(faq).toContain(`Eight of the twelve competitions are free to play solo, and so are the Daily Challenge and public multiplayer rooms. A ninth, the Copa Libertadores, is free to play solo until ${lastFreeDay}.`)
    expect(faq).toContain(`among them the other solo competitions: the UEFA Euro, the two full seasons and, from ${firstMemberDay}, the Copa Libertadores.`)
    expect(faq).toContain(`the UEFA Euro in solo play, the Copa Libertadores in solo play from ${firstMemberDay},`)
    expect(competitions).toContain(`Copa Libertadores 32 13 Free until ${lastFreeDay}; Members from ${firstMemberDay}`)
    expect(competitions).toContain(`In solo play the Libertadores is free until ${lastFreeDay} and a member competition from ${firstMemberDay}; it also appears in the Daily Challenge, which is free.`)
    // The table: the Euro, the two Seasons and the dated cell of the Libertadores.
    expect(competitions.match(/\bMembers\b/g)).toHaveLength(4)
    for (const text of [howToPlay, faq]) {
      expect(text).not.toMatch(/nine of the twelve/i)
      expect(text).not.toMatch(/the other three solo competitions/)
      expect(text).not.toMatch(/Solo (play is|campaigns,[^.]*are) free/)
    }
  })

  it('dates the free Libertadores on its landing pages', () => {
    const faqAnswers = (html: string) => Array.from(html.matchAll(/"@type":\s*"Answer",\s*"text":\s*"([^"]*)"/g), (match) => match[1])

    const en = libertadoresMemberDates('en-US', { dateStyle: 'long' })
    const enAnswer = `Until ${en.lastFreeDay}, yes: the Libertadores draft is free in your browser, with no download or installation. From ${en.firstMemberDay}, the Libertadores campaign is a member competition. The Libertadores of the Daily Challenge stays free.`
    const enPage = read('public/libertadores-draft.html')
    expect(faqAnswers(enPage)).toContain(enAnswer)
    expect(enPage).toContain(`<p><strong>Is the Copa Libertadores draft free?</strong><br />${enAnswer}</p>`)

    const pt = libertadoresMemberDates('pt-BR', {})
    expect([pt.lastFreeDay, pt.firstMemberDay]).toEqual(['29/11/2026', '30/11/2026'])
    const ptAnswer = `Até ${pt.lastFreeDay}, sim: o modo Libertadores está aberto a todos no navegador. A partir de ${pt.firstMemberDay}, a campanha da Libertadores é uma copa de Membro. A Libertadores do Desafio do Dia continua grátis.`
    const ptPage = read('public/draft-libertadores.html')
    expect(faqAnswers(ptPage)).toContain(ptAnswer)
    expect(ptPage).toContain(`${ptAnswer.replace(', sim:', ',')}</p>`)

    const esAnswer = `Hasta el ${pt.lastFreeDay}, sí: el modo Libertadores está abierto para todos en el navegador. Desde el ${pt.firstMemberDay}, la campaña de la Libertadores es una copa de Miembro. La Libertadores del Desafío del Día sigue gratis.`
    const esPage = read('public/es/draft-libertadores.html')
    expect(faqAnswers(esPage)).toContain(esAnswer)
    expect(esPage).toContain(`${esAnswer.replace(', sí:', ',')}</p>`)

    // No description promises a free campaign, and no sentence depends on the day it is read.
    for (const html of [enPage, ptPage, esPage]) {
      const descriptions = Array.from(html.matchAll(/<meta (?:name|property)="(?:og:|twitter:)?description" content="([^"]*)"/g), (match) => match[1])
      expect(descriptions).toHaveLength(3)
      for (const description of descriptions) expect(description).not.toMatch(/\bfree\b|grátis|gratis/i)
      expect(html).not.toMatch(/free online|opens free|acesso antecipado|agora (o modo )?está aberto|acceso anticipado|ahora (el modo )?está abierto/)
    }
  })

  // The opponents of a solo campaign, drawn twice from the same seed: with the full pool and with
  // Stars. `strength` is the quarter of the draft pool each opponent sits in (3 = strongest).
  async function soloFields(league: League, mode: Mode, seed: number) {
    const base = { league, mode, formationId: '4-3-3', style: 'balanced' as const, teamName: 'Guide', encyclopedia: false, manager: false, seed }
    await preloadPoolForConfig({ ...base, stars: false })
    const pool = draftPoolForConfig(base, { pool: (league, isCup) => getPool(league, isCup, ENGINE_VERSION) })
    const quarters = splitPots(pool)
    const xi = xiEntries(pool[0])
    const opponents = async (stars: boolean) => {
      const cfg = { ...base, stars }
      const { season } = await buildSeasonFlow(cfg, buildUserTeam(cfg, xi), xi)
      return season.teams.filter((team) => !team.isUser).map((team) => team.id)
    }
    const strength = (id: string) => quarters.findIndex((quarter) => quarter.some((squad) => squad.id === id))
    return { full: await opponents(false), stars: await opponents(true), strength, strongest: quarters[3].length }
  }

  it('names the competitions in which Stars also strengthens the opponents', async () => {
    setLang('en')
    const strengthened: string[] = []
    for (const card of everySoloCompetition()) {
      // The Brasileirão card also plays the Mata-Mata format; the Copa do Brasil has its own card.
      const modes: Mode[] = card.id === 'brasileirao' ? ['roundRobin', 'knockout2002'] : [card.mode]
      const changed = new Set<boolean>()
      for (const mode of modes) {
        for (const seed of [1, 2, 3]) {
          const { full, stars, strength, strongest } = await soloFields(card.league, mode, seed)
          const label = `${card.id}/${mode}/${seed}`
          if (stars.join() === full.join()) {
            changed.add(false)
            continue
          }
          changed.add(true)
          // Stars: the whole strongest quarter of the pool first, then the next one, and nothing
          // weaker. The same draw with the full pool reaches the weaker half.
          expect(stars.every((id) => strength(id) >= 2), label).toBe(true)
          expect(stars.filter((id) => strength(id) === 3), label).toHaveLength(Math.min(stars.length, strongest))
          expect(full.some((id) => strength(id) <= 1), label).toBe(true)
        }
      }
      expect([...changed], card.id).toHaveLength(1)
      if (changed.has(true)) strengthened.push(card.name)
    }
    // Liga MX and the Argentine league are here and the MLS is not: the two strongest quarters of
    // their pools fill the field of their formats, and those of the MLS pool do not (21 squads for
    // 29 opponents), so a Stars campaign of the MLS draws the opponents of the full pool.
    expect(strengthened).toEqual(['Brasileirão', 'Premier League', 'Bundesliga', 'Serie A', 'Ligue 1', 'Liga MX', 'Argentine League', 'Copa do Brasil', 'FA Cup', 'Copa América', 'Club World Cup'])
    const named = strengthened.map((name) => `the ${name}`)
    const list = (last: string) => `${named.slice(0, -1).join(', ')} ${last} ${named.at(-1)}`
    expect(howToPlay).toContain(`In ${list('and')}, a Stars campaign also draws its opponents from the strongest squads; in the other competitions the opponents are drawn the same way with or without Stars.`)
    expect(faq).toContain(`in a solo campaign of ${list('or')}, draws your opponents from the strongest squads too`)
    for (const text of [howToPlay, faq]) expect(text).not.toMatch(/in the leagues and the domestic cups/)
  })

  // The ticket side of this rule is pinned by the two "Home hides Stars for ..." tests of
  // tests/screens.test.tsx; here the Daily Challenge, the other way to play a 2026 edition solo.
  it('says that the 2026 editions are played solo without Stars', () => {
    const dailies = DAILY_GROUPS.flatMap((group) => Array.from({ length: 400 }, (_, offset) => dailyChallengeFor(group, DAILY_MODIFIER_FIRST_DAY_INDEX + offset)))
    const editions2026 = dailies.filter((challenge) => challenge.league === 'wc2026' || challenge.league === 'brasileirao2026')
    expect(new Set(editions2026.map((challenge) => challenge.league))).toEqual(new Set(['wc2026', 'brasileirao2026']))
    expect(editions2026.filter((challenge) => challenge.stars)).toEqual([])
    expect(dailies.some((challenge) => challenge.stars)).toBe(true)
    expect(howToPlay).toContain('The two 2026 editions (World Cup 2026 and Brasileirão 2026) have no Stars option: solo, they are always played with the full pool.')
    expect(faq).toContain('The 2026 editions of the World Cup and the Brasileirão have no Stars option in solo play.')
  })

  it('gives the number of people a room needs', () => {
    expect([MIN_MULTIPLAYER_HUMANS, MULTIPLAYER_DAILY_MIN_HUMANS]).toEqual([2, 4])
    expect(howToPlay).toContain('A room needs at least two people (four in the Arena)')
  })
})

describe('guide links on the other English pages', () => {
  it('keeps one generated block at the end of each page', () => {
    for (const path of SITE_NAV_PAGES) {
      const html = read(path)
      expect(html.split(SITE_NAV_START).length - 1, path).toBe(1)
      for (const guide of GUIDE_LINKS) expect(html, path).toContain(`<a href="${guide.href}">`)
      expect(html, path).toContain('<a href="/contact">Contact</a>')
      for (const href of internalLinks(html)) expect(resolves(href), `${path} -> ${href}`).toBe(true)
    }
  })

  it('leaves the app without links to the web-only guides', () => {
    // The app packages the about and legal pages only (scripts/native-prune.mjs).
    const nativePrune = read('scripts/native-prune.mjs')
    expect(nativePrune).toContain('stripExternalAnchors(withoutSiteNav(html)).replace(STATIC_GOOGLE_TAG_SNIPPET,')
    for (const path of ['public/about.html', 'public/terms.html', 'public/privacy-policy.html', 'public/account-deletion.html']) {
      const packaged = withoutSiteNav(read(path))
      expect(packaged, path).not.toContain('site-nav')
      for (const guide of GUIDE_LINKS) expect(packaged, path).not.toContain(`href="${guide.href}"`)
      expect(packaged, path).not.toContain('href="/contact"')
    }
  })

  it('links the English and Spanish Home to the guides, and not the Portuguese Home', () => {
    setLang('en')
    expect(guideLinks().map((link) => link.href)).toEqual(GUIDE_LINKS.map((link) => link.href))
    expect(guideLinks().map((link) => link.label)).toContain('How to play')
    setLang('es')
    expect(guideLinks().map((link) => link.href)).toEqual(GUIDE_LINKS.map((link) => link.href))
    setLang('pt')
    expect(guideLinks()).toEqual([])
  })
})

describe('English Home document for the edge', () => {
  it('copies the English shell text of index.html', () => {
    const index = read('index.html')
    const keys = new Set([
      ...Array.from(index.matchAll(/data-shell-text="([^"]+)"/g), (match) => match[1]),
      ...Array.from(index.matchAll(/data-shell-aria-label="([^"]+)"/g), (match) => match[1]),
    ])
    expect(keys.size).toBeGreaterThan(25)
    for (const key of keys) expect(EN_SHELL_COPY[key], key).toBeTruthy()
    expect(EN_SHELL_COPY.soloTitle).toBe('Play solo')
    expect(EN_SHELL_COPY.dailyMore).toBe('TOP 3, LEADERBOARD AND HOW IT WORKS')
    expect(index).toContain('<noscript data-home-intro>')
    expect(read(HOME_STATIC_PATH)).toContain('Generated by scripts/site-content.mjs sync. Do not edit.')
  })

  it('introduces the game in English with links that exist', () => {
    const links = internalLinks(EN_NOSCRIPT_HTML)
    expect(links.length).toBeGreaterThan(15)
    for (const href of links) expect(resolves(href), href).toBe(true)
    for (const page of pages) {
      if (page.slug !== 'contact') expect(links, page.slug).toContain(`/${page.slug}`)
    }
    expect(EN_NOSCRIPT_HTML).not.toMatch(/\b(você|não|jogo|grátis|temporada)\b/i)
  })

  it('keeps the squad count of the hand-written English text true', () => {
    // "more than 1,200 squads" in the Home introduction and in public/about.html.
    const collection = /SQUAD_COLLECTION = \{ squads: (\d+)/.exec(read('src/data/poolStats.ts'))!
    expect(Number(collection[1])).toBeGreaterThan(1200)
    expect(EN_NOSCRIPT_HTML).toContain('more than 1,200 squads')
    expect(read('public/about.html')).toContain('more than 1,200 club and national-team squads')
  })
})

describe('ads on 38nil.fun', () => {
  // The domain is still under AdSense review. Ads turn on in a separate change, after the approval.
  it('stay off until AdSense approves the domain', () => {
    expect(AD_BLOCKED_HOSTS.has('38nil.fun')).toBe(true)
  })
})

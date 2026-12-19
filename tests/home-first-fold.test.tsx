// @vitest-environment jsdom
//
// Home on a phone (owner, 17/11: "tem que dar scroll pra tudo"): the three ways to play come first,
// in one compact "Jogar" block right under the header and above the first ad; the Daily keeps its
// top 3, ranking and rules in an accordion; the setup sheet shows only the format and the start
// button. The static shell of index.html and the React first-paint shell paint the same frame, in
// the same order, so the page does not jump when the Home mounts. Real fold positions are measured
// in a browser (PR description); jsdom pins the structure that produces them.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, within } from '@testing-library/react'
import { createElement } from 'react'
import { JSDOM } from 'jsdom'
import { Home, type GameConfig } from '../src/screens/Home'
import { HomeFirstPaintShell } from '../src/components/home/HomeFirstPaintShell'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { setLang } from '../src/i18n'
import { QUICK_PLAY_LAUNCH_KEY, resetQuickPlayLaunchForTests } from '../src/quickPlayLaunch'

const noop = () => {}

function authValue(paid: boolean): AuthValue {
  return {
    ready: true, session: null, userId: paid ? 'member' : null, email: paid ? 'member@test.local' : null,
    isRegistered: paid, paid, renewsAt: null, provider: null, subscriptionActive: false,
    displayName: paid ? 'Member' : null, displayNameChangedAt: null, cloudEnabled: false,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: false }),
    verifyEmailCode: async () => ({ ok: false }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => paid,
    updateDisplayName: async () => ({ ok: false }),
  } as unknown as AuthValue
}

function mountHome({ paid = false, onStart = noop as (config: GameConfig) => void, onMultiplayer = noop as (code?: string) => void } = {}) {
  return render(createElement(AuthCtx.Provider, { value: authValue(paid) }, createElement(Home, {
    onStart, onContinue: noop, onTrophies: noop, onMultiplayer,
  })))
}

// The Home decides its layout once, at mount, from the width media queries.
function mockWidth(width: number) {
  return vi.spyOn(window, 'matchMedia').mockImplementation((query) => {
    const max = /max-width:\s*(\d+)px/.exec(query)
    return {
      matches: max ? width <= Number(max[1]) : false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }
  })
}

function follows(a: Element, b: Element): boolean {
  return !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  localStorage.clear()
  setLang('pt')
})

describe('Home "Jogar" block', () => {
  it.each([360, 390, 768, 1280])('puts the Daily, the last solo setup and the Multiplayer first, before every ad (%ipx)', (width) => {
    setLang('pt')
    mockWidth(width)
    const onStart = vi.fn()
    const onMultiplayer = vi.fn()
    const view = mountHome({ onStart, onMultiplayer })
    const page = view.container.querySelector<HTMLElement>('.h1a-page')!
    const play = page.querySelector<HTMLElement>('.h1a-play')!

    // Right under the edition line: nothing but the date sits between the header and the block.
    expect(page.firstElementChild?.classList.contains('h1a-edition')).toBe(true)
    expect(page.firstElementChild?.nextElementSibling).toBe(play)
    expect(within(play).getByRole('heading', { level: 2, name: 'Jogar' })).toBeTruthy()

    // Three rows in the order of the card, each with its own play button.
    const rows = Array.from(play.querySelector('.h1a-play-grid')!.children)
    expect(rows.map((row) => row.id || row.className.split(' ')[0])).toEqual(['home-daily', 'h1a-ficha', 'h1a-multi'])
    const daily = within(rows[0] as HTMLElement).getByRole('button', { name: 'JOGAR O DESAFIO →' })
    const solo = within(rows[1] as HTMLElement).getByRole('button', { name: 'ROLAR O SORTEIO →' })
    const multi = within(rows[2] as HTMLElement).getByRole('button', { name: 'Jogar →' })
    expect(follows(daily, solo) && follows(solo, multi)).toBe(true)

    // Every ad slot comes after the block; the band right after it.
    const ads = Array.from(page.querySelectorAll('.h1a-ad'))
    expect(ads.length).toBeGreaterThan(0)
    for (const ad of ads) expect(follows(play, ad)).toBe(true)
    expect(play.nextElementSibling?.classList.contains('home-ad-band')).toBe(true)

    // The solo row starts the last setup; the Multiplayer row opens the lobby.
    fireEvent.click(solo)
    expect(onStart).toHaveBeenCalledWith(expect.objectContaining({ league: 'selecoes', mode: 'worldcup', formationId: '4-3-3' }))
    fireEvent.click(multi)
    expect(onMultiplayer).toHaveBeenCalledOnce()
  })

  it('keeps the play button of the Daily out of the accordion that holds the top 3, the ranking and the rules', () => {
    mockWidth(360)
    const view = mountHome()
    const card = view.container.querySelector<HTMLElement>('#home-daily')!
    const accordion = card.querySelector<HTMLDetailsElement>('details.h1a-daily-more')!
    expect(accordion.querySelector('summary')?.textContent).toBe('Top 3, ranking e como funciona')
    expect(accordion.querySelector('.daily-ranking-top-list')).not.toBeNull()
    expect(accordion.querySelector('.ranking-explainer, details:not(.h1a-daily-details)')).not.toBeNull()
    expect(accordion.contains(card.querySelector('.h1a-daily-play'))).toBe(false)
    expect(follows(card.querySelector('.h1a-daily-play')!, accordion)).toBe(true)
  })

  it.each([
    [360, false],
    [768, false],
    [900, false],
    // Two columns from 901px: a folded accordion would leave the Daily card half empty.
    [901, true],
    [1024, true],
    [1100, true],
    [1440, true],
  ])('opens the Daily accordion at mount only where the block has two columns (%ipx → %s)', (width, open) => {
    mockWidth(width)
    const view = mountHome()
    expect(view.container.querySelector<HTMLDetailsElement>('details.h1a-daily-more')!.open).toBe(open)
  })

  it('sells membership in one line, after the solo grid, and never to a member', () => {
    const onUpsell = vi.fn()
    const free = render(createElement(AuthCtx.Provider, { value: authValue(false) }, createElement(Home, {
      onStart: noop, onContinue: noop, onTrophies: noop, onUpsell,
    })))
    const line = free.container.querySelector<HTMLElement>('.h1a-member')!
    expect(follows(free.container.querySelector('#campeonatos')!, line)).toBe(true)
    expect(line.querySelector('table')).toBeNull()
    expect(within(line).getAllByRole('button')).toHaveLength(1)
    fireEvent.click(within(line).getByRole('button', { name: 'Assinar →' }))
    expect(onUpsell).toHaveBeenCalledWith('home_member_band', undefined)
    free.unmount()

    const member = mountHome({ paid: true })
    expect(member.container.querySelector('.h1a-member')).toBeNull()
  })
})

describe('Home footer', () => {
  const hrefs = (root: ParentNode) => Array.from(root.querySelectorAll<HTMLAnchorElement>('.h1a-footer-seo a')).map((link) => link.getAttribute('href'))

  it.each([
    ['pt', 'Modos de jogo', 7],
    ['en', 'Guides and game modes', 11],
    ['es', 'Guías y modos de juego', 11],
  ] as const)('keeps the guide and landing links in the page behind one row that a phone unfolds (%s)', (lang, label, count) => {
    setLang(lang)
    const view = mountHome()
    const footer = view.container.querySelector<HTMLElement>('.h1a-footer')!
    const toggle = within(footer).getByRole('button', { name: label })
    const links = footer.querySelector<HTMLElement>('.h1a-footer-links')!
    // Folded or not, every link is in the document: a crawler reads them all.
    expect(hrefs(links)).toHaveLength(count)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.getAttribute('aria-controls')).toBe(links.id)
    expect(footer.classList.contains('is-links-open')).toBe(false)

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(footer.classList.contains('is-links-open')).toBe(true)
    expect(hrefs(links)).toHaveLength(count)
    fireEvent.click(toggle)
    expect(footer.classList.contains('is-links-open')).toBe(false)
    // The legal and social links are never folded.
    expect(links.contains(footer.querySelector('.h1a-footer-site'))).toBe(false)
    expect(footer.querySelectorAll('.h1a-footer-site a')).toHaveLength(6)
  })
})

describe('Home between 901 and 1099px', () => {
  const css = readFileSync(resolve(__dirname, '../src/screens/Home.css'), 'utf8')

  it('stacks the solo ticket while the two columns of cards are narrow', () => {
    // Two columns of cards start at 901px, the same width that opens the Daily accordion.
    expect(css).toMatch(/@media \(max-width: 900px\) \{[^}]*\n\s*\.h1a-play \{[^}]*\}\s*\.h1a-play-grid \{ grid-template-columns: minmax\(0, 1fr\);/)
    const narrow = /@media \(min-width: 901px\) and \(max-width: 1099px\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? ''
    // One column inside the ticket: the chips get the whole width and none breaks its pencil onto a second line.
    expect(narrow).toMatch(/\.h1a-play \.h1a-ficha \{ grid-template-columns: minmax\(0, 1fr\); \}/)
    expect(narrow).toMatch(/\.h1a-ficha-actions \{[^}]*grid-column: auto;[^}]*grid-row: auto;[^}]*flex-direction: row;/)
  })
})

describe('Home setup sheet', () => {
  function sheet(view: ReturnType<typeof render>) {
    return within(view.getByRole('dialog', { name: 'Ficha da campanha' }))
  }

  it('shows the format and the start button, and keeps the other choices folded with their defaults named', () => {
    const onStart = vi.fn()
    const view = mountHome({ onStart })
    fireEvent.click(view.container.querySelector<HTMLButtonElement>('[data-competition="copa-do-mundo"]')!)
    const ticket = sheet(view)

    expect(ticket.getByRole('heading', { level: 3, name: 'Formato' })).toBeTruthy()
    const toggle = ticket.getByRole('button', { name: /^Mais opções/ })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.textContent).toContain('4-3-3 · Equilibrado · Completo · Cartola · Clássico')
    expect(view.container.querySelector<HTMLElement>('#home-config-more')!.hidden).toBe(true)
    for (const name of [/^Defensivo/, /^Técnico/, /^Estrelas/, /^Enciclopédia/, /^4-4-2$/]) {
      expect(ticket.queryByRole('button', { name })).toBeNull()
    }
    expect(ticket.queryByRole('textbox')).toBeNull()

    // Unfolded, the defaults are already marked.
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(ticket.getByRole('button', { name: /^Equilibrado/ }).className).toContain('active')
    expect(ticket.getByRole('button', { name: /^Cartola/ }).className).toContain('active')
    expect(ticket.getByRole('button', { name: /^Clássico/ }).className).toContain('active')
    expect(ticket.getByRole('button', { name: /^Completo/ }).className).toContain('active')
    expect(ticket.getByRole('button', { name: '4-3-3' }).className).toContain('active')

    fireEvent.click(ticket.getByRole('button', { name: /ROLAR O SORTEIO/ }))
    expect(onStart).toHaveBeenCalledWith(expect.objectContaining({
      league: 'selecoes', mode: 'worldcup', formationId: '4-3-3', style: 'balanced', manager: false, encyclopedia: false, stars: false,
    }))
  })

  it('opens with the extra choices unfolded from a setup chip, and folded from the format chip', () => {
    const view = mountHome()
    const chips = within(view.container.querySelector<HTMLElement>('.home-campaign-chips')!).getAllByRole('button')
    fireEvent.click(chips[1]) // formation
    expect(sheet(view).getByRole('button', { name: /^Menos opções/ }).getAttribute('aria-expanded')).toBe('true')
    expect(sheet(view).getByRole('button', { name: '4-3-3' })).toBeTruthy()
    fireEvent.click(sheet(view).getByRole('button', { name: 'Fechar' }))

    fireEvent.click(chips[0]) // format
    expect(sheet(view).getByRole('button', { name: /^Mais opções/ }).getAttribute('aria-expanded')).toBe('false')
  })

  it('keeps every description of the sheet to one short line', () => {
    const view = mountHome()
    fireEvent.click(within(view.container.querySelector<HTMLElement>('.home-campaign-chips')!).getAllByRole('button')[1])
    const descriptions = Array.from(view.container.querySelectorAll('#home-config-more .option .desc')).map((node) => node.textContent ?? '')
    expect(descriptions.length).toBeGreaterThanOrEqual(9)
    for (const text of descriptions) expect(text.length).toBeLessThanOrEqual(48)
    // Longer competition blurbs are cut to one line by CSS (Home.css, `.home-config-sheet .option .desc`).
    const css = readFileSync(resolve(__dirname, '../src/screens/Home.css'), 'utf8')
    expect(css).toMatch(/\.home-1a \.home-config-sheet \.option \.desc \{[^}]*white-space: nowrap;[^}]*\}/)
  })
})

describe('Home first-paint shells', () => {
  const sourceIndex = readFileSync(resolve(__dirname, '..', 'index.html'), 'utf8')

  // `quickPlay` is what src/quickPlayLaunch.ts keeps on the device: when the server said "Jogar
  // agora" opens.
  function staticShell(lang: 'pt' | 'en' | 'es', quickPlay?: string) {
    const dom = new JSDOM(sourceIndex, {
      runScripts: 'dangerously',
      url: 'https://localhost/',
      beforeParse(window) {
        window.localStorage.setItem('38-0:lang', lang)
        if (quickPlay) window.localStorage.setItem(QUICK_PLAY_LAUNCH_KEY, quickPlay)
      },
    })
    const shell = dom.window.document.querySelector<HTMLElement>('.home-first-paint')!
    return { shell, close: () => dom.window.close() }
  }

  const classTrail = (root: Element) => Array.from(root.querySelectorAll('[class]'))
    .map((node) => node.getAttribute('class')!)
    .filter((name) => name.includes('home-shell') || name.includes('btn'))

  it('paints the "Jogar" block before the solo grid, with the three play buttons in the order of the Home', () => {
    const { shell, close } = staticShell('pt')
    const jogar = shell.querySelector('.home-shell-jogar')!
    const buttons = Array.from(jogar.querySelectorAll('button')).map((button) => button.textContent)
    expect(buttons).toEqual(['JOGAR O DESAFIO →', 'ROLAR O SORTEIO →', 'Jogar →'])
    expect(follows(jogar, shell.querySelector('.home-shell-solo')!)).toBe(true)
    expect(shell.querySelector('.home-shell-solo button')).toBeNull()
    close()
  })

  it.each(['pt', 'en', 'es'] as const)('draws the same frame in index.html and in the React shell (%s)', (lang) => {
    setLang(lang)
    const { shell, close } = staticShell(lang)
    const react = render(createElement(HomeFirstPaintShell)).container.querySelector('.home-first-paint')!
    expect(classTrail(react)).toEqual(classTrail(shell))
    const text = (root: Element) => Array.from(root.querySelectorAll('button, h1, h2, .home-shell-kicker, .home-shell-more')).map((node) => node.textContent?.replace(/\s+/g, ' ').trim())
    expect(text(react)).toEqual(text(shell))
    close()
  })

  // "Jogar agora" (the multiplayer queue) is on the button only on a device whose last multiplayer
  // answer said the queue is open. Both shells read the same key, so they agree with the Home that
  // mounts over them.
  describe('the multiplayer button', () => {
    const multiButton = (root: Element) => root.querySelector('.home-shell-create')?.textContent
    const stored = (startsAt: number) => JSON.stringify({ startsAt })
    const bothShells = (lang: 'pt' | 'en' | 'es', quickPlay?: string) => {
      setLang(lang)
      localStorage.removeItem(QUICK_PLAY_LAUNCH_KEY)
      if (quickPlay) localStorage.setItem(QUICK_PLAY_LAUNCH_KEY, quickPlay)
      resetQuickPlayLaunchForTests()
      const { shell, close } = staticShell(lang, quickPlay)
      const react = render(createElement(HomeFirstPaintShell))
      const labels = [multiButton(shell), multiButton(react.container)]
      react.unmount()
      close()
      return labels
    }
    afterEach(() => {
      localStorage.removeItem(QUICK_PLAY_LAUNCH_KEY)
      resetQuickPlayLaunchForTests()
    })

    it.each([['pt', 'Jogar agora →'], ['en', 'Play now →'], ['es', 'Jugar ahora →']] as const)('says "Jogar agora" once the server said the queue is open (%s)', (lang, label) => {
      expect(bothShells(lang, stored(Date.now() - 60_000))).toEqual([label, label])
    })

    it.each([
      ['nothing is stored: no server said it has the queue', undefined],
      ['the queue opens later', stored(Date.now() + 86_400_000)],
      ['the stored value is not what the app writes', '{"startsAt":"soon"}'],
      ['the stored value is broken', '{'],
    ])('keeps "Jogar" when %s', (_case, quickPlay) => {
      expect(bothShells('pt', quickPlay)).toEqual(['Jogar →', 'Jogar →'])
      expect(bothShells('en', quickPlay)).toEqual(['Play →', 'Play →'])
      expect(bothShells('es', quickPlay)).toEqual(['Jugar →', 'Jugar →'])
    })
  })
})

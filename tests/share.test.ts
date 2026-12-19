// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { Share } from '@capacitor/share'
import { isNativeApp } from '../src/native'

import {
  buildHeadlineCard,
  cardFooterText,
  challengeShareUrl,
  matchResults,
  nativeShareCard,
  nativeShareText,
  prefersShareSheet,
  primaryShareLabel,
  primaryShareOutcome,
  seasonShareText,
  webShareText,
  type HeadlineCard,
  type SeasonShareTextInput,
} from '../src/share'
import { parseShareRoute } from '../src/shareLinks'
import { MatchResultMark } from '../src/components/MatchResultMark'
import { LANGS, setLang, type Lang } from '../src/i18n'
import type { UserMatch } from '../src/engine/season'
import { headlineCardFootLines, recordHeadlineCardCanvas } from './headline-card-canvas'

vi.mock('@capacitor/share', () => ({
  Share: {
    canShare: vi.fn(),
    share: vi.fn(),
  },
}))

vi.mock('../src/native', () => ({
  isNativeApp: vi.fn(() => false),
}))

const setNavigatorShare = (canShare: boolean) => {
  const share = vi.fn<(data?: ShareData) => Promise<void>>(() => Promise.resolve())
  Object.defineProperty(navigator, 'canShare', { configurable: true, value: vi.fn(() => canShare) })
  Object.defineProperty(navigator, 'share', { configurable: true, value: share })
  return share
}

describe('social headline sharing', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.mocked(isNativeApp).mockReturnValue(false)
    vi.mocked(Share.canShare).mockReset()
    vi.mocked(Share.share).mockReset()
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: undefined })
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined })
  })

  it('sends the headline PNG and text through native share when supported', () => {
    const share = setNavigatorShare(true)

    const ok = nativeShareCard(new Blob(['card'], { type: 'image/png' }), '38-0-manchete.png', 'texto do placar')

    expect(ok).toBe(true)
    expect(share).toHaveBeenCalledTimes(1)
    const payload = share.mock.calls[0][0] as ShareData
    expect(payload.text).toBe('texto do placar')
    expect(payload.files?.[0]).toBeInstanceOf(File)
    expect(payload.files?.[0].name).toBe('38-0-manchete.png')
  })

  it('lets the UI fall back when file sharing is unavailable', () => {
    const share = setNavigatorShare(false)

    expect(nativeShareCard(new Blob(['card'], { type: 'image/png' }), '38-0.png', 'texto')).toBe(false)
    expect(share).not.toHaveBeenCalled()
  })

  it('uses Capacitor share for native text/link sharing', async () => {
    vi.mocked(isNativeApp).mockReturnValue(true)
    vi.mocked(Share.canShare).mockResolvedValue({ value: true })
    vi.mocked(Share.share).mockResolvedValue({})

    const ok = await nativeShareText('texto do placar', 'https://38nil.fun/?challenge=abc')

    expect(ok).toBe(true)
    expect(Share.canShare).toHaveBeenCalledTimes(1)
    expect(Share.share).toHaveBeenCalledWith({
      title: '38-0',
      text: 'texto do placar',
      url: 'https://38nil.fun/?challenge=abc',
      dialogTitle: 'Share 38-0',
    })
  })

  it('does not invoke Capacitor share on the web', async () => {
    vi.mocked(isNativeApp).mockReturnValue(false)

    await expect(nativeShareText('texto')).resolves.toBe(false)
    expect(Share.canShare).not.toHaveBeenCalled()
    expect(Share.share).not.toHaveBeenCalled()
  })
})

describe('shootout result presentation', () => {
  const shootoutMatch = (won: boolean): UserMatch => ({
    opponent: 1,
    home: true,
    score: { homeGoals: 1, awayGoals: 1 },
    scorers: ['Nine'],
    oppScorers: ['Ten'],
    events: [],
    label: 'FINAL',
    pens: { won, us: won ? 5 : 4, them: won ? 4 : 5 },
  })

  it('treats a level shootout as a win/loss in both the UI mark and share grid', () => {
    setLang('en')
    const won = shootoutMatch(true)
    expect(matchResults([won, shootoutMatch(false)])).toEqual(['w', 'l'])

    render(createElement(MatchResultMark, { match: won }))
    const mark = screen.getByText('W')
    expect(mark.className).toBe('res-win')
  })
})

const SHORT_LINK = 'https://38zero.com.br/d/x7k2m9p'

function shareInput(overrides: Partial<SeasonShareTextInput> = {}): SeasonShareTextInput {
  return {
    brand: '38-0',
    competition: 'Premier League',
    manager: false,
    team: 'TEST XI',
    headline: 'É CAMPEÃO!',
    wins: 26,
    draws: 5,
    losses: 7,
    link: SHORT_LINK,
    site: '38zero.com.br',
    ...overrides,
  }
}

describe('season share text', () => {
  afterEach(() => setLang('pt'))

  it('ends a normal run with its challenge link in PT, EN and ES', () => {
    const expected: Record<Lang, string[]> = {
      pt: ['38-0 — PREMIER LEAGUE', 'TEST XI: É CAMPEÃO! · 26V 5E 7D', `Bate essa? ${SHORT_LINK}`],
      en: ['38-0 — PREMIER LEAGUE', 'TEST XI: É CAMPEÃO! · 26W 5D 7L', `Beat this? ${SHORT_LINK}`],
      es: ['38-0 — PREMIER LEAGUE', 'TEST XI: É CAMPEÃO! · 26G 5E 7P', `¿La superas? ${SHORT_LINK}`],
    }
    for (const lang of LANGS) {
      setLang(lang)
      expect(seasonShareText(shareInput())).toBe(expected[lang].join('\n'))
    }
  })

  it('uses the short link when it exists and the long link when it does not', () => {
    expect(challengeShareUrl('TOKEN', 'pt', { id: 'x7k2m9p', url: SHORT_LINK })).toBe(SHORT_LINK)
    expect(challengeShareUrl('TOKEN', 'pt', null)).toBe(`${location.origin}/?desafio=TOKEN`)
    expect(challengeShareUrl('TOKEN', 'en')).toBe(`${location.origin}/?challenge=TOKEN`)

    setLang('pt')
    const long = challengeShareUrl('TOKEN', 'pt', null)
    const lines = seasonShareText(shareInput({ link: long })).split('\n')
    expect(lines[2]).toBe(`Bate essa? ${long}`)
    // A normal run never ends with the bare domain.
    expect(lines.some((line) => line.endsWith(' 38zero.com.br'))).toBe(false)
  })

  it('keeps the Daily text: the challenge number and the site', () => {
    const daily = shareInput({ daily: 25, link: 'https://38zero.com.br' })
    const expected: Record<Lang, string[]> = {
      pt: ['38-0 — DESAFIO DO DIA #25 · PREMIER LEAGUE', 'TEST XI: É CAMPEÃO! · 26V 5E 7D', 'Joga o Desafio do Dia #25 e tenta me bater: 38zero.com.br'],
      en: ['38-0 — DAILY CHALLENGE #25 · PREMIER LEAGUE', 'TEST XI: É CAMPEÃO! · 26W 5D 7L', 'Play Daily Challenge #25 and try to beat me: 38zero.com.br'],
      es: ['38-0 — DESAFÍO DEL DÍA #25 · PREMIER LEAGUE', 'TEST XI: É CAMPEÃO! · 26G 5E 7P', 'Juega el Desafío del Día #25 e intenta superarme: 38zero.com.br'],
    }
    for (const lang of LANGS) {
      setLang(lang)
      expect(seasonShareText(daily)).toBe(expected[lang].join('\n'))
    }
  })

  it('tags manager mode on the first line', () => {
    setLang('en')
    expect(seasonShareText(shareInput({ manager: true })).split('\n')[0]).toBe('38-0 — PREMIER LEAGUE · MANAGER MODE')
  })
})

describe('primary share button', () => {
  afterEach(() => setLang('pt'))

  it('classifies the finished run', () => {
    expect(primaryShareOutcome({ wonTitle: true, perfect: true })).toBe('perfect')
    expect(primaryShareOutcome({ wonTitle: true, perfect: false })).toBe('title')
    expect(primaryShareOutcome({ wonTitle: false, perfect: false })).toBe('out')
  })

  it('challenges a friend after a title and asks for a better player after a loss, in PT, EN and ES', () => {
    const expected: Record<Lang, { win: string; out: string }> = {
      pt: { win: 'DESAFIAR UM AMIGO', out: 'MANDA PRA QUEM ACHA QUE FAZ MELHOR' },
      en: { win: 'CHALLENGE A FRIEND', out: 'SEND IT TO SOMEONE WHO THINKS THEY CAN DO BETTER' },
      es: { win: 'DESAFÍA A UN AMIGO', out: 'MÁNDALO A QUIEN CREA QUE LO HACE MEJOR' },
    }
    for (const lang of LANGS) {
      setLang(lang)
      // The button shows its label in capitals (.btn uses text-transform: uppercase).
      expect(primaryShareLabel('title').toUpperCase()).toBe(expected[lang].win)
      expect(primaryShareLabel('perfect').toUpperCase()).toBe(expected[lang].win)
      expect(primaryShareLabel('out').toUpperCase()).toBe(expected[lang].out)
    }
  })
})

describe('card footer bar', () => {
  afterEach(() => setLang('pt'))

  it('prints the site without a short link and the short link when it exists', () => {
    const expected: Record<Lang, { site: string; link: string }> = {
      pt: { site: 'JOGUE EM 38ZERO.COM.BR', link: 'JOGUE EM 38ZERO.COM.BR/D/X7K2M9P' },
      en: { site: 'PLAY AT 38NIL.FUN', link: 'PLAY AT 38NIL.FUN/D/X7K2M9P' },
      es: { site: 'JUEGA EN 38NIL.FUN', link: 'JUEGA EN 38NIL.FUN/D/X7K2M9P' },
    }
    for (const lang of LANGS) {
      setLang(lang)
      expect(cardFooterText()).toBe(expected[lang].site)
      expect(cardFooterText(null)).toBe(expected[lang].site)
      expect(cardFooterText('x7k2m9p')).toBe(expected[lang].link)
    }
  })

  it('prints a link that still opens the challenge when a person types it in capitals', () => {
    setLang('pt')
    const printed = cardFooterText('x7k2m9p').replace('JOGUE EM ', '')
    const path = printed.slice(printed.indexOf('/'))
    expect(parseShareRoute(path)).toEqual({ kind: 'challenge', id: 'x7k2m9p' })
  })
})

describe('headline card image', () => {
  afterEach(() => setLang('pt'))

  // Every card keeps its result icon before the verdict line (the knockout cross, the trophy, the
  // runner-up medal) unless it sets its own icon. A league16 finish does: its result cell is a place.
  it('puts the result icon before the verdict line unless the card sets its own icon', async () => {
    setLang('pt')
    const knockedOut: HeadlineCard = {
      brand: '38',
      stamp: 'FIM DE LINHA',
      headline: 'Você caiu nas Oitavas',
      tone: 'bad',
      team: 'Host',
      comp: 'Liga do FdS · Multiplayer',
      blurb: 'Você caiu nas Oitavas. O campeão foi Lia.',
      rec: '3-0-1',
      pts: '9',
      gd: '+2',
      resultIcon: '❌',
      resultLabel: 'Eliminado',
      note: 'Campeão: Lia',
      xi: [],
    }
    const canvas = recordHeadlineCardCanvas()
    try {
      void buildHeadlineCard(knockedOut)
      void buildHeadlineCard({ ...knockedOut, stamp: 'EDIÇÃO EXTRA', headline: 'Você terminou em 2º', resultIcon: '2º', resultLabel: 'Posição', noteIcon: '🏆' })
      await vi.waitFor(() => expect(canvas.cards).toHaveLength(2))
      expect(headlineCardFootLines(canvas.cards[0]!, 'Eliminado', 'A ESCALAÇÃO')).toEqual(['❌ Campeão: Lia'])
      expect(headlineCardFootLines(canvas.cards[1]!, 'Posição', 'A ESCALAÇÃO')).toEqual(['🏆 Campeão: Lia'])
    } finally {
      canvas.restore()
    }
  })
})

describe('share sheet on the web', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.mocked(isNativeApp).mockReturnValue(false)
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: undefined })
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined })
  })

  it('shares the text alone when the browser has a share sheet', () => {
    const share = setNavigatorShare(true)
    expect(webShareText(`Bate essa? ${SHORT_LINK}`)).toBe(true)
    expect(share).toHaveBeenCalledWith({ text: `Bate essa? ${SHORT_LINK}` })
  })

  it('reports no share sheet when the browser has none or refuses the text', () => {
    expect(webShareText('texto')).toBe(false)
    const share = setNavigatorShare(false)
    expect(webShareText('texto')).toBe(false)
    expect(share).not.toHaveBeenCalled()
  })

  it('prefers the share sheet on a touch device and in the native app, not on a computer', () => {
    const original = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    const pointer = (coarse: boolean) => Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: (query: string) => ({ matches: coarse && query === '(pointer: coarse)', media: query }),
    })
    try {
      pointer(true)
      expect(prefersShareSheet()).toBe(true)
      pointer(false)
      expect(prefersShareSheet()).toBe(false)
      vi.mocked(isNativeApp).mockReturnValue(true)
      expect(prefersShareSheet()).toBe(true)
    } finally {
      if (original) Object.defineProperty(window, 'matchMedia', original)
      else delete (window as { matchMedia?: unknown }).matchMedia
    }
  })
})

// jsdom has no 2D canvas context and no document.fonts. This stub records every string the card
// draws, which is the text of the PNG a player saves or shares.
async function drawHeadlineCard(card: HeadlineCard): Promise<string[]> {
  const drawn: string[] = []
  const noop = () => {}
  const context = {
    fillText: (text: string) => { drawn.push(text) },
    // A rough width per character is enough for the card's fit and wrap loops.
    measureText: (text: string) => ({ width: [...text].length * 12 }),
    fillRect: noop,
    strokeRect: noop,
    beginPath: noop,
    arc: noop,
    fill: noop,
    save: noop,
    restore: noop,
    translate: noop,
    rotate: noop,
  }
  const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockImplementation((() => context) as unknown as typeof HTMLCanvasElement.prototype.getContext)
  const toBlob = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob')
    .mockImplementation((done) => done(new Blob(['png'], { type: 'image/png' })))
  const fonts = Object.getOwnPropertyDescriptor(document, 'fonts')
  Object.defineProperty(document, 'fonts', { configurable: true, value: { load: () => Promise.resolve([]) } })
  try {
    await buildHeadlineCard(card)
    return drawn
  } finally {
    getContext.mockRestore()
    toBlob.mockRestore()
    if (fonts) Object.defineProperty(document, 'fonts', fonts)
    else delete (document as { fonts?: unknown }).fonts
  }
}

// The 4th cell of the scorecard draws its value and then its label. The verdict and standout lines
// come next, up to the lineup header.
function scorecardResult(drawn: string[], resultLabel: string): { cell: string; foot: string[] } {
  const label = drawn.indexOf(resultLabel.toUpperCase())
  const lineup = drawn.indexOf('A ESCALAÇÃO')
  if (label < 1 || lineup < label) throw new Error(`card without ${resultLabel}: ${JSON.stringify(drawn)}`)
  return { cell: drawn[label - 1], foot: drawn.slice(label + 1, lineup) }
}

describe('headline card verdict line', () => {
  // A 2002 Mata-Mata run: 5th in the league table, then knocked out in the quarterfinals.
  const knockedOut: HeadlineCard = {
    brand: '38',
    stamp: 'FIM DE LINHA',
    headline: 'CAIU NAS QUARTAS',
    tone: 'bad',
    team: 'TEST XI',
    comp: 'Mata-Mata',
    blurb: 'Que campanha — mas parou no detalhe.',
    rec: '15-6-6',
    pts: '51',
    gd: '+18',
    resultIcon: '5º',
    resultLabel: 'Posição',
    note: 'Eliminado por Santos 1963',
    xi: [],
  }

  afterEach(() => setLang('pt'))

  it('puts the note icon before the verdict line and keeps the place in the result cell', async () => {
    setLang('pt')
    const drawn = await drawHeadlineCard({ ...knockedOut, noteIcon: '❌' })
    expect(scorecardResult(drawn, 'Posição')).toEqual({ cell: '5º', foot: ['❌ Eliminado por Santos 1963'] })
  })

  it('puts the result icon before the verdict line when the card has no note icon', async () => {
    setLang('pt')
    const runnerUp = { ...knockedOut, resultIcon: '🥈', resultLabel: 'Vice', note: 'Ficou com o vice contra Palmeiras 1994' }
    const drawn = await drawHeadlineCard(runnerUp)
    expect(scorecardResult(drawn, 'Vice')).toEqual({ cell: '🥈', foot: ['🥈 Ficou com o vice contra Palmeiras 1994'] })
  })
})

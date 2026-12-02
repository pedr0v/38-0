import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { closeSeason7, openSeason7, SEASON_7_DAY, SEASON_7_EVE, setCreateLockClock } from './season7'
import { getLang, LANGS, setLang } from '../src/i18n'
import {
  dailyRetryCallCopy,
  dailyRetryOfferV2Copy,
  isDailyRetryOfferSurface,
  lifetimeAnchorCopy,
  memberCountCopy,
  memberOfferOpens,
  multiplayerCompetitionUpsellSurface,
  OFFER_GAINS,
  offerHeadlineSize,
  offerVariantFor,
  outsideAppSubscriptionCopy,
  privateRoomInviteCopy,
  type OfferVariantKey,
} from '../src/membershipCopy'
import { memberComparison } from '../src/membershipPerks'
import { MULTIPLAYER_LEAGUE_PATRON_SURFACE } from '../src/multiplayerLeagues'

const original = getLang()
afterEach(() => setLang(original))

// Two texts of this file follow dated rules (src/membershipCompetitions.ts): the rooms a membership
// creates and the member cups of solo play. The file reads them on the eve of season 7, when the
// Libertadores is still free in solo play and a member room; tests/libertadores-member-cup.test.tsx
// reads them in season 7 and from season 8 on.
beforeEach(async () => {
  await closeSeason7()
  await setCreateLockClock(SEASON_7_EVE)
})
afterEach(() => setCreateLockClock(null))

// The membership page opens with the reason for the click. Each group lists the CTA surfaces that
// share one offer, with the Portuguese headline, accent and sub the player reads.
const GROUPS: { key: OfferVariantKey; surfaces: string[]; headline: string; accent: string; sub?: string }[] = [
  {
    key: 'multiplayer_competitions',
    surfaces: ['multiplayer_champions', 'multiplayer_libertadores', 'multiplayer_euro', 'multiplayer_clubworldcup', 'multiplayer_copaamerica'],
    headline: 'Champions, Libertadores, Euro, Mundial de Clubes e Copa América',
    accent: 'liberadas nas salas.',
    sub: 'Só quem cria a sala precisa ser membro. Seus amigos entram grátis pelo convite.',
  },
  {
    key: 'private_room',
    surfaces: ['multiplayer_private_room'],
    headline: 'Sala privada',
    accent: 'só com quem você chamar.',
    sub: 'Só quem cria a sala precisa ser membro. Seus amigos entram grátis pelo convite.',
  },
  {
    key: 'daily_retry',
    surfaces: ['daily_retry', 'daily_retry_auto', 'daily_retry_click', 'daily_retry_home'],
    headline: 'Segunda tentativa no Desafio do Dia.',
    accent: 'Hoje.',
    sub: 'Membro joga o Desafio do Dia 2 vezes. A primeira não encaixou? Monta outro time e tenta de novo. De quebra: zero anúncios, sala privada e +1 sorteio em todo draft.',
  },
  {
    key: 'no_ads',
    surfaces: ['ad_slot', 'filled_ad'],
    headline: 'Zero anúncios.',
    accent: 'Só jogo.',
  },
  {
    key: 'all_seasons',
    // 'daily' opens only for a members-only Season Daily, so it sells the seasons.
    surfaces: ['draft', 'squad_bank', 'home_locked_mode', 'title_win', 'daily'],
    headline: 'Todas as temporadas e elencos',
    accent: 'liberados.',
  },
  {
    key: 'rating_suggestion',
    surfaces: ['multiplayer_rating_suggestion'],
    headline: 'Nota injusta?',
    accent: 'Manda a sua.',
  },
  {
    key: 'default',
    // The leagues no longer have a member offer: the old league surface and the Patrono call of
    // the league screens read as any other unknown surface.
    surfaces: ['header', 'account_modal_signed_out_ad', 'unknown_surface', 'multiplayer_league', MULTIPLAYER_LEAGUE_PATRON_SURFACE],
    headline: 'Mais jogo.',
    accent: 'Zero anúncios.',
    sub: 'Joga sem interrupções. Ganha duas tentativas a mais na Arena e uma no Desafio do Dia, cria salas privadas pra jogar com os amigos e entra com a borda de membro.',
  },
]

describe('offerVariantFor', () => {
  it.each(GROUPS)('maps every $key surface to the same Portuguese offer', ({ key, surfaces, headline, accent, sub }) => {
    setLang('pt')
    for (const surface of surfaces) {
      const offer = offerVariantFor(surface)
      expect(offer.key, surface).toBe(key)
      expect(offer.headline, surface).toBe(headline)
      expect(offer.accent, surface).toBe(accent)
      if (sub) expect(offer.sub, surface).toBe(sub)
      expect(offer.sub.length, surface).toBeGreaterThan(20)
    }
  })

  it.each(GROUPS)('translates the $key offer to English and Spanish', ({ surfaces }) => {
    const [surface] = surfaces
    setLang('pt')
    const pt = offerVariantFor(surface)
    for (const lang of ['en', 'es'] as const) {
      setLang(lang)
      const offer = offerVariantFor(surface)
      expect(offer.key).toBe(pt.key)
      for (const field of ['headline', 'accent', 'sub'] as const) {
        expect(offer[field], `${lang} ${field}`).not.toBe('')
      }
      // Each language has its own sentence. A shared proper-noun list is fine, the full text is not.
      expect(`${offer.headline} ${offer.accent} ${offer.sub}`, lang).not.toBe(`${pt.headline} ${pt.accent} ${pt.sub}`)
    }
  })

  it('reuses the invite sentence for both room offers in every language', () => {
    for (const lang of LANGS) {
      setLang(lang)
      expect(offerVariantFor('multiplayer_private_room').sub).toBe(privateRoomInviteCopy())
      expect(offerVariantFor('multiplayer_euro').sub).toBe(privateRoomInviteCopy())
    }
  })

  it('falls back to the default offer when the surface is missing or not a known key', () => {
    setLang('pt')
    for (const surface of [null, undefined, '', 'constructor', '__proto__', 'toString', 'MULTIPLAYER_EURO']) {
      expect(offerVariantFor(surface).key, String(surface)).toBe('default')
    }
  })

  it('never names a price or a payment method, so the native app can show every offer', () => {
    for (const lang of LANGS) {
      setLang(lang)
      for (const { surfaces } of GROUPS) {
        const offer = offerVariantFor(surfaces[0])
        expect(`${offer.headline} ${offer.accent} ${offer.sub}`, `${lang} ${offer.key}`).not.toMatch(/PIX|R\$|US\$|\$|€|cart[aã]o|card|tarjeta/i)
      }
    }
  })
})

describe('memberOfferOpens', () => {
  const free = { paid: false, onMembershipPage: false }

  it('opens the in-place offer for every contextual surface of a free player', () => {
    const contextual = [
      'daily_retry', 'daily_retry_auto', 'daily_retry_click', 'daily_retry_home', 'daily', 'home_locked_mode', 'ad_slot', 'filled_ad',
      'multiplayer_private_room', 'multiplayer_champions', 'multiplayer_libertadores', 'multiplayer_euro',
      'multiplayer_clubworldcup', 'multiplayer_copaamerica',
      'multiplayer_rating_suggestion', 'squad_bank', 'title_win', 'draft', 'solo_libertadores',
    ]
    for (const surface of contextual) expect(memberOfferOpens(surface, free), surface).toBe(true)
  })

  it('opens the membership page for the generic entries, an unknown surface and a call without a surface', () => {
    for (const surface of ['header', 'menu', 'member_band', 'benefits', 'subscription', 'unknown_surface', '', null, undefined]) {
      expect(memberOfferOpens(surface, free), String(surface)).toBe(false)
    }
  })

  it('sells no league to a free player: the league surfaces open the page, and no offer lists a league', () => {
    for (const surface of ['multiplayer_league', MULTIPLAYER_LEAGUE_PATRON_SURFACE]) {
      expect(memberOfferOpens(surface, free), surface).toBe(false)
    }
    expect(Object.keys(OFFER_GAINS)).not.toContain('leagues')
    expect(Object.values(OFFER_GAINS).flat()).not.toContain('leagues')
    for (const lang of LANGS) {
      setLang(lang)
      for (const { surfaces } of GROUPS) {
        const offer = offerVariantFor(surfaces[0])
        expect(`${offer.headline} ${offer.accent} ${offer.sub}`, `${lang} ${offer.key}`).not.toMatch(/\blig(a|as)\b|\bleagues?\b/i)
      }
    }
  })

  it('sends the Patrono-only Copa Sudamericana lock to the membership page, never the member offer', () => {
    expect(multiplayerCompetitionUpsellSurface('sudamericana')).toBe('multiplayer_sudamericana')
    expect(memberOfferOpens('multiplayer_sudamericana', { paid: false, onMembershipPage: false })).toBe(false)
    expect(memberOfferOpens('multiplayer_sudamericana', { paid: true, onMembershipPage: false })).toBe(false)
    expect(offerVariantFor('multiplayer_sudamericana').key).toBe('default')
  })

  it('opens the page for a member and for a CTA on the membership page itself', () => {
    expect(memberOfferOpens('multiplayer_private_room', { paid: true, onMembershipPage: false })).toBe(false)
    expect(memberOfferOpens('filled_ad', { paid: false, onMembershipPage: true })).toBe(false)
  })

  it('lists three real gains of the comparison table under every offer', async () => {
    setLang('pt')
    // Season 7: the table has every row, the one of the solo cups included.
    await openSeason7()
    await setCreateLockClock(SEASON_7_DAY)
    const rows = new Set(memberComparison().map((row) => row.id))
    for (const [key, gains] of Object.entries(OFFER_GAINS)) {
      expect(gains, key).toHaveLength(3)
      for (const id of gains) expect(rows.has(id), `${key} ${id}`).toBe(true)
    }
  })

  it('prints the long headlines smaller', () => {
    setLang('pt')
    expect(offerHeadlineSize(offerVariantFor(null))).toBe('xl')
    expect(offerHeadlineSize(offerVariantFor('daily_retry'))).toBe('l')
    expect(offerHeadlineSize(offerVariantFor('multiplayer_euro'))).toBe('m')
  })
})

// The second-attempt offer in the v2 arm of its test (`daily_retry_offer_v2`).
describe('dailyRetryOfferV2Copy', () => {
  it('knows the surfaces of the second-attempt offer', () => {
    for (const surface of ['daily_retry', 'daily_retry_auto', 'daily_retry_click', 'daily_retry_home']) {
      expect(isDailyRetryOfferSurface(surface), surface).toBe(true)
    }
    for (const surface of ['daily', 'draft', 'multiplayer_private_room', 'benefits', '', null, undefined]) {
      expect(isDailyRetryOfferSurface(surface), String(surface)).toBe(false)
    }
  })

  it('asks what the player wants, says the score and states the rule: 2 attempts, zero ads, private room', () => {
    setLang('pt')
    expect(dailyRetryOfferV2Copy(12)).toEqual({
      key: 'daily_retry',
      headline: 'Quer tentar o Desafio de hoje',
      accent: 'de novo?',
      score: 'Você fez 12 pontos. Dá pra fazer melhor.',
      sub: 'Membro joga o Desafio do Dia 2 vezes por dia, com zero anúncios e sala privada.',
    })
    setLang('en')
    expect(dailyRetryOfferV2Copy(12)).toEqual({
      key: 'daily_retry',
      headline: "Want to try today's Challenge",
      accent: 'again?',
      score: 'You scored 12 points. You can do better.',
      sub: 'Members play the Daily Challenge twice a day, with zero ads and private rooms.',
    })
    setLang('es')
    expect(dailyRetryOfferV2Copy(12)).toEqual({
      key: 'daily_retry',
      headline: '¿Quieres intentar el Desafío de hoy',
      accent: 'otra vez?',
      score: 'Hiciste 12 puntos. Puedes hacerlo mejor.',
      sub: 'Los miembros juegan el Desafío del Día 2 veces al día, con cero anuncios y sala privada.',
    })
  })

  it('has no score line where there is no finished run, and a run of 0 points still has one', () => {
    setLang('pt')
    expect(dailyRetryOfferV2Copy().score).toBeNull()
    expect(dailyRetryOfferV2Copy(null).score).toBeNull()
    expect(dailyRetryOfferV2Copy(Number.NaN).score).toBeNull()
    expect(dailyRetryOfferV2Copy(0).score).toBe('Você fez 0 pontos. Dá pra fazer melhor.')
    expect(dailyRetryOfferV2Copy(1).score).toBe('Você fez 1 ponto. Dá pra fazer melhor.')
  })

  it('promises no unlimited play and names no price, in every language', () => {
    for (const lang of LANGS) {
      setLang(lang)
      const offer = dailyRetryOfferV2Copy(7)
      const text = [offer.headline, offer.accent, offer.score, offer.sub].join(' ')
      expect(text, lang).not.toMatch(/ilimitad|unlimited|sem limite|sin l[ií]mite/i)
      expect(text, lang).not.toMatch(/R\$|US\$|\$\s?\d|\d+\s?(reais|d[oó]lares|dollars)/i)
      expect(text, lang).toMatch(/2 vezes|twice|2 veces/)
      // The headline keeps the type size of the control headline.
      expect(offerHeadlineSize(offer), lang).toBe('l')
    }
  })

  it('the line under a second-attempt call says the attempt is a member\'s', () => {
    setLang('pt')
    expect(dailyRetryCallCopy()).toBe('Membro joga o desafio de novo hoje, com outro time.')
    setLang('en')
    expect(dailyRetryCallCopy()).toBe('Members play the challenge again today, with another team.')
    setLang('es')
    expect(dailyRetryCallCopy()).toBe('Los miembros juegan el desafío otra vez hoy, con otro equipo.')
  })
})

describe('membership page proof and anchor copy', () => {
  it('counts members with the singular form for one member and a formatted number', () => {
    setLang('pt')
    expect(memberCountCopy(1)).toBe('1 membro no clube')
    expect(memberCountCopy(212)).toBe('212 membros no clube')
    expect(memberCountCopy(1234)).toBe('1.234 membros no clube')
    setLang('en')
    expect(memberCountCopy(1)).toBe('1 member in the club')
    expect(memberCountCopy(1234)).toBe('1,234 members in the club')
    setLang('es')
    expect(memberCountCopy(212)).toBe('212 miembros en el club')
  })

  it('states the lifetime price as a reference in every language', () => {
    setLang('pt')
    expect(lifetimeAnchorCopy('R$90')).toBe('Vitalício: R$90, paga uma vez')
    setLang('en')
    expect(lifetimeAnchorCopy('R$90')).toBe('Lifetime: R$90, pay once')
    setLang('es')
    expect(lifetimeAnchorCopy('R$90')).toBe('Vitalicio: R$90, pagas una vez')
  })
})

// Inside the apps a subscription made on the website gets this line in place of the plan change
// (/assinatura of a website Patrono, /benefits of a member whose website payment renews). The first
// text sent the player to the browser to change the plan, which points at a purchase outside the
// store (App Store 3.1.1/3.1.3, Google Play payments policy). The lead's text on t_1d068815 only
// informs.
describe('outsideAppSubscriptionCopy', () => {
  const notes = [
    ['pt', 'Sua assinatura foi feita fora do app, então o plano não pode ser mudado por aqui.'],
    ['en', "Your subscription was made outside the app, so its plan can't be changed here."],
    ['es', 'Tu suscripción se hizo fuera de la app, así que el plan no se puede cambiar aquí.'],
  ] as const

  it.each(notes)('is the text the lead decided, word for word (%s)', (lang, note) => {
    setLang(lang)
    expect(outsideAppSubscriptionCopy()).toBe(note)
  })

  it('covers every language of the app', () => {
    expect(notes.map(([lang]) => lang)).toEqual([...LANGS])
  })

  // No place to change the plan, in any wording: a browser, a site, an account page, a link, a
  // price or a payment method.
  it.each(notes)('names no browser, site, account, link, price or payment method (%s)', (lang) => {
    setLang(lang)
    const note = outsideAppSubscriptionCopy()
    expect(note).not.toMatch(/navegador|browser|safari|chrome|\bweb|\bsite\b|\bsitio\b|\bconta\b|\baccount\b|\bcuenta\b/i)
    expect(note).not.toMatch(/https?:|www\.|38zero|38nil|\.com|\.fun/i)
    expect(note).not.toMatch(/R\$|US\$|\bPIX\b|cart[ãa]o|\bcard\b|tarjeta|stripe|asaas/i)
  })
})

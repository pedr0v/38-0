// @vitest-environment jsdom
//
// The membership page sells two tiers. Every offer below the Membro card is market-gated:
// gifts and the lifetime promo need the Brazilian PIX rails, and the native build may show none
// of them (App Store guideline 3.1.1). These tests pin those gates and the gift form rules.
//
// On the website the Patrono tier and the gift are sections folded behind their titles. A closed
// section keeps its content in the page, hidden: a role query reaches it only once the section is
// open, so a test opens the section first (`openFold`).
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetEngineScheduleForTests } from '../src/engineSchedule'
import { closeSeason7, SEASON_7_EVE, setCreateLockClock } from './season7'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import { AuthCtx, type AuthValue } from '../src/authContext'
import { Benefits } from '../src/screens/Benefits'
import { setLang } from '../src/i18n'
import { patronPerks } from '../src/membershipPerks'
import { dollarPricePeriodLabel, pricePeriodLabel } from '../src/membershipTiers'
import { toSubscriptionStatus } from '../src/membershipManage'
import nativeStoreProducts from '../src/nativeStoreProducts.json'
import { emptyCareer, writeTrophyRoom } from '../src/records'
import { OFFER_ACCOUNT_WAIT_MS, resetWelcomeBackForTests } from '../src/useWelcomeBack'
import { contrastRatio, createCssResolver } from './css-computed'

const billingMocks = vi.hoisted(() => ({
  pix: true,
  wooviPix: true,
  pixRecurring: true,
  patronCard: false,
  annual: false,
  brazil: true,
  asaasCard: false,
  // The website outside Brazil: Stripe sells the Black Friday offers in US dollars.
  stripeOffers: false,
  // False where the build sells no regular plan to this visitor: the page has no plan list.
  configured: true,
  promos: [] as unknown[],
}))

const nativeBillingMocks = vi.hoisted(() => ({ configured: false, patronConfigured: false }))

const profileMocks = vi.hoisted(() => ({
  slug: 'meu-nick',
  userKey: 'a'.repeat(64),
}))

vi.mock('../src/billing', () => ({
  PIX_INSTABILITY_NOTICE: false,
  billingConfigured: () => billingMocks.configured,
  annualBillingAvailable: () => billingMocks.annual,
  // Like the real one: the currency by country, the period in the language of the player.
  priceLabel: (cycle: 'monthly' | 'annual' = 'monthly') => billingMocks.brazil
    ? `${cycle === 'annual' ? 'R$90' : 'R$10'}${pricePeriodLabel(cycle)}`
    : `${cycle === 'annual' ? 'US$45' : 'US$5'}${dollarPricePeriodLabel(cycle)}`,
  pixPriceLabel: (cycle: 'monthly' | 'annual' = 'monthly') => cycle === 'annual' ? 'R$90' : 'R$12',
  pixRecurringPriceLabel: () => 'R$10/mês',
  pixAvailable: () => billingMocks.pix,
  wooviPixAvailable: () => billingMocks.wooviPix,
  pixRecurringAvailable: () => billingMocks.pixRecurring,
  patronCardAvailable: () => billingMocks.patronCard,
  patronPriceLabel: () => billingMocks.brazil ? `R$30${pricePeriodLabel('monthly')}` : `US$15${dollarPricePeriodLabel('monthly')}`,
  fetchMembershipPromoStatus: async () => billingMocks.promos,
  isBrazilBillingHost: () => billingMocks.brazil,
  asaasCardOffersAvailable: () => billingMocks.asaasCard,
  stripeCardOffersAvailable: () => billingMocks.stripeOffers,
}))

// A store build is the native experience too (`nativeBillingConfigured` is true only inside the app
// or its store preview), and code outside this screen asks `isNativeExperience` what it may show.
vi.mock('../src/native', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/native')>(),
  isNativeExperience: () => nativeBillingMocks.configured,
}))

vi.mock('../src/nativeBilling', () => ({
  nativeBillingConfigured: () => nativeBillingMocks.configured,
  nativePatronBillingConfigured: () => nativeBillingMocks.patronConfigured,
  nativePriceLabel: vi.fn(async (cycle: 'monthly' | 'annual', tier: 'member' | 'patron' = 'member') =>
    tier === 'patron' ? cycle === 'annual' ? 'R$ 359,90' : 'R$ 44,90'
      : cycle === 'annual' ? 'R$ 119,90' : 'R$ 14,90'),
}))

vi.mock('../src/multiplayerProfile', () => ({
  fetchMyMultiplayerPublicProfile: async () => ({
    ok: true,
    profile: { slug: profileMocks.slug, userKey: profileMocks.userKey },
  }),
}))

// The card trial of the account (src/memberTrialStatus.ts), when a test sets one; else the real read.
const trialMocks = vi.hoisted(() => ({ view: null as null | Record<string, unknown> }))

vi.mock('../src/memberTrialStatus', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/memberTrialStatus')>()
  return {
    ...actual,
    useMemberTrialState: () => (trialMocks.view ?? actual.useMemberTrialState()) as ReturnType<typeof actual.useMemberTrialState>,
  }
})

const memberCountMocks = vi.hoisted(() => ({ count: null as number | null }))

// The read of the last plan of an account that was a member (`membership_subscription_status`).
const manageMocks = vi.hoisted(() => ({ status: vi.fn() }))

vi.mock('../src/membershipManage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/membershipManage')>()),
  fetchSubscriptionStatus: manageMocks.status,
}))

vi.mock('../src/publicMemberCount', () => ({
  cachedPublicMemberCount: () => null,
  loadPublicMemberCount: async () => memberCountMocks.count,
}))

function authValue(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    session: null,
    userId: 'user-1',
    email: 'player@test.local',
    isRegistered: true,
    paid: false,
    renewsAt: null,
    paidUntil: null,
    patron: false,
    patronUntil: null,
    lifetimeMember: false,
    lifetimePatron: false,
    provider: null,
    subscriptionActive: false,
    subscriptionCanceled: false,
    discordId: null,
    displayName: 'Jogador',
    displayNameChangedAt: null,
    cloudEnabled: true,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: true }),
    verifyEmailCode: async () => ({ ok: true }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }),
    ...overrides,
  } as AuthValue
}

/** The member plan list of the plan card. */
function memberPlans(): HTMLElement {
  return screen.getByRole('radiogroup', { name: 'Planos de membro' })
}

/** The rail choice of the Patrono card. */
function patronRails(): HTMLElement {
  return screen.getByRole('radiogroup', { name: 'Pagamento do Patrono' })
}

const PATRON_FOLD = 'Patrono: banca o jogo'

/** The benefits the Patrono card lists, in the order of the card. */
function patronCardPerks(): string[] {
  return [...document.querySelectorAll('.plan-card-patron .plan-card-perks li')].map((item) => item.textContent ?? '')
}
const GIFT_FOLD = 'Presentear um amigo'

/** The button in the title of a folded section of the website: the Patrono tier or the gift. */
function foldButton(title: string): HTMLElement {
  return screen.getByRole('button', { name: new RegExp(`^${title}`) })
}

/** The content of a folded section. It stays in the page while the section is closed. */
function foldPanel(id: 'patrono' | 'presentear'): HTMLElement {
  const panel = document.getElementById(`${id}-panel`)
  if (!panel) throw new Error(`The page has no ${id} section`)
  return panel
}

/** Opens a closed section, as a click on its title does. */
function openFold(title: string): void {
  const button = foldButton(title)
  expect(button.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(button)
  expect(button.getAttribute('aria-expanded')).toBe('true')
}

/** The `membership_cta_clicked` payloads sent to analytics so far. */
function ctaClicks(gtag: ReturnType<typeof vi.fn>): Record<string, unknown>[] {
  return gtag.mock.calls.filter(([, name]) => name === 'membership_cta_clicked').map(([, , payload]) => payload)
}

function renderPage(overrides: Partial<AuthValue> = {}, onCheckoutPlan = vi.fn(), surface: string | null = null) {
  const view = render(
    <AuthCtx.Provider value={authValue(overrides)}>
      <Benefits onBack={() => {}} onSubscribe={() => {}} onCheckoutPlan={onCheckoutPlan} surface={surface} />
    </AuthCtx.Provider>,
  )
  return { ...view, onCheckoutPlan }
}

// The texts that sell the tiers follow the dates of season 7 (src/membershipCompetitions.ts). This
// file reads them in season 6, whatever the day it runs; the two dates are in
// tests/libertadores-member-cup.test.tsx.
beforeEach(async () => {
  await closeSeason7()
  await setCreateLockClock(SEASON_7_EVE)
})
afterEach(async () => {
  resetEngineScheduleForTests()
  await setCreateLockClock(null)
})

beforeEach(() => {
  setLang('pt')
  localStorage.clear()
  delete (window as unknown as { gtag?: unknown }).gtag
  memberCountMocks.count = null
  trialMocks.view = null
  billingMocks.pix = true
  billingMocks.wooviPix = true
  billingMocks.pixRecurring = true
  billingMocks.patronCard = false
  billingMocks.annual = false
  billingMocks.brazil = true
  billingMocks.asaasCard = false
  billingMocks.stripeOffers = false
  billingMocks.configured = true
  billingMocks.promos = []
  nativeBillingMocks.configured = false
  nativeBillingMocks.patronConfigured = false
  manageMocks.status.mockReset()
  manageMocks.status.mockImplementation(async () => null)
  resetWelcomeBackForTests()
})

describe('membership page tiers', () => {
  it('sells both tiers with the Brazilian PIX prices and states the cost honestly', () => {
    renderPage()

    expect(screen.getByRole('heading', { name: 'Escolha o plano' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Assinar com PIX Automático · R$10 →' })).toBeTruthy()
    // The Patrono tier waits folded, with its price next to the title.
    expect(foldButton(PATRON_FOLD).querySelector('.benefits-fold-aside')?.textContent).toBe('R$30/mês')
    openFold(PATRON_FOLD)
    expect(screen.getByRole('heading', { name: 'Patrono' })).toBeTruthy()
    // The Patrono card has its own rail choice. PIX Automático leads while the card rail is absent.
    expect(screen.getByRole('button', { name: 'Virar Patrono · R$30/mês' })).toBeTruthy()
    fireEvent.click(within(patronRails()).getByRole('radio', { name: /PIX avulso/ }))
    expect(screen.getByRole('button', { name: 'Virar Patrono · R$36' })).toBeTruthy()
    // The six animated frames are named as the player sees them on the player page.
    expect(screen.getByText(/Aurora Real, Maré Profunda, Prisma Neon, Brasa Viva, Relva Dourada, Eclipse de Prata/)).toBeTruthy()
    expect(screen.getByText(/O 38-0 é um projeto independente/)).toBeTruthy()
  })

  it('lists all nineteen lines on the web Patrono card, with crest, kit, stadium and entrance first', () => {
    renderPage()
    openFold(PATRON_FOLD)

    // The card prints the shared list (src/membershipPerks.ts) and adds nothing of its own.
    expect(patronCardPerks()).toEqual(patronPerks().map((perk) => perk.text))
    expect(patronCardPerks()).toEqual([
      'Tudo que o Membro tem',
      'Escudo e cores do seu clube na sala, no placar e no perfil',
      'Uniforme do clube: modelo da camisa e cores à sua escolha',
      'Estádio próprio: nome e gramado na transmissão quando você é o mandante',
      'Entrada na sala, 8 à escolha: apito, sinalizador, bandeirão, fogos, papel picado, mosaico, bateria ou refletores',
      'Liga privada de 100 vagas: você cria, os amigos entram grátis',
      'Estatísticas de carreira: aproveitamento por competição, melhores drafts, títulos e confrontos',
      'Arquivo de Desafios: jogue qualquer Desafio do Dia antigo, sem ranking',
      'Revanche com um amigo: desafie um amigo no draft do seu Desafio do Dia, com o resultado só entre vocês',
      'Draft livre (treino): monte qualquer time, sem sorteio, e simule',
      'Proteção da sequência: 1 dia por semana sem perder a sequência do Desafio do Dia',
      '6 molduras animadas exclusivas: Aurora Real, Maré Profunda, Prisma Neon, Brasa Viva, Relva Dourada, Eclipse de Prata',
      // The season frames of patronPerks(), counted from the newest set of the data.
      'Molduras exclusivas de cada temporada, pra colecionar: 3 novas na temporada 7',
      'Moldura livre + medalha livre no perfil',
      'Selo PATRONO ao lado do seu nick',
      'Títulos Lenda e Fundador no seu card',
      // The Patrono monthly gift (0219): the "Ver como ter" calls of src/patronOffer.ts land on this card.
      'Todo mês, 1 mês de Membro pra presentear um amigo',
      'Card da campanha em alta qualidade e sem marca d\'água, pra compartilhar',
      'Prêmio em Pix na Liga do Fim de Semana',
    ])
  })

  it('keeps the member days a member already paid for when upgrading', () => {
    const paidUntil = new Date(Date.now() + 20 * 86_400_000).toISOString()
    renderPage({ paid: true, subscriptionActive: true, paidUntil })

    expect(screen.getByText('Você já é do clube.')).toBeTruthy()
    // The Patrono section is open for a member, with the button a visitor reads.
    expect(screen.getByRole('button', { name: 'Virar Patrono · R$30/mês' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Assinar/ })).toBeNull()
    expect(screen.queryByRole('radiogroup', { name: 'Planos de membro' })).toBeNull()
    // It opens on PIX Automático, which sets the member clock by its own period: no promise there.
    expect(screen.queryByText(/ficam guardados/)).toBeNull()
    // A one-off PIX adds its 30 days after the member clock, so the days run again afterwards.
    fireEvent.click(within(patronRails()).getByRole('radio', { name: /PIX avulso/ }))
    expect(screen.getByText('Seus 20 dias de membro ficam guardados e voltam quando o Patrono acabar.')).toBeTruthy()
  })

  // A running 7-day card trial: the profile clock adds the 3 days of grace after the first charge
  // (`start_membership_trial`), but the member days are the ones to that charge, the date Home and
  // Minha assinatura show.
  it('counts the member days of a running trial to its first charge, in the label and the Patrono note', () => {
    const noon = Date.now()
    const firstChargeAt = new Date(noon + 7 * 86_400_000).toISOString()
    const paidUntil = new Date(noon + 10 * 86_400_000).toISOString()
    trialMocks.view = {
      status: {
        provider: 'asaas', plan: 'card', startedAt: new Date(noon).toISOString(), firstChargeAt, accessUntil: paidUntil,
        canceledAt: null, convertedAt: null, amountBrl: 10,
      },
      phase: 'running', now: noon, settled: true,
    }
    renderPage({ paid: true, provider: 'asaas', subscriptionActive: true, renewsAt: firstChargeAt, paidUntil })

    expect(screen.getByText('Membro por mais 7 dias')).toBeTruthy()
    fireEvent.click(within(patronRails()).getByRole('radio', { name: /PIX avulso/ }))
    // After the line about the card subscription that keeps charging on a one-off PIX.
    expect(screen.getByText(/Seus 7 dias de membro ficam guardados e voltam quando o Patrono acabar\.$/)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/\b1[01]\b dias/)
  })

  // The trial counts Brasília calendar days to its first charge (noon in Brasília), the date Home and
  // Minha assinatura print, not hours: 7 at any hour of the first day, 1 on the eve of the charge.
  describe('the days of a running trial on the Brasília calendar', () => {
    const trialAt = (startedAt: string, firstChargeAt: string, now: number) => {
      trialMocks.view = {
        status: {
          provider: 'asaas', plan: 'card', startedAt, firstChargeAt,
          accessUntil: new Date(Date.parse(firstChargeAt) + 3 * 86_400_000).toISOString(),
          canceledAt: null, convertedAt: null, amountBrl: 10,
        },
        phase: 'running', now, settled: true,
      }
      renderPage({
        paid: true, provider: 'asaas', subscriptionActive: true, renewsAt: firstChargeAt,
        paidUntil: new Date(Date.parse(firstChargeAt) + 3 * 86_400_000).toISOString(),
      })
    }
    const at = (iso: string) => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date(iso))
      return Date.parse(iso)
    }
    afterEach(() => { vi.useRealTimers() })

    it.each([
      ['05:00', '2026-12-14T08:00:00Z'],
      ['23:30', '2026-12-15T02:30:00Z'],
    ])('shows 7 days on the day the trial starts at %s in Brasília', (_hour, startedAt) => {
      const now = at(startedAt)
      // Started on 14/12 in Brasília: the first charge is at noon of 21/12.
      trialAt(startedAt, '2026-12-21T15:00:00Z', now)
      expect(screen.getByText('Membro por mais 7 dias')).toBeTruthy()
      expect(document.body.textContent).not.toMatch(/mais 8 dias/)
    })

    it('shows 1 day on the eve of the first charge and no count on its day', () => {
      const eve = at('2026-12-20T12:00:00Z')
      trialAt('2026-12-14T08:00:00Z', '2026-12-21T15:00:00Z', eve)
      expect(screen.getByText('Membro por mais 1 dia')).toBeTruthy()
      fireEvent.click(within(patronRails()).getByRole('radio', { name: /PIX avulso/ }))
      expect(screen.getByText(/Seu 1 dia de membro fica guardado e volta quando o Patrono acabar\.$/)).toBeTruthy()
      cleanup()

      const chargeDay = at('2026-12-21T12:00:00Z')
      trialAt('2026-12-14T08:00:00Z', '2026-12-21T15:00:00Z', chargeDay)
      expect(screen.queryByText(/^Membro por mais/)).toBeNull()
      expect(document.body.textContent).not.toMatch(/mais -?\d+ dias/)
    })

    it('keeps counting a paying member without a trial by the clock of the profile', () => {
      const now = at('2026-12-14T08:00:00Z')
      // The trial read came back empty: this account never started one.
      trialMocks.view = { status: null, phase: null, now, settled: true }
      renderPage({ paid: true, subscriptionActive: true, paidUntil: '2026-12-21T15:00:00Z' })
      // 7 days and 7 hours on the clock: the paid path rounds up, as before.
      expect(screen.getByText('Membro por mais 8 dias')).toBeTruthy()
    })
  })

  // Owner's decision of 18/11: the Member to Patrono upgrade ended. A member subscribes to Patrono like
  // anyone else, so the card prints the catalog price of the rail picked: no credit for the member days
  // left, no struck price, no "today".
  it('shows a member who paid by one-off PIX the catalog price, with no credit and no struck price', async () => {
    const paidUntil = new Date(Date.now() + 21 * 86_400_000).toISOString()
    const { container, onCheckoutPlan } = renderPage({ paid: true, provider: 'woovi', subscriptionActive: false, paidUntil })
    fireEvent.click(within(patronRails()).getByRole('radio', { name: /PIX avulso/ }))

    const card = container.querySelector('.plan-card-patron')!
    expect(card.querySelector('.plan-card-price strong')?.textContent).toBe('R$36')
    expect(card.querySelector('.plan-card-price s')).toBeNull()
    expect(container.querySelector('#patrono')?.textContent).not.toMatch(/R\$29|Crédito|hoje|Depois,/)
    expect(foldButton(PATRON_FOLD).querySelector('.benefits-fold-aside')?.textContent).toBe('R$36')

    fireEvent.click(screen.getByRole('button', { name: 'Virar Patrono · R$36' }))
    expect(onCheckoutPlan).toHaveBeenCalledWith({ plan: 'patron-pix' })
  })

  it.each([
    ['PIX Automático', /PIX Automático/, 'Virar Patrono · R$30/mês', 'patron-pix-recurring'],
    ['one-off PIX', /PIX avulso/, 'Virar Patrono · R$36', 'patron-pix'],
    ['card', /Cartão/, 'Virar Patrono · R$30/mês', 'patron-card'],
  ] as const)('reads a member and a visitor the same Patrono button on %s, and tells them apart only in analytics', (_rail, rail, label, plan) => {
    billingMocks.patronCard = true
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    const paidUntil = new Date(Date.now() + 20 * 86_400_000).toISOString()

    const visitor = renderPage()
    openFold(PATRON_FOLD)
    fireEvent.click(within(patronRails()).getByRole('radio', { name: rail }))
    fireEvent.click(screen.getByRole('button', { name: label }))
    expect(visitor.onCheckoutPlan).toHaveBeenCalledWith({ plan })
    expect(ctaClicks(gtag).at(-1)).toEqual(expect.objectContaining({ surface: 'benefits', action: 'become_patron', plan }))
    cleanup()

    const member = renderPage({ paid: true, subscriptionActive: true, paidUntil })
    fireEvent.click(within(patronRails()).getByRole('radio', { name: rail }))
    fireEvent.click(screen.getByRole('button', { name: label }))
    expect(member.onCheckoutPlan).toHaveBeenCalledWith({ plan })
    // The funnel label of a member's click keeps its name: the same catalog plan, bought by a member.
    expect(ctaClicks(gtag).at(-1)).toEqual(expect.objectContaining({ surface: 'benefits', action: 'upgrade_patron', plan }))
    expect(screen.queryByRole('button', { name: /Subir para Patrono/ })).toBeNull()
  })

  it.each([
    ['pt', 'Virar Patrono · R$30/mês', 'Patrono · R$30/mês →'],
    ['en', 'Become a Patron · R$30/month', 'Patron · R$30/month →'],
    ['es', 'Ser Patrono · R$30/mes', 'Patrono · R$30/mes →'],
  ] as const)('words the Patrono button and the link of the plan card for a member as for a visitor (%s)', (lang, button, link) => {
    setLang(lang)
    const paidUntil = new Date(Date.now() + 20 * 86_400_000).toISOString()
    const linkText = (container: HTMLElement) => container.querySelector('.benefits-patron-link b')?.textContent

    const visitor = renderPage()
    expect(linkText(visitor.container)).toBe(link)
    const visitorLink = visitor.container.querySelector('.benefits-patron-link')?.textContent
    cleanup()

    const member = renderPage({ paid: true, subscriptionActive: true, paidUntil })
    expect(linkText(member.container)).toBe(link)
    expect(member.container.querySelector('.benefits-patron-link')?.textContent).toBe(visitorLink)
    expect(screen.getByRole('button', { name: button })).toBeTruthy()
    expect(member.container.textContent).not.toMatch(/Subir (para|a) Patrono|Upgrade to Patron/)
  })

  // What `grant_billing_entitlement` (0188) does with the member clock of a member who pays a Patrono
  // plan: a one-off PIX and an Asaas card payment add their period after it; PIX Automático and
  // Stripe set it by their own period, so there the member days run next to the Patrono.
  it.each([
    ['a one-off PIX', /PIX avulso/, true, true],
    ['an Asaas card', /Cartão/, true, true],
    ['PIX Automático', /PIX Automático/, true, false],
    ['a card outside Asaas', /Cartão/, false, false],
  ] as const)('promises the member days back only where the server keeps them: %s', (_rail, rail, asaas, kept) => {
    billingMocks.patronCard = true
    billingMocks.asaasCard = asaas
    const paidUntil = new Date(Date.now() + 20 * 86_400_000).toISOString()
    renderPage({ paid: true, subscriptionActive: true, paidUntil })
    fireEvent.click(within(patronRails()).getByRole('radio', { name: rail }))

    expect(screen.queryAllByText('Seus 20 dias de membro ficam guardados e voltam quando o Patrono acabar.')).toHaveLength(kept ? 1 : 0)
    expect(screen.queryByText(/Crédito de/)).toBeNull()
  })

  // What the server does to the member subscription once the Patrono is paid (membershipRails.ts): a
  // Patrono that bills again by itself (card on Asaas, PIX Automático) takes its place, and a one-off
  // PIX of 30 days changes no rail. The card says which, before the purchase.
  const STOPS = 'A cobrança do Membro para quando o Patrono começar.'
  const GOES_ON = 'No PIX avulso, sua assinatura de Membro continua cobrando.'
  const DAYS = 'Seus 20 dias de membro ficam guardados e voltam quando o Patrono acabar.'
  it.each([
    ['a card member who picks the card', 'asaas', /Cartão/, `${STOPS} ${DAYS}`],
    ['a card member who picks PIX Automático', 'asaas', /PIX Automático/, STOPS],
    ['a card member who picks a one-off PIX', 'asaas', /PIX avulso/, `${GOES_ON} ${DAYS}`],
    ['a PIX Automático member who picks the card', 'woovi', /Cartão/, `${STOPS} ${DAYS}`],
    // woovi-checkout sells one mandate per account and refuses a second one: nothing to promise.
    ['a PIX Automático member who picks PIX Automático', 'woovi', /PIX Automático/, null],
    ['a PIX Automático member who picks a one-off PIX', 'woovi', /PIX avulso/, `${GOES_ON} ${DAYS}`],
  ] as const)('tells a member with a subscription what happens to its charge: %s', (_who, provider, rail, note) => {
    billingMocks.patronCard = true
    billingMocks.asaasCard = true
    const paidUntil = new Date(Date.now() + 20 * 86_400_000).toISOString()
    const { container } = renderPage({ paid: true, provider, subscriptionActive: true, paidUntil })
    fireEvent.click(within(patronRails()).getByRole('radio', { name: rail }))

    const card = container.querySelector('#patrono-panel .plan-card-patron')?.textContent ?? ''
    if (note) expect(screen.getByText(note)).toBeTruthy()
    else expect(card).not.toMatch(/cobrança do Membro|continua cobrando|ficam guardados/)
    // Never both at once.
    expect(card.includes(STOPS) && card.includes(GOES_ON)).toBe(false)
  })

  it.each([
    ['a member of a one-off PIX, who pays no subscription', { provider: 'woovi', subscriptionActive: false }],
    ['a Stripe member who already cancelled the renewal', { provider: 'stripe', subscriptionActive: false, subscriptionCanceled: true }],
    ['a member whose provider the profile does not name', { provider: null, subscriptionActive: true }],
  ] as const)('says nothing about a member charge to %s', (_who, account) => {
    billingMocks.patronCard = true
    billingMocks.asaasCard = true
    const paidUntil = new Date(Date.now() + 20 * 86_400_000).toISOString()
    const { container } = renderPage({ paid: true, paidUntil, ...account })

    for (const rail of [/Cartão/, /PIX Automático/, /PIX avulso/]) {
      fireEvent.click(within(patronRails()).getByRole('radio', { name: rail }))
      expect(container.querySelector('#patrono-panel .plan-card-patron')?.textContent).not.toMatch(/cobrança do Membro|continua cobrando/)
    }
  })

  it('promises no end of the member charge on a card that Asaas does not charge', () => {
    billingMocks.patronCard = true
    billingMocks.asaasCard = false
    const paidUntil = new Date(Date.now() + 20 * 86_400_000).toISOString()
    const { container } = renderPage({ paid: true, provider: 'woovi', subscriptionActive: true, paidUntil })
    fireEvent.click(within(patronRails()).getByRole('radio', { name: /Cartão/ }))

    expect(container.querySelector('#patrono-panel .plan-card-patron')?.textContent).not.toMatch(/cobrança do Membro|continua cobrando/)
  })

  // A member who subscribed outside Brazil pays on Stripe, which sends the profile no renewal flag
  // and no paid_until. The Patrono plans that end the Brazilian rails end that subscription too
  // (`_shared/stripeMemberRail.ts`); 30 days by one PIX end none. (The yearly plan is not offered
  // to a Stripe subscriber: see 'offers no yearly Patrono plan to a Stripe subscriber'.)
  it.each([
    ['the card', /Cartão/, STOPS],
    ['PIX Automático', /PIX Automático/, STOPS],
    ['a one-off PIX of 30 days', /PIX avulso/, GOES_ON],
  ] as const)('tells a member who pays on Stripe what happens to that charge: %s', (_pick, rail, note) => {
    billingMocks.patronCard = true
    billingMocks.asaasCard = true
    const { container } = renderPage({ paid: true, provider: 'stripe', subscriptionActive: false, subscriptionCanceled: false })
    fireEvent.click(within(patronRails()).getByRole('radio', { name: rail }))

    const card = container.querySelector('#patrono-panel .plan-card-patron')?.textContent ?? ''
    expect(screen.getByText(note)).toBeTruthy()
    expect(card.includes(STOPS) && card.includes(GOES_ON)).toBe(false)
    // The page does not know what Stripe was paid for, so it promises no days.
    expect(card).not.toMatch(/ficam guardados/)
  })

  it.each([
    ['en', /Card/, 'The Member charge stops when the Patron plan starts. Your 20 member days are kept and come back when the Patron period ends.'],
    ['en', /One-time PIX/, 'With a one-time PIX, your Member subscription keeps charging. Your 20 member days are kept and come back when the Patron period ends.'],
    ['es', /Tarjeta/, 'El cobro de Miembro se detiene cuando empieza el Patrono. Tus 20 días de miembro se guardan y vuelven cuando termine el Patrono.'],
    ['es', /PIX por única vez/, 'Con el PIX por única vez, tu suscripción de Miembro sigue cobrando. Tus 20 días de miembro se guardan y vuelven cuando termine el Patrono.'],
  ] as const)('says it in %s too (%s)', (lang, rail, note) => {
    setLang(lang)
    billingMocks.patronCard = true
    billingMocks.asaasCard = true
    const paidUntil = new Date(Date.now() + 20 * 86_400_000).toISOString()
    renderPage({ paid: true, provider: 'asaas', subscriptionActive: true, paidUntil })
    const rails = screen.getByRole('radiogroup', { name: lang === 'en' ? 'Patron payment' : 'Pago del Patrono' })
    fireEvent.click(within(rails).getByRole('radio', { name: rail }))

    expect(screen.getByText(note)).toBeTruthy()
  })

  it('charges a lifetime member the reduced Patrono price', () => {
    renderPage({ paid: true, subscriptionActive: true, lifetimeMember: true })

    expect(screen.getByRole('button', { name: 'Virar Patrono · R$20/mês' })).toBeTruthy()
    fireEvent.click(within(patronRails()).getByRole('radio', { name: /PIX avulso/ }))
    expect(screen.getByRole('button', { name: 'Virar Patrono · R$24' })).toBeTruthy()
    expect(screen.getByText('Membro vitalício paga menos no Patrono.')).toBeTruthy()
  })

  it('shows the Patrono status instead of a price to a patron', () => {
    const { container } = renderPage({ paid: true, patron: true, subscriptionActive: true })

    // The status stands where the price would: on the card and next to the title of the section.
    expect(container.querySelector('.plan-card-patron .plan-card-owned-flag')?.textContent).toContain('Patrono ativo')
    expect(container.querySelector('.plan-card-patron .plan-card-price')).toBeNull()
    expect(foldButton(PATRON_FOLD).querySelector('.benefits-fold-aside')?.textContent).toBe('Patrono ativo')
    expect(screen.queryByRole('button', { name: /Virar Patrono|Subir para Patrono/ })).toBeNull()
  })

  it('accepts a pasted profile link and strips it down to the public slug', async () => {
    const { onCheckoutPlan } = renderPage()
    openFold(GIFT_FOLD)

    fireEvent.change(screen.getByPlaceholderText('38zero.com.br/u/craque-10'), {
      target: { value: 'https://38zero.com.br/u/Craque-10 ' },
    })
    fireEvent.change(screen.getByLabelText(/Recado/), { target: { value: 'bom jogo!' } })
    fireEvent.click(screen.getByRole('button', { name: /Presentear Membro · R\$12/ }))

    expect(onCheckoutPlan).toHaveBeenCalledWith({ plan: 'gift-pix', recipient: 'craque-10', message: 'bom jogo!' })
  })

  it('refuses a gift addressed to the buyer', async () => {
    const { onCheckoutPlan } = renderPage()
    openFold(GIFT_FOLD)
    // The form reads the buyer's own public profile before it can compare.
    await waitFor(() => expect(screen.getByPlaceholderText('38zero.com.br/u/craque-10')).toBeTruthy())

    fireEvent.change(screen.getByPlaceholderText('38zero.com.br/u/craque-10'), {
      target: { value: '/u/meu-nick' },
    })
    await waitFor(() => {
      fireEvent.click(screen.getByRole('button', { name: /Presentear Membro · R\$12/ }))
      expect(screen.getByRole('alert').textContent).toContain('teu próprio perfil')
    })
    expect(onCheckoutPlan).not.toHaveBeenCalled()
  })

  it('refuses text that is not a link or a public nickname', () => {
    const { onCheckoutPlan } = renderPage()
    openFold(GIFT_FOLD)

    fireEvent.change(screen.getByPlaceholderText('38zero.com.br/u/craque-10'), {
      target: { value: 'meu amigo do trabalho' },
    })
    fireEvent.click(screen.getByRole('button', { name: /Presentear Membro · R\$12/ }))

    expect(screen.getByRole('alert')).toBeTruthy()
    expect(onCheckoutPlan).not.toHaveBeenCalled()
  })

  it('hides the lifetime band while no promo is open', async () => {
    renderPage()
    // The lifetime price reference appears once the promo status was read.
    await screen.findByText('Vitalício: R$90, paga uma vez')

    expect(screen.queryByText(/Paga uma vez\. Fica pra sempre\./)).toBeNull()
  })

  it('shows the lifetime band with the quota and the terms while the promo is open', async () => {
    billingMocks.promos = [
      { key: 'lifetime-member', tier: 'member', amountBrl: 90, remaining: 7, startsAt: null, endsAt: new Date(Date.now() + 2 * 86_400_000).toISOString(), active: true },
      { key: 'lifetime-patron', tier: 'patron', amountBrl: 270, remaining: 3, startsAt: null, endsAt: new Date(Date.now() + 2 * 86_400_000).toISOString(), active: true },
      { key: 'lifetime-sold-out', tier: 'member', amountBrl: 90, remaining: 0, startsAt: null, endsAt: null, active: true },
    ]
    const { onCheckoutPlan } = renderPage()

    const band = await screen.findByText(/Paga uma vez\. Fica pra sempre\./)
    expect(band).toBeTruthy()
    expect(screen.getByText('restam 7')).toBeTruthy()
    expect(screen.getByText('restam 3')).toBeTruthy()
    expect(screen.getByText(/enquanto o 38-0 existir/)).toBeTruthy()
    expect(screen.getByText(/termina em 1d|termina em 2d/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Patrono vitalício.*R\$ 270/ }))
    expect(onCheckoutPlan).toHaveBeenCalledWith({ plan: 'lifetime-patron' })
  })

  it('keeps a closed promo off the page', async () => {
    billingMocks.promos = [
      { key: 'lifetime-member', tier: 'member', amountBrl: 90, remaining: 5, startsAt: null, endsAt: null, active: false },
    ]
    renderPage()
    // The lifetime price reference appears once the promo status was read.
    await screen.findByText('Vitalício: R$90, paga uma vez')

    expect(screen.queryByText(/Paga uma vez\. Fica pra sempre\./)).toBeNull()
  })

  it('sells two card tiers in dollars outside Brazil, with no PIX, gift or lifetime offer', () => {
    billingMocks.brazil = false
    billingMocks.wooviPix = false
    billingMocks.pixRecurring = false
    billingMocks.pix = false
    billingMocks.patronCard = true
    renderPage()

    expect(screen.getByRole('button', { name: 'Assinar mensal · US$5 →' })).toBeTruthy()
    expect(within(memberPlans()).getAllByRole('radio').map((radio) => radio.getAttribute('data-plan'))).toEqual(['monthly'])
    expect(foldButton(PATRON_FOLD).querySelector('.benefits-fold-aside')?.textContent).toBe('US$15/mês')
    openFold(PATRON_FOLD)
    expect(screen.getByRole('button', { name: 'Virar Patrono · US$15/mês' })).toBeTruthy()
    expect(screen.queryByRole('radiogroup', { name: 'Pagamento do Patrono' })).toBeNull()
    expect(screen.queryByText(/PIX/)).toBeNull()
    expect(screen.queryByText(/Presentear/)).toBeNull()
    expect(screen.queryByText(/Paga uma vez\. Fica pra sempre\./)).toBeNull()
  })

  it('shows only the store tier in the native build', async () => {
    nativeBillingMocks.configured = true
    const { container } = renderPage()

    await waitFor(() => expect((screen.getByRole('button', { name: 'Assinar mensal · R$ 14,90 →' }) as HTMLButtonElement).disabled).toBe(false))
    expect(container.textContent ?? '').not.toMatch(/cart[aã]o|Patrono/i)
    expect(screen.queryByRole('heading', { name: 'Patrono' })).toBeNull()
    expect(screen.queryByText(/Presentear/)).toBeNull()
    expect(screen.queryByText(/Paga uma vez\. Fica pra sempre\./)).toBeNull()
    expect(container.textContent ?? '').not.toMatch(/PIX/i)
  })

  it('sells the yearly Patrono plan on the Brazilian web: card renewing every year or one PIX', () => {
    billingMocks.asaasCard = true
    const { onCheckoutPlan } = renderPage()
    openFold(PATRON_FOLD)

    const period = screen.getByRole('radiogroup', { name: 'Período do Patrono' })
    expect(within(period).getByRole('radio', { name: /Mensal/ }).textContent).toContain('R$30/mês')
    fireEvent.click(within(period).getByRole('radio', { name: /Anual/ }))
    expect(within(patronRails()).getAllByRole('radio').map((radio) => radio.textContent)).toEqual(['CartãoR$360/ano', 'PIX avulsoR$360'])
    expect(screen.getByText('renova todo ano · cancela quando quiser')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Virar Patrono · R$360/ano' }))
    expect(onCheckoutPlan).toHaveBeenLastCalledWith({ plan: 'patron-card-annual' })

    fireEvent.click(within(patronRails()).getByRole('radio', { name: /PIX avulso/ }))
    expect(screen.getByText('pagamento único · 1 ano')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Virar Patrono · R$360' }))
    expect(onCheckoutPlan).toHaveBeenLastCalledWith({ plan: 'patron-pix-annual' })
  })

  it('sells the yearly Patrono plan by PIX only while the Asaas card rail is off', () => {
    const { onCheckoutPlan } = renderPage()
    openFold(PATRON_FOLD)

    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Período do Patrono' })).getByRole('radio', { name: /Anual/ }))
    expect(screen.queryByRole('radiogroup', { name: 'Pagamento do Patrono' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Virar Patrono · R$360' }))
    expect(onCheckoutPlan).toHaveBeenLastCalledWith({ plan: 'patron-pix-annual' })
  })

  it('upgrades a paying member to the yearly plan at the full price, with no pro-rata quote', async () => {
    billingMocks.asaasCard = true
    const paidUntil = new Date(Date.now() + 21 * 86_400_000).toISOString()
    renderPage({ paid: true, subscriptionActive: true, provider: 'asaas', paidUntil })

    fireEvent.click(within(patronRails()).getByRole('radio', { name: /PIX avulso/ }))
    expect(await screen.findByRole('button', { name: 'Virar Patrono · R$36' })).toBeTruthy()
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Período do Patrono' })).getByRole('radio', { name: /Anual/ }))
    expect(await screen.findByRole('button', { name: 'Virar Patrono · R$360' })).toBeTruthy()
    expect(screen.queryByText(/Crédito de/)).toBeNull()
    fireEvent.click(within(patronRails()).getByRole('radio', { name: /Cartão/ }))
    expect(screen.getByRole('button', { name: 'Virar Patrono · R$360/ano' })).toBeTruthy()
  })

  it.each([
    ['a lifetime member, who keeps the reduced monthly price', { paid: true, subscriptionActive: true, lifetimeMember: true }],
    ['a store subscriber, whose rail the server cannot pause', { paid: true, subscriptionActive: true, provider: 'apple' as const, paidUntil: new Date(Date.now() + 9 * 86_400_000).toISOString() }],
    ['a Stripe subscriber', { paid: true, subscriptionActive: true, provider: 'stripe' as const, paidUntil: new Date(Date.now() + 9 * 86_400_000).toISOString() }],
  ])('offers no yearly Patrono plan to %s', (_label, auth) => {
    billingMocks.asaasCard = true
    renderPage(auth)
    expect(screen.queryByRole('radiogroup', { name: 'Período do Patrono' })).toBeNull()
  })

  it('offers no yearly Patrono plan outside Brazil', () => {
    billingMocks.brazil = false
    billingMocks.wooviPix = false
    billingMocks.pix = false
    billingMocks.patronCard = true
    renderPage()
    openFold(PATRON_FOLD)
    expect(screen.queryByRole('radiogroup', { name: 'Período do Patrono' })).toBeNull()
    expect(screen.queryByText(/R\$360/)).toBeNull()
  })

  it('offers both Apple tiers at StoreKit prices and sends the selected Patrono period', async () => {
    nativeBillingMocks.configured = true
    nativeBillingMocks.patronConfigured = true
    billingMocks.annual = true
    const { onCheckoutPlan, container } = renderPage()

    const monthly = await screen.findByRole('button', { name: 'Virar Patrono · R$ 44,90/mês' })
    fireEvent.click(monthly)
    expect(onCheckoutPlan).toHaveBeenCalledWith({ plan: 'native-patron-monthly' })
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Período do Patrono' })).getByRole('radio', { name: /Anual/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Virar Patrono · R$ 359,90/ano' }))
    expect(onCheckoutPlan).toHaveBeenLastCalledWith({ plan: 'native-patron-annual' })
    expect(container.textContent ?? '').not.toMatch(/PIX/i)
    // The store card lists what the Patrono wears and leaves out the two website lines: the Weekend
    // League Pix and the monthly gift (the one switch of src/patronGift.ts).
    expect(patronCardPerks()).toHaveLength(17)
    expect(patronCardPerks().join(' ')).not.toMatch(/presentear|Todo mês/i)
    expect(patronCardPerks().slice(0, 11)).toEqual([
      'Tudo que o Membro tem',
      'Escudo e cores do seu clube na sala, no placar e no perfil',
      'Uniforme do clube: modelo da camisa e cores à sua escolha',
      'Estádio próprio: nome e gramado na transmissão quando você é o mandante',
      'Entrada na sala, 8 à escolha: apito, sinalizador, bandeirão, fogos, papel picado, mosaico, bateria ou refletores',
      'Liga privada de 100 vagas: você cria, os amigos entram grátis',
      'Estatísticas de carreira: aproveitamento por competição, melhores drafts, títulos e confrontos',
      'Arquivo de Desafios: jogue qualquer Desafio do Dia antigo, sem ranking',
      'Revanche com um amigo: desafie um amigo no draft do seu Desafio do Dia, com o resultado só entre vocês',
      'Draft livre (treino): monte qualquer time, sem sorteio, e simule',
      'Proteção da sequência: 1 dia por semana sem perder a sequência do Desafio do Dia',
    ])
    expect(patronCardPerks().join(' ')).not.toMatch(/R\$|Pix|Liga do Fim de Semana/i)
  })
})

describe('contextual membership offer', () => {
  it.each([
    [null, 'default', 'Mais jogo.Zero anúncios.'],
    ['header', 'default', 'Mais jogo.Zero anúncios.'],
    ['multiplayer_euro', 'multiplayer_competitions', 'Champions, Libertadores, Euro, Mundial de Clubes e Copa Américaliberadas nas salas.'],
    ['multiplayer_private_room', 'private_room', 'Sala privadasó com quem você chamar.'],
    ['daily_retry', 'daily_retry', 'Segunda tentativa no Desafio do Dia.Hoje.'],
    ['filled_ad', 'no_ads', 'Zero anúncios.Só jogo.'],
    ['home_locked_mode', 'all_seasons', 'Todas as temporadas e elencosliberados.'],
  ])('opens from surface %s with the %s headline', (surface, variant, headline) => {
    const { container } = renderPage({}, vi.fn(), surface)

    expect(container.querySelector('.benefits-page')?.getAttribute('data-offer-variant')).toBe(variant)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(headline)
  })

  it('logs the offer view once with the CTA surface and the offer variant', () => {
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    renderPage({}, vi.fn(), 'multiplayer_champions')

    const views = gtag.mock.calls.filter(([, name]) => name === 'membership_offer_viewed')
    expect(views).toHaveLength(1)
    expect(views[0][2]).toEqual(expect.objectContaining({
      surface: 'multiplayer_champions',
      offer_variant: 'multiplayer_competitions',
      offer_version: 'two-tier-1d',
    }))
    expect(views[0][2]).not.toHaveProperty('source')
  })

  it('opens with PIX Automático first and selected, then annual, monthly and one-time PIX', () => {
    billingMocks.annual = true
    renderPage()
    const radios = within(memberPlans()).getAllByRole('radio')

    // Beside the PIX plans, the card plans say they are paid by card.
    expect(radios.map((radio) => radio.querySelector('strong')?.textContent)).toEqual(['PIX Automático', 'Anual (cartão)', 'Mensal (cartão)', 'PIX avulso'])
    expect(radios.map((radio) => radio.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false', 'false'])
    expect(screen.getByRole('button', { name: 'Assinar com PIX Automático · R$10 →' })).toBeTruthy()
    expect(screen.getByText('PIX Automático · renova todo mês · cancela quando quiser')).toBeTruthy()
    // The badge and the monthly cost come from the two card prices, not from a fixed text.
    expect(within(radios[1]).getByText('3 meses grátis')).toBeTruthy()
    expect(within(radios[1]).getByText('R$7,50 por mês · cartão')).toBeTruthy()

    fireEvent.click(radios[3])
    expect(radios[3].getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('button', { name: 'Pagar R$12 no PIX →' })).toBeTruthy()
    expect(screen.getByText('PIX · pagamento único · não renova sozinho')).toBeTruthy()
  })

  it.each([
    // [market, gates, plans in order: the first one is selected when the page opens, their names]
    ['Brazil with PIX Automático', {}, ['pix-recurring', 'annual', 'monthly', 'pix'], ['PIX Automático', 'Anual (cartão)', 'Mensal (cartão)', 'PIX avulso']],
    ['Brazil with the one-time PIX of Woovi only', { pixRecurring: false }, ['pix', 'annual', 'monthly'], ['PIX avulso', 'Anual (cartão)', 'Mensal (cartão)']],
    // The legacy PIX rail also sells one year in a single payment: it stays on the page.
    ['Brazil with the legacy PIX rail', { pixRecurring: false, wooviPix: false }, ['pix', 'annual', 'monthly', 'pix-annual'], ['PIX avulso', 'Anual (cartão)', 'Mensal (cartão)', 'PIX anual']],
    // No PIX plan on the list: every plan is a card plan, and its name does not say so.
    ['Brazil without PIX', { pixRecurring: false, wooviPix: false, pix: false }, ['annual', 'monthly'], ['Anual', 'Mensal']],
    ['outside Brazil', { pixRecurring: false, wooviPix: false, pix: false, brazil: false, annual: false }, ['monthly'], ['Mensal']],
  ] as const)('lists the plans of %s with the preferred one first and selected', (_market, gates, expected, names) => {
    billingMocks.annual = true
    Object.assign(billingMocks, gates)
    renderPage()
    const radios = within(memberPlans()).getAllByRole('radio')

    expect(radios.map((radio) => radio.getAttribute('data-plan'))).toEqual(expected)
    expect(radios.map((radio) => radio.getAttribute('aria-checked'))).toEqual(expected.map((_plan, index) => index === 0 ? 'true' : 'false'))
    expect(radios.map((radio) => radio.querySelector('strong')?.textContent)).toEqual(names)
  })

  it('lists the store plans only in the native build, annual first and selected, even with the PIX rails on', async () => {
    billingMocks.annual = true
    nativeBillingMocks.configured = true
    renderPage()
    await waitFor(() => expect((screen.getByRole('button', { name: 'Assinar anual · R$ 119,90 →' }) as HTMLButtonElement).disabled).toBe(false))
    const radios = within(memberPlans()).getAllByRole('radio')

    expect(radios.map((radio) => radio.getAttribute('data-plan'))).toEqual(['annual', 'monthly'])
    expect(radios.map((radio) => radio.getAttribute('aria-checked'))).toEqual(['true', 'false'])
    // The store plans are no card plans: their names carry no payment method.
    expect(radios.map((radio) => radio.querySelector('strong')?.textContent)).toEqual(['Anual', 'Mensal'])
  })

  it('sends the selected plan to the account checkout and says if the player kept the plan the page opened with', () => {
    billingMocks.annual = true
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    const onSubscribe = vi.fn()
    render(
      <AuthCtx.Provider value={authValue()}>
        <Benefits onBack={() => {}} onSubscribe={onSubscribe} onCheckoutPlan={vi.fn()} />
      </AuthCtx.Provider>,
    )
    const clicks = () => ctaClicks(gtag)

    fireEvent.click(screen.getByRole('button', { name: 'Assinar com PIX Automático · R$10 →' }))
    expect(onSubscribe).toHaveBeenLastCalledWith({ method: 'pix-recurring', cycle: 'monthly' })
    expect(clicks()).toHaveLength(1)
    expect(clicks()[0]).toEqual(expect.objectContaining({
      surface: 'benefits',
      action: 'subscribe',
      method: 'pix-recurring',
      cycle: 'monthly',
      offer_version: 'two-tier-1d',
      preselected: true,
    }))

    fireEvent.click(within(memberPlans()).getByRole('radio', { name: /Anual/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Assinar anual · R$90 →' }))
    expect(onSubscribe).toHaveBeenLastCalledWith({ method: 'card', cycle: 'annual' })
    expect(gtag).toHaveBeenCalledWith('event', 'membership_plan_selected', expect.objectContaining({ surface: 'benefits', method: 'card', cycle: 'annual' }))
    expect(clicks()[1]).toEqual(expect.objectContaining({
      surface: 'benefits',
      action: 'subscribe',
      method: 'card',
      cycle: 'annual',
      preselected: false,
    }))
  })

  it('takes the focus on a click, which Safari does not give a button: the purchase drawer hands it back there', () => {
    billingMocks.annual = true
    let focusedAtPurchase: Element | null = null
    const onSubscribe = vi.fn(() => { focusedAtPurchase = document.activeElement })
    render(
      <AuthCtx.Provider value={authValue()}>
        <Benefits onBack={() => {}} onSubscribe={onSubscribe} onCheckoutPlan={vi.fn()} />
      </AuthCtx.Provider>,
    )
    const cta = document.querySelector<HTMLButtonElement>('.benefits-cta')!
    ;(document.activeElement as HTMLElement | null)?.blur()
    // A click alone, as Safari sends it: no focus first.
    fireEvent.click(cta)
    expect(onSubscribe).toHaveBeenCalledTimes(1)
    // The drawer the purchase opens takes what has the focus then as the control to give it back to.
    expect(focusedAtPurchase).toBe(cta)
    expect(document.activeElement).toBe(cta)
  })

  it('links to the Patrono card from the plan card on the web only', () => {
    billingMocks.annual = true
    billingMocks.patronCard = true
    const { unmount } = renderPage()
    expect(screen.getByRole('button', { name: /Quer apoiar mais o projeto\?.*Patrono · R\$30\/mês →/ })).toBeTruthy()
    unmount()

    nativeBillingMocks.configured = true
    nativeBillingMocks.patronConfigured = true
    renderPage()
    expect(screen.queryByRole('button', { name: /Quer apoiar mais o projeto/ })).toBeNull()
  })

  it('shows the free × member table and the FAQ without a PIX answer where PIX is not sold', () => {
    renderPage()
    const table = screen.getByRole('table')
    expect(within(table).getByRole('columnheader', { name: 'Grátis' })).toBeTruthy()
    expect(within(table).getByRole('row', { name: /Desafio do Dia 1 tentativa 2 tentativas/ })).toBeTruthy()
    expect(within(table).getByRole('row', { name: /Arena 3 por dia 5 por dia/ })).toBeTruthy()
    expect(within(table).getByRole('row', { name: /Draft sorteio padrão \+1 sorteio/ })).toBeTruthy()
    // The private league is a Patrono benefit: the member table and the member tiles do not sell it.
    expect(within(table).queryByRole('row', { name: /Ligas?/ })).toBeNull()
    const tiles = within(screen.getByRole('list', { name: 'Vantagens de membro' })).getAllByRole('listitem').map((item) => item.textContent)
    expect(tiles).toHaveLength(6)
    expect(tiles[5]).toBe('06+1 sorteioEm todo draft.')
    expect(tiles.join(' ')).not.toMatch(/Ligas?/)
    expect(screen.getByText('O PIX renova sozinho?')).toBeTruthy()
    expect(screen.getByText(/Não\. Só quem cria a sala precisa ser membro\. Seus amigos entram grátis pelo convite\./)).toBeTruthy()
    // A league is created by a Patrono, so the member answer says nothing about leagues.
    expect(screen.getByText(/^Não\. Só quem cria a sala precisa ser membro\. Seus amigos entram grátis pelo convite\.$/)).toBeTruthy()
    expect(document.querySelector('.benefits-page')?.textContent ?? document.body.textContent).not.toMatch(/Nas ligas/)
    cleanup()

    billingMocks.brazil = false
    billingMocks.wooviPix = false
    billingMocks.pixRecurring = false
    billingMocks.pix = false
    renderPage()
    expect(screen.queryByText('O PIX renova sozinho?')).toBeNull()
    expect(screen.getByText('Posso cancelar quando quiser?')).toBeTruthy()
  })

  it('keeps the card selected where PIX is not sold', () => {
    billingMocks.brazil = false
    billingMocks.wooviPix = false
    billingMocks.pixRecurring = false
    billingMocks.pix = false
    renderPage()

    expect(screen.getByRole('button', { name: 'Assinar mensal · US$5 →' })).toBeTruthy()
  })

  it('shows the lifetime price as a plain reference while no promo is open', async () => {
    const { container } = renderPage()

    const anchor = await screen.findByText('Vitalício: R$90, paga uma vez')
    expect(anchor.closest('button')).toBeNull()
    expect(anchor.querySelector('button')).toBeNull()
    expect(container.querySelector('.lifetime-band')).toBeNull()
  })

  it('shows the lifetime band instead of the reference while a promo is open', async () => {
    billingMocks.promos = [
      { key: 'lifetime-member', tier: 'member', amountBrl: 90, remaining: 7, startsAt: null, endsAt: null, active: true },
    ]
    renderPage()

    expect(await screen.findByText(/Paga uma vez\. Fica pra sempre\./)).toBeTruthy()
    expect(screen.queryByText('Vitalício: R$90, paga uma vez')).toBeNull()
  })

  it('keeps the lifetime reference away from members, native builds and markets without PIX', async () => {
    const paidUntil = new Date(Date.now() + 20 * 86_400_000).toISOString()
    const member = renderPage({ paid: true, subscriptionActive: true, paidUntil })
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Patrono' })).toBeTruthy())
    expect(screen.queryByText(/Vitalício: R\$90/)).toBeNull()
    member.unmount()

    nativeBillingMocks.configured = true
    const native = renderPage()
    await waitFor(() => expect(screen.getByRole('button', { name: /Assinar mensal/ })).toBeTruthy())
    expect(screen.queryByText(/Vitalício: R\$90/)).toBeNull()
    native.unmount()

    nativeBillingMocks.configured = false
    billingMocks.wooviPix = false
    billingMocks.pix = false
    billingMocks.pixRecurring = false
    renderPage()
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Escolha o plano' })).toBeTruthy())
    expect(screen.queryByText(/Vitalício: R\$90/)).toBeNull()
  })

  it('shows the member count from the server and hides the line without it', async () => {
    memberCountMocks.count = 212
    const withCount = renderPage()
    expect(await screen.findByText('212 membros no clube')).toBeTruthy()
    withCount.unmount()

    memberCountMocks.count = null
    const { container } = renderPage()
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Escolha o plano' })).toBeTruthy())
    expect(container.querySelector('.benefits-proof')).toBeNull()
  })
})

// The campaign has no band of its own on the plans page: it is a badge and a price on the yearly
// plans of the one picker. A paying member has no picker, so the year a monthly member may move to
// sits in the "you are in" card; the Patrono offers sit in the Patrono section.
describe('Black Friday on the plan card', () => {
  const blackFridayRows = (overrides: Record<string, unknown> = {}) => {
    const endsAt = new Date(Date.now() + 2 * 86_400_000).toISOString()
    const startsAt = new Date(Date.now() - 3_600_000).toISOString()
    return [
      { key: 'black-2026-member-annual', tier: 'member', amountBrl: 59, remaining: 999_000, startsAt, endsAt, active: true, eligible: true, ...overrides },
      { key: 'black-2026-patron-annual', tier: 'patron', amountBrl: 179, remaining: 999_000, startsAt, endsAt, active: true, eligible: true },
    ]
  }
  /** The rows of the picker that sell the campaign, once the offer status was read. */
  const campaignRows = () => waitFor(() => {
    const rows = [...document.querySelectorAll<HTMLElement>('.benefits-page .member-plan.is-campaign')]
    expect(rows.length).toBeGreaterThan(0)
    return rows
  })
  /** One offer card of a compact band, once the offer status was read. */
  const offerCard = (selector: string) => waitFor(() => {
    const card = document.querySelector<HTMLElement>(`.benefits-page ${selector}`)
    expect(card).not.toBeNull()
    return card!
  })
  const priceOf = (card: HTMLElement) => [card.querySelector('s')?.textContent, card.querySelector('b')?.textContent]
  /** Lets the promo status resolve before a check that something stays off the page. */
  async function settle() {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  }

  it('sells the member year at the offer price in the fixed button, never the full price under the offer', async () => {
    billingMocks.annual = true
    billingMocks.asaasCard = true
    billingMocks.promos = blackFridayRows()
    const onSubscribe = vi.fn()
    const onCheckoutPlan = vi.fn()
    render(
      <AuthCtx.Provider value={authValue()}>
        <Benefits onBack={() => {}} onSubscribe={onSubscribe} onCheckoutPlan={onCheckoutPlan} />
      </AuthCtx.Provider>,
    )
    // The page opens on PIX Automático. The yearly card plan of the picker is already the offer.
    await campaignRows()
    const annual = within(memberPlans()).getByRole('radio', { name: /Anual \(cartão\)/ })
    expect(annual.querySelector('.member-plan-was')?.textContent).toBe('R$90')
    expect(annual.querySelector('.member-plan-price b')?.textContent).toBe('R$59')
    expect(within(annual).getByText('Black Friday')).toBeTruthy()
    fireEvent.click(annual)
    const cta = screen.getByRole('button', { name: 'Assinar anual · de R$90 por R$59 →' })
    expect(cta.closest('.benefits-plan-cta')).toBeTruthy()
    expect(cta.textContent).toBe('Assinar anual · R$90 R$59 →')
    expect(cta.querySelector('s')?.textContent).toBe('R$90')
    expect(screen.queryByRole('button', { name: 'Assinar anual · R$90 →' })).toBeNull()
    expect(screen.getByText('Cartão · R$59 no 1º ano, depois R$90/ano · cancela quando quiser')).toBeTruthy()

    fireEvent.click(cta)
    expect(onCheckoutPlan).toHaveBeenCalledWith({ plan: 'black-2026-member-annual-card' })
    expect(onSubscribe).not.toHaveBeenCalled()
    // The monthly plan keeps its own price and checkout.
    fireEvent.click(within(memberPlans()).getByRole('radio', { name: /Mensal/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Assinar mensal · R$10 →' }))
    expect(onSubscribe).toHaveBeenLastCalledWith({ method: 'card', cycle: 'monthly' })
  })

  // Lead's rule (17/11): the player sees in the picker the price the call promised. The page of a
  // call that printed the campaign price opens with the campaign year selected; any other call
  // keeps PIX Automático (the test above and the visitor test below). The year it opens on is the
  // one in one PIX, the rail marked on the website; the card year stays one tap away (t_98c1393c).
  it('opens with the campaign year in one PIX selected for a player whose call showed its price', async () => {
    billingMocks.annual = true
    billingMocks.asaasCard = true
    billingMocks.promos = blackFridayRows()
    const onSubscribe = vi.fn()
    const onCheckoutPlan = vi.fn()
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    render(
      <AuthCtx.Provider value={authValue()}>
        <Benefits onBack={() => {}} onSubscribe={onSubscribe} onCheckoutPlan={onCheckoutPlan} surface="header" promised="black-friday" />
      </AuthCtx.Provider>,
    )
    await campaignRows()
    const radios = within(memberPlans()).getAllByRole('radio')
    // Same list, same order: the year in one PIX is the selected plan, at the price of the call.
    expect(radios.map((radio) => radio.getAttribute('data-plan'))).toEqual(['pix-recurring', 'annual', 'pix-annual', 'monthly', 'pix'])
    expect(radios.map((radio) => radio.getAttribute('aria-checked'))).toEqual(['false', 'false', 'true', 'false', 'false'])
    expect(screen.queryByRole('button', { name: 'Assinar com PIX Automático · R$10 →' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Pagar R$59 no PIX →' }))
    expect(onCheckoutPlan.mock.calls).toEqual([[{ plan: 'black-2026-member-annual-pix' }]])
    expect(onSubscribe).not.toHaveBeenCalled()
    expect(ctaClicks(gtag).at(-1)).toEqual(expect.objectContaining({ action: 'black_friday_cta', plan: 'black-2026-member-annual-pix', preselected: true }))

    // The year on the card is the row above, sold by its own plan key (#101).
    fireEvent.click(within(memberPlans()).getByRole('radio', { name: /Anual \(cartão\)/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Assinar anual · de R$90 por R$59 →' }))
    expect(onCheckoutPlan.mock.calls.at(-1)).toEqual([{ plan: 'black-2026-member-annual-card' }])
    expect(ctaClicks(gtag).at(-1)).toEqual(expect.objectContaining({ plan: 'black-2026-member-annual-card', preselected: false }))
  })

  it('opens on the year in one PIX after such a call where the card rail is off, and on PIX Automático once the year is gone', async () => {
    billingMocks.annual = true
    billingMocks.promos = blackFridayRows()
    const pixOnly = render(
      <AuthCtx.Provider value={authValue()}>
        <Benefits onBack={() => {}} onSubscribe={() => {}} onCheckoutPlan={() => {}} surface="black-friday" promised="black-friday" />
      </AuthCtx.Provider>,
    )
    await campaignRows()
    expect(within(memberPlans()).getAllByRole('radio').map((radio) => `${radio.getAttribute('data-plan')}:${radio.getAttribute('aria-checked')}`))
      .toEqual(['pix-recurring:false', 'pix-annual:true', 'annual:false', 'monthly:false', 'pix:false'])
    expect(screen.getByRole('button', { name: 'Pagar R$59 no PIX →' })).toBeTruthy()
    pixOnly.unmount()

    // The account already bought the year: the list holds no campaign plan, and the page opens as ever.
    billingMocks.asaasCard = true
    billingMocks.promos = blackFridayRows({ eligible: false })
    render(
      <AuthCtx.Provider value={authValue()}>
        <Benefits onBack={() => {}} onSubscribe={() => {}} onCheckoutPlan={() => {}} surface="header" promised="black-friday" />
      </AuthCtx.Provider>,
    )
    await offerCard('[data-offer="patron-annual"]')
    expect(document.querySelector('.member-plan.is-campaign')).toBeNull()
    expect(within(memberPlans()).getAllByRole('radio').map((radio) => radio.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false', 'false'])
    expect(screen.getByRole('button', { name: 'Assinar com PIX Automático · R$10 →' })).toBeTruthy()
  })

  it('keeps the regular annual plan when the account cannot take the offer or the card rail is off', async () => {
    billingMocks.annual = true
    billingMocks.asaasCard = true
    billingMocks.promos = blackFridayRows({ eligible: false })
    const bought = renderPage()
    // The Patrono year of the campaign is on the page: the offer status was read.
    await offerCard('[data-offer="patron-annual"]')
    expect(document.querySelector('.member-plan.is-campaign')).toBeNull()
    expect(document.querySelector('.benefits-campaign')).toBeNull()
    fireEvent.click(within(memberPlans()).getByRole('radio', { name: /Anual/ }))
    expect(screen.getByRole('button', { name: 'Assinar anual · R$90 →' })).toBeTruthy()
    expect(document.querySelector('[data-offer="member-annual"]')).toBeNull()
    bought.unmount()

    // Without the card rail the campaign sells the year in one PIX only. That plan follows the
    // plan the page opens on, and the yearly card plan keeps its price.
    billingMocks.asaasCard = false
    billingMocks.promos = blackFridayRows()
    const { onCheckoutPlan } = renderPage()
    await campaignRows()
    const radios = within(memberPlans()).getAllByRole('radio')
    expect(radios.map((radio) => radio.getAttribute('data-plan'))).toEqual(['pix-recurring', 'pix-annual', 'annual', 'monthly', 'pix'])
    expect(radios.map((radio) => radio.classList.contains('is-campaign'))).toEqual([false, true, false, false, false])
    fireEvent.click(within(memberPlans()).getByRole('radio', { name: /Anual \(cartão\)/ }))
    expect(screen.getByRole('button', { name: 'Assinar anual · R$90 →' })).toBeTruthy()
    fireEvent.click(within(memberPlans()).getByRole('radio', { name: /Anual no PIX/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Pagar R$59 no PIX →' }))
    expect(onCheckoutPlan.mock.calls).toEqual([[{ plan: 'black-2026-member-annual-pix' }]])
  })

  it('lists the campaign years in the one plan picker of a visitor, with no band above the plans', async () => {
    billingMocks.annual = true
    billingMocks.asaasCard = true
    // A visitor has no answer from the server: the page applies the offer rules itself.
    billingMocks.promos = blackFridayRows({ eligible: null })
    const { container } = renderPage({ userId: null, email: null, isRegistered: false })
    await campaignRows()

    // One list of member plans. The only band of the campaign is the Patrono one, in its section.
    expect(screen.getAllByRole('radiogroup')).toHaveLength(1)
    expect(container.querySelectorAll('.member-plans')).toHaveLength(1)
    expect(container.querySelectorAll('#patrono-panel .black-friday-band.is-compact')).toHaveLength(1)
    expect([...container.querySelectorAll('.black-friday-band')].filter((band) => !band.closest('#patrono-panel'))).toEqual([])
    expect(container.querySelector('[data-offer="member-annual"]')).toBeNull()

    const radios = within(memberPlans()).getAllByRole('radio')
    const column = (read: (radio: HTMLElement) => string | null | undefined) => radios.map((radio) => read(radio) ?? null)
    expect(column((radio) => radio.getAttribute('data-plan'))).toEqual(['pix-recurring', 'annual', 'pix-annual', 'monthly', 'pix'])
    expect(column((radio) => radio.querySelector('strong')?.textContent)).toEqual(['PIX Automático', 'Anual (cartão)', 'Anual no PIX', 'Mensal (cartão)', 'PIX avulso'])
    // The campaign does not change the plan the page opens on.
    expect(column((radio) => radio.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false', 'false', 'false'])
    expect(screen.getByRole('button', { name: 'Assinar com PIX Automático · R$10 →' })).toBeTruthy()
    expect(radios.map((radio) => radio.classList.contains('is-campaign'))).toEqual([false, true, true, false, false])
    expect(column((radio) => radio.querySelector('.member-plan-tag')?.textContent)).toEqual([null, 'Black Friday', 'Black Friday', null, null])
    expect(column((radio) => radio.querySelector('.member-plan-was')?.textContent)).toEqual([null, 'R$90', 'R$90', null, null])
    expect(column((radio) => radio.querySelector('.member-plan-price b')?.textContent)).toEqual(['R$10', 'R$59', 'R$59', 'R$10', 'R$12'])
    expect(column((radio) => radio.querySelector('.member-plan-detail')?.textContent).slice(1, 3))
      .toEqual(['cartão · 1º ano, depois R$90/ano', '1 ano · pagamento único · não renova'])

    // Under the plans: the name of the campaign, its countdown and until when the prices hold.
    const campaign = container.querySelector<HTMLElement>('.benefits-plan-card .benefits-campaign')!
    expect(campaign.querySelector('.benefits-campaign-clock')?.textContent).toMatch(/^Black Friday 38-0 · termina em [12]d \d\d:\d\d:\d\d$/)
    expect(campaign.querySelector('.black-friday-deadline')?.textContent).toMatch(/^Até .+ \(Brasília\)\. Preços em reais, só no site\.$/)
  })

  it('sells each campaign year by its own plan key, and every other plan by its intent', async () => {
    billingMocks.annual = true
    billingMocks.asaasCard = true
    billingMocks.promos = blackFridayRows()
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    const onSubscribe = vi.fn()
    const onCheckoutPlan = vi.fn()
    render(
      <AuthCtx.Provider value={authValue()}>
        <Benefits onBack={() => {}} onSubscribe={onSubscribe} onCheckoutPlan={onCheckoutPlan} />
      </AuthCtx.Provider>,
    )
    await campaignRows()
    const pick = (name: RegExp) => fireEvent.click(within(memberPlans()).getByRole('radio', { name }))

    pick(/Anual \(cartão\)/)
    fireEvent.click(screen.getByRole('button', { name: 'Assinar anual · de R$90 por R$59 →' }))
    pick(/Anual no PIX/)
    expect(screen.getByText('PIX · 1 ano, pagamento único · não renova sozinho')).toBeTruthy()
    const pixYear = screen.getByRole('button', { name: 'Pagar R$59 no PIX →' })
    expect(pixYear.classList.contains('benefits-cta')).toBe(true)
    fireEvent.click(pixYear)

    expect(onCheckoutPlan.mock.calls).toEqual([
      [{ plan: 'black-2026-member-annual-card' }],
      [{ plan: 'black-2026-member-annual-pix' }],
    ])
    expect(onSubscribe).not.toHaveBeenCalled()
    const campaignClick = { surface: 'benefits', action: 'black_friday_cta', cycle: 'annual', preselected: false, offer_version: 'two-tier-1d' }
    expect(ctaClicks(gtag)).toEqual([
      expect.objectContaining({ ...campaignClick, plan: 'black-2026-member-annual-card', method: 'card' }),
      expect.objectContaining({ ...campaignClick, plan: 'black-2026-member-annual-pix', method: 'pix' }),
    ])

    // The plans the campaign does not touch keep their prices and go to the checkout by intent.
    for (const [name, button, intent] of [
      [/PIX Automático/, 'Assinar com PIX Automático · R$10 →', { method: 'pix-recurring', cycle: 'monthly' }],
      [/Mensal \(cartão\)/, 'Assinar mensal · R$10 →', { method: 'card', cycle: 'monthly' }],
      [/PIX avulso/, 'Pagar R$12 no PIX →', { method: 'pix', cycle: 'monthly' }],
    ] as const) {
      pick(name)
      fireEvent.click(screen.getByRole('button', { name: button }))
      expect(onSubscribe).toHaveBeenLastCalledWith(intent)
    }
    expect(onSubscribe).toHaveBeenCalledTimes(3)
    expect(onCheckoutPlan).toHaveBeenCalledTimes(2)
    expect(ctaClicks(gtag).slice(2).map((click) => click.action)).toEqual(['subscribe', 'subscribe', 'subscribe'])
  })

  it.each([
    ['the server lists no campaign', () => []],
    ['the window of the campaign is closed', () => blackFridayRows().map((row) => ({ ...row, active: false }))],
  ] as const)('lists the regular plans, with no campaign row and no countdown, while %s', async (_case, rows) => {
    billingMocks.annual = true
    billingMocks.asaasCard = true
    billingMocks.promos = rows()
    const { container } = renderPage()
    await settle()

    const radios = within(memberPlans()).getAllByRole('radio')
    expect(radios.map((radio) => radio.getAttribute('data-plan'))).toEqual(['pix-recurring', 'annual', 'monthly', 'pix'])
    expect(container.querySelector('.member-plan.is-campaign')).toBeNull()
    expect(container.querySelector('.member-plan-was')).toBeNull()
    expect(container.querySelector('.benefits-campaign')).toBeNull()
    expect(container.querySelector('.black-friday-band')).toBeNull()
    expect(container.textContent).not.toMatch(/black friday/i)
    expect(foldButton(PATRON_FOLD).querySelector('.benefits-fold-aside')?.textContent).toBe('R$30/mês')

    const annual = radios[1]
    expect(annual.querySelector('.member-plan-price')?.textContent).toBe('R$90/ano')
    expect(within(annual).getByText('3 meses grátis')).toBeTruthy()
    fireEvent.click(annual)
    expect(screen.getByRole('button', { name: 'Assinar anual · R$90 →' }).querySelector('s')).toBeNull()
  })

  it('sells no campaign plan on a host that cannot open a checkout by plan key', async () => {
    billingMocks.annual = true
    billingMocks.asaasCard = true
    billingMocks.promos = blackFridayRows()
    const onSubscribe = vi.fn()
    const { container } = render(
      <AuthCtx.Provider value={authValue()}>
        <Benefits onBack={() => {}} onSubscribe={onSubscribe} />
      </AuthCtx.Provider>,
    )
    await settle()

    expect(container.querySelector('.member-plan.is-campaign')).toBeNull()
    expect(container.querySelector('.benefits-campaign')).toBeNull()
    expect(container.querySelector('.black-friday-band')).toBeNull()
    // The yearly plan is the regular one, which this host can sell by its intent.
    fireEvent.click(within(memberPlans()).getByRole('radio', { name: /Anual/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Assinar anual · R$90 →' }))
    expect(onSubscribe).toHaveBeenLastCalledWith({ method: 'card', cycle: 'annual' })
  })

  it.each([
    ['en', ['PIX Automático', 'Yearly (card)', 'Yearly by PIX', 'Monthly (card)', 'One-time PIX'], 'Subscribe yearly · was R$90, now R$59 →', 'Pay R$59 with PIX →', 'ends in',
      'Patron: back the game', 'Black Friday R$179 for the first year', 'Gift a friend', '30 days by PIX'],
    ['es', ['PIX Automático', 'Anual (tarjeta)', 'Anual con PIX', 'Mensual (tarjeta)', 'PIX por única vez'], 'Suscribirse anual · antes R$90, ahora R$59 →', 'Pagar R$59 con PIX →', 'termina en',
      'Patrono: banca el juego', 'Black Friday R$179 el 1.er año', 'Regalar a un amigo', '30 días por PIX'],
  ] as const)('names the campaign plans and the folded sections in %s', async (lang, names, cardButton, pixButton, clock, patronTitle, patronAside, giftTitle, giftAside) => {
    setLang(lang)
    billingMocks.annual = true
    billingMocks.asaasCard = true
    billingMocks.promos = blackFridayRows()
    const { container } = renderPage()
    const [cardYear, pixYear] = await campaignRows()

    expect([...container.querySelectorAll('.member-plan strong')].map((name) => name.textContent)).toEqual(names)
    fireEvent.click(cardYear)
    expect(screen.getByRole('button', { name: cardButton })).toBeTruthy()
    fireEvent.click(pixYear)
    expect(screen.getByRole('button', { name: pixButton })).toBeTruthy()
    expect(container.querySelector('.benefits-campaign-clock')?.textContent).toContain(`Black Friday 38-0 · ${clock} `)
    expect(foldButton(patronTitle).querySelector('.benefits-fold-aside')?.textContent).toBe(patronAside)
    expect(foldButton(giftTitle).querySelector('.benefits-fold-aside')?.textContent).toBe(giftAside)
  })

  it('sells the Patrono year of the campaign inside the Patrono section, by card and by Pix', async () => {
    billingMocks.annual = true
    billingMocks.asaasCard = true
    billingMocks.promos = blackFridayRows()
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    const { onCheckoutPlan } = renderPage()
    const offer = await offerCard('#patrono-panel .black-friday-band.is-compact [data-offer="patron-annual"]')
    const band = offer.closest<HTMLElement>('.black-friday-band')!

    // The closed section says the campaign price next to its title.
    expect(foldButton(PATRON_FOLD).querySelector('.benefits-fold-aside')?.textContent).toBe('Black Friday R$179 no 1º ano')
    expect([...band.querySelectorAll('[data-offer]')].map((card) => card.getAttribute('data-offer'))).toEqual(['patron-annual'])
    expect(priceOf(offer)).toEqual(['R$360', 'R$179'])
    // The section has its title: the band adds no headline of its own.
    expect(band.querySelector('h2')).toBeNull()
    expect(within(offer).queryByRole('button', { name: 'Cartão' })).toBeNull()

    openFold(PATRON_FOLD)
    fireEvent.click(within(offer).getByRole('button', { name: 'Cartão' }))
    fireEvent.click(within(offer).getByRole('button', { name: 'Pix' }))
    expect(onCheckoutPlan.mock.calls).toEqual([
      [{ plan: 'black-2026-patron-annual-card' }],
      [{ plan: 'black-2026-patron-annual-pix' }],
    ])
    expect(ctaClicks(gtag).filter((click) => click.action === 'black_friday').map((click) => click.plan))
      .toEqual(['black-2026-patron-annual-card', 'black-2026-patron-annual-pix'])
  })

  it('offers a monthly member the campaign year in the card that says the account is in, by card and by Pix', async () => {
    billingMocks.annual = true
    billingMocks.asaasCard = true
    billingMocks.promos = blackFridayRows()
    const paidUntil = new Date(Date.now() + 20 * 86_400_000).toISOString()
    const { container, onCheckoutPlan } = renderPage({ paid: true, subscriptionActive: true, provider: 'asaas', paidUntil })
    const offer = await offerCard('.benefits-plan-owned .black-friday-band.is-compact [data-offer="member-annual"]')

    // A member has no plan picker, so the year has no row to sit on.
    expect(screen.getByText('Você já é do clube.')).toBeTruthy()
    expect(screen.queryByRole('radiogroup', { name: 'Planos de membro' })).toBeNull()
    expect(container.querySelector('.benefits-campaign')).toBeNull()
    expect(container.querySelectorAll('[data-offer="member-annual"]')).toHaveLength(1)
    expect(priceOf(offer)).toEqual(['R$90', 'R$59'])
    // The subscription the member pays now ends with the purchase, and the band says so.
    expect(offer.closest('.black-friday-band')?.querySelector('.black-friday-subscriber')?.textContent)
      .toContain('a assinatura anterior é encerrada, sem cobrança dupla.')
    // The Patrono year of the campaign stays in the Patrono section.
    expect(container.querySelector('#patrono-panel .black-friday-band.is-compact [data-offer="patron-annual"]')).toBeTruthy()

    fireEvent.click(within(offer).getByRole('button', { name: 'Cartão' }))
    fireEvent.click(within(offer).getByRole('button', { name: 'Pix' }))
    expect(onCheckoutPlan.mock.calls).toEqual([
      [{ plan: 'black-2026-member-annual-card' }],
      [{ plan: 'black-2026-member-annual-pix' }],
    ])
  })

  it.each(['light', 'dark'])('keeps the look of the campaign inside the member card and the Patrono section in %s mode, and their own text as it was', async (theme) => {
    billingMocks.annual = true
    billingMocks.asaasCard = true
    billingMocks.promos = blackFridayRows()
    document.documentElement.dataset.theme = theme
    const references: Element[] = []
    try {
      const paidUntil = new Date(Date.now() + 20 * 86_400_000).toISOString()
      const { container } = renderPage({ paid: true, subscriptionActive: true, provider: 'asaas', paidUntil })
      await offerCard('.benefits-owned [data-offer="member-annual"]')
      await offerCard('.benefits-honest [data-offer="patron-annual"]')
      const bands = ['.benefits-owned', '.benefits-honest'].map((section) => {
        const band = container.querySelector(`${section} .black-friday-band`)!
        // The same band with no section around it: only its own styles reach it.
        const reference = document.body.appendChild(band.cloneNode(true) as Element)
        references.push(reference)
        return { section, band, reference }
      })
      const styles = ['src/index.css', 'src/components/BlackFridayBand.css', 'src/screens/Benefits.css']
        .map((path) => readFileSync(resolve(process.cwd(), path), 'utf8'))

      for (const width of [390, 1440]) {
        const css = createCssResolver(styles, { width })
        const declared = (node: Element) => Object.fromEntries([...css.winners(node)].map(([property, winner]) => [property, winner.value]))
        for (const { section, band, reference } of bands) {
          for (const text of ['.black-friday-kicker', '.black-friday-clock', 'h3', '.black-friday-price', 's', 'b', '.black-friday-price span', '.black-friday-notes', '.black-friday-subscriber', '.black-friday-deadline']) {
            const node = band.querySelector(text)!
            const where = `${section} ${text}`
            let behind = node
            while (css.background(behind).color.a === 0) behind = behind.parentElement!
            expect(contrastRatio(css.textColor(node), css.background(behind).color), where).toBeGreaterThanOrEqual(4.5)
            expect(declared(node), where).toEqual(declared(reference.querySelector(text)!))
          }
        }
        expect(declared(container.querySelector('.benefits-owned > h3')!)).toMatchObject({ margin: '0', font: "400 26px/1.05 'Anton', sans-serif", 'text-transform': 'uppercase' })
        expect(declared(container.querySelector('.benefits-owned > p')!)).toMatchObject({ margin: '0', 'font-size': '15px', 'line-height': '1.45', color: 'var(--ink-soft)' })
        expect(declared(container.querySelector('.benefits-honest > p:not(.benefits-kicker)')!)).toMatchObject({ margin: '0', 'font-size': '16px', 'line-height': '1.6', color: 'var(--ink-soft)' })
      }
    } finally {
      for (const reference of references) reference.remove()
      delete document.documentElement.dataset.theme
    }
  })
})

// The Patrono tier and the gift form of the website are folded behind their titles: the page of a
// visitor ends after the member pitch, and each section is one tap away. A paying member came for
// the Patrono tier, so that section is open for them.
describe('the folded Patrono and gift sections of the website', () => {
  const sectionsOpened = (gtag: ReturnType<typeof vi.fn>) => ctaClicks(gtag).filter((click) => click.action === 'open_section')

  it('keeps both closed for a visitor, with what each sells next to its title, and opens each on a click', () => {
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    const { container } = renderPage({ userId: null, email: null, isRegistered: false })
    const patron = foldButton(PATRON_FOLD)
    const gift = foldButton(GIFT_FOLD)

    expect(container.querySelector('section#patrono.benefits-fold h2')?.contains(patron)).toBe(true)
    expect(container.querySelector('section#presentear.benefits-fold h2')?.contains(gift)).toBe(true)
    expect([patron, gift].map((button) => button.getAttribute('aria-controls'))).toEqual(['patrono-panel', 'presentear-panel'])
    expect([patron, gift].map((button) => button.getAttribute('aria-expanded'))).toEqual(['false', 'false'])
    expect([foldPanel('patrono').hidden, foldPanel('presentear').hidden]).toEqual([true, true])
    expect(patron.querySelector('.benefits-fold-aside')?.textContent).toBe('R$30/mês')
    expect(gift.querySelector('.benefits-fold-aside')?.textContent).toBe('30 dias no PIX')
    // The content of a closed section is in the page, out of reach.
    expect(foldPanel('patrono').querySelector('.plan-card-patron')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Patrono' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Virar Patrono/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Presentear Membro/ })).toBeNull()
    expect(sectionsOpened(gtag)).toEqual([])

    fireEvent.click(patron)
    expect([patron, gift].map((button) => button.getAttribute('aria-expanded'))).toEqual(['true', 'false'])
    expect([foldPanel('patrono').hidden, foldPanel('presentear').hidden]).toEqual([false, true])
    expect(screen.getByRole('heading', { name: 'Patrono' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Virar Patrono · R$30/mês' })).toBeTruthy()

    fireEvent.click(gift)
    expect([foldPanel('patrono').hidden, foldPanel('presentear').hidden]).toEqual([false, false])
    expect(screen.getByRole('button', { name: /Presentear Membro · R\$12/ })).toBeTruthy()
    expect(sectionsOpened(gtag)).toEqual([
      expect.objectContaining({ surface: 'benefits', section: 'patron', offer_version: 'two-tier-1d' }),
      expect.objectContaining({ surface: 'benefits', section: 'gift', offer_version: 'two-tier-1d' }),
    ])

    // A second click folds the section again. Only an opening is an event.
    fireEvent.click(patron)
    expect(patron.getAttribute('aria-expanded')).toBe('false')
    expect(foldPanel('patrono').hidden).toBe(true)
    expect(screen.queryByRole('heading', { name: 'Patrono' })).toBeNull()
    expect(sectionsOpened(gtag)).toHaveLength(2)
  })

  it('keeps a gift form half filled while its section is closed', () => {
    renderPage()
    openFold(GIFT_FOLD)
    fireEvent.change(screen.getByPlaceholderText('38zero.com.br/u/craque-10'), { target: { value: '/u/amigo-9' } })
    fireEvent.click(foldButton(GIFT_FOLD))
    expect(foldPanel('presentear').hidden).toBe(true)

    openFold(GIFT_FOLD)
    expect((screen.getByPlaceholderText('38zero.com.br/u/craque-10') as HTMLInputElement).value).toBe('/u/amigo-9')
  })

  it('opens the Patrono section for a paying member, and leaves the gift closed', () => {
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    const paidUntil = new Date(Date.now() + 20 * 86_400_000).toISOString()
    renderPage({ paid: true, subscriptionActive: true, paidUntil })

    expect(foldButton(PATRON_FOLD).getAttribute('aria-expanded')).toBe('true')
    expect(foldPanel('patrono').hidden).toBe(false)
    expect(screen.getByRole('button', { name: 'Virar Patrono · R$30/mês' })).toBeTruthy()
    expect(foldButton(GIFT_FOLD).getAttribute('aria-expanded')).toBe('false')
    expect(foldPanel('presentear').hidden).toBe(true)
    // The page opened it, not the player.
    expect(sectionsOpened(gtag)).toEqual([])

    fireEvent.click(foldButton(PATRON_FOLD))
    expect(foldButton(PATRON_FOLD).getAttribute('aria-expanded')).toBe('false')
    expect(foldPanel('patrono').hidden).toBe(true)
  })

  it('opens the Patrono section from the link of the plan card and scrolls to it', async () => {
    const scrolled: Element[] = []
    Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: function (this: Element) { scrolled.push(this) },
    })
    try {
      const { container } = renderPage()
      expect(foldButton(PATRON_FOLD).getAttribute('aria-expanded')).toBe('false')

      fireEvent.click(screen.getByRole('button', { name: /Quer apoiar mais o projeto\?.*Patrono · R\$30\/mês →/ }))
      expect(foldButton(PATRON_FOLD).getAttribute('aria-expanded')).toBe('true')
      expect(foldPanel('patrono').hidden).toBe(false)
      expect(screen.getByRole('button', { name: 'Virar Patrono · R$30/mês' })).toBeTruthy()
      await waitFor(() => expect(scrolled).toEqual([container.querySelector('section#patrono')]))
    } finally {
      delete (window.HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView
    }
  })
})

// A call for the Patrono tier (a Patrono lock of the profile customizer, the room card of a Patrono)
// opens the page by a surface that starts with `patron_`: the page lands on the Patrono section. The
// scroll runs inside requestAnimationFrame and jsdom has no scrollIntoView, so each test installs one.
describe('a call for the Patrono tier lands on the Patrono section', () => {
  const visitor = { userId: null, email: null, isRegistered: false } as const

  /** Runs the test with a scrollIntoView that notes what was brought into view. */
  async function withScroll(run: (scrolled: Element[]) => Promise<void>) {
    const scrolled: Element[] = []
    Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: function (this: Element) { scrolled.push(this) },
    })
    try {
      await run(scrolled)
    } finally {
      delete (window.HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView
    }
  }

  /** Lets the frames the page asked for run. */
  async function frames() {
    for (let i = 0; i < 3; i++) {
      await act(async () => { await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve())) })
    }
  }

  it.each(['patron_customizer_lock', 'patron_season_frames', 'patron_room_card', 'patron_account_drawer'])('opens the section for a visitor who came by %s, scrolls to it once and focuses its title', async (surface) => {
    await withScroll(async (scrolled) => {
      const gtag = vi.fn()
      ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
      const { container, rerender, onCheckoutPlan } = renderPage(visitor, vi.fn(), surface)

      expect(foldButton(PATRON_FOLD).getAttribute('aria-expanded')).toBe('true')
      expect(foldPanel('patrono').hidden).toBe(false)
      expect(screen.getByRole('button', { name: 'Virar Patrono · R$30/mês' })).toBeTruthy()
      // The gift stays folded, and the member pitch of the page is the default one.
      expect(foldButton(GIFT_FOLD).getAttribute('aria-expanded')).toBe('false')
      expect(screen.getByRole('button', { name: 'Assinar com PIX Automático · R$10 →' })).toBeTruthy()

      await waitFor(() => expect(scrolled).toEqual([container.querySelector('section#patrono')]))
      expect(document.activeElement).toBe(foldButton(PATRON_FOLD))
      // The page opened the section, not the player; the page view carries the call.
      expect(ctaClicks(gtag).filter((click) => click.action === 'open_section')).toEqual([])
      expect(gtag).toHaveBeenCalledWith('event', 'membership_offer_viewed', expect.objectContaining({ surface, offer_variant: 'default' }))

      // Once per opening: a section that leaves the page and comes back (the account's store
      // subscription was read late, then ended) does not pull the page to it again.
      const page = (account: Partial<AuthValue>) => (
        <AuthCtx.Provider value={authValue(account)}>
          <Benefits onBack={() => {}} onSubscribe={() => {}} onCheckoutPlan={onCheckoutPlan} surface={surface} />
        </AuthCtx.Provider>
      )
      rerender(page({ ...visitor, storeSubscriptionRenews: true }))
      expect(container.querySelector('#patrono')).toBeNull()
      rerender(page(visitor))
      expect(container.querySelector('#patrono')).toBeTruthy()
      await frames()
      expect(scrolled).toHaveLength(1)
    })
  })

  it('lets the player fold the section again and does not bring it back', async () => {
    await withScroll(async (scrolled) => {
      renderPage(visitor, vi.fn(), 'patron_room_card')
      await waitFor(() => expect(scrolled).toHaveLength(1))

      fireEvent.click(foldButton(PATRON_FOLD))
      expect(foldButton(PATRON_FOLD).getAttribute('aria-expanded')).toBe('false')
      expect(foldPanel('patrono').hidden).toBe(true)
      await frames()
      expect(scrolled).toHaveLength(1)
      openFold(PATRON_FOLD)
      expect(foldPanel('patrono').hidden).toBe(false)
    })
  })

  it.each([null, 'header', 'benefits', 'multiplayer_gift', 'multiplayer_private_room', 'black-friday', 'my_patron_call'])('keeps the section of a visitor closed and the page at its top for the surface %s', async (surface) => {
    await withScroll(async (scrolled) => {
      renderPage(visitor, vi.fn(), surface)
      await frames()

      expect(foldButton(PATRON_FOLD).getAttribute('aria-expanded')).toBe('false')
      expect(foldPanel('patrono').hidden).toBe(true)
      expect(scrolled).toEqual([])
      expect(document.activeElement).toBe(document.body)
    })
  })

  it('keeps the page of a member as it was for any other surface: open section, no scroll', async () => {
    await withScroll(async (scrolled) => {
      renderPage({ paid: true, subscriptionActive: true, paidUntil: new Date(Date.now() + 20 * 86_400_000).toISOString() }, vi.fn(), 'header')
      await frames()

      expect(foldButton(PATRON_FOLD).getAttribute('aria-expanded')).toBe('true')
      expect(scrolled).toEqual([])
      expect(document.activeElement).toBe(document.body)
    })
  })

  it('scrolls to the Patrono section of the iOS app, which has no fold', async () => {
    nativeBillingMocks.configured = true
    nativeBillingMocks.patronConfigured = true
    await withScroll(async (scrolled) => {
      const { container } = renderPage({}, vi.fn(), 'patron_customizer_lock')

      await waitFor(() => expect(scrolled).toEqual([container.querySelector('section#patrono.benefits-patron')]))
      expect(container.querySelector('.benefits-fold')).toBeNull()
      expect(document.activeElement).toBe(document.body)
    })
  })

  it('opens a page without a Patrono section as it is: nothing to scroll to', async () => {
    await withScroll(async (scrolled) => {
      // The website of an account whose store subscription still renews sells it no Patrono.
      const { container } = renderPage({ paid: true, provider: 'apple', subscriptionActive: true, storeSubscriptionRenews: true }, vi.fn(), 'patron_room_card')
      await frames()

      expect(container.querySelector('#patrono')).toBeNull()
      expect(screen.getByText('Você já é do clube.')).toBeTruthy()
      expect(scrolled).toEqual([])
    })
  })
})

// Outside Brazil the page sells the same Black Friday window in US dollars, by card on Stripe. The
// member year is a yearly plan the campaign adds to the picker, next to the monthly Stripe plan; the
// Patrono offers sit in the Patrono section. The Brazilian yearly Patrono stays Brazilian.
// `patron_card_viewed`: the Patrono tier sold once in 58 days and nothing said how many players had
// seen its card. The page loading is not the card being seen: on the website the card waits in a
// folded section, where it has no box.
describe('the Patrono card seen on the plans page', () => {
  /** The browser's observer, reporting only when the test says the page was laid out or scrolled. */
  class PageObserver {
    static all: PageObserver[] = []
    readonly targets = new Set<Element>()
    constructor(readonly callback: IntersectionObserverCallback, readonly options?: IntersectionObserverInit) {
      PageObserver.all.push(this)
    }
    observe(target: Element) { this.targets.add(target) }
    unobserve(target: Element) { this.targets.delete(target) }
    disconnect() { this.targets.clear() }
    takeRecords() { return [] }
  }

  /**
   * What a browser reports after a layout or a scroll that leaves `ratio` of each watched box in a
   * viewport `viewport` px tall. A box inside a `hidden` panel does not exist, wherever the page is.
   */
  function scrolled(ratio: number, box = { height: 600, viewport: 800 }) {
    act(() => {
      for (const observer of PageObserver.all) {
        const entries = [...observer.targets].map((target) => {
          const shown = target.closest('[hidden]') ? 0 : ratio
          return {
            target,
            isIntersecting: shown > 0,
            intersectionRatio: shown,
            intersectionRect: { height: box.height * shown },
            rootBounds: { height: box.viewport },
          } as IntersectionObserverEntry
        })
        if (entries.length) observer.callback(entries, observer as unknown as IntersectionObserver)
      }
    })
  }

  function listen() {
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    return () => gtag.mock.calls.filter(([, name]) => name === 'patron_card_viewed').map(([, , payload]) => payload)
  }

  /** The elements the page asked the browser to watch. */
  const watched = () => PageObserver.all.flatMap((observer) => [...observer.targets])

  beforeEach(() => {
    PageObserver.all = []
    vi.stubGlobal('IntersectionObserver', PageObserver)
  })
  afterEach(() => { vi.unstubAllGlobals() })

  it('is sent once, when the fold is open and half of the card is on screen', () => {
    const seen = listen()
    const { container } = renderPage()
    const card = container.querySelector('#patrono-panel .plan-card-patron')

    expect(card).toBeTruthy()
    expect(watched()).toEqual([card])
    expect(PageObserver.all[0].options?.threshold).toContain(0.5)
    // The page loaded and the visitor scrolled over the closed section: the card has no box.
    scrolled(0)
    scrolled(1)
    expect(seen()).toEqual([])

    openFold(PATRON_FOLD)
    // Open, with the card below the screen, then a third of it showing.
    scrolled(0)
    scrolled(0.3)
    expect(seen()).toEqual([])

    scrolled(0.5)
    expect(seen()).toEqual([expect.objectContaining({ surface: 'benefits', offer_version: 'two-tier-1d', member: false, patron: false })])
    // The page stops watching. Scrolling away and back, or folding and opening, is not a second sight.
    expect(watched()).toEqual([])
    scrolled(0)
    scrolled(1)
    fireEvent.click(foldButton(PATRON_FOLD))
    openFold(PATRON_FOLD)
    scrolled(1)
    expect(seen()).toHaveLength(1)
  })

  it('counts each visit to the page, and says who saw the card', () => {
    const seen = listen()
    // The Patrono section opens by itself for a member.
    const first = renderPage({ paid: true, paidUntil: new Date(Date.now() + 20 * 86_400_000).toISOString() })
    scrolled(0.8)
    expect(seen()).toEqual([expect.objectContaining({ surface: 'benefits', member: true, patron: false })])

    first.unmount()
    expect(watched()).toEqual([])
    renderPage({ paid: true, patron: true })
    scrolled(0.8)
    expect(seen()).toEqual([
      expect.objectContaining({ member: true, patron: false }),
      expect.objectContaining({ member: true, patron: true }),
    ])
  })

  it('describes the account that is on the page when the card shows, not the one of the first paint', () => {
    const seen = listen()
    const onCheckoutPlan = vi.fn()
    const page = (account: Partial<AuthValue>) => (
      <AuthCtx.Provider value={authValue(account)}>
        <Benefits onBack={() => {}} onSubscribe={() => {}} onCheckoutPlan={onCheckoutPlan} surface={null} />
      </AuthCtx.Provider>
    )
    // The profile answers after the page is up: the visitor turns out to be a member.
    const { rerender } = render(page({ paidResolved: false }))
    rerender(page({ paid: true }))
    scrolled(0.8)

    expect(seen()).toEqual([expect.objectContaining({ member: true, patron: false })])
  })

  it('counts a card taller than two screens when it fills half of the screen', () => {
    const seen = listen()
    renderPage()
    openFold(PATRON_FOLD)

    // A quarter of a 1400 px card on a 720 px screen is 350 px: less than half of the screen.
    scrolled(0.25, { height: 1400, viewport: 720 })
    expect(seen()).toEqual([])
    // Four tenths of it is 560 px: the card will never show half of itself, and it is being read.
    scrolled(0.4, { height: 1400, viewport: 720 })
    expect(seen()).toHaveLength(1)
  })

  it('asks the browser for the crossings that reach a card of any height', () => {
    renderPage()
    const steps = [PageObserver.all[0].options?.threshold ?? []].flat()

    // The card entering and leaving the screen is reported too.
    expect(steps).toContain(0)
    // A card of N screens fills half of the screen while between 0.5/N and 1/N of it shows: the
    // browser must report a crossing inside that range, or the card is read and never counted.
    for (let screens = 1; screens <= 80; screens += 0.5) {
      const reported = steps.some((step) => step >= 0.5 / screens && step <= 1 / screens)
      expect(reported, `a card of ${screens} screens`).toBe(true)
    }
  })

  it('is sent from the plain Patrono section of the store apps too', async () => {
    nativeBillingMocks.configured = true
    nativeBillingMocks.patronConfigured = true
    const seen = listen()
    const { container } = renderPage()
    await screen.findByRole('button', { name: 'Virar Patrono · R$ 44,90/mês' })
    const card = container.querySelector('section#patrono.benefits-patron .plan-card-patron')

    expect(card).toBeTruthy()
    expect(container.querySelector('.benefits-fold')).toBeNull()
    expect(watched()).toEqual([card])
    scrolled(0)
    expect(seen()).toEqual([])
    scrolled(0.6)
    scrolled(1)
    expect(seen()).toEqual([expect.objectContaining({ surface: 'benefits', offer_version: 'two-tier-1d', member: false, patron: false })])
  })

  it('sends nothing, and breaks nothing, in a browser without IntersectionObserver', () => {
    vi.stubGlobal('IntersectionObserver', undefined)
    const seen = listen()
    const { unmount } = renderPage()

    openFold(PATRON_FOLD)
    expect(screen.getByRole('button', { name: 'Virar Patrono · R$30/mês' })).toBeTruthy()
    expect(seen()).toEqual([])
    expect(() => unmount()).not.toThrow()
    expect(seen()).toEqual([])
  })

  it('sends nothing when the browser refuses the observer', () => {
    vi.stubGlobal('IntersectionObserver', class { constructor() { throw new Error('refused') } })
    const seen = listen()
    renderPage()

    openFold(PATRON_FOLD)
    expect(screen.getByRole('button', { name: 'Virar Patrono · R$30/mês' })).toBeTruthy()
    expect(seen()).toEqual([])
  })
})

describe('Black Friday in US dollars on the plans page', () => {
  const usdRows = (overrides: Record<string, unknown> = {}) => {
    const window = { remaining: 999_000, startsAt: new Date(Date.now() - 3_600_000).toISOString(), endsAt: new Date(Date.now() + 2 * 86_400_000).toISOString(), active: true }
    return [
      { key: 'black-2026-member-annual', tier: 'member', amountBrl: 59, amountUsd: 29, renewalUsd: 45, ...window, ...overrides },
      { key: 'black-2026-patron-annual', tier: 'patron', amountBrl: 179, amountUsd: 89, renewalUsd: 180, ...window, ...overrides },
      { key: 'black-2026-patron-upgrade', tier: 'patron', amountBrl: 15, amountUsd: 7, renewalUsd: 15, ...window, ...overrides },
    ]
  }
  const offersShown = () => [...document.querySelectorAll('.benefits-page [data-offer]')].map((offer) => offer.getAttribute('data-offer'))

  beforeEach(() => {
    Object.assign(billingMocks, { brazil: false, pix: false, wooviPix: false, pixRecurring: false, patronCard: true, annual: false, stripeOffers: true })
    billingMocks.promos = usdRows()
  })

  it('keeps selling the campaign year where the page has no plan list to put it on', async () => {
    billingMocks.configured = false
    const { container, onCheckoutPlan } = renderPage({ userId: null, email: null, isRegistered: false })
    const year = await waitFor(() => {
      const offer = container.querySelector<HTMLElement>('.benefits-plan-card .black-friday-band.is-compact [data-offer="member-annual"]')
      expect(offer).toBeTruthy()
      return offer!
    })
    expect(screen.getByText('A assinatura não está disponível neste ambiente.')).toBeTruthy()
    expect(screen.queryByRole('radiogroup', { name: 'Planos de membro' })).toBeNull()
    expect([year.querySelector('s')?.textContent, year.querySelector('b')?.textContent]).toEqual(['US$45', 'US$29'])
    fireEvent.click(within(year).getByRole('button', { name: 'Cartão' }))
    expect(onCheckoutPlan).toHaveBeenCalledWith({ plan: 'black-2026-member-annual-usd' })
  })

  it('shows a visitor the two years in US$ and sends the chosen one to the checkout by its USD plan', async () => {
    const { container, onCheckoutPlan } = renderPage({ userId: null, email: null, isRegistered: false })
    // The member year is a plan of the picker, after the monthly plan the page opens on.
    await waitFor(() => expect(container.querySelector('.member-plan.is-campaign')).toBeTruthy())
    const radios = within(memberPlans()).getAllByRole('radio')
    expect(radios.map((radio) => radio.getAttribute('data-plan'))).toEqual(['monthly', 'annual'])
    expect(radios.map((radio) => radio.getAttribute('aria-checked'))).toEqual(['true', 'false'])
    expect(radios.map((radio) => radio.querySelector('strong')?.textContent)).toEqual(['Mensal', 'Anual'])
    expect(screen.getByRole('button', { name: 'Assinar mensal · US$5 →' })).toBeTruthy()
    const yearly = radios[1]
    expect(within(yearly).getByText('Black Friday')).toBeTruthy()
    expect([yearly.querySelector('.member-plan-was')?.textContent, yearly.querySelector('.member-plan-price b')?.textContent]).toEqual(['US$45', 'US$29'])
    expect(container.querySelector('.benefits-campaign .black-friday-deadline')?.textContent).toContain('Preços em dólares, só no site.')

    fireEvent.click(yearly)
    const cta = screen.getByRole('button', { name: 'Assinar anual · de US$45 por US$29 →' })
    expect(cta.textContent).toBe('Assinar anual · US$45 US$29 →')
    expect(screen.getByText('Cartão · US$29 no 1º ano, depois US$45/ano · cancela quando quiser')).toBeTruthy()
    const planCard = container.querySelector<HTMLElement>('.benefits-plan-card')!
    expect(planCard.textContent).not.toContain('R$')
    expect(planCard.textContent).not.toMatch(/pix/i)
    fireEvent.click(cta)

    // The Patrono year sells in the Patrono section, which says its price while closed.
    expect(offersShown()).toEqual(['patron-annual'])
    const band = container.querySelector<HTMLElement>('#patrono-panel .black-friday-band.is-compact')!
    const patron = band.querySelector<HTMLElement>('[data-offer="patron-annual"]')!
    expect(foldButton(PATRON_FOLD).querySelector('.benefits-fold-aside')?.textContent).toBe('Black Friday US$89 no 1º ano')
    expect([patron.querySelector('s')?.textContent, patron.querySelector('b')?.textContent]).toEqual(['US$180', 'US$89'])
    expect(patron.textContent).toContain('Cartão: depois, US$180/ano a partir do 2º ano. Cancela quando quiser.')
    expect(band.textContent).not.toContain('R$')
    expect(band.textContent).not.toMatch(/pix/i)
    expect(band.querySelector('.black-friday-subscriber')).toBeNull()
    openFold(PATRON_FOLD)
    fireEvent.click(within(patron).getByRole('button', { name: 'Cartão' }))
    expect(onCheckoutPlan.mock.calls).toEqual([[{ plan: 'black-2026-member-annual-usd' }], [{ plan: 'black-2026-patron-annual-usd' }]])

    // No Brazilian yearly Patrono: its card keeps the monthly Stripe price, with no cycle or rail choice.
    expect(screen.getByRole('button', { name: 'Virar Patrono · US$15/mês' })).toBeTruthy()
    expect(screen.queryByRole('radiogroup', { name: 'Período do Patrono' })).toBeNull()
    expect(screen.queryByRole('radiogroup', { name: 'Pagamento do Patrono' })).toBeNull()
  })

  it('names the yearly plan of the campaign in the language of the page', async () => {
    setLang('en')
    const { container } = renderPage()
    const yearly = await waitFor(() => {
      const row = container.querySelector<HTMLElement>('.member-plan.is-campaign')
      expect(row).not.toBeNull()
      return row!
    })

    expect([...container.querySelectorAll('.member-plan strong')].map((name) => name.textContent)).toEqual(['Monthly', 'Yearly'])
    fireEvent.click(yearly)
    expect(screen.getByRole('button', { name: 'Subscribe yearly · was US$45, now US$29 →' })).toBeTruthy()
    expect(container.querySelector('.benefits-campaign .black-friday-deadline')?.textContent).toContain('Prices in US dollars, website only.')
    expect(foldButton('Patron: back the game').querySelector('.benefits-fold-aside')?.textContent).toBe('Black Friday US$89 for the first year')
  })

  // The Patrono upgrade offer left the screens with the paid upgrade (owner's decision of 18/11). Its
  // row is still open in the answer of the server, with a USD price, and the page does not list it.
  it('offers a monthly Stripe member the two years and no upgrade, and says the previous subscription ends', async () => {
    const { onCheckoutPlan } = renderPage({ paid: true, provider: 'stripe', subscriptionActive: false, subscriptionCanceled: false })
    await waitFor(() => expect(offersShown()).toEqual(['member-annual', 'patron-annual']))
    expect(billingMocks.promos.map((row) => (row as { key: string }).key)).toContain('black-2026-patron-upgrade')
    expect(document.querySelector('.benefits-page [data-offer="patron-upgrade"]')).toBeNull()
    expect(document.querySelector('.benefits-page')?.textContent).not.toMatch(/US\$7|1º mês/)
    expect(document.querySelector('.black-friday-subscriber')?.textContent)
      .toBe('Já assina? Com o pagamento aprovado, a assinatura anterior é encerrada, sem cobrança dupla.')
    const year = document.querySelector<HTMLElement>('.benefits-page [data-offer="patron-annual"]')!
    fireEvent.click(within(year).getByRole('button', { name: 'Cartão' }))
    expect(onCheckoutPlan).toHaveBeenCalledWith({ plan: 'black-2026-patron-annual-usd' })
  })

  it('hides what the server refuses in USD for the account, and the whole band when nothing is left', async () => {
    billingMocks.promos = usdRows().map((row) => ({ ...row, eligible: true, eligibleUsd: row.key === 'black-2026-patron-annual' }))
    const one = renderPage({ paid: true, provider: 'stripe' })
    await waitFor(() => expect(offersShown()).toEqual(['patron-annual']))
    one.unmount()
    billingMocks.promos = usdRows({ eligible: true, eligibleUsd: false })
    renderPage({ paid: true, provider: 'stripe' })
    await act(async () => { await Promise.resolve() })
    expect(document.querySelector('.black-friday-band')).toBeNull()
  })

  it('shows nothing from rows without USD prices, and nothing inside the store apps', async () => {
    billingMocks.promos = usdRows({ amountUsd: null, renewalUsd: null })
    const old = renderPage()
    await act(async () => { await Promise.resolve() })
    expect(document.querySelector('.black-friday-band')).toBeNull()
    old.unmount()

    billingMocks.promos = usdRows()
    nativeBillingMocks.configured = true
    renderPage()
    await act(async () => { await Promise.resolve() })
    expect(document.querySelector('.black-friday-band')).toBeNull()
    expect(document.body.textContent).not.toContain('US$29')
  })
})

// Lead's decision B on t_ef74ae7d (triage t_34f9712e, item 4): on iOS, Benefícios sold the App Store
// Patrono ("Subir para Patrono · R$ 44,90/mês") to a member who already pays on the website. For that
// member it is a second subscription, not a switch: the website keeps charging, and the server only
// keeps the longer clock, which muddles a refund. Inside the apps that member gets, in place of the
// offer, the note of Minha assinatura: it names no browser, no site and no link (t_1d068815).
describe('the store builds sell no store Patrono on top of a website subscription', () => {
  const outsideNote = 'Sua assinatura foi feita fora do app, então o plano não pode ser mudado por aqui.'
  const paidUntil = () => new Date(Date.now() + 20 * 86_400_000).toISOString()
  // Every website rail that renews, as the profile reports it. Stripe sends no renewal flag, so a
  // paying Stripe account renews, as the server's rail says (membership_subscription_rail, 0118).
  const webRenewals = [
    ['an Asaas card', { provider: 'asaas', subscriptionActive: true }],
    ['PIX Automático', { provider: 'woovi', subscriptionActive: true }],
    ['a Stripe card', { provider: 'stripe', subscriptionActive: false }],
    ['an AbacatePay card', { provider: 'abacatepay', subscriptionActive: true }],
  ] as const

  /** Lets the store prices load before the checks. */
  async function settle() {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  }

  beforeEach(() => {
    nativeBillingMocks.configured = true
  })

  it.each(webRenewals)('iOS: shows no App Store Patrono to a member paying by %s, and says only that the plan does not change in the app', async (_rail, account) => {
    nativeBillingMocks.patronConfigured = true
    const { container, onCheckoutPlan } = renderPage({ paid: true, paidUntil: paidUntil(), ...account })
    await settle()

    expect(screen.getByText(outsideNote).closest('.benefits-owned')).toBeTruthy()
    expect(container.querySelector('#patrono')).toBeNull()
    expect(screen.queryByRole('button', { name: /Patrono/ })).toBeNull()
    expect(container.textContent).not.toMatch(/44,90|359,90|PIX/)
    expect(onCheckoutPlan).not.toHaveBeenCalled()
  })

  it.each([
    ['a member whose website payment does not renew (one-time PIX)', { paid: true, provider: 'woovi', subscriptionActive: false }],
    ['a member who pays in the App Store', { paid: true, provider: 'apple', subscriptionActive: true }],
    ['a lifetime member', { paid: true, lifetimeMember: true, provider: 'asaas', subscriptionActive: true }],
  ] as const)('iOS: still offers the App Store Patrono to %s', async (_label, account) => {
    nativeBillingMocks.patronConfigured = true
    const { onCheckoutPlan } = renderPage({ paidUntil: paidUntil(), ...account })

    fireEvent.click(await screen.findByRole('button', { name: 'Virar Patrono · R$ 44,90/mês' }))
    expect(onCheckoutPlan).toHaveBeenCalledWith({ plan: 'native-patron-monthly' })
    expect(screen.queryByText(outsideNote)).toBeNull()
  })

  it('Android: tells a member paying on the website only that the plan does not change in the app', async () => {
    const { container } = renderPage({ paid: true, paidUntil: paidUntil(), provider: 'woovi', subscriptionActive: true })
    await settle()

    expect(screen.getByText(outsideNote).closest('.benefits-owned')).toBeTruthy()
    expect(container.querySelector('#patrono')).toBeNull()
    expect(container.textContent).not.toMatch(/PIX/)
  })

  it('keeps the website Patrono, with no note, for a member paying on the website', () => {
    nativeBillingMocks.configured = false
    renderPage({ paid: true, paidUntil: paidUntil(), provider: 'woovi', subscriptionActive: true })

    expect(screen.getByRole('button', { name: 'Virar Patrono · R$30/mês' })).toBeTruthy()
    expect(screen.queryByText(outsideNote)).toBeNull()
  })

  // The note in the three languages, word for word (lead's decision on t_1d068815), in both store
  // builds: this page tells them apart by the App Store Patrono, which only iOS sells.
  describe.each([['iOS', true], ['Android', false]] as const)('%s', (_store, storePatron) => {
    it.each([
      ['pt', outsideNote],
      ['en', "Your subscription was made outside the app, so its plan can't be changed here."],
      ['es', 'Tu suscripción se hizo fuera de la app, así que el plan no se puede cambiar aquí.'],
    ] as const)('words the note the way the lead approved it (%s)', async (lang, note) => {
      nativeBillingMocks.patronConfigured = storePatron
      setLang(lang)
      renderPage({ paid: true, paidUntil: paidUntil(), provider: 'asaas', subscriptionActive: true })
      await settle()

      expect(screen.getByText(note).closest('.benefits-owned')).toBeTruthy()
    })
  })
})

// Review of PR #66 (t_d14a3a4a), the other way round from the block above: on the website, a member
// who pays in the App Store or Google Play was offered the website Patrono (PIX or card) and the
// lifetime promo. The store keeps charging next to either, so the player paid twice. The checkouts
// refuse them now (0184). The page offers none, says where the plan changes, and still sells a gift
// for another account.
describe('the website sells no plan of its own next to a store subscription that renews', () => {
  const storeNote = 'Sua assinatura é gerenciada pela App Store / Google Play. Para mudar de plano, use o app.'
  const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString()
  const lifetimeBand = /Paga uma vez\. Fica pra sempre\./
  const storeMember = (provider: 'apple' | 'google', overrides: Partial<AuthValue> = {}): Partial<AuthValue> => ({
    paid: true, paidUntil: inDays(20), provider, subscriptionActive: true, storeSubscriptionRenews: true, ...overrides,
  })

  /** Lets the promo and profile reads resolve before the checks. */
  async function settle() {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  }

  beforeEach(() => {
    billingMocks.patronCard = true
    billingMocks.promos = [
      { key: 'lifetime-member', tier: 'member', amountBrl: 90, remaining: 7, startsAt: null, endsAt: inDays(2), active: true },
      { key: 'lifetime-patron', tier: 'patron', amountBrl: 270, remaining: 3, startsAt: null, endsAt: inDays(2), active: true },
    ]
  })

  it.each(['apple', 'google'] as const)('shows a member paying through %s no Patrono and no lifetime promo, only where the plan changes', async (provider) => {
    const { container } = renderPage(storeMember(provider))
    await settle()

    expect(screen.getByText(storeNote).closest('.benefits-owned')).toBeTruthy()
    expect(container.querySelector('#patrono')).toBeNull()
    expect(screen.queryByRole('button', { name: /Subir para Patrono|Virar Patrono/ })).toBeNull()
    expect(screen.queryByText(lifetimeBand)).toBeNull()
    expect(screen.queryByRole('button', { name: /vitalício/ })).toBeNull()
  })

  it('still sells a gift for another account', async () => {
    const { onCheckoutPlan } = renderPage(storeMember('apple'))
    openFold(GIFT_FOLD)

    fireEvent.change(screen.getByPlaceholderText('38zero.com.br/u/craque-10'), { target: { value: '/u/amigo-9' } })
    fireEvent.click(screen.getByRole('button', { name: /Presentear Membro · R\$12/ }))
    expect(onCheckoutPlan).toHaveBeenCalledWith({ plan: 'gift-pix', recipient: 'amigo-9' })
  })

  it('shows no member plans for a renewal, even when the profile names a website provider', async () => {
    renderPage(storeMember('google', { provider: 'asaas', subscriptionActive: false, paidUntil: inDays(3) }))
    await settle()

    expect(screen.getByText('Você já é do clube.')).toBeTruthy()
    expect(screen.getByText(storeNote)).toBeTruthy()
    expect(screen.queryByRole('radiogroup', { name: 'Planos de membro' })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Assinar/ })).toBeNull()
  })

  it('sells them again once the store subscription no longer renews', async () => {
    const { container } = renderPage(storeMember('google', { subscriptionActive: false, storeSubscriptionRenews: false }))

    expect(await screen.findByText(lifetimeBand)).toBeTruthy()
    expect(container.querySelector('#patrono')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: /Virar Patrono/ }).length).toBeGreaterThan(0)
    expect(screen.queryByText(storeNote)).toBeNull()
  })
})

// An account that was a member and whose paid time ended: the page welcomes it back in the
// headline and opens the picker on the plan of its last payment. The plans, the button and the
// rest of the page stay as they are for any free account.
describe('plans page for an account that was a member', () => {
  const DAY = 86_400_000
  const LAPSED: Partial<AuthValue> = { userId: 'ex-member', paidUntil: new Date(Date.now() - 5 * DAY).toISOString() }

  function lastPayments(...plans: string[]) {
    manageMocks.status.mockImplementation(async () => toSubscriptionStatus({
      tier: 'free',
      rail: 'none',
      paidUntil: LAPSED.paidUntil,
      payments: plans.map((plan, index) => ({ plan, amount: 10, status: 'approved', createdAt: new Date(Date.now() - (35 + index * 30) * DAY).toISOString() })),
    }))
  }
  const radios = () => within(memberPlans()).getAllByRole('radio')
  const checked = () => radios().map((radio) => radio.getAttribute('aria-checked'))
  const order = () => radios().map((radio) => radio.getAttribute('data-plan'))
  const events = (gtag: ReturnType<typeof vi.fn>, event: string) => gtag.mock.calls.filter(([, name]) => name === event).map(([, , payload]) => payload)
  async function statusRead() {
    await waitFor(() => expect(manageMocks.status).toHaveBeenCalled())
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  }
  function renderLapsed(auth: Partial<AuthValue> = LAPSED, props: Partial<Parameters<typeof Benefits>[0]> = {}) {
    const onSubscribe = vi.fn()
    const onCheckoutPlan = vi.fn()
    const view = render(
      <AuthCtx.Provider value={authValue(auth)}>
        <Benefits onBack={() => {}} onSubscribe={onSubscribe} onCheckoutPlan={onCheckoutPlan} {...props} />
      </AuthCtx.Provider>,
    )
    return { ...view, onSubscribe, onCheckoutPlan }
  }

  beforeEach(() => {
    billingMocks.annual = true
    writeTrophyRoom([], { ...emptyCareer(), campaigns: 12 }, 'ex-member')
  })

  it('welcomes the account back in the headline and opens on the plan of its last payment', async () => {
    lastPayments('card-annual', 'pix')
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    const { container, onSubscribe } = renderLapsed(LAPSED, { surface: 'multiplayer_private_room' })

    // The headline needs no request: it is there on the first render.
    const title = screen.getByRole('heading', { level: 1 })
    expect(title.textContent).toBe('Sua borda e suas 12 temporadaste esperam')
    expect(title.querySelector('em')?.textContent).toBe('te esperam')
    expect(container.querySelector('.benefits-kicker span')?.textContent).toBe('★ Bem-vindo de volta')
    expect(container.querySelector('.benefits-intro')?.textContent).not.toContain('Sala privada')
    // The paragraph, the layout key and the plan card are the ones of the surface.
    expect(container.querySelector('.benefits-lead')?.textContent).toBe('Só quem cria a sala precisa ser membro. Seus amigos entram grátis pelo convite.')
    expect(container.querySelector('.benefits-page')?.getAttribute('data-offer-variant')).toBe('private_room')
    expect(screen.getByRole('heading', { name: 'Escolha o plano' })).toBeTruthy()

    await waitFor(() => expect(checked()).toEqual(['false', 'true', 'false', 'false']))
    expect(order()).toEqual(['pix-recurring', 'annual', 'monthly', 'pix'])
    expect(radios().map((radio) => radio.querySelector('.member-plan-price')?.textContent)).toEqual(['R$10/mês', 'R$90/ano', 'R$10/mês', 'R$12/30 dias'])
    expect(manageMocks.status).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Assinar anual · R$90 →' }))
    expect(onSubscribe.mock.calls).toEqual([[{ method: 'card', cycle: 'annual' }]])
    expect(ctaClicks(gtag)).toEqual([expect.objectContaining({
      surface: 'benefits',
      action: 'subscribe',
      method: 'card',
      cycle: 'annual',
      preselected: true,
      offer_variant: 'welcome_back',
      last_plan_preselected: true,
      offer_version: 'two-tier-1d',
    })])
    expect(events(gtag, 'membership_offer_viewed')).toEqual([expect.objectContaining({
      surface: 'multiplayer_private_room',
      offer_variant: 'welcome_back',
      offer_version: 'two-tier-1d',
      member: false,
    })])

    fireEvent.click(within(memberPlans()).getByRole('radio', { name: /PIX Automático/ }))
    expect(events(gtag, 'membership_plan_selected')).toEqual([expect.objectContaining({ surface: 'benefits', method: 'pix-recurring', offer_variant: 'welcome_back', last_plan_preselected: true })])
    fireEvent.click(screen.getByRole('button', { name: 'Assinar com PIX Automático · R$10 →' }))
    expect(ctaClicks(gtag)[1]).toEqual(expect.objectContaining({ method: 'pix-recurring', preselected: false, offer_variant: 'welcome_back' }))
  })

  it.each([
    ['a visitor', { userId: null, email: null, isRegistered: false }],
    ['an account that never paid', { userId: 'ex-member' }],
  ] as [string, Partial<AuthValue>][])('keeps the regular page for %s, and asks the server nothing', async (_name, auth) => {
    lastPayments('card-annual')
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    const { container, onSubscribe } = renderLapsed(auth)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Mais jogo.Zero anúncios.')
    expect(container.querySelector('.benefits-kicker span')?.textContent).toBe('★ Membro 38-0')
    expect(checked()).toEqual(['true', 'false', 'false', 'false'])
    expect(manageMocks.status).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Assinar com PIX Automático · R$10 →' }))
    expect(onSubscribe.mock.calls).toEqual([[{ method: 'pix-recurring', cycle: 'monthly' }]])
    expect(ctaClicks(gtag)).toEqual([expect.objectContaining({ preselected: true, offer_variant: 'default', last_plan_preselected: false })])
    expect(events(gtag, 'membership_offer_viewed')).toEqual([expect.objectContaining({ offer_variant: 'default' })])
  })

  it.each([320, 360, 390, 640, 641, 1280])('puts the member count on a line of its own on a phone, with no dot to start it (%d px)', async (width) => {
    memberCountMocks.count = 212
    const { container } = renderLapsed()
    await screen.findByText('212 membros no clube')
    const stylesheets = ['../src/index.css', '../src/screens/Benefits.css'].map((path) => readFileSync(resolve(__dirname, path), 'utf8'))
    const resolver = createCssResolver(stylesheets, { width })
    const kicker = container.querySelector('.benefits-kicker') as HTMLElement
    const proof = kicker.querySelector('.benefits-proof') as HTMLElement
    expect(kicker.classList.contains('is-welcome-back')).toBe(true)
    expect(resolver.winners(proof).get('flex-basis')?.value ?? 'auto').toBe(width <= 640 ? '100%' : 'auto')
    // The dot is the ::before of the count: the phone rule takes it away with the line.
    const phone = stylesheets[1].slice(stylesheets[1].indexOf('@media (max-width: 640px)'))
    expect(phone).toMatch(/\.benefits-kicker\.is-welcome-back \.benefits-proof::before \{\s*content: none;/)
  })

  // The plans page opened by a link (a reload, an e-mail, a campaign) is up before the account's
  // profile answers. Until it does, the page cannot tell an account that was a member from any other.
  describe('a cold load: the page is up before the profile answers', () => {
    const stylesheets = ['../src/index.css', '../src/screens/Benefits.css'].map((path) => readFileSync(resolve(__dirname, path), 'utf8'))
    /** The welcome-back texts and the default ones: what the reader sees of the head of the page. */
    const hidden = (container: HTMLElement) => {
      const resolver = createCssResolver(stylesheets, { width: 390 })
      const intro = container.querySelector('.benefits-intro') as HTMLElement
      return [intro.querySelector('.benefits-kicker > span'), intro.querySelector('.benefits-title'), intro.querySelector('.benefits-lead')]
        .map((node) => resolver.winners(node!).get('visibility')?.value ?? 'visible')
    }
    function page(auth: Partial<AuthValue>) {
      return (
        <AuthCtx.Provider value={authValue(auth)}>
          <Benefits onBack={() => {}} onSubscribe={() => {}} onCheckoutPlan={() => {}} surface={null} />
        </AuthCtx.Provider>
      )
    }

    it.each([
      ['the profile', { ...LAPSED, paidResolved: false }],
      ['the session and then the profile', { userId: null, email: null, isRegistered: false, ready: false }],
    ] as [string, Partial<AuthValue>][])('counts one view, welcome_back, once %s answered, and never shows the default headline before it', async (_name, first) => {
      lastPayments('card-annual')
      const gtag = vi.fn()
      ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
      const view = render(page(first))
      await act(async () => { await new Promise((done) => setTimeout(done, 0)) })

      // Nothing is counted, and the head of the page is held hidden (its box kept) while it waits.
      expect(events(gtag, 'membership_offer_viewed')).toEqual([])
      expect(view.container.querySelector('.benefits-intro')?.getAttribute('aria-busy')).toBe('true')
      expect(hidden(view.container)).toEqual(['hidden', 'hidden', 'hidden'])
      if (first.ready === false) {
        view.rerender(page({ ...LAPSED, paidResolved: false }))
        expect(events(gtag, 'membership_offer_viewed')).toEqual([])
        expect(hidden(view.container)).toEqual(['hidden', 'hidden', 'hidden'])
      }

      view.rerender(page(LAPSED))
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Sua borda e suas 12 temporadaste esperam')
      expect(view.container.querySelector('.benefits-kicker span')?.textContent).toBe('★ Bem-vindo de volta')
      expect(view.container.querySelector('.benefits-intro')?.hasAttribute('aria-busy')).toBe(false)
      expect(hidden(view.container)).toEqual(['visible', 'visible', 'visible'])
      expect(events(gtag, 'membership_offer_viewed')).toEqual([expect.objectContaining({ offer_variant: 'welcome_back', member: false })])

      // Later answers (the last plan, a new render of the account) count nothing more.
      await statusRead()
      view.rerender(page({ ...LAPSED, displayName: 'Ana' }))
      expect(events(gtag, 'membership_offer_viewed')).toHaveLength(1)
    })

    it('counts the view of a member as a member once the profile says so', () => {
      const gtag = vi.fn()
      ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
      const view = render(page({ userId: 'member-1', paidResolved: false }))
      view.rerender(page({ userId: 'member-1', paid: true, subscriptionActive: true, paidUntil: new Date(Date.now() + 20 * DAY).toISOString() }))

      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Mais jogo.Zero anúncios.')
      expect(events(gtag, 'membership_offer_viewed')).toEqual([expect.objectContaining({ offer_variant: 'default', member: true })])
    })

    it('counts a visitor at once, with the regular headline in view', () => {
      const gtag = vi.fn()
      ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
      const view = render(page({ userId: null, email: null, isRegistered: false }))

      expect(view.container.querySelector('.benefits-intro')?.hasAttribute('aria-busy')).toBe(false)
      expect(hidden(view.container)).toEqual(['visible', 'visible', 'visible'])
      expect(events(gtag, 'membership_offer_viewed')).toEqual([expect.objectContaining({ offer_variant: 'default', member: false })])
      expect(manageMocks.status).not.toHaveBeenCalled()
    })

    it(`shows the regular headline and counts it after ${OFFER_ACCOUNT_WAIT_MS / 1000} s when the profile never answers`, () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const gtag = vi.fn()
        ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
        const view = render(page({ ...LAPSED, paidResolved: false }))
        act(() => { vi.advanceTimersByTime(OFFER_ACCOUNT_WAIT_MS - 1) })
        expect(events(gtag, 'membership_offer_viewed')).toEqual([])
        expect(hidden(view.container)).toEqual(['hidden', 'hidden', 'hidden'])

        act(() => { vi.advanceTimersByTime(1) })
        expect(hidden(view.container)).toEqual(['visible', 'visible', 'visible'])
        expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Mais jogo.Zero anúncios.')
        expect(events(gtag, 'membership_offer_viewed')).toEqual([expect.objectContaining({ offer_variant: 'default' })])
      } finally {
        vi.useRealTimers()
      }
    })
  })

  it('keeps the page of a member as it is: no welcome back, no status read', async () => {
    lastPayments('card-annual')
    const { container } = renderLapsed({ userId: 'ex-member', paid: true, subscriptionActive: true, paidUntil: new Date(Date.now() + 20 * DAY).toISOString() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Mais jogo.Zero anúncios.')
    expect(container.querySelector('.benefits-kicker span')?.textContent).toBe('★ Membro 38-0')
    expect(screen.getByText('Você já é do clube.')).toBeTruthy()
    expect(manageMocks.status).not.toHaveBeenCalled()
  })

  it('sells at once while the status read has not answered: the headline, the default plan and a live button', () => {
    manageMocks.status.mockImplementation(() => new Promise(() => {}))
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    const { onSubscribe } = renderLapsed()

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Sua borda e suas 12 temporadaste esperam')
    expect(checked()).toEqual(['true', 'false', 'false', 'false'])
    const buy = screen.getByRole('button', { name: 'Assinar com PIX Automático · R$10 →' }) as HTMLButtonElement
    expect(buy.disabled).toBe(false)
    fireEvent.click(buy)
    expect(onSubscribe.mock.calls).toEqual([[{ method: 'pix-recurring', cycle: 'monthly' }]])
    expect(ctaClicks(gtag)).toEqual([expect.objectContaining({ offer_variant: 'welcome_back', last_plan_preselected: false, preselected: true })])
  })

  it.each([
    ['fails', async () => { throw new Error('network') }],
    ['answers nothing', async () => null],
    ['names a plan the page does not sell', async () => toSubscriptionStatus({ tier: 'free', rail: 'none', payments: [{ plan: nativeStoreProducts.apple.annual, amount: 99, status: 'approved', createdAt: null }] })],
  ])('keeps the default plan when the status read %s', async (_name, answer) => {
    manageMocks.status.mockImplementation(answer)
    const { onSubscribe } = renderLapsed()
    await statusRead()

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Sua borda e suas 12 temporadaste esperam')
    expect(checked()).toEqual(['true', 'false', 'false', 'false'])
    fireEvent.click(screen.getByRole('button', { name: 'Assinar com PIX Automático · R$10 →' }))
    expect(onSubscribe.mock.calls).toEqual([[{ method: 'pix-recurring', cycle: 'monthly' }]])
  })

  it('names the frame only when the device knows no season of the account', () => {
    localStorage.clear()
    renderLapsed()

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Sua bordate espera')
  })

  it('keeps the yearly PIX of the legacy rail for an account that paid it', async () => {
    billingMocks.wooviPix = false
    billingMocks.pixRecurring = false
    lastPayments('pix-annual')
    const { onSubscribe } = renderLapsed()

    await waitFor(() => expect(checked()).toEqual(['false', 'false', 'false', 'true']))
    expect(order()).toEqual(['pix', 'annual', 'monthly', 'pix-annual'])
    fireEvent.click(screen.getByRole('button', { name: 'Pagar R$90 no PIX →' }))
    expect(onSubscribe.mock.calls).toEqual([[{ method: 'pix', cycle: 'annual' }]])
  })

  // The campaign price a call printed is a promise: its plan opens selected, also for a returning member.
  it('still opens on the campaign year after a call that showed its price, and on the last plan after any other call', async () => {
    const endsAt = new Date(Date.now() + 2 * DAY).toISOString()
    const startsAt = new Date(Date.now() - 3_600_000).toISOString()
    billingMocks.asaasCard = true
    billingMocks.promos = [{ key: 'black-2026-member-annual', tier: 'member', amountBrl: 59, remaining: 999_000, startsAt, endsAt, active: true, eligible: true }]
    lastPayments('pix')
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    const promised = renderLapsed(LAPSED, { surface: 'header', promised: 'black-friday' })

    await waitFor(() => expect(checked()).toEqual(['false', 'false', 'true', 'false', 'false']))
    await statusRead()
    expect(order()).toEqual(['pix-recurring', 'annual', 'pix-annual', 'monthly', 'pix'])
    expect(checked()).toEqual(['false', 'false', 'true', 'false', 'false'])
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Sua borda e suas 12 temporadaste esperam')
    fireEvent.click(screen.getByRole('button', { name: 'Pagar R$59 no PIX →' }))
    expect(promised.onCheckoutPlan.mock.calls).toEqual([[{ plan: 'black-2026-member-annual-pix' }]])
    expect(ctaClicks(gtag)).toEqual([expect.objectContaining({ action: 'black_friday_cta', preselected: true, offer_variant: 'welcome_back', last_plan_preselected: false })])
    cleanup()

    // The same account after a call without a price: the plan of its last payment.
    const plain = renderLapsed(LAPSED, { surface: 'header' })
    await waitFor(() => expect(document.querySelector('.member-plan.is-campaign')).not.toBeNull())
    expect(checked()).toEqual(['false', 'false', 'false', 'false', 'true'])
    fireEvent.click(screen.getByRole('button', { name: 'Pagar R$12 no PIX →' }))
    expect(plain.onSubscribe.mock.calls).toEqual([[{ method: 'pix', cycle: 'monthly' }]])
    expect(ctaClicks(gtag).at(-1)).toEqual(expect.objectContaining({ action: 'subscribe', method: 'pix', preselected: true, last_plan_preselected: true }))
  })

  it('shows the headline in the store apps with the store plans only, and opens on the cycle of the last store payment', async () => {
    nativeBillingMocks.configured = true
    Object.assign(billingMocks, { pix: false, wooviPix: false, pixRecurring: false })
    lastPayments(nativeStoreProducts.apple.monthly)
    const { container, onSubscribe } = renderLapsed()

    const buy = await screen.findByRole('button', { name: 'Assinar mensal · R$ 14,90 →' })
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Sua borda e suas 12 temporadaste esperam')
    expect(container.querySelector('.benefits-kicker span')?.textContent).toBe('★ Bem-vindo de volta')
    expect(order()).toEqual(['annual', 'monthly'])
    expect(checked()).toEqual(['false', 'true'])
    // Nothing of the website reaches the app: no PIX, no card and none of the site's prices.
    expect(container.textContent ?? '').not.toMatch(/pix|cart[aã]o|R\$\s?(10|12|90)\b/i)
    expect(container.querySelector('.subscription-disclosure')).toBeTruthy()
    fireEvent.click(buy)
    expect(onSubscribe.mock.calls).toEqual([[{ method: 'card', cycle: 'monthly' }]])
  })

  it('keeps the store default in the apps after a last payment made on the website', async () => {
    nativeBillingMocks.configured = true
    Object.assign(billingMocks, { pix: false, wooviPix: false, pixRecurring: false })
    lastPayments('pix-recurring')
    const { container } = renderLapsed()

    await screen.findByRole('button', { name: 'Assinar anual · R$ 119,90 →' })
    await statusRead()
    expect(checked()).toEqual(['true', 'false'])
    expect(container.textContent ?? '').not.toMatch(/pix|cart[aã]o/i)
  })
})

// The Asaas item of a trial checkout fits the limits of Asaas: 30 characters of name, 150 of
// description (docs/member-trial.md). A longer one makes Asaas refuse the checkout.
import { describe, expect, it } from 'vitest'
import { BR_CHECKOUT_PLANS, brCardSubscriptionPlan } from '../supabase/functions/_shared/brPlans'
import { asaasTrialItem, TRIAL_PLAN_KEYS } from '../supabase/functions/_shared/memberTrial'

const NAME_MAX = 30
const DESCRIPTION_MAX = 150

// Counted both ways, so a character outside the BMP cannot hide behind either count.
const size = (text: string) => Math.max(text.length, [...text].length)

// `firstDue` is always YYYY-MM-DD; the widest digits of each field, for the longest printed date.
const FIRST_DUES = ['2026-12-31', '2099-12-31', '9999-12-31']

const trialPlans = TRIAL_PLAN_KEYS.map((key) => BR_CHECKOUT_PLANS[key as keyof typeof BR_CHECKOUT_PLANS])
const cardPlans = Object.values(BR_CHECKOUT_PLANS).filter((plan) => brCardSubscriptionPlan(plan))

describe('Asaas trial item limits', () => {
  it('knows every plan sold with a trial', () => {
    expect(trialPlans.length).toBeGreaterThan(0)
    for (const plan of trialPlans) expect(plan, 'trial plan missing from BR_CHECKOUT_PLANS').toBeDefined()
  })

  it.each(trialPlans.map((plan) => [plan.key, plan] as const))('fits the limits for trial plan %s', (_key, plan) => {
    for (const firstDue of FIRST_DUES) {
      const item = asaasTrialItem(plan.itemDescription, firstDue)
      expect(size(item.name), item.name).toBeLessThanOrEqual(NAME_MAX)
      expect(size(item.description), item.description).toBeLessThanOrEqual(DESCRIPTION_MAX)
    }
  })

  it.each(cardPlans.map((plan) => [plan.key, plan] as const))('would fit the limits for card plan %s', (_key, plan) => {
    for (const firstDue of FIRST_DUES) {
      const item = asaasTrialItem(plan.itemDescription, firstDue)
      expect(size(item.name), item.name).toBeLessThanOrEqual(NAME_MAX)
      expect(size(item.description), item.description).toBeLessThanOrEqual(DESCRIPTION_MAX)
    }
  })

  it('prints the first charge as DD/MM/YYYY', () => {
    expect(asaasTrialItem('x', '2099-12-31')).toEqual({
      name: 'Membro 38-0 · 7 dias grátis',
      description: '7 dias grátis, 1ª cobrança em 31/12/2099. x',
    })
  })
})

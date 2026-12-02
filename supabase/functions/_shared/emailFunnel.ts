import type { EmailCampaignId, EmailLanguage, EmailVariant } from './emailTemplates.ts'

// Keep campaign names stable so pre/post rollout cohorts remain comparable.
export function emailCampaignUrl(campaign: EmailCampaignId, language: EmailLanguage, token: string, variant?: EmailVariant): string {
  const activation = campaign === 'welcome-d0-v1' || campaign === 'daily-lost-v1'
  // The renewal reminder of a one-off PIX opens Minha assinatura on the PIX Automático of the
  // member's tier (`renew=auto`, read by src/screens/Subscription.tsx). The annual offer waits on
  // Minha assinatura too, where the member's card is (0216), and so does the trial warning, where the
  // trial is cancelled in one tap. The rest go to the plans.
  const renewal = campaign === 'pix-renewal-v1'
  const subscription = renewal || campaign === 'annual-switch-v1' || campaign === 'trial-ending-v1'
  const url = new URL(activation ? '/' : subscription ? '/assinatura' : '/benefits', 'https://38zero.com.br')
  if (renewal) url.searchParams.set('renew', 'auto')
  url.searchParams.set('utm_source', 'email')
  url.searchParams.set('utm_medium', 'email')
  url.searchParams.set('utm_campaign', campaign.replace(/-v\d+$/, ''))
  url.searchParams.set('utm_content', variant ?? 'main')
  url.searchParams.set('lang', language)
  url.searchParams.set('email_ref', token)
  return url.toString()
}

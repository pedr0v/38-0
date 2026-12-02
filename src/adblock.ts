import type { MemberCallPromise } from './memberCallPrice'

// Legacy alias: support CTAs now route to membership, not external donation/payment flows.
export const OPEN_SUPPORT_EVENT = '38-0:open-support'
export function openSupport(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(OPEN_SUPPORT_EVENT))
}

// Lets any ad slot open the membership (account) modal without prop-drilling through every screen.
export const OPEN_MEMBERSHIP_EVENT = '38-0:open-membership'
export function openMembership(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(OPEN_MEMBERSHIP_EVENT))
}

// Filled units use a quieter link to the Benefits screen instead of opening the account modal.
// The event detail names the CTA surface. The Benefits screen uses it to select the offer copy.
export const OPEN_BENEFITS_EVENT = '38-0:open-benefits'
export interface OpenBenefitsDetail {
  surface?: string
  /** What the call promised when it printed a price (`memberCallPromise`). */
  promised?: MemberCallPromise
}
export function openBenefits(surface?: string, promised?: MemberCallPromise): void {
  if (typeof window === 'undefined') return
  // A click handler can pass its event object. Only a non-empty string is a surface.
  const detail: OpenBenefitsDetail = typeof surface === 'string' && surface ? { surface } : {}
  if (promised === 'black-friday') detail.promised = promised
  window.dispatchEvent(new CustomEvent<OpenBenefitsDetail>(OPEN_BENEFITS_EVENT, { detail }))
}

/** The CTA surface in an OPEN_BENEFITS_EVENT. It is undefined when the event names no surface. */
export function openBenefitsSurface(event: Event): string | undefined {
  const detail: unknown = (event as CustomEvent<unknown>).detail
  if (typeof detail !== 'object' || detail === null) return undefined
  const surface: unknown = (detail as OpenBenefitsDetail).surface
  return typeof surface === 'string' && surface ? surface : undefined
}

/** What the call of an OPEN_BENEFITS_EVENT promised. It is undefined when the call printed no campaign price. */
export function openBenefitsPromise(event: Event): MemberCallPromise | undefined {
  const detail: unknown = (event as CustomEvent<unknown>).detail
  if (typeof detail !== 'object' || detail === null) return undefined
  return (detail as OpenBenefitsDetail).promised === 'black-friday' ? 'black-friday' : undefined
}

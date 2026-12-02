import { isNativeExperience, nativeStoreProvider } from './native'
import { nativeBillingConfigured } from './nativeBilling'

/**
 * True in a native bundle that has no store to sell through: the App Store or Google Play was not
 * recognized, so `newSubProvider()` of src/billing.ts answers `unavailable` and every checkout is
 * refused. Such a bundle is not a website and sells nothing, so no screen invites to the membership
 * there: no call, no price, no payment method, no trial.
 *
 * It is the one rule for that state outside the billing files: the Home line, the header button, the
 * menu, the profile, the draft perk, the Squad Bank, the second attempt of the Daily and the offer
 * at the end of a campaign ask it, as the Passport does. The house ad (`PaperInsert`), the plans
 * page, the account drawer and the room screen read the same state from the same three functions.
 * A store app (billing through the store) and the website answer false, and nothing changes there.
 */
export function nativeBillingUnavailable(): boolean {
  return (isNativeExperience() || !!nativeStoreProvider()) && !nativeBillingConfigured()
}

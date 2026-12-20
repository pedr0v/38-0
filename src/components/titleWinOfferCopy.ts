import { L } from '../i18n'
import { offerVariantFor } from '../membershipCopy'

export function titleWinOfferCopy() {
  const offer = offerVariantFor('title_win')
  return {
    kicker: L('★ próximo desafio', '★ next challenge', '★ próximo desafío'),
    headline: `${offer.headline} ${offer.accent}`,
    body: offer.sub,
  }
}

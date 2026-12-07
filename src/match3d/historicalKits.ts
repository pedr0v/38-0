import type { MatchKit } from './kits'

type Strips = { home: MatchKit; away: MatchKit }

// The hex values approximate the documented colors for rendering without marks or textures.
export const historicalKits: ReadonlyMap<string, Strips> = new Map([
  // 2003–04 kit colors: https://pannavia.com/en/kits/arsenal/2003-04/
  // Shirt details: https://www.footballkitarchive.com/arsenal-fc-2003-04-home-kit/
  ['2004-arsenal', {
    home: { kit: 'plain', kitPrimary: '#ef0107', kitSecondary: '#ffffff', shorts: '#ffffff', socks: '#ffffff' },
    away: { kit: 'plain', kitPrimary: '#ffd52e', kitSecondary: '#18346c', shorts: '#18346c', socks: '#ffd52e' },
  }],
  // https://www.liverpoolfc.com/news/announcements/346207-pictures-photos-liverpool-home-kit-2019-20
  // https://www.liverpoolfc.com/news/announcements/353215-liverpool-away-kit-2019-20-revealed-launched-on-sale
  ['2020-liverpool', {
    home: { kit: 'plain', kitPrimary: '#c8102e', kitSecondary: '#ffffff', shorts: '#c8102e', socks: '#c8102e' },
    away: { kit: 'plain', kitPrimary: '#ffffff', kitSecondary: '#182642', shorts: '#182642', socks: '#ffffff' },
  }],
  // Premier League 2025/26 handbook, Manchester City club directory.
  // https://resources.premierleague.pulselive.com/premierleague/document/2025/10/22/c03ebde8-8b59-4822-9f3b-bd42ed587f92/PL_Handbook_25-26_07.10.pdf#page=17
  // https://about.puma.com/en/newsroom/product-and-brand-news/2025/13-05-2025-puma-manchester-city-bring-sash-home-2526-home-kit
  ['2026-man-city', {
    home: { kit: 'sash', kitPrimary: '#6cabdd', kitSecondary: '#ffffff', shorts: '#ffffff', socks: '#6cabdd' },
    away: { kit: 'plain', kitPrimary: '#171717', kitSecondary: '#ffffff', shorts: '#171717', socks: '#171717' },
  }],
  // FIFA reports, Brazil v. Morocco (#7) and Brazil v. Haiti (#29).
  // https://fdp.fifa.org/assetspublic/ce281/r12465/pdf/FullTimeMatchReport-English.pdf
  // https://fdp.fifa.org/assetspublic/ce281/r12466/pdf/TacticalLineup-English.pdf
  ['2026-brazil', {
    home: { kit: 'plain', kitPrimary: '#ffda24', kitSecondary: '#159647', shorts: '#163c91', socks: '#ffffff' },
    away: { kit: 'plain', kitPrimary: '#18366c', kitSecondary: '#0c0e14', shorts: '#18366c', socks: '#0c0e14' },
  }],
])

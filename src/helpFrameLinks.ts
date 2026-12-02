// A help page (Sobre, Privacidade, Termos) opened in a sheet of the Perfil tab is a static page of
// the app inside an iframe. Its links were written for a tab of the browser: the logo and "Voltar
// ao jogo" go to "/", which inside the frame would load the whole app in the sheet, and the links
// to other sites would try to load them there. This says what a tap on a link of the page does.

/**
 * `stay`: another static page (or a place of this one), read inside the frame.
 * `app`: a route of the app itself, so the sheet closes and the player is back in the app.
 * `outside`: another site, opened outside the app, in the browser.
 * `contact`: an e-mail or a phone, handed to the system.
 * `blocked`: any other kind of address (`javascript:`, `data:`, another app) and what is not an
 * address at all: nothing happens.
 */
export type HelpFrameLink = 'stay' | 'app' | 'outside' | 'contact' | 'blocked'

// Where the app itself is served from: the site and the Android app (https), a dev server (http)
// and the iOS app (capacitor://localhost).
const APP_SCHEMES = ['http:', 'https:', 'capacitor:']
const SITE_SCHEMES = ['http:', 'https:']
const CONTACT_SCHEMES = ['mailto:', 'tel:']

/**
 * The pages a sheet can show: the ones the store apps pack (scripts/native-prune.mjs keeps them
 * and nothing else but the app). Any other address of the app, `/index.html` too, is the app.
 */
export const HELP_PAGES: readonly string[] = [
  '/sobre.html',
  '/about.html',
  '/privacidade.html',
  '/privacy-policy.html',
  '/termos.html',
  '/terms.html',
  '/apagar-conta.html',
  '/account-deletion.html',
]

export function helpFrameLink(href: string, pageUrl: string): HelpFrameLink {
  let page: URL
  let target: URL
  try {
    page = new URL(pageUrl)
    target = new URL(href, page)
  } catch {
    return 'blocked'
  }
  // The scheme and the host are compared, never `origin`: it is "null" for capacitor://localhost,
  // so on iOS every link of the page would read as another site.
  const ownPage = APP_SCHEMES.includes(page.protocol) && target.protocol === page.protocol && target.host === page.host
  if (!ownPage) {
    if (SITE_SCHEMES.includes(target.protocol)) return 'outside'
    return CONTACT_SCHEMES.includes(target.protocol) ? 'contact' : 'blocked'
  }
  if (target.pathname === page.pathname) return 'stay'
  return HELP_PAGES.includes(target.pathname) ? 'stay' : 'app'
}

/**
 * The address of the page a frame shows, for helpFrameLink: what the document of the frame says
 * (`frameHref`) or, while that is not a page of the app (an empty frame), the address its `src`
 * asks for.
 */
export function helpFramePageUrl(frameHref: string | null | undefined, src: string, appHref: string): string {
  if (frameHref) {
    try {
      if (APP_SCHEMES.includes(new URL(frameHref).protocol)) return frameHref
    } catch {
      // Not an address: the one of `src` it is.
    }
  }
  return new URL(src, appHref).href
}

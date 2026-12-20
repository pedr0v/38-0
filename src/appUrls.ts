import { hasChallengeParam } from './engine/challenge'
import { parseShareRoute } from './shareLinks'
import { ADMIN_PATH, isAdminPath } from './admin'
import { isValidUserKey } from './friends'
import { normalizeLeagueKey } from './multiplayerLeagues'
import { isCareerPath } from './appShellNav'
import type { Screen } from './App'

export const normalizedPath = (pathname: string): string => pathname.replace(/\/+$/, '') || '/'

export const locationUrl = (): string => `${location.pathname}${location.search}${location.hash}`

// A challenge URL: /challenge, /?desafio= (or /?challenge=), or a short link /d/<id> whose payload
// is still loading. A resolved short link becomes the ?desafio= form (see App).
export function isChallengeUrl(url: URL): boolean {
  const path = normalizedPath(url.pathname)
  return path === '/challenge'
    || (path === '/' && hasChallengeParam(url.search))
    || parseShareRoute(url.pathname)?.kind === 'challenge'
}

export function screenFromUrl(url: URL, playScreen: Screen = 'home', rootScreen: Screen = 'home', careerEnabled = false): Screen {
  const path = normalizedPath(url.pathname)
  if (isAdminPath(path)) return 'admin'
  if (path === '/multi/profile' || /^\/multi\/user\//i.test(path)) return 'playerProfile'
  if (path === '/multi' || multiplayerCodeFromUrl(url.href)) return 'multiplayer'
  if (path === '/friends') return 'friends'
  if (path === '/ligas') return 'leagues'
  if (leagueKeyFromUrl(url.href)) return 'league'
  if (profileUserKeyFromUrl(url.href) || shortProfileSlugFromUrl(url.href)) return 'profile'
  if (path === '/trophies') return 'trophies'
  if (path === '/ranking') return 'ranking'
  if (path === '/passaporte') return 'passport'
  if (path === '/estatisticas') return 'careerStats'
  if (path === '/medals') return 'medals'
  if (path === '/benefits') return 'benefits'
  if (path === '/assinatura') return 'subscription'
  if (path === '/squads') return 'squadBank'
  if (path === '/arquivo') return 'dailyArchive'
  if (path === '/revanches') return 'dailyRematch'
  if (path === '/play') return playScreen === 'draft' || playScreen === 'season' ? playScreen : 'home'
  if (isCareerPath(path)) return careerEnabled ? 'careerHub' : 'home'
  if (isChallengeUrl(url)) return 'challenge'
  return path === '/' ? rootScreen : 'home'
}

export function urlForScreen(
  screen: Screen,
  multiplayerCode?: string | null,
  profileIdentifier?: string | null,
  leagueKey?: string | null,
  careerRun = false,
): string {
  if (typeof location === 'undefined') return '/'
  const url = new URL(location.href)
  switch (screen) {
    case 'home': url.pathname = '/'; break
    case 'draft':
    case 'season': url.pathname = careerRun ? '/carreira/jogo' : '/play'; break
    case 'careerHub': url.pathname = '/carreira'; break
    case 'trophies': url.pathname = '/trophies'; break
    case 'ranking': url.pathname = '/ranking'; break
    case 'passport': url.pathname = '/passaporte'; break
    case 'careerStats': url.pathname = '/estatisticas'; break
    case 'medals': url.pathname = '/medals'; break
    case 'friends': url.pathname = '/friends'; break
    case 'leagues': url.pathname = '/ligas'; break
    case 'league': {
      const key = normalizeLeagueKey(leagueKey)
      url.pathname = key ? `/liga/${key}` : '/ligas'
      break
    }
    case 'profile': {
      const identifier = typeof profileIdentifier === 'string' ? profileIdentifier.trim() : ''
      url.pathname = isValidUserKey(identifier) || isValidProfileSlug(identifier)
        ? `/u/${encodeURIComponent(identifier)}`
        : '/'
      break
    }
    case 'benefits': url.pathname = '/benefits'; break
    case 'subscription': url.pathname = '/assinatura'; break
    case 'squadBank': url.pathname = '/squads'; break
    case 'dailyArchive': url.pathname = '/arquivo'; break
    case 'dailyRematch': url.pathname = '/revanches'; break
    case 'challenge':
      // A short link (/d/<id>) keeps its path until it resolves into the ?desafio= form.
      url.pathname = hasChallengeParam(url.search)
        ? '/'
        : parseShareRoute(url.pathname)?.kind === 'challenge' ? url.pathname : '/challenge'
      break
    case 'admin': url.pathname = isAdminPath(url.pathname) ? url.pathname : ADMIN_PATH; break
    case 'multiplayer': url.pathname = multiplayerCode ? `/multi/${multiplayerCode}` : '/multi'; break
    case 'playerProfile': url.pathname = profileIdentifier ? `/multi/user/${encodeURIComponent(profileIdentifier)}` : '/multi/profile'; break
  }
  if (screen !== 'challenge') {
    url.searchParams.delete('challenge')
    url.searchParams.delete('desafio')
  }
  return `${url.pathname}${url.search}${url.hash}`
}

export function multiplayerCodeFromUrl(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl, typeof location !== 'undefined' ? location.origin : 'https://38zero.com.br')
    if (url.protocol === 'zero38:' && url.hostname === 'multi') {
      const code = url.pathname.replace(/^\//, '')
      return code ? code.replace(/[^a-z0-9]/gi, '').slice(0, 8).toUpperCase() : null
    }
    const shareRoute = parseShareRoute(url.pathname)
    if (shareRoute?.kind === 'room') return shareRoute.code
    const match = url.pathname.match(/^\/multi\/([^/?#]+)\/?$/)
    if (!match || /^(?:user|profile)$/i.test(match[1])) return null
    return match[1].replace(/[^a-z0-9]/gi, '').slice(0, 8).toUpperCase() || null
  } catch {
    return null
  }
}

export function multiplayerProfileSlugFromUrl(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl, typeof location !== 'undefined' ? location.origin : 'https://38zero.com.br')
    const match = url.pathname.match(/^\/multi\/user\/([^/?#]+)\/?$/i)
    if (!match) return null
    const slug = decodeURIComponent(match[1]).trim().toLowerCase()
    return slug ? slug.slice(0, 48) : null
  } catch {
    return null
  }
}

export function isValidProfileSlug(value: unknown): value is string {
  return typeof value === 'string'
    && value.length >= 3
    && value.length <= 48
    && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)
}

export function shortProfileSlugFromUrl(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl, typeof location !== 'undefined' ? location.origin : 'https://38zero.com.br')
    const match = url.pathname.match(/^\/u\/([^/?#]+)\/?$/)
    if (!match) return null
    const slug = decodeURIComponent(match[1]).trim()
    return isValidProfileSlug(slug) ? slug : null
  } catch {
    return null
  }
}

export function leagueKeyFromUrl(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl, typeof location !== 'undefined' ? location.origin : 'https://38zero.com.br')
    const match = url.pathname.match(/^\/liga\/([^/?#]+)\/?$/)
    return match ? normalizeLeagueKey(decodeURIComponent(match[1])) : null
  } catch {
    return null
  }
}

export function profileUserKeyFromUrl(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl, typeof location !== 'undefined' ? location.origin : 'https://38zero.com.br')
    const match = url.pathname.match(/^\/u\/([^/?#]+)\/?$/)
    return match && isValidUserKey(match[1]) ? match[1] : null
  } catch {
    return null
  }
}

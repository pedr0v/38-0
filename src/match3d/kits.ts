import { visibleClubKit, type ClubKitLook } from '../clubKit'
import type { TeamInfo } from '../engine/team'

export interface MatchKit extends ClubKitLook {
  shorts: string
  socks: string
}

export interface KitProfile { identity: unknown; patron: boolean }
type Colors = TeamInfo['colors']

const white = '#ffffff'
const dark = '#182131'
const green = '#00ff00'

function fullKit(look: ClubKitLook): MatchKit {
  return { ...look, shorts: look.kitPrimary, socks: look.kitPrimary }
}

function plain(primary: string, secondary = primary): MatchKit {
  return fullKit({ kit: 'plain', kitPrimary: primary, kitSecondary: secondary })
}

function personalKit(profile?: KitProfile | null): MatchKit | null {
  const look = visibleClubKit(profile?.identity, profile?.patron ?? false)
  return look ? fullKit(look) : null
}

function rgb(color: string) {
  const hex = color.slice(1)
  const digits = hex.length === 3 ? [...hex].map(c => c + c).join('') : hex
  return [0, 2, 4].map(i => parseInt(digits.slice(i, i + 2), 16))
}

function shirtColors(kit: MatchKit) {
  return kit.kit === 'plain' ? [kit.kitPrimary] : [kit.kitPrimary, kit.kitSecondary]
}

function distance(a: MatchKit, b: MatchKit) {
  return Math.min(...shirtColors(a).flatMap(x => shirtColors(b).map(y => {
    const other = rgb(y)
    return Math.hypot(...rgb(x).map((channel, i) => channel - other[i]))
  })))
}

function against(first: MatchKit, second: MatchKit): MatchKit {
  if (distance(first, second) >= 125) return second
  // Catalogs provide a palette, so use the secondary color for the change strip when it reads.
  const changes = [plain(second.kitSecondary, second.kitPrimary), plain(white), plain(dark),
    plain('#ffbf24'), plain('#da2773'), plain('#2167df')]
  return changes.find(kit => distance(first, kit) >= 125)
    ?? changes.reduce((best, kit) => distance(first, kit) > distance(first, best) ? kit : best)
}

export function soloMatchKits(user: Colors, opponent: Colors, home: boolean, profile?: KitProfile | null) {
  const custom = personalKit(profile)
  const ours = custom ?? plain(user.primary, user.secondary)
  const theirs = plain(opponent.primary, opponent.secondary)
  return home || custom ? [ours, against(ours, theirs)] as const : [against(theirs, ours), theirs] as const
}

// #42 can use these full strips independently of any renderer.
export function multiplayerMatchKits(first?: KitProfile | null, second?: KitProfile | null) {
  const customLeft = personalKit(first)
  const customRight = personalKit(second)
  const left = customLeft ?? plain(green)
  const right = customRight ?? plain(white)
  // An automatic change strip may resolve a clash for a stock kit only.
  if (customRight) return [customLeft ? left : against(right, left), right] as const
  return [left, against(left, right)] as const
}

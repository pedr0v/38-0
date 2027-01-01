import { useLayoutEffect, useState, useSyncExternalStore } from 'react'

// One member call per screen (Pedro, 17/11). A page shows at most one of its generic invitations to
// the membership at a time; the Black Friday top bar is the one exception while it is on air.
//
// The calls of a page, by priority:
//   1. `page`: the member call of the page itself (the Home line, the invitation at the end of a
//      campaign).
//   2. `header`: the member button of the site header.
//   3. `house`: the house ad ("Vire membro do 38-0") of an ad slot that got no ad.
// A call asks for the slot while it is on the page, and only the first of the highest priority
// shows. So a page with a line or a header button shows no house ad, and a page with neither shows
// one house ad, never three. With `paper_insert_estalo` on there is no house ad: the inserts draw the
// member call or Estalo on their own and ask for no slot here (DrawnInsert, Pedro, 01/01).
//
// What opens over the page (the menu, the sign-in sheet, the account drawer, the in-place offer, the
// Black Friday notice) is a screen of its own and holds its own single call. The lock of a
// members-only feature is not a call: it answers a tap on that feature.

export type MemberCallKind = 'page' | 'header' | 'house'

const PRIORITY: Record<MemberCallKind, number> = { page: 0, header: 1, house: 2 }

interface Claim { kind: MemberCallKind; order: number }

const claims = new Map<symbol, Claim>()
const listeners = new Set<() => void>()
let nextOrder = 0
let holder: symbol | null = null

function settle(): void {
  let best: symbol | null = null
  let bestClaim: Claim | null = null
  for (const [id, claim] of claims) {
    if (!bestClaim || PRIORITY[claim.kind] < PRIORITY[bestClaim.kind]
      || (PRIORITY[claim.kind] === PRIORITY[bestClaim.kind] && claim.order < bestClaim.order)) {
      best = id
      bestClaim = claim
    }
  }
  if (best === holder) return
  holder = best
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

const readHolder = () => holder
const readNone = () => null

/**
 * Asks for the member call of the screen. Returns true while this call is the one to show. `wanted`
 * is false while the call has nothing to show (a member, an ad slot that got its ad): it then asks
 * for nothing and leaves the slot to the next call.
 */
export function useMemberCallSlot(kind: MemberCallKind, wanted = true): boolean {
  const [id] = useState(() => Symbol(kind))
  const current = useSyncExternalStore(subscribe, readHolder, readNone)
  // A layout effect: the claim settles before the browser paints, so a call that loses the slot
  // never flashes on screen.
  useLayoutEffect(() => {
    if (!wanted) return
    claims.set(id, { kind, order: nextOrder++ })
    settle()
    return () => {
      claims.delete(id)
      settle()
    }
  }, [id, kind, wanted])
  return wanted && current === id
}

/** The calls asking for the slot now, by kind. For tests. */
export function memberCallClaims(): MemberCallKind[] {
  return [...claims.values()].map((claim) => claim.kind)
}

import { useSyncExternalStore } from 'react'

/**
 * The three layouts of the Multiplayer lobby (MultiplayerLobby.css): a phone (up to 640px), one
 * open column (641 to 900px) and the two columns of a wide screen.
 */
export type MultiplayerLobbyLayout = 'phone' | 'column' | 'wide'

/**
 * The blocks at the top of the rooms tab, in the order each layout shows them. The page lists them
 * in the same order, so the Tab key and a screen reader follow what the screen shows at every
 * width. The public rooms and the notes come after them in every layout.
 */
export const LOBBY_ROOMS_ORDER = {
  phone: ['create', 'join', 'weekend', 'arena'],
  column: ['join', 'weekend', 'arena', 'create'],
  wide: ['weekend', 'arena', 'create', 'join'],
} as const satisfies Record<MultiplayerLobbyLayout, readonly string[]>

// The same widths as the media queries of MultiplayerLobby.css.
const PHONE_QUERY = '(max-width: 640px)'
const COLUMN_QUERY = '(max-width: 900px)'

const hasMatchMedia = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function'

// A browser without matchMedia gets the wide layout, the one the stylesheet starts from.
function currentLayout(): MultiplayerLobbyLayout {
  if (!hasMatchMedia()) return 'wide'
  if (window.matchMedia(PHONE_QUERY).matches) return 'phone'
  return window.matchMedia(COLUMN_QUERY).matches ? 'column' : 'wide'
}

function subscribe(onChange: () => void): () => void {
  if (!hasMatchMedia()) return () => {}
  const queries = [PHONE_QUERY, COLUMN_QUERY].map((query) => window.matchMedia(query))
  for (const query of queries) query.addEventListener?.('change', onChange)
  return () => {
    for (const query of queries) query.removeEventListener?.('change', onChange)
  }
}

/** The layout of the lobby at the current width. It follows a resize and a rotation. */
export function useMultiplayerLobbyLayout(): MultiplayerLobbyLayout {
  return useSyncExternalStore(subscribe, currentLayout, () => 'wide')
}

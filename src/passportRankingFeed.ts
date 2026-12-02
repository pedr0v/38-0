import { useCallback, useEffect, useRef, useState } from 'react'
import {
  fetchMultiplayerSeasonRanking,
  OVERALL_RANKING_LIMIT,
  rankingHasNextPage,
  type MultiplayerSeasonRankingRow,
} from './overallRanking'

// The season ranking of the Passaporte tab, one page after the other: the same paginated read as the
// Ranking screen (fetchMultiplayerSeasonRanking, OVERALL_RANKING_LIMIT rows a page), kept in one
// list that grows as the player scrolls. A player who moved between two reads is listed once, where
// the list first had them.

export interface SeasonRankingFeed {
  /** The first page. */
  status: 'loading' | 'ready' | 'error'
  rows: MultiplayerSeasonRankingRow[]
  /** The row of the caller while it is outside the rows on the list. */
  ownRow: MultiplayerSeasonRankingRow | null
  /** The next page: none asked, on its way, failed, or there is none. */
  more: 'idle' | 'loading' | 'error' | 'end'
  /** Asks for the next page. Nothing happens while one is on its way, or after the last. */
  loadMore: () => void
  /** Reads again what failed: the first page, or the next one. */
  retry: () => void
  /**
   * Reads the first page again over the list on screen (the pull to refresh): the list stays until
   * the answer comes, and stays as it was when the read fails. A page on its way is dropped.
   */
  refresh: () => Promise<void>
}

type FeedState = Pick<SeasonRankingFeed, 'status' | 'rows' | 'ownRow' | 'more'>

const FIRST: FeedState = { status: 'loading', rows: [], ownRow: null, more: 'idle' }

export function useSeasonRankingFeed(userId: string | null): SeasonRankingFeed {
  const [state, setState] = useState<FeedState>(FIRST)
  // One read at a time, and none of an older account or of an unmounted list.
  const read = useRef({ run: 0, busy: false, nextOffset: 0, ended: false })

  // `quiet`: the first page read again over the list on screen (refresh).
  const load = useCallback((offset: number, quiet = false): Promise<void> => {
    const cursor = read.current
    if (cursor.busy && !quiet) return Promise.resolve()
    if (quiet) cursor.run += 1
    cursor.busy = true
    const run = cursor.run
    if (!quiet) setState((current) => (offset === 0 ? FIRST : { ...current, more: 'loading' }))
    const fail = () => {
      if (run !== cursor.run) return
      cursor.busy = false
      setState((current) => {
        if (quiet && current.status === 'ready') return { ...current, more: current.more === 'loading' ? 'idle' : current.more }
        return offset === 0 ? { ...FIRST, status: 'error' } : { ...current, more: 'error' }
      })
    }
    return fetchMultiplayerSeasonRanking(userId, OVERALL_RANKING_LIMIT, offset).then((result) => {
      if (run !== cursor.run) return
      // Without the cloud there is no ranking to show: an empty list, as on the Ranking screen.
      if (!result.ok && result.error !== 'cloud-disabled') { fail(); return }
      cursor.busy = false
      cursor.nextOffset = offset + OVERALL_RANKING_LIMIT
      cursor.ended = !rankingHasNextPage(result.rows.length, offset)
      setState((current) => {
        const listed = offset === 0 ? [] : current.rows
        const known = new Set(listed.map((row) => row.user_id))
        const rows = [...listed, ...result.rows.filter((row) => !known.has(row.user_id))]
        const own = result.ownRow ?? (offset === 0 ? null : current.ownRow)
        return {
          status: 'ready',
          rows,
          ownRow: own && !rows.some((row) => row.user_id === own.user_id) ? own : null,
          more: cursor.ended ? 'end' : 'idle',
        }
      })
    }).catch(fail)
  }, [userId])

  useEffect(() => {
    const cursor = read.current
    cursor.run += 1
    cursor.busy = false
    cursor.nextOffset = 0
    cursor.ended = false
    void load(0)
    return () => { cursor.run += 1 }
  }, [load])

  const loadMore = useCallback(() => {
    const cursor = read.current
    if (cursor.nextOffset === 0 || cursor.ended) return
    void load(cursor.nextOffset)
  }, [load])

  const retry = useCallback(() => {
    const cursor = read.current
    if (!cursor.ended) void load(cursor.nextOffset)
  }, [load])

  const refresh = useCallback(() => load(0, true), [load])

  return { ...state, loadMore, retry, refresh }
}

/** The rows of the top of the season that the ranking column of a desktop lists. */
export const PASSPORT_RANKING_DESK_TOP = 10

/**
 * What the column of a desktop lists from the first page: its top, then the player with the rows
 * around them when the page holds them, or the player's own row when it does not.
 */
export function passportRankingDeskRows(
  rows: readonly MultiplayerSeasonRankingRow[],
  ownRow: MultiplayerSeasonRankingRow | null,
  userId: string | null,
): { top: MultiplayerSeasonRankingRow[]; near: MultiplayerSeasonRankingRow[] } {
  const top = rows.slice(0, PASSPORT_RANKING_DESK_TOP)
  const own = userId ? rows.findIndex((row) => row.user_id === userId) : -1
  if (own >= PASSPORT_RANKING_DESK_TOP) {
    return { top, near: rows.slice(Math.max(PASSPORT_RANKING_DESK_TOP, own - 1), own + 2) }
  }
  return { top, near: own < 0 && ownRow ? [ownRow] : [] }
}

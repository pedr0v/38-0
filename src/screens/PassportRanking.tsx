import { useEffect, useRef } from 'react'
import { fmtNum, L } from '../i18n'
import { AppEmpty, AppErrorCard, AppGroup, AppRow, AppSkeletonRows } from '../components/appShell/AppKit'
import { MembershipBadge } from '../components/MembershipBadge'
import { membershipBadgeTier } from '../components/membershipBadgeTier'
import { RankingAvatar } from '../components/RankingTable'
import type { MultiplayerSeasonRankingRow } from '../overallRanking'
import { PASSPORT_RANKING_DESK_TOP, passportRankingDeskRows, useSeasonRankingFeed } from '../passportRankingFeed'
import { useAppRefresh } from '../appRefresh'
import { rankingIdentity } from '../rankingIdentity'

// The Ranking segment of the Passaporte tab: the season ranking of the multiplayer as one list that
// loads its next page when the player reaches its end, with the player's own row kept on screen
// while it is outside the rows on the list.
// Beside the side rail of a desktop (`compact`) the ranking is the column at the right of the
// stamps: the top of the first page and the place of the player, read from that same page (no
// other read), and the full ranking one link away. A list that grew with the scroll would push the
// end of the page, and the footer of the site, away for good.

interface Props {
  userId: string | null
  onOpenProfile?: (userKey: string) => void
  /** The Ranking screen, for the other boards. */
  onRanking?: () => void
  /** The Multi tab: a room is the way into an empty ranking. */
  onPlay?: () => void
  /** The column of a desktop: the top and the place of the player, no next page. */
  compact?: boolean
}

function RankRow({
  row,
  userId,
  onOpenProfile,
}: {
  row: MultiplayerSeasonRankingRow
  userId: string | null
  onOpenProfile?: (userKey: string) => void
}) {
  const identity = rankingIdentity(row, userId, true)
  const userKey = identity.userKey
  const tier = membershipBadgeTier({ is_member: identity.isMember, is_patron: identity.isPatron })
  return (
    <AppRow
      className="pass-rank-row"
      highlight={identity.isCurrentUser}
      leading={(
        <>
          <span className={`pass-rank-place${identity.rank >= 100 ? ' is-wide' : ''}`}>{fmtNum(identity.rank)}</span>
          <RankingAvatar identity={identity} />
        </>
      )}
      title={(
        <>
          {identity.displayName}
          {identity.isCurrentUser && <span className="pass-rank-you"> · {L('você', 'you', 'tú')}</span>}
          {/* The mark of the Ranking screen (RankingIdentityName), a space after the name. */}
          {tier !== 'none' && ' '}
          <MembershipBadge tier={tier} crown />
        </>
      )}
      sub={identity.sub}
      trailing={<span className="pass-rank-points">{fmtNum(row.total_points)}</span>}
      onClick={userKey && onOpenProfile ? () => onOpenProfile(userKey) : undefined}
    />
  )
}

export function PassportRanking({ userId, onOpenProfile, onRanking, onPlay, compact = false }: Props) {
  const feed = useSeasonRankingFeed(userId)
  const { status, more, loadMore } = feed
  // Pull to refresh (and "Tentar" of the offline bar): the first page again, while the list is open.
  useAppRefresh(feed.refresh)
  const sentinel = useRef<HTMLDivElement>(null)

  // The end of the list comes near the screen: the next page. The observer is made again after
  // each page, so a page shorter than the screen asks for the next one at once.
  useEffect(() => {
    const node = sentinel.current
    if (!node || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) loadMore()
    }, { rootMargin: '0px 0px 480px 0px' })
    observer.observe(node)
    return () => observer.disconnect()
  }, [status, more, loadMore])

  // The column of a desktop has the link in its heading.
  const fullRanking = !compact && onRanking && (
    <button type="button" className="app-btn is-ghost is-small pass-rank-full" onClick={onRanking}>
      {L('Ranking completo', 'Full ranking', 'Ranking completo')} <span className="app-btn-arrow" aria-hidden="true">→</span>
    </button>
  )

  if (status === 'loading') {
    return <AppSkeletonRows rows={compact ? PASSPORT_RANKING_DESK_TOP : 8} label={L('Carregando ranking…', 'Loading the ranking…', 'Cargando el ranking…')} />
  }
  if (status === 'error') {
    return (
      <>
        <AppErrorCard title={L('Ranking indisponível agora.', 'Leaderboard unavailable right now.', 'Ranking no disponible ahora.')} onRetry={feed.retry} />
        {fullRanking}
      </>
    )
  }
  if (feed.rows.length === 0 && !feed.ownRow) {
    return (
      <>
        <AppEmpty
          action={onPlay && (
            <button type="button" className="app-btn is-green" onClick={onPlay}>
              {L('Jogar uma sala', 'Play a room', 'Jugar una sala')}
            </button>
          )}
        >
          {L('Ninguém entrou no ranking ainda.', 'No one is ranked yet.', 'Nadie entró al ranking todavía.')}
        </AppEmpty>
        {fullRanking}
      </>
    )
  }

  if (compact) {
    const { top, near } = passportRankingDeskRows(feed.rows, feed.ownRow, userId)
    const gap = near.length > 0 && near[0].rank > (top[top.length - 1]?.rank ?? 0) + 1
    return (
      <AppGroup className="pass-rank is-compact" ariaLabel={L('Ranking da temporada', 'Season ranking', 'Ranking de la temporada')}>
        {top.map((row) => <RankRow key={row.user_id} row={row} userId={userId} onOpenProfile={onOpenProfile} />)}
        {gap && <div className="app-row pass-rank-note is-gap" aria-hidden="true">⋯</div>}
        {near.map((row) => <RankRow key={row.user_id} row={row} userId={userId} onOpenProfile={onOpenProfile} />)}
      </AppGroup>
    )
  }

  const lastRank = feed.rows[feed.rows.length - 1]?.rank ?? 0
  return (
    <>
      <AppGroup className="pass-rank" ariaLabel={L('Ranking da temporada', 'Season ranking', 'Ranking de la temporada')}>
        {feed.rows.map((row) => <RankRow key={row.user_id} row={row} userId={userId} onOpenProfile={onOpenProfile} />)}
        {more === 'loading' && (
          <div className="app-row pass-rank-note" role="status">{L('Carregando mais…', 'Loading more…', 'Cargando más…')}</div>
        )}
        {/* The player is further down than the rows on the list. */}
        {more !== 'loading' && feed.ownRow && feed.ownRow.rank > lastRank && (
          <div className="app-row pass-rank-note is-gap" aria-hidden="true">⋯</div>
        )}
        {more === 'end' && !feed.ownRow && (
          <div className="app-row pass-rank-note">{L('Fim do ranking', 'End of the ranking', 'Fin del ranking')}</div>
        )}
      </AppGroup>
      {more === 'error' && (
        <div className="pass-rank-error">
          <AppErrorCard title={L('Não deu para carregar mais.', 'Could not load more.', 'No se pudo cargar más.')} onRetry={feed.retry} />
        </div>
      )}
      {feed.ownRow && (
        <div className="pass-rank-own">
          <AppGroup ariaLabel={L('Sua posição', 'Your place', 'Tu posición')}>
            <RankRow row={feed.ownRow} userId={userId} onOpenProfile={onOpenProfile} />
          </AppGroup>
        </div>
      )}
      {more === 'idle' && <div ref={sentinel} className="pass-rank-sentinel" aria-hidden="true" />}
      {/* Without an observer (an old webview) the next page is a button. */}
      {more === 'idle' && typeof IntersectionObserver === 'undefined' && (
        <button type="button" className="app-btn is-ghost is-small pass-rank-more" onClick={loadMore}>
          {L('Carregar mais', 'Load more', 'Cargar más')}
        </button>
      )}
      {fullRanking}
    </>
  )
}

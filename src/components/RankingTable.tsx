import type { ReactNode } from 'react'
import { L } from '../i18n'
import { MembershipBadge, membershipTier } from './MembershipBadge'
import { MultiplayerSeriesChip } from './MultiplayerSeriesStatus'
import { PlayerFrame } from './PlayerFrame'
import type { MultiplayerSeries } from '../multiplayerSeries'
import { multiplayerPlayerFrameKey, type MultiplayerFrameKey } from '../multiplayerMedals'
import './RankingTable.css'

// One table for every board. Ranking, Ligas and Séries share the header, the name cell, the
// frame and the paper style, so a badge or a profile link never drifts between the screens.
// The podium shows the first three rows of a page with the same identity parts.

/** The header and the cell come from the same definition, so a column never lands under the wrong header. */
export interface RankingTableColumn<Row> {
  key: string
  header: string
  cell: (row: Row) => ReactNode
}

/** Everything the name column shows, whatever query produced the row. */
export interface RankingTableIdentity {
  rank: number
  displayName: string
  userKey: string | null
  isMember: boolean
  isPatron?: boolean
  isCurrentUser: boolean
  /** The série of the player on the season board. */
  series?: MultiplayerSeries | null
  frameKey?: MultiplayerFrameKey | null
  /** The displayed medal beside a patron frame. */
  medalKey?: string | null
  /** Screens add their own chip here, like the league owner mark. */
  extra?: ReactNode
  /** A short line under the name on a phone, for example "8/12 · Série B". CSS draws it. */
  sub?: string | null
}

/** The loadout of one row, in the words of the client row types. */
export interface RankingLoadout {
  isMember: boolean
  isPatron?: boolean | null
  equippedFrameKey?: string | null
  equippedMedalKey?: string | null
}

/**
 * The frame fields of an identity. The member, patron and medal rules come from
 * multiplayerPlayerFrameKey, the same rule as the room seats and the league table.
 */
export function rankingFrameIdentity(loadout: RankingLoadout): Pick<RankingTableIdentity, 'isPatron' | 'frameKey' | 'medalKey'> {
  return {
    isPatron: loadout.isPatron === true,
    frameKey: multiplayerPlayerFrameKey({
      is_member: loadout.isMember,
      is_patron: loadout.isPatron ?? undefined,
      equipped_frame_key: loadout.equippedFrameKey,
    }),
    medalKey: loadout.equippedMedalKey ?? null,
  }
}

/** The first letter or digit of a name, in capitals. An emoji or a symbol name keeps its first sign. */
export function rankingInitial(name: string): string {
  const letter = name.match(/[\p{L}\p{N}]/u)?.[0] ?? Array.from(name.trim())[0] ?? '?'
  return letter.toLocaleUpperCase()
}

/** The classes that mark a ranked entry: a table row or a podium card. */
function entryClasses(identity: RankingTableIdentity, className?: string | null): string {
  return [
    'ranking-row',
    identity.isCurrentUser ? 'is-current-user' : '',
    identity.isMember ? 'is-member' : '',
    identity.isPatron ? 'is-patron' : '',
    className ?? '',
  ].filter(Boolean).join(' ')
}

/** The name, the profile link and the badges. The table row and the podium card share it. */
export function RankingIdentityName({
  identity,
  onOpenProfile,
}: {
  identity: RankingTableIdentity
  onOpenProfile?: (userKey: string) => void
}) {
  const profileUserKey = identity.userKey
  return (
    <>
      {profileUserKey && onOpenProfile ? (
        <button
          type="button"
          className="link-btn ranking-name-text"
          aria-label={L(`abrir perfil de ${identity.displayName}`, `open ${identity.displayName}'s profile`, `abrir perfil de ${identity.displayName}`)}
          onClick={() => onOpenProfile(profileUserKey)}
        >
          {identity.displayName}
        </button>
      ) : (
        <span className="ranking-name-text">{identity.displayName}</span>
      )}
      {identity.isCurrentUser && <span className="daily-ranking-you">{L('você', 'you', 'tú')}</span>}
      <MembershipBadge
        tier={membershipTier({ is_member: identity.isMember, is_patron: identity.isPatron })}
        className="daily-ranking-member"
        crown
      />
      {identity.series && <MultiplayerSeriesChip series={identity.series} />}
      {identity.extra}
    </>
  )
}

/** The round badge of a player: the initial inside the equipped frame, with the frame seal. */
export function RankingAvatar({ identity }: { identity: RankingTableIdentity }) {
  return (
    <PlayerFrame
      className="ranking-avatar"
      frameKey={identity.frameKey ?? null}
      medalKey={identity.medalKey}
      isMember={identity.isMember}
      isPatron={identity.isPatron}
      iconVariant="seat"
    >
      <span className="ranking-avatar-initial" aria-hidden="true">{rankingInitial(identity.displayName)}</span>
    </PlayerFrame>
  )
}

function RankingTableRow<Row>({
  columns,
  row,
  identity,
  onOpenProfile,
  className,
  avatars,
  unranked,
}: {
  columns: RankingTableColumn<Row>[]
  row: Row
  identity: RankingTableIdentity
  onOpenProfile?: (userKey: string) => void
  className?: string | null
  avatars: boolean
  unranked: boolean
}) {
  return (
    <tr className={entryClasses(identity, className)}>
      <td className="ranking-pos">{unranked ? null : `#${identity.rank}`}</td>
      <td className="ranking-name-cell">
        <span className="ranking-name-inner">
          {avatars && <RankingAvatar identity={identity} />}
          <span className="ranking-name-block">
            <span className="ranking-name-line">
              <RankingIdentityName identity={identity} onOpenProfile={onOpenProfile} />
            </span>
            {identity.sub && <span className="ranking-name-sub" data-sub={identity.sub} aria-hidden="true" />}
          </span>
        </span>
      </td>
      {columns.map((column) => <td key={column.key} data-col={column.key}>{column.cell(row)}</td>)}
    </tr>
  )
}

function RankingTableGrid<Row>({
  columns,
  rows,
  rowKey,
  identity,
  onOpenProfile,
  className,
  rowClassName,
  avatars,
  unranked,
  headerHidden = false,
}: {
  columns: RankingTableColumn<Row>[]
  rows: Row[]
  rowKey: (row: Row) => string
  identity: (row: Row) => RankingTableIdentity
  onOpenProfile?: (userKey: string) => void
  className?: string
  rowClassName?: (row: Row) => string | null | undefined
  avatars: boolean
  unranked: boolean
  /** The own row repeats the header for screen readers only. */
  headerHidden?: boolean
}) {
  return (
    <div className={`ranking-table-wrap ${className ?? ''}`.trim()}>
      <table className="ranking-table">
        {/* The columns carry the widths, so the table and the pinned own row line up. */}
        <colgroup>
          <col className="ranking-col-pos" />
          <col className="ranking-col-name" />
          {columns.map((column) => <col key={column.key} data-col={column.key} />)}
        </colgroup>
        <thead className={headerHidden ? 'ranking-visually-hidden' : undefined}>
          <tr>
            <th scope="col">{unranked ? null : '#'}</th>
            <th scope="col">{L('nome', 'name', 'nombre')}</th>
            {columns.map((column) => <th key={column.key} scope="col" data-col={column.key}>{column.header}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <RankingTableRow
              key={rowKey(row)}
              columns={columns}
              row={row}
              identity={identity(row)}
              onOpenProfile={onOpenProfile}
              className={rowClassName?.(row)}
              avatars={avatars}
              unranked={unranked}
            />
          ))}
        </tbody>
      </table>
    </div>
  )
}

interface Props<Row> {
  columns: RankingTableColumn<Row>[]
  rows: Row[]
  rowKey: (row: Row) => string
  identity: (row: Row) => RankingTableIdentity
  onOpenProfile?: (userKey: string) => void
  /** Classes for the table wrapper. The own row gets them too. */
  className?: string
  /** Extra classes for one row. The série table marks its promotion and relegation rows here. */
  rowClassName?: (row: Row) => string | null | undefined
  /** The caller row outside the page. It stays at the bottom of the box. */
  ownRow?: Row | null
  /** A board of clubs has no player, so it has no avatar. */
  avatars?: boolean
  /** A list with no order to show, like the members of a frozen league: the place cells stay empty. */
  unranked?: boolean
}

export function RankingTable<Row>({
  columns,
  rows,
  rowKey,
  identity,
  onOpenProfile,
  className,
  rowClassName,
  ownRow,
  avatars = true,
  unranked = false,
}: Props<Row>) {
  const grid = { columns, rowKey, identity, onOpenProfile, className, rowClassName, avatars, unranked }
  return (
    <div className="ranking-list">
      {rows.length > 0 && <RankingTableGrid {...grid} rows={rows} />}
      {ownRow && (
        <div className="ranking-own">
          <span className="ranking-visually-hidden">{L('Sua posição', 'Your place', 'Tu posición')}</span>
          <RankingTableGrid {...grid} rows={[ownRow]} headerHidden={rows.length > 0} />
        </div>
      )}
    </div>
  )
}

/** "1º" in Portuguese and Spanish, "1st" in English. */
function podiumPlace(rank: number): string {
  const english = rank === 1 ? '1st' : rank === 2 ? '2nd' : rank === 3 ? '3rd' : `${rank}th`
  return L(`${rank}º`, english, `${rank}º`)
}

/**
 * The first three rows of a page as framed cards. The DOM keeps the rank order for screen
 * readers. CSS puts the first place in the middle.
 */
export function RankingPodium<Row>({
  rows,
  rowKey,
  identity,
  score,
  detail,
  onOpenProfile,
}: {
  rows: Row[]
  rowKey: (row: Row) => string
  identity: (row: Row) => RankingTableIdentity
  score: (row: Row) => ReactNode
  detail?: (row: Row) => ReactNode
  onOpenProfile?: (userKey: string) => void
}) {
  const podium = rows.slice(0, 3)
  if (podium.length === 0) return null
  return (
    <ol className={`ranking-podium has-${podium.length}`} aria-label={L('Pódio', 'Podium', 'Podio')}>
      {podium.map((row, index) => {
        const person = identity(row)
        return (
          <li key={rowKey(row)} className={`ranking-podium-slot is-place-${index + 1}`}>
            <PlayerFrame
              className={entryClasses(person, 'ranking-podium-card')}
              frameKey={person.frameKey ?? null}
              medalKey={person.medalKey}
              isMember={person.isMember}
              isPatron={person.isPatron}
              iconVariant="seat"
            >
              <span className="ranking-podium-place">{podiumPlace(person.rank)}</span>
              <span className="ranking-podium-avatar" aria-hidden="true">{rankingInitial(person.displayName)}</span>
              <span className="ranking-podium-name">
                <RankingIdentityName identity={{ ...person, series: null }} onOpenProfile={onOpenProfile} />
              </span>
              <strong className="ranking-podium-score">{score(row)}</strong>
              {detail && <span className="ranking-podium-detail">{detail(row)}</span>}
            </PlayerFrame>
          </li>
        )
      })}
    </ol>
  )
}

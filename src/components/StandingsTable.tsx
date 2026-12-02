import { memo, type Key, type ReactNode } from 'react'

export interface StandingsTableCell {
  content: ReactNode
  className?: string
}

export interface StandingsTableRow {
  key: Key
  className?: string
  cells: readonly StandingsTableCell[]
}

interface StandingsTableProps {
  headers?: readonly StandingsTableCell[]
  rows: readonly StandingsTableRow[]
}

export const StandingsTable = memo(function StandingsTable({ headers, rows }: StandingsTableProps) {
  return (
    <table className="standings">
      {headers && (
        <thead>
          <tr>
            {headers.map((header, index) => <th key={index} className={header.className}>{header.content}</th>)}
          </tr>
        </thead>
      )}
      <tbody>
        {rows.map((row) => (
          <tr key={row.key} className={row.className}>
            {row.cells.map((cell, index) => <td key={index} className={cell.className}>{cell.content}</td>)}
          </tr>
        ))}
      </tbody>
    </table>
  )
})

interface StandingsCardProps extends StandingsTableProps {
  title: ReactNode
  note?: ReactNode
  className?: string
}

export const StandingsCard = memo(function StandingsCard({ title, note, className, headers, rows }: StandingsCardProps) {
  return (
    <aside className={`table-box${className ? ` ${className}` : ''}`}>
      <h3>{title}</h3>
      <StandingsTable headers={headers} rows={rows} />
      {note && <p className="bracket-note">{note}</p>}
    </aside>
  )
})

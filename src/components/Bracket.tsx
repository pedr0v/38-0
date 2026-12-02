import { memo, type ReactNode } from 'react'

interface BracketProps {
  className?: string
  note?: ReactNode
  /**
   * The label of the "i" that keeps the note folded until the player asks for it. Without a label
   * the note stays open above the bracket.
   */
  noteSummary?: ReactNode
  children?: ReactNode
}

export const Bracket = memo(function Bracket({ className, note, noteSummary, children }: BracketProps) {
  return (
    <div className={`bracket${className ? ` ${className}` : ''}`}>
      {note != null && (noteSummary != null ? (
        <details className="bracket-rule">
          <summary><span className="bracket-rule-mark" aria-hidden="true">i</span>{noteSummary}</summary>
          <div className="bracket-note">{note}</div>
        </details>
      ) : <div className="bracket-note">{note}</div>)}
      {children != null && <div className="bracket-cols">{children}</div>}
    </div>
  )
})

interface BracketRoundProps {
  title: ReactNode
  children?: ReactNode
}

export function BracketRound({ title, children }: BracketRoundProps) {
  return (
    <div className="bracket-col">
      <h4 className="bracket-col-title">{title}</h4>
      {children}
    </div>
  )
}

interface BracketTieProps {
  className?: string
  children: ReactNode
}

export function BracketTie({ className, children }: BracketTieProps) {
  return <div className={`tie-row${className ? ` ${className}` : ''}`}>{children}</div>
}

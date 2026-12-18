import type { CSSProperties, ReactNode } from 'react'
import { useAppShell, useAppShellPhone } from '../../appShell'
import { revealFocusedAction } from '../../revealFocusedAction'
import { haptic } from '../../haptics'
import { L } from '../../i18n'
import { useOnline } from '../../useOnline'
import { appAvatarInitials, appAvatarTone } from './appKitAvatar'
import './AppKit.css'

// The building blocks of the four tabs in the app shell of a phone (mobile rework, phase 4):
// sections, grouped rows, pills, chips, and the loading, empty and error states. Only a screen
// drawn inside the shell renders them (useAppShellPhone): outside it no node has these classes.

/** The chevron at the end of a row that goes somewhere. */
export function AppChevron() {
  return (
    <svg className="app-row-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m9 5 7 7-7 7" />
    </svg>
  )
}

interface AppSectionProps {
  /** The heading. Without one the section is a plain block with the spacing of a section. */
  title?: ReactNode
  /** The id of the heading: the section is labelled by it. */
  titleId?: string
  /** A second-level section inside another one ("Nova campanha" under "Sua campanha"). */
  minor?: boolean
  /** What sits at the end of the heading line: a link ("Ver salas") or a note ("agora"). */
  action?: ReactNode
  /** The small mono label of a group of settings ("App", "Ajuda"), in place of the display heading. */
  kicker?: boolean
  className?: string
  children?: ReactNode
}

/** A block of a tab: its heading line and what is under it. */
export function AppSection({ title, titleId, minor = false, action, kicker = false, className, children }: AppSectionProps) {
  const Heading = minor ? 'h3' : 'h2'
  return (
    <section
      className={`app-section${minor ? ' is-minor' : ''}${kicker ? ' is-kicker' : ''}${className ? ` ${className}` : ''}`}
      aria-labelledby={title && titleId ? titleId : undefined}
    >
      {title && (
        <div className="app-section-head">
          <Heading id={titleId}>{title}</Heading>
          {action}
        </div>
      )}
      {children}
    </section>
  )
}

/** The link at the end of a section heading. */
export function AppSectionLink({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return <button type="button" className="app-section-link" onClick={onClick}>{children}</button>
}

/** A card that holds rows, one under the other, with a hairline between them. */
export function AppGroup({ children, className, ariaLabel }: { children: ReactNode; className?: string; ariaLabel?: string }) {
  return (
    <div className={`app-group${className ? ` ${className}` : ''}`} role={ariaLabel ? 'group' : undefined} aria-label={ariaLabel}>
      {children}
    </div>
  )
}

interface AppRowProps {
  /** What comes before the text: avatars, a competition icon, a rank. */
  leading?: ReactNode
  title: ReactNode
  sub?: ReactNode
  /** What comes after the text: a pill, a button, a switch, a number. */
  trailing?: ReactNode
  /** A row that goes somewhere is a button with a chevron. */
  onClick?: () => void
  /** A row that opens a page of the site is a link with a chevron. */
  href?: string
  external?: boolean
  /** The row of the player (a ranking): a yellow wash. */
  highlight?: boolean
  /** A row that opens and closes a block under it: its state, and the id of that block. */
  expanded?: boolean
  controls?: string
  ariaLabel?: string
  className?: string
}

/** A row of a group. With `onClick` or `href` the whole row is the target. */
export function AppRow({ leading, title, sub, trailing, onClick, href, external = false, highlight = false, expanded, controls, ariaLabel, className }: AppRowProps) {
  const cls = `app-row${onClick || href ? ' is-link' : ''}${highlight ? ' is-highlight' : ''}${className ? ` ${className}` : ''}`
  const body = (
    <>
      {leading}
      <span className="app-row-main">
        <span className="app-row-title">{title}</span>
        {sub && <span className="app-row-sub">{sub}</span>}
      </span>
      {trailing}
      {(onClick || href) && <AppChevron />}
    </>
  )
  if (href) {
    return (
      <a className={cls} href={href} aria-label={ariaLabel} {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>
        {body}
      </a>
    )
  }
  if (onClick) {
    return (
      <button type="button" className={cls} aria-label={ariaLabel} aria-expanded={expanded} aria-controls={controls} onClick={onClick}>
        {body}
      </button>
    )
  }
  return <div className={cls} aria-label={ariaLabel}>{body}</div>
}

export type AppPillKind = 'live' | 'wait' | 'soft' | 'member' | 'outline'

/** A short state label: "Ao vivo", "3/8", "★ membro". */
export function AppPill({ kind = 'soft', children }: { kind?: AppPillKind; children: ReactNode }) {
  return <span className={`app-pill is-${kind}`}>{children}</span>
}

export interface AppChip<K extends string> {
  key: K
  label: ReactNode
  /** A mark after the label: the star of a member competition. */
  mark?: ReactNode
}

interface AppChipsProps<K extends string> {
  options: readonly AppChip<K>[]
  value: K
  onChange: (key: K) => void
  ariaLabel: string
}

/** One choice out of a row of chips that scrolls sideways (the competition of a new campaign). */
export function AppChips<K extends string>({ options, value, onChange, ariaLabel }: AppChipsProps<K>) {
  const shell = useAppShell()
  // A chip that changes the choice is a selection: a light tap of the phone (the haptic map).
  const pick = (key: K) => {
    if (shell && key !== value) haptic('select')
    onChange(key)
  }
  return (
    // Chromium leaves a chip that Tab focuses half out of the row, ring and all: the row scrolls it in.
    <div className="app-chips" role="group" aria-label={ariaLabel} onFocus={(event) => revealFocusedAction(event, 5)}>
      {options.map((option) => (
        <button key={option.key} type="button" className="app-chip" aria-pressed={option.key === value} onClick={() => pick(option.key)}>
          {option.label}
          {option.mark}
        </button>
      ))}
    </div>
  )
}

/** The initials of up to `max` people, overlapped (who is in a room). */
export function AppAvatars({ names, max = 3 }: { names: readonly string[]; max?: number }) {
  return (
    <span className="app-avatars" aria-hidden="true">
      {names.slice(0, max).map((name, index) => (
        <span key={`${index}:${name}`} className="app-avatar" data-tone={appAvatarTone(name)}>{appAvatarInitials(name)}</span>
      ))}
    </span>
  )
}

/** The square mark of a competition or of a destination: two letters or a glyph on a colour. */
export function AppMark({ children, tone = 'green' }: { children: ReactNode; tone?: 'green' | 'blue' | 'red' | 'gold' | 'ink' }) {
  return <span className="app-mark" data-tone={tone} aria-hidden="true">{children}</span>
}

/** The grey block that holds the place of what is loading. */
export function AppSkeleton({ height, className }: { height: number; className?: string }) {
  const style: CSSProperties = { height }
  return <div className={`app-sk${className ? ` ${className}` : ''}`} style={style} aria-hidden="true" />
}

/**
 * A loading note of a screen that also lives outside the shell: in the app shell it is the grey rows of
 * the kit (the plan: skeletons in place of "carregando…"), outside it stays the sentence it was.
 */
export function AppLoadingNote({ rows = 3, className, role, children }: { rows?: number; className?: string; role?: 'status'; children: string }) {
  const shell = useAppShell()
  if (shell) return <AppSkeletonRows rows={rows} label={children} />
  return <p className={className} role={role}>{children}</p>
}

/** A group of rows that are loading. It tells a screen reader once, and shows `rows` grey rows. */
export function AppSkeletonRows({ rows, label }: { rows: number; label?: string }) {
  return (
    <div className="app-group app-sk-rows" role="status" aria-label={label ?? L('Carregando…', 'Loading…', 'Cargando…')}>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="app-sk-row" aria-hidden="true">
          <span className="app-sk app-sk-dot" />
          <span className="app-sk-lines">
            <span className="app-sk app-sk-line" />
            <span className="app-sk app-sk-line is-short" />
          </span>
        </div>
      ))}
    </div>
  )
}

interface AppEmptyProps {
  /** A large display mark above the title ("0 × 0"). Decoration only. */
  glyph?: ReactNode
  title?: ReactNode
  children?: ReactNode
  /** The way out of the empty state: one button. */
  action?: ReactNode
}

/** Nothing to show yet, and what to do about it. */
export function AppEmpty({ glyph, title, children, action }: AppEmptyProps) {
  return (
    <div className={`app-empty${title ? '' : ' is-note'}`}>
      {glyph && <div className="app-empty-glyph" aria-hidden="true">{glyph}</div>}
      {title && <h3>{title}</h3>}
      {children && <p>{children}</p>}
      {action}
    </div>
  )
}

interface AppErrorCardProps {
  title: ReactNode
  children?: ReactNode
  onRetry?: () => void
  retryLabel?: string
}

/**
 * A list that did not load: what happened, and "Tentar de novo". While the device is offline in the
 * app shell of a phone, the "sem conexão" bar under the header says it and retries: the card is
 * only a muted line with its title.
 */
export function AppErrorCard({ title, children, onRetry, retryLabel }: AppErrorCardProps) {
  const phone = useAppShellPhone()
  const online = useOnline()
  if (phone && !online) return <p className="app-error is-offline">{title}</p>
  return (
    <div className="app-error" role="alert">
      <div className="app-error-card">
        <span className="app-row-main">
          <span className="app-row-title">{title}</span>
          {children && <span className="app-row-sub">{children}</span>}
        </span>
      </div>
      {onRetry && (
        <button type="button" className="app-btn is-ink is-small" onClick={onRetry}>
          {retryLabel ?? L('Tentar de novo', 'Try again', 'Intentar de nuevo')}
        </button>
      )}
    </div>
  )
}

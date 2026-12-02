import { useId, type CSSProperties } from 'react'
import { normalizeClubIdentity, type ClubIdentity } from '../clubIdentity'
import { L } from '../i18n'
import { multiplayerMedalIcon, multiplayerMedalLabel } from '../multiplayerMedals'
import './ClubIdentity.css'
// The title names live in a plain module (src/clubTitle.ts); the components import them from here.
export { clubTitle } from '../clubTitle'
export function clubStyle(identity: ClubIdentity): CSSProperties {
  return { '--club-primary': identity.primary, '--club-secondary': identity.secondary } as CSSProperties
}
// Shared by the actual broadcast, stadium tile and editor preview.
export function clubPitchStyle(identity: ClubIdentity): CSSProperties {
  const pitch = normalizeClubIdentity(identity).pitch
  const patterns = {
    striped: 'repeating-linear-gradient(90deg,transparent 0 28px,#ffffff13 28px 56px)',
    checkered: 'repeating-conic-gradient(#ffffff14 0% 25%,transparent 0% 50%)',
    plain: 'none',
    circles: 'repeating-radial-gradient(circle at center,transparent 0 18px,#ffffff14 18px 36px)',
  }
  return { backgroundColor: '#265c39', backgroundImage: patterns[pitch], backgroundSize: pitch === 'checkered' ? '56px 56px' : 'auto' }
}
export function ClubCrest({ identity, name, className = '' }: { identity?: unknown; name: string; className?: string }) {
  const c = normalizeClubIdentity(identity)
  const id = useId().replace(/:/g, '')
  const outlines = {
    shield: 'M32 3 L59 12 V36 C59 53 47 65 32 73 C17 65 5 53 5 36 V12 Z',
    round: 'M32 5 A30 33 0 1 1 32 71 A30 33 0 1 1 32 5 Z',
    diamond: 'M32 2 L62 36 L32 74 L2 36 Z',
    pennant: 'M5 5 H59 V69 L32 57 L5 69 Z',
  }
  const initials = c.initials || name.slice(0,2).toUpperCase()
  return <span className={`club-crest is-${c.shape} ${className}`} style={clubStyle(c)} role="img" aria-label={L(`Escudo de ${c.clubName || name}`,`${c.clubName || name} crest`,`Escudo de ${c.clubName || name}`)}>
    <svg viewBox="0 0 64 76" aria-hidden="true" focusable="false">
      <defs><clipPath id={`${id}-cut`}><path d={outlines[c.shape]}/></clipPath><linearGradient id={`${id}-shine`} x2="0.8" y2="1"><stop stopColor="#fff" stopOpacity=".18"/><stop offset=".5" stopColor="#fff" stopOpacity="0"/><stop offset="1" stopColor="#000" stopOpacity=".12"/></linearGradient></defs>
      <path d={outlines[c.shape]} fill={c.primary}/>
      <g clipPath={`url(#${id}-cut)`}>
        <path d="M24 0 H40 V76 H24Z" fill={c.secondary}/>
        <path d="M0 26 H64 V49 H0Z" fill={c.primary}/>
        <path d="M0 27 H64 M0 48 H64" stroke={c.secondary} strokeWidth="1" opacity=".65"/>
        <path d={outlines[c.shape]} fill={`url(#${id}-shine)`}/>
        <path d="M29 15 L32 9 L35 15 L41 16 L36 20 L37 26 L32 23 L27 26 L28 20 L23 16 Z" fill={c.secondary} stroke={c.primary} strokeWidth="1"/>
        <rect x="7" y="29" width="50" height="17" rx="2" fill="#f4ecd3"/>
        <text x="32" y="41.5" textAnchor="middle" fill="#18251e" fontFamily="Archivo Narrow, sans-serif" fontSize={initials.length>3?13:16} fontWeight="800" letterSpacing="1">{initials}</text>
        <path d="M27 55 H37 M29 59 H35" stroke={c.primary} strokeWidth="2" strokeLinecap="round"/>
      </g>
      <path d={outlines[c.shape]} fill="none" stroke="#18251e" strokeWidth="2"/>
      <path d={outlines[c.shape]} fill="none" stroke="#f4ecd3" strokeWidth="1" transform="translate(3 3.5) scale(.906)"/>
    </svg>
  </span>
}
export function ClubStadium({ identity, transparent = false }: { identity: ClubIdentity; transparent?: boolean }) {
  return <div className={`club-stadium is-${identity.pitch}`} style={{...clubStyle(identity), ...(transparent ? {backgroundColor: 'transparent', backgroundImage: 'none', backgroundSize: 'auto'} : clubPitchStyle(identity))}}><span>● {identity.stadium || L('Estádio do clube','Club stadium','Estadio del club')}</span></div>
}

export function ClubMedal({medalKey}: {medalKey: string | null | undefined}) {
  return medalKey ? <span className="club-featured-medal" title={multiplayerMedalLabel(medalKey)}>{multiplayerMedalIcon(medalKey)} {multiplayerMedalLabel(medalKey)}</span> : null
}

// How many animated pieces each entrance draws (ClubIdentity.css places them by --i). The rest draw 8.
const CLUB_ENTRY_PIECES: Partial<Record<ClubIdentity['entrance'], number>> = { confetti: 16, tifo: 12, drums: 3, floodlights: 2 }

export function ClubArrival({identity, name}: {identity: ClubIdentity; name: string}) {
  return <div className={`club-entry is-${identity.entrance}`} style={clubStyle(identity)} role="status">
    <span className="club-entry-fx" aria-hidden="true">{identity.entrance==='whistle' ? <svg viewBox="0 0 48 36"><path d="M4 17a12 12 0 1 0 24 0l16-5V4L22 7A12 12 0 0 0 4 17Z" fill="currentColor"/><circle cx="16" cy="18" r="5" fill="var(--paper)"/><path d="M31 2V-3M37 3l4-5M40 8l7-1" stroke="currentColor" strokeWidth="2"/></svg> : Array.from({length:CLUB_ENTRY_PIECES[identity.entrance] ?? 8},(_,i)=><i key={i} style={{'--i':i} as CSSProperties}/> )}</span>
    <ClubCrest identity={identity} name={name}/><div className="club-entry-copy"><strong>{identity.clubName||name}</strong><small>{L('chegou à sala','joined the room','llegó a la sala')}</small></div>
  </div>
}

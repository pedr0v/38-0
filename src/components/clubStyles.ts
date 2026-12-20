import { type CSSProperties } from 'react'
import { normalizeClubIdentity, type ClubIdentity } from '../clubIdentity'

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

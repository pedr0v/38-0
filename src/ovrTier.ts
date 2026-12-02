// The OVR color tier. The album sticker, the draft line-up and the share card use this rule.
// An OVR of 93 or more is a legend (red). An OVR of 87 or more is a star (green).
// The empty string is the plain tier: the OVR keeps the ink color.
export type OvrTier = 'legend' | 'star' | ''

export function ovrTier(overall: number): OvrTier {
  if (overall >= 93) return 'legend'
  if (overall >= 87) return 'star'
  return ''
}

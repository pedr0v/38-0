// The panel side of <AppSegments>: a segment names its panel through these ids.

/** The props of the panel a segment names. */
export function appSegmentPanel(idPrefix: string, key: string) {
  return { role: 'tabpanel' as const, id: `${idPrefix}-panel-${key}`, 'aria-labelledby': `${idPrefix}-tab-${key}` }
}

// @vitest-environment jsdom
// A national squad is told apart by its year ("República Tcheca 2012"), the last thing in its name
// and so the first an ellipsis eats. On a phone narrower than 360px the name wraps in the group
// table and in the room table. jsdom has no layout, so these read the cascade at each width; the
// pixels (every nation in pt, en and es) are measured in the PR.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { StandingsCard } from '../src/components/StandingsTable'
import { cascade } from './css-cascade'
import { type CssRule, parseRules } from './css-rules'

const RULES = parseRules(readFileSync(resolve(__dirname, '../src/index.css'), 'utf8'))

/** The rules that apply at a viewport width: those outside @media and those of a width query it meets. */
const rulesAt = (width: number): CssRule[] => RULES.flatMap((rule) => {
  if (!rule.media) return [rule]
  const conditions = [...rule.media.matchAll(/\((min|max)-width:\s*([\d.]+)px\)/g)]
  const onlyWidth = rule.media.replace(/\((?:min|max)-width:\s*[\d.]+px\)|@media|\band\b|\s/g, '') === ''
  const meets = conditions.every(([, side, px]) => (side === 'min' ? width >= Number(px) : width <= Number(px)))
  return onlyWidth && meets ? [{ ...rule, media: null }] : []
})

function nameStyle(width: number, element: Element) {
  const rules = rulesAt(width)
  const value = (property: string) => cascade(rules, element, [property])?.value ?? null
  return { maxWidth: value('max-width'), whiteSpace: value('white-space'), wrap: value('overflow-wrap') }
}

const row = (className: string, content: React.ReactNode) => [{ key: 1, cells: [{ content: 1 }, { content, className }, { content: 0 }] }]

const seasonName = (className = 'name standings-team') => render(<StandingsCard title="A" rows={row(className, 'República Tcheca 2012')} />)
  .container.querySelector('td.name')!

const roomName = () => render(
  <aside className="multiplayer-live-side multiplayer-room-side">
    <StandingsCard
      className="multiplayer-table-box multiplayer-standings-box"
      title="A"
      rows={row('name', <span className="team-name-label"><span className="team-name-copy">República Tcheca 2012</span></span>)}
    />
  </aside>,
).container.querySelector('.team-name-copy')!

describe('long nation names in the standings', () => {
  it.each([320, 344, 359])('wrap in the group table at %ipx', (width) => {
    expect(nameStyle(width, seasonName())).toEqual({ maxWidth: 'none', whiteSpace: 'normal', wrap: 'anywhere' })
  })

  it.each([[360, '96px'], [390, '96px'], [640, '96px'], [641, '130px'], [1440, '130px']])('stay on one line in the group table at %ipx', (width, maxWidth) => {
    expect(nameStyle(width, seasonName())).toEqual({ maxWidth, whiteSpace: 'nowrap', wrap: null })
  })

  it('leaves the player rankings, which share the table, on one line', () => {
    expect(nameStyle(320, seasonName('name'))).toEqual({ maxWidth: '96px', whiteSpace: 'nowrap', wrap: null })
  })

  it.each([320, 344, 359])('wrap in the room table at %ipx', (width) => {
    expect(nameStyle(width, roomName())).toMatchObject({ whiteSpace: 'normal', wrap: 'anywhere' })
  })

  it.each([360, 390, 1440])('stay on one line in the room table at %ipx', (width) => {
    expect(nameStyle(width, roomName())).toMatchObject({ whiteSpace: 'nowrap', wrap: null })
  })
})

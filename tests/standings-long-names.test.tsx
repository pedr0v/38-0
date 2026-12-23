// @vitest-environment jsdom
// A national squad is told apart by its year ("República Tcheca 2012"), the last thing in its name
// and so the first an ellipsis eats: the name wraps in the group table and in the room table.
// jsdom has no layout, so these read the cascade at each width; the pixels (every nation in pt, en
// and es) are measured in the PR.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { StandingsCard } from '../src/components/StandingsTable'
import { teamNameLabel } from '../src/components/teamNameLabelNode'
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

const row = (className: string, content: React.ReactNode) => [{ key: 1, cells: [{ content: 1 }, { content, className }, ...[3, 1, 0, 0, 2].map((n) => ({ content: n }))] }]

const seasonName = (className = 'name standings-team') => render(<StandingsCard title="A" rows={row(className, 'República Tcheca 2012')} />)
  .container.querySelector('td.name')!

const roomTable = () => render(
  <aside className="multiplayer-live-side multiplayer-room-side">
    <StandingsCard
      className="multiplayer-table-box multiplayer-standings-box"
      title="A"
      rows={row('name', teamNameLabel('República Tcheca 2012', false, true))}
    />
  </aside>,
).container

describe('long nation names in the standings', () => {
  it.each([[320, 'none'], [359, 'none'], [360, '96px'], [390, '96px'], [640, '96px'], [641, '130px'], [1440, '130px']])('wrap in the group table at %ipx', (width, maxWidth) => {
    expect(nameStyle(width, seasonName())).toEqual({ maxWidth, whiteSpace: 'normal', wrap: 'anywhere' })
  })

  it.each([[320, '96px'], [390, '96px'], [1440, '130px']])('leave the player rankings, which share the table, on one line at %ipx', (width, maxWidth) => {
    expect(nameStyle(width, seasonName('name'))).toEqual({ maxWidth, whiteSpace: 'nowrap', wrap: null })
  })

  it.each([320, 359, 360, 390, 430, 768, 1440])('wrap in the room table at %ipx', (width) => {
    expect(nameStyle(width, roomTable().querySelector('.team-name-copy')!)).toMatchObject({ whiteSpace: 'normal', wrap: 'anywhere' })
  })

  it.each([320, 390, 1440])('let the ADMIN badge drop below the name in the room table at %ipx', (width) => {
    expect(cascade(rulesAt(width), roomTable().querySelector('.team-name-label')!, ['flex-wrap'])?.value).toBe('wrap')
  })

  it.each([[320, '17px'], [390, '17px'], [430, '17px'], [431, '24px'], [1440, '24px']])('give the room name what the number columns can spare at %ipx', (width, column) => {
    expect(cascade(rulesAt(width), roomTable().querySelector('td:nth-child(4)')!, ['width'])?.value).toBe(column)
  })

  it.each([320, 390, 430])('keep room for three-digit points in the room table at %ipx', (width) => {
    expect(cascade(rulesAt(width), roomTable().querySelector('td:nth-child(3)')!, ['width'])?.value).toBe('24px')
  })

  it.each([[320, '24px'], [359, '24px'], [360, '29px'], [430, '29px'], [431, '32px']])('keep room for the goal difference in the room table at %ipx', (width, column) => {
    expect(cascade(rulesAt(width), roomTable().querySelector('td:last-child')!, ['width'])?.value).toBe(column)
  })
})

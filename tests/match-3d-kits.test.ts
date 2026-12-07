import { describe, expect, it } from 'vitest'
import { multiplayerMatchKits, soloMatchKits } from '../src/match3d/kits'

const red = { primary: '#d10018', secondary: '#f7edcc' }
const whitePatron = { patron: true, identity: { kit: 'stripes', kitPrimary: '#ffffff', kitSecondary: '#dddddd' } }
const greenPatron = { patron: true, identity: { kit: 'sash', kitPrimary: '#00ff00', kitSecondary: '#006600' } }
const redPatron = { patron: true, identity: { kit: 'sash', kitPrimary: '#d10018', kitSecondary: '#260000' } }

describe('3D match kits', () => {
  it('uses complete plain green and white multiplayer defaults', () => {
    expect(multiplayerMatchKits()).toEqual(['#00ff00', '#ffffff'].map(color => ({
      kit: 'plain', kitPrimary: color, kitSecondary: color, shorts: color, socks: color,
    })))
  })

  it('keeps the right-side Patron kit when it clashes and changes the default opponent kit', () => {
    const [left, right] = multiplayerMatchKits(null, greenPatron)
    expect(right).toMatchObject(greenPatron.identity)
    expect(left.kitPrimary).not.toBe(greenPatron.identity.kitPrimary)
  })

  it('keeps both active Patron customizations when their colors clash', () => {
    const [left, right] = multiplayerMatchKits(whitePatron, whitePatron)
    expect(left).toMatchObject(whitePatron.identity)
    expect(right).toMatchObject(whitePatron.identity)
  })

  it('does not use stale Patron customization after entitlement ends', () => {
    expect(multiplayerMatchKits({ ...whitePatron, patron: false })).toEqual(multiplayerMatchKits())
  })

  it('keeps the solo Patron kit for the away player when team colors clash', () => {
    const [user, opponent] = soloMatchKits(red, red, false, redPatron)
    expect(user).toMatchObject(redPatron.identity)
    expect(opponent.kitPrimary).not.toBe(redPatron.identity.kitPrimary)
  })

  it('uses the club palette for non-customized solo teams', () => {
    expect(soloMatchKits(red, red, true).map(kit => kit.kitPrimary)).toEqual([red.primary, red.secondary])
    expect(soloMatchKits(red, red, false).map(kit => kit.kitPrimary)).toEqual([red.secondary, red.primary])
  })

  it('uses historical Arsenal and Liverpool home and away strips by catalog squad ID', () => {
    const ids = { user: '2004-arsenal', opponent: '2020-liverpool' }
    const [arsenal, liverpoolAway] = soloMatchKits(red, red, true, null, ids)
    expect(arsenal).toMatchObject({ kitPrimary: '#ef0107', shorts: '#ffffff', socks: '#ffffff' })
    expect(liverpoolAway).toMatchObject({ kitPrimary: '#ffffff', shorts: '#182642', socks: '#ffffff' })
    const [arsenalAway, liverpool] = soloMatchKits(red, red, false, null, ids)
    expect(arsenalAway).toMatchObject({ kitPrimary: '#ffd52e', shorts: '#18346c', socks: '#ffd52e' })
    expect(liverpool).toMatchObject({ kitPrimary: '#c8102e', shorts: '#c8102e', socks: '#c8102e' })
  })

  it('uses the Manchester City strips for the seed 21 opponent catalog ID', () => {
    const city = { primary: '#6cabdd', secondary: '#1c2c5b' }
    const ids = { user: 'user', opponent: '2026-man-city' }
    expect(soloMatchKits(red, city, true, null, ids)[1]).toMatchObject({
      kit: 'plain', kitPrimary: '#171717', shorts: '#171717', socks: '#171717',
    })
    expect(soloMatchKits(red, city, false, null, ids)[1]).toMatchObject({
      kit: 'sash', kitPrimary: '#6cabdd', kitSecondary: '#ffffff', shorts: '#ffffff', socks: '#6cabdd',
    })
  })

  it('uses a contrasting historical strip against the actual black seed 21 home kit', () => {
    const testXI = { primary: '#000', secondary: '#fff' }
    const city = { primary: '#6CABDD', secondary: '#1C2C5B' }
    const [home, away] = soloMatchKits(testXI, city, true, null, { user: 'user', opponent: '2026-man-city' })
    expect(home).toMatchObject({ kit: 'plain', kitPrimary: '#000' })
    expect(away).toMatchObject({ kit: 'sash', kitPrimary: '#6cabdd', shorts: '#ffffff', socks: '#6cabdd' })
  })

  it('keeps a contrasting historical home kit against a visiting Patron', () => {
    const city = { primary: '#6CABDD', secondary: '#1C2C5B' }
    const ids = { opponent: '2026-man-city' }
    const [visitor, home] = soloMatchKits(red, city, false, redPatron, ids)
    expect(visitor).toMatchObject(redPatron.identity)
    expect(home).toMatchObject({ kit: 'sash', kitPrimary: '#6cabdd', shorts: '#ffffff', socks: '#6cabdd' })
    const [whiteVisitor, changedHome] = soloMatchKits(red, city, false, whitePatron, ids)
    expect(whiteVisitor).toMatchObject(whitePatron.identity)
    expect(changedHome).toMatchObject({ kit: 'plain', kitPrimary: '#171717', shorts: '#171717', socks: '#171717' })
  })

  it('uses the documented separate Brazil shorts and socks for both strips', () => {
    const ids = { user: '2026-brazil' }
    expect(soloMatchKits(red, red, true, null, ids)[0]).toMatchObject({
      kitPrimary: '#ffda24', shorts: '#163c91', socks: '#ffffff',
    })
    expect(soloMatchKits(red, red, false, null, ids)[0]).toMatchObject({
      kitPrimary: '#18366c', shorts: '#18366c', socks: '#0c0e14',
    })
  })
})

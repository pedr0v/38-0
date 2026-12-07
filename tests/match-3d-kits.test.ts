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
})

// @vitest-environment jsdom
import './dom-setup'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { MultiplayerBroadcast } from '../src/components/MultiplayerBroadcast'
import { ChatAuthorLabel } from '../src/components/TeamNameLabel'
import { CLUB_PITCHES, DEFAULT_CLUB_IDENTITY } from '../src/clubIdentity'
import type { MultiplayerLiveFixture } from '../src/multiplayer'
import { setLang } from '../src/i18n'

afterEach(cleanup)
const fixture = { homeName: 'Casa', awayName: 'Fora', events: [], incidents: [], shootout: [] } as unknown as MultiplayerLiveFixture
const props = { fixture, clock: 0, clockLabel: '0′', duration: 90, final: false, shownKicks: 0, penaltyScore: {home: 0, away: 0}, score: {home: 0, away: 0}, localizedRoundLabel: 'Final', localizedExitLabel: 'na final', isFinal: true, hasMe: false, perspectiveHome: true, mySide: 'home' as const, homeLabel: 'Casa', awayLabel: 'Fora', style: {}, incidentText: () => '' }
describe('stadium and chat cosmetics', () => {
  it.each(CLUB_PITCHES)('paints the whole scoreboard with the home %s pitch even without a stadium name', pitch => {
    const {container} = render(<MultiplayerBroadcast {...props} homeIdentity={{...DEFAULT_CLUB_IDENTITY, pitch}} awayIdentity={{...DEFAULT_CLUB_IDENTITY, pitch: pitch === 'plain' ? 'circles' : 'plain'}} />)
    const score = container.querySelector<HTMLElement>('.broadcast-pitch')!
    const header = container.querySelector<HTMLElement>('.round-label')!
    expect(score.style.backgroundColor).toBe('rgb(38, 92, 57)')
    expect(header.style.background).toBe('transparent')
    expect(container.querySelector<HTMLElement>('.scoreline')!.style.background).toBe('transparent')
    expect(score.style.backgroundImage).toContain(pitch === 'plain' ? 'none' : pitch === 'circles' ? 'radial-gradient' : pitch === 'checkered' ? 'conic-gradient' : 'linear-gradient')
  })
  it('uses the home stadium when the viewer is away', () => {
    const {container, getByText} = render(<MultiplayerBroadcast {...props} perspectiveHome={false} homeIdentity={{...DEFAULT_CLUB_IDENTITY, stadium:'Casa Azul', pitch:'circles'}} awayIdentity={{...DEFAULT_CLUB_IDENTITY, stadium:'Visitante', pitch:'plain'}} />)
    expect(getByText('● Casa Azul')).toBeTruthy()
    expect(container.querySelector<HTMLElement>('.club-stadium')!.style.backgroundImage).toBe('none')
    expect(container.querySelector<HTMLElement>('.broadcast-pitch')!.style.backgroundImage).toContain('radial-gradient')
  })
  it('keeps standard broadcasts working without a club identity', () => {
    const {container} = render(<MultiplayerBroadcast {...props}/>)
    expect(container.querySelector<HTMLElement>('.broadcast-pitch')!.style.backgroundImage).toBe('')
  })
  it('shows Patron label and color class even when the message only carries the member flag', () => {
    setLang('pt')
    const {container, getByText, queryByText} = render(<ChatAuthorLabel message={{is_member:true}} player={{is_member:true,is_patron:true}}>Patrono</ChatAuthorLabel>)
    expect(getByText('PATRONO')).toBeTruthy()
    expect(queryByText('MEMBRO')).toBeNull()
    expect(container.querySelector('.team-name-label.is-patron')).toBeTruthy()
  })
  it('keeps member styling and falls back to message membership for departed authors', () => {
    const {container} = render(<ChatAuthorLabel message={{is_member:true}}>Membro</ChatAuthorLabel>)
    expect(container.querySelector('.is-member')).toBeTruthy()
    expect(container.querySelector('.is-patron')).toBeNull()
  })
})

// @vitest-environment jsdom
//
// The draft album (redesign "Direção 1A", design 3D): the member "+1 sorteio" beside the re-roll
// button, the paywall rule for a free player, the ad slot, and the OVR tier colors on the sticker
// and on the line-up.
import './dom-setup'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShellProvider } from '../src/appShell'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { StickerCard } from '../src/components/StickerCard'
import type { Player, Squad } from '../src/data/types'
import { startRosterDraft, type DraftState, type PickedPlayer, type RosterDraftState } from '../src/engine/draft'
import { mulberry32 } from '../src/engine/rng'
import { setLang } from '../src/i18n'
import { ovrTier } from '../src/ovrTier'
import { Draft } from '../src/screens/Draft'
import { RosterDraft } from '../src/screens/RosterDraft'
import { POOLS } from './harness'
import { nativeRuntimeOf, nativeStoreName, STORE_APPS, STORELESS_NATIVE } from './native-runtime'

function authValue(paid: boolean): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    membershipReady: true,
    session: null,
    userId: paid ? 'member-1' : null,
    email: paid ? 'member@test.local' : null,
    isRegistered: paid,
    paid,
    renewsAt: null,
    paidUntil: null,
    patron: false,
    patronUntil: null,
    lifetimeMember: false,
    lifetimePatron: false,
    provider: null,
    subscriptionActive: false,
    subscriptionCanceled: false,
    discordId: null,
    displayName: paid ? 'Member' : null,
    displayNameChangedAt: null,
    favoriteClub: null,
    favoriteClubPrompted: true,
    cloudEnabled: false,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: false }),
    verifyEmailCode: async () => ({ ok: false }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => paid,
    updateDisplayName: async () => ({ ok: false }),
    setFavoriteClub: async () => ({ ok: false }),
  }
}

const squad: Squad = {
  id: 'test-club-1999',
  year: 1999,
  club: 'Test Club',
  shortName: 'Test',
  title: { pt: 'Campeão de teste', en: 'Test champion', es: 'Campeón de prueba' },
  titleType: 'guest',
  colors: { primary: '#111111', secondary: '#eeeeee' },
  curiosity: { pt: 'Curiosidade', en: 'Trivia', es: 'Curiosidad' },
  players: [
    { name: 'Open Keeper', pos: ['GOL'], overall: 80, facts: { role: 'titular' } },
    { name: 'Spare Striker', pos: ['CA'], overall: 84, facts: { role: 'reserva' } },
  ],
}

function picked(name: string, overall: number): PickedPlayer {
  return {
    name,
    overall,
    squadId: squad.id,
    club: squad.club,
    year: squad.year,
    title: squad.title,
    colors: squad.colors,
  }
}

// A three-slot draft: the keeper slot is open, the two outfield slots hold a legend and a star.
function draftState(overrides: Partial<DraftState> = {}): DraftState {
  return {
    formation: {
      id: 'test',
      name: 'Test',
      slots: [{ pos: 'GOL', label: 'GOL' }, { pos: 'CA', label: 'CA' }, { pos: 'PD', label: 'PD' }],
    },
    pots: [[squad], [], [], []],
    potPos: [0, -1, -1, -1],
    potSchedule: [3, 3, 3],
    pot: 3,
    stars: false,
    current: squad,
    rerolls: 3,
    rerollsTotal: 3,
    adGated: 0,
    picks: [null, picked('Picked Legend', 95), picked('Picked Star', 87)],
    skipped: [],
    ...overrides,
  }
}

interface RenderOptions {
  paid?: boolean
  draft?: DraftState
  encyclopedia?: boolean
  onUpsell?: (surface: string) => void
  onChange?: (draft: DraftState) => void
  disableMemberBonus?: boolean
  clock?: string | null
}

function renderDraft({ paid = false, draft = draftState(), encyclopedia = false, onUpsell, onChange = () => {}, disableMemberBonus, clock }: RenderOptions = {}) {
  return render(
    <AuthCtx.Provider value={authValue(paid)}>
      <Draft
        draft={draft}
        teamName="Test XI"
        encyclopedia={encyclopedia}
        onChange={onChange}
        onDone={() => {}}
        onUpsell={onUpsell}
        disableMemberBonus={disableMemberBonus}
        clock={clock}
      />
    </AuthCtx.Provider>,
  )
}

function installGtag() {
  const gtag = vi.fn()
  ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
  return gtag
}

beforeEach(() => {
  setLang('en')
  delete (window as unknown as { gtag?: unknown }).gtag
})

describe('draft album: the member "+1 sorteio"', () => {
  it('shows the offer to a free player beside the re-roll button and opens the member offer', () => {
    const gtag = installGtag()
    const onUpsell = vi.fn()
    const { container } = renderDraft({ onUpsell })

    const offer = screen.getByRole('button', { name: /\+1 re-roll/ })
    const rerollButton = screen.getByRole('button', { name: /^Re-roll \(3\)$/ })
    expect(offer.parentElement).toBe(rerollButton.parentElement)
    expect(offer.hasAttribute('disabled')).toBe(false)

    fireEvent.click(offer)
    expect(onUpsell).toHaveBeenCalledOnce()
    expect(onUpsell).toHaveBeenCalledWith('draft', undefined)
    expect(gtag).toHaveBeenCalledWith('event', 'membership_cta_clicked', expect.objectContaining({ surface: 'draft' }))
    // The free player keeps the draft ad.
    expect(container.querySelector('.insert-draft')).toBeTruthy()
  })

  it.each(STORE_APPS)('names no web price in the app store build but keeps the offer clickable ($store)', (native) => {
    const restoreRuntime = nativeRuntimeOf(native)
    try {
      const onUpsell = vi.fn()
      const { container } = renderDraft({ onUpsell })
      // The ad slot shows the house membership fallback in the app, so the query stays in the dock.
      const dock = container.querySelector<HTMLElement>('.draft-dock')!
      const offer = within(dock).getByRole('button', { name: /\+1 re-roll/ })
      expect(offer.textContent).not.toMatch(/R\$|US\$|\/mo|\/mês/)
      fireEvent.click(offer)
      expect(onUpsell).toHaveBeenCalledWith('draft', undefined)
    } finally {
      restoreRuntime()
    }
  })

  // A native bundle without a recognized store sells nothing: the draft has no member offer, and the
  // re-roll of every player is still there.
  it.each(STORELESS_NATIVE.map((native) => [nativeStoreName(native), native] as const))('makes no member offer in a native bundle without a store (%s)', (_name, native) => {
    const restoreRuntime = nativeRuntimeOf(native)
    try {
      const onUpsell = vi.fn()
      const { container } = renderDraft({ onUpsell })
      expect(container.querySelector('.draft-perk')).toBeNull()
      expect(screen.queryByRole('button', { name: /\+1 re-roll/ })).toBeNull()
      expect(screen.getByRole('button', { name: /^Re-roll \(\d+\)$/ })).toBeTruthy()
      expect(container.textContent).not.toMatch(/R\$|US\$|store price|Become a 38-0 member/)
      expect(onUpsell).not.toHaveBeenCalled()
    } finally {
      restoreRuntime()
    }
  })

  it('keeps the offer clickable when the re-rolls are spent', () => {
    const onUpsell = vi.fn()
    renderDraft({ onUpsell, draft: draftState({ rerolls: 0 }) })

    expect(screen.getByRole('button', { name: /^Re-roll \(0\)$/ }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /\+1 re-roll/ }))
    expect(onUpsell).toHaveBeenCalledWith('draft', undefined)
  })

  it('shows members only the re-roll count, with their extra re-roll and no offer or ad', () => {
    const onUpsell = vi.fn()
    const onChange = vi.fn()
    const { container } = renderDraft({ paid: true, onUpsell, onChange, draft: draftState({ rerolls: 4, rerollsTotal: 4 }) })

    expect(screen.queryByRole('button', { name: /\+1 re-roll/ })).toBeNull()
    expect(container.querySelector('.draft-perk')).toBeNull()
    expect(screen.getByRole('button', { name: /^Re-roll \(4\)$/ })).toBeTruthy()

    // The draft already holds the member's re-roll, so nothing changes.
    expect(onChange).not.toHaveBeenCalled()
    // The last pip is the member's extra re-roll.
    const pips = [...container.querySelectorAll('.reroll-pips .pip')]
    expect(pips.map((pip) => pip.classList.contains('member'))).toEqual([false, false, false, true])
    expect(container.querySelector('.insert-draft')).toBeNull()
    expect(onUpsell).not.toHaveBeenCalled()
  })

  it('grants the member re-roll once when a free draft turns member', () => {
    const onChange = vi.fn()
    renderDraft({ paid: true, onChange, draft: draftState({ rerolls: 2, rerollsTotal: 3 }) })

    expect(onChange).toHaveBeenCalledOnce()
    expect(onChange.mock.calls[0][0]).toMatchObject({ rerolls: 3, rerollsTotal: 4 })
  })

  it('shows no dead button when the screen has no upsell handler', () => {
    renderDraft({ onUpsell: undefined })

    expect(screen.queryByRole('button', { name: /\+1 re-roll/ })).toBeNull()
    expect(screen.getByRole('button', { name: /^Re-roll \(3\)$/ })).toBeTruthy()
  })

  it('keeps the room clock in the dock and leaves it out of a solo draft', () => {
    const room = renderDraft({ onUpsell: vi.fn(), clock: '2:10' })
    expect(room.container.querySelector('.draft-dock .draft-dock-clock')?.textContent).toBe('⏱ 2:10')
    room.unmount()

    const solo = renderDraft({ onUpsell: vi.fn() })
    expect(solo.container.querySelector('.draft-dock-clock')).toBeNull()
  })

  it('shows no member perk where the room disables the member bonus', () => {
    const onChange = vi.fn()
    const free = renderDraft({ onUpsell: vi.fn(), disableMemberBonus: true })
    expect(screen.queryByRole('button', { name: /\+1 re-roll/ })).toBeNull()
    free.unmount()

    const member = renderDraft({ paid: true, onChange, disableMemberBonus: true })
    expect(member.container.querySelector('.draft-perk')).toBeNull()
    expect(onChange).not.toHaveBeenCalled()
  })
})

describe('roster draft (manager mode) album', () => {
  function renderRoster(paid: boolean, draft: RosterDraftState, onUpsell = vi.fn()) {
    return render(
      <AuthCtx.Provider value={authValue(paid)}>
        <RosterDraft draft={draft} teamName="Test XI" encyclopedia={false} onChange={() => {}} onDone={() => {}} onUpsell={onUpsell} />
      </AuthCtx.Provider>,
    )
  }

  it('opens the member offer from the free player\'s "+1 sorteio"', () => {
    const gtag = installGtag()
    const onUpsell = vi.fn()
    renderRoster(false, startRosterDraft(POOLS.english(), mulberry32(99), 3), onUpsell)

    const offer = screen.getByRole('button', { name: /\+1 re-roll/ })
    expect(offer.parentElement).toBe(screen.getByRole('button', { name: /^Re-roll \(3\)$/ }).parentElement)
    fireEvent.click(offer)
    expect(onUpsell).toHaveBeenCalledWith('draft', undefined)
    expect(gtag).toHaveBeenCalledWith('event', 'membership_cta_clicked', expect.objectContaining({ surface: 'draft' }))
    expect(screen.getByRole('button', { name: /Next squad/ })).toBeTruthy()
  })

  it('hides the offer for members and keeps the pot badge optional for an old saved roster draft', () => {
    const draft = startRosterDraft(POOLS.english(), mulberry32(99), 4)
    const member = renderRoster(true, draft)
    expect(member.container.querySelector('.draft-perk')).toBeNull()
    expect(screen.queryByRole('button', { name: /\+1 re-roll/ })).toBeNull()
    expect(member.container.querySelector('.pot-badge')).toBeTruthy()
    member.unmount()

    const legacy = renderRoster(true, { ...draft, pot: undefined, pots: undefined, potPos: undefined, potSchedule: undefined })
    expect(legacy.container.querySelector('.pot-badge')).toBeNull()
    expect(legacy.container.querySelector('.album-page .sticker-grid')).toBeTruthy()
  })
})

describe('OVR tier colors', () => {
  it('keeps the 93+ legend and 87+ star thresholds', () => {
    expect(ovrTier(99)).toBe('legend')
    expect(ovrTier(93)).toBe('legend')
    expect(ovrTier(92)).toBe('star')
    expect(ovrTier(87)).toBe('star')
    expect(ovrTier(86)).toBe('')
    expect(ovrTier(60)).toBe('')
  })

  it('colors the sticker OVR by tier and hides the tier with the rating', () => {
    const player = (overall: number): Player => ({ name: `Player ${overall}`, pos: ['CA'], overall, facts: { role: 'titular' } })
    const { container } = render(
      <>
        {[93, 87, 86].map((overall) => (
          <StickerCard key={overall} player={player(overall)} hidden={false} disabled={false} onClick={() => {}} />
        ))}
        <StickerCard player={player(97)} hidden disabled={false} onClick={() => {}} />
      </>,
    )

    const stickers = [...container.querySelectorAll('button.sticker')]
    const ratings = stickers.map((sticker) => sticker.querySelector('.sticker-rating'))
    expect(ratings.map((rating) => rating?.textContent)).toEqual(['93', '87', '86', '?'])
    expect(ratings[0]?.classList.contains('legend')).toBe(true)
    expect(ratings[1]?.classList.contains('star')).toBe(true)
    expect(ratings[2]?.classList.contains('star') || ratings[2]?.classList.contains('legend')).toBe(false)
    expect(stickers.map((sticker) => sticker.className.match(/is-(legend|star)/)?.[1] ?? null)).toEqual(['legend', 'star', null, null])
    expect(ratings[3]?.classList.contains('legend')).toBe(false)
  })

  it('colors the line-up OVR by the same tiers and hides it in Encyclopedia mode', () => {
    const classic = renderDraft()
    const lineupRatings = [...classic.container.querySelectorAll('.lineup-panel .slot-rating')]
    expect(lineupRatings.map((rating) => [rating.textContent, rating.className])).toEqual([
      ['95', 'slot-rating legend'],
      ['87', 'slot-rating star'],
    ])
    classic.unmount()

    const encyclopedia = renderDraft({ encyclopedia: true, draft: draftState({ rerolls: 1, rerollsTotal: 1 }) })
    expect(encyclopedia.container.querySelector('.lineup-panel .slot-rating')).toBeNull()
    expect(encyclopedia.container.querySelector('.sticker-rating.legend, .sticker-rating.star')).toBeNull()
    expect(encyclopedia.container.querySelector('.draft-dock-note')?.textContent).toBe('build your XI')
  })
})

// `draftState` has one squad in its only pot, so the engine has nothing to draw there.
describe('a re-roll with no other squad in the pot', () => {
  const reasons = {
    pt: 'Não há outro elenco para sortear neste pote.',
    en: 'There is no other squad to draw in this pot.',
    es: 'No hay otro plantel para sortear en este bombo.',
  } as const
  const rerollButton = () => document.querySelector<HTMLButtonElement>('button.draft-reroll')!
  const notice = () => document.querySelector('.draft-reroll-notice')

  function renderTraced(draft: DraftState, shell = false) {
    const onChange = vi.fn()
    const onTraceReroll = vi.fn()
    render(
      <AuthCtx.Provider value={authValue(false)}>
        <AppShellProvider value={shell}>
          <Draft
            draft={draft}
            teamName="Test XI"
            encyclopedia={false}
            onChange={onChange}
            onDone={() => {}}
            onTraceReroll={onTraceReroll}
          />
        </AppShellProvider>
      </AuthCtx.Provider>,
    )
    return { onChange, onTraceReroll }
  }

  // jsdom never sends a click to a disabled button, so the tap goes to the handler itself: the trace
  // stays clean even if the button were on.
  function tapHandler(button: HTMLButtonElement) {
    const propsKey = Object.keys(button).find((key) => key.startsWith('__reactProps$'))!
    ;(button as unknown as Record<string, { onClick: () => void }>)[propsKey].onClick()
  }

  it.each([false, true])('writes nothing to the trace and keeps the draft (app shell: %s)', (shell) => {
    const { onChange, onTraceReroll } = renderTraced(draftState(), shell)
    tapHandler(rerollButton())
    expect(onTraceReroll).not.toHaveBeenCalled()
    expect(onChange).not.toHaveBeenCalled()
  })

  it.each(['pt', 'en', 'es'] as const)('turns the button off and says why (%s)', (lang) => {
    setLang(lang)
    for (const shell of [false, true]) {
      renderTraced(draftState(), shell)
      expect(rerollButton().disabled).toBe(true)
      expect(notice()?.textContent).toBe(reasons[lang])
      expect(rerollButton().getAttribute('aria-describedby')).toBe(notice()?.id)
      expect(rerollButton().title).toBe(reasons[lang])
      cleanup()
    }
  })

  it('leaves the re-roll on while the pot has another squad', () => {
    const { onChange, onTraceReroll } = renderTraced(draftState({ pots: [[], [], [], [squad, { ...squad, id: 'other-club-1999' }]] }))
    expect(notice()).toBeNull()
    fireEvent.click(rerollButton())
    expect(onTraceReroll).toHaveBeenCalledExactlyOnceWith('draft')
    expect(onChange.mock.calls[0][0]).toMatchObject({ rerolls: 2, current: { id: 'other-club-1999' } })
  })

  it('does not blame the pot when the re-rolls are spent', () => {
    renderTraced(draftState({ rerolls: 0 }))
    expect(rerollButton().disabled).toBe(true)
    expect(notice()).toBeNull()
  })

  it('does the same in the roster draft', () => {
    const start = startRosterDraft(POOLS.english(), mulberry32(3), 3)
    const draft: RosterDraftState = { ...start, pots: start.pots!.map(() => [start.current]), potPos: [0, 0, 0, 0] }
    render(
      <AuthCtx.Provider value={authValue(false)}>
        <RosterDraft draft={draft} teamName="Test XI" encyclopedia={false} onChange={() => {}} onDone={() => {}} />
      </AuthCtx.Provider>,
    )
    expect(rerollButton().disabled).toBe(true)
    expect(notice()?.textContent).toBe(reasons.en)
  })
})

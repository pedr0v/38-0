// @vitest-environment jsdom
// Club kits (0233): the shirt pattern and its two colors, a Patrono perk picked in the profile
// customizer. Pins the drawing (six patterns, a trilingual label), the shared normalization of the
// server copy, the customizer (Patrono picks, everybody else sees the section locked with the PATRONO
// badge and the call, which asks before it leaves unsaved changes), where the shirt shows (public profile header,
// room sheet) and that a kit never reaches the engine.
import './dom-setup'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  save: vi.fn(), club: vi.fn(), profile: vi.fn(), request: vi.fn(), track: vi.fn(),
  patronCallAvailable: vi.fn(() => true),
}))
vi.mock('../src/clubProfile', () => ({ saveClubProfile: mocks.save, fetchClubProfile: mocks.club }))
vi.mock('../src/multiplayerProfile', async (original) => ({
  ...await original<typeof import('../src/multiplayerProfile')>(),
  fetchMultiplayerPublicProfile: mocks.profile,
}))
vi.mock('../src/multiplayerClient', () => ({ multiplayerRequest: mocks.request }))
vi.mock('../src/analytics', async (original) => ({ ...await original<typeof import('../src/analytics')>(), trackEvent: mocks.track }))
vi.mock('../src/patronOffer', async (original) => ({
  ...await original<typeof import('../src/patronOffer')>(),
  patronCallAvailable: mocks.patronCallAvailable,
}))

import { AuthCtx, useAuth, type AuthValue } from '../src/authContext'
import { setConfirmHost, type ConfirmRequest } from '../src/confirm'
import { CLUB_KITS, DEFAULT_CLUB_IDENTITY, effectiveClubIdentity, normalizeClubIdentity, type ClubIdentity } from '../src/clubIdentity'
import { clubKitLabel, clubKitShirtLabel, visibleClubKit } from '../src/clubKit'
import type { ClubProfile } from '../src/clubProfile'
import { ClubCustomizer } from '../src/components/ClubCustomizer'
import { ClubKit } from '../src/components/ClubKit'
import { PlayerActionsSheet } from '../src/components/PlayerActionsSheet'
import { getLang, setLang, type Lang } from '../src/i18n'
import type { MultiplayerPlayer } from '../src/multiplayer'
import { PATRON_CLUB_KITS_SURFACE } from '../src/patronOffer'
import { MultiplayerProfile } from '../src/screens/MultiplayerProfile'

const LANGS: Lang[] = ['pt', 'en', 'es']
const KIT = { kit: 'sash', kitPrimary: '#8a302b', kitSecondary: '#ffffff' } as const
const owner = {
  displayName: 'Craque', slug: 'craque', bio: '', theme: 'classic', isOwner: true, isMember: false, isPatron: false,
  identity: DEFAULT_CLUB_IDENTITY, earnedTitles: [], equippedFrameKey: null, currentSeason: null,
} as unknown as ClubProfile
type Tier = 'free' | 'member' | 'patron'
const tiers = { free: { isMember: false, isPatron: false }, member: { isMember: true, isPatron: false }, patron: { isMember: true, isPatron: true } }

function FallbackAuth({ children, override }: { children: ReactNode; override: Partial<AuthValue> }) {
  return <AuthCtx.Provider value={{ ...useAuth(), ...override }}>{children}</AuthCtx.Provider>
}
function customizer(tier: Tier, identity: ClubIdentity = DEFAULT_CLUB_IDENTITY, auth: Partial<AuthValue> = {}, onPatronOffer = vi.fn()) {
  const profile = { ...owner, ...tiers[tier], identity }
  const view = render(<FallbackAuth override={{ patron: tier === 'patron', paid: tier !== 'free', ...auth }}>
    <ClubCustomizer profile={profile} medals={[]} onBack={() => {}} onSaved={() => {}} onPatronOffer={onPatronOffer} />
  </FallbackAuth>)
  const section = view.container.querySelector<HTMLElement>('#club-kit')!
  return { ...view, profile, section, onPatronOffer }
}
const radio = (section: HTMLElement, lang: Lang, kit: typeof CLUB_KITS[number]) => {
  setLang(lang)
  return within(section).getByRole('radio', { name: clubKitLabel(kit) })
}

const original = getLang()
beforeEach(() => {
  setLang('pt')
  mocks.patronCallAvailable.mockReset()
  mocks.patronCallAvailable.mockReturnValue(true)
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  setLang(original)
})

describe('the club kit drawing', () => {
  it.each(LANGS)('draws the six patterns, each named for a screen reader in %s', (lang) => {
    setLang(lang)
    const drawn = CLUB_KITS.map((kit) => {
      const { container } = render(<ClubKit kit={kit} primary="#253d66" secondary="#e8ba43" />)
      const shirt = screen.getByRole('img', { name: clubKitShirtLabel(kit) })
      expect(shirt.classList.contains(`is-${kit}`)).toBe(true)
      // The 1px outline, so a shirt in the paper's color still reads.
      expect(container.querySelector('.club-kit-outline')).toBeTruthy()
      const pattern = container.querySelector('.club-kit-pattern')
      if (kit === 'plain') expect(pattern).toBeNull()
      else expect(pattern?.getAttribute('fill')).toBe('#e8ba43')
      cleanup()
      return pattern?.getAttribute('d') ?? ''
    })
    expect(new Set(drawn).size).toBe(CLUB_KITS.length)
  })

  it('names every pattern in the three languages, without colour names', () => {
    const expected = {
      pt: ['Camisa lisa', 'Camisa listrada', 'Camisa com faixas horizontais', 'Camisa com faixa diagonal', 'Camisa meio a meio', 'Camisa com mangas de outra cor'],
      en: ['Plain shirt', 'Striped shirt', 'Hooped shirt', 'Shirt with a sash', 'Halved shirt', 'Shirt with contrast sleeves'],
      es: ['Camiseta lisa', 'Camiseta a rayas', 'Camiseta con franjas horizontales', 'Camiseta con banda diagonal', 'Camiseta mitad y mitad', 'Camiseta con mangas de otro color'],
    }
    for (const lang of LANGS) {
      setLang(lang)
      expect(CLUB_KITS.map(clubKitShirtLabel), lang).toEqual(expected[lang])
    }
  })

  it('hides the drawing inside a button that already names the pattern', () => {
    const { container } = render(<ClubKit kit="hoops" primary="#253d66" secondary="#e8ba43" decorative />)
    expect(screen.queryByRole('img')).toBeNull()
    expect(container.querySelector('.club-kit')?.getAttribute('aria-hidden')).toBe('true')
  })
})

describe('the kit in the club identity (client and server copy)', () => {
  it('lists the patterns of public.club_kits() in 0233, in order', () => {
    const sql = readFileSync(resolve(__dirname, '../supabase/migrations/0233_club_kits.sql'), 'utf8')
    const list = sql.match(/function public\.club_kits\(\)[\s\S]*?array\[([^\]]+)\]/)?.[1]
    expect(list?.split(',').map((item) => item.trim().replace(/'/g, ''))).toEqual([...CLUB_KITS])
  })

  it('normalizes the kit: a known pattern, #rrggbb lowercase, the crest defaults otherwise', () => {
    expect(normalizeClubIdentity({})).toMatchObject({ kit: 'plain', kitPrimary: '#245b3d', kitSecondary: '#f4ecd3' })
    expect(normalizeClubIdentity({ kit: 'sash', kitPrimary: '#8A302B', kitSecondary: '#FFFFFF' })).toMatchObject(KIT)
    expect(normalizeClubIdentity({ kit: 'camo', kitPrimary: 'url(https://bad)', kitSecondary: '#fff' }))
      .toMatchObject({ kit: 'plain', kitPrimary: '#245b3d', kitSecondary: '#f4ecd3' })
  })

  it('keeps the kit of a Patrono only, as club_identity_visible does', () => {
    const stored = { ...DEFAULT_CLUB_IDENTITY, ...KIT }
    expect(effectiveClubIdentity(stored, true, true)).toMatchObject(KIT)
    for (const [member, patron] of [[true, false], [false, false]]) {
      expect(effectiveClubIdentity(stored, member, patron)).toMatchObject({ kit: 'plain', kitPrimary: '#245b3d', kitSecondary: '#f4ecd3' })
    }
  })

  it('shows a kit beside the crest for a Patrono who picked one, never for anybody else', () => {
    const stored = { ...DEFAULT_CLUB_IDENTITY, ...KIT }
    expect(visibleClubKit(stored, true)).toEqual(KIT)
    expect(visibleClubKit(stored, false)).toBeNull()
    expect(visibleClubKit(DEFAULT_CLUB_IDENTITY, true)).toBeNull()
    expect(visibleClubKit(undefined, true)).toBeNull()
    expect(visibleClubKit({ ...DEFAULT_CLUB_IDENTITY, kit: 'stripes' }, true)).toMatchObject({ kit: 'stripes' })
  })
})

describe('the kit section of the profile customizer', () => {
  it('lets a Patrono pick a pattern and both colors, previewed and sent to club_update', async () => {
    mocks.save.mockResolvedValue({ ok: false, error: 'network' })
    const { section, container } = customizer('patron')
    expect(within(section).queryByText('Escolha a camisa e as cores do seu clube.')).toBeNull()
    expect(within(section).queryByRole('button', { name: 'Ver como ter' })).toBeNull()
    expect(section.querySelector('.patron-badge')?.textContent).toBe('PATRONO')

    fireEvent.click(radio(section, 'pt', 'sash'))
    expect(radio(section, 'pt', 'sash').getAttribute('aria-checked')).toBe('true')
    fireEvent.click(within(section).getByRole('button', { name: 'Cor da camisa #8a302b' }))
    fireEvent.change(within(section).getByLabelText('Cor do detalhe', { exact: true }), { target: { value: '#ffffff' } })
    // The public profile preview shows the shirt the visitors will see.
    expect(within(container.querySelector<HTMLElement>('.club-public-preview')!).getByRole('img', { name: 'Camisa com faixa diagonal' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce())
    expect(mocks.save.mock.calls[0][0].identity).toMatchObject(KIT)
  })

  it('moves the pick with the arrow keys, as a radio group', () => {
    const { section } = customizer('patron')
    fireEvent.keyDown(within(section).getByRole('radiogroup', { name: 'Modelo da camisa' }), { key: 'ArrowRight' })
    expect(radio(section, 'pt', 'stripes').getAttribute('aria-checked')).toBe('true')
    expect(document.activeElement).toBe(radio(section, 'pt', 'stripes'))
  })

  it.each(['free', 'member'] as const)('locks the section for a %s account: badge, one line and the call', async (tier) => {
    mocks.save.mockResolvedValue({ ok: false, error: 'network' })
    const { section, container, onPatronOffer } = customizer(tier)
    expect(section.querySelector('.patron-badge')?.textContent).toBe('PATRONO')
    expect(within(section).getByText('Escolha a camisa e as cores do seu clube.')).toBeTruthy()
    fireEvent.click(radio(section, 'pt', 'stripes'))
    expect(radio(section, 'pt', 'stripes').getAttribute('aria-checked')).toBe('false')
    expect(screen.getByText('Esta opção é exclusiva para Patronos.')).toBeTruthy()
    for (const input of within(section).getAllByLabelText(/^Cor d/)) expect((input as HTMLInputElement).disabled).toBe(true)
    // Nothing leaks: no shirt in the profile preview, nothing to save.
    expect(container.querySelector('.club-public-preview .club-kit')).toBeNull()
    expect((screen.getByRole('button', { name: 'Salvar' }) as HTMLButtonElement).disabled).toBe(true)

    // Nothing is unsaved: the call leaves at once, by its own surface, and is counted with its section.
    const confirm = vi.spyOn(window, 'confirm')
    try {
      fireEvent.click(within(section).getByRole('button', { name: 'Ver como ter' }))
      expect(confirm).not.toHaveBeenCalled()
    } finally {
      confirm.mockRestore()
    }
    expect(onPatronOffer.mock.calls).toEqual([[PATRON_CLUB_KITS_SURFACE]])
    expect(mocks.track).toHaveBeenCalledWith('membership_cta_clicked', { surface: 'patron_club_kits_lock', action: 'see_patron', lock_section: 'kit' })
  })

  // Every way out of the editor asks first: the call of the kit section leaves it for the plans page.
  it.each(['free', 'member'] as const)('asks a %s account before the call leaves unsaved changes, and "keep editing" keeps the draft', (tier) => {
    const { section, onPatronOffer } = customizer(tier)
    const bio = screen.getByLabelText(/^Bio · /) as HTMLTextAreaElement
    fireEvent.change(bio, { target: { value: 'Rascunho que ainda não salvei' } })
    expect((screen.getByRole('button', { name: 'Salvar' }) as HTMLButtonElement).disabled).toBe(false)
    const call = () => within(section).getByRole('button', { name: 'Ver como ter' })

    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    try {
      fireEvent.click(call())
      expect(confirm.mock.calls).toEqual([['Descartar as alterações não salvas?']])
      // "Continuar editando": the editor is still here, with the draft and its Save button.
      expect(onPatronOffer).not.toHaveBeenCalled()
      expect(bio.value).toBe('Rascunho que ainda não salvei')
      expect((screen.getByRole('button', { name: 'Salvar' }) as HTMLButtonElement).disabled).toBe(false)
      // "Descartar" leaves, by the surface of the kit section.
      confirm.mockReturnValue(true)
      fireEvent.click(call())
      expect(confirm).toHaveBeenCalledTimes(2)
      expect(onPatronOffer.mock.calls).toEqual([[PATRON_CLUB_KITS_SURFACE]])
    } finally {
      confirm.mockRestore()
    }
    // The tap is counted before the question, so a player who then stays is counted too.
    expect(mocks.track.mock.calls.filter(([name]) => name === 'membership_cta_clicked')).toEqual([
      ['membership_cta_clicked', { surface: 'patron_club_kits_lock', action: 'see_patron', lock_section: 'kit' }],
      ['membership_cta_clicked', { surface: 'patron_club_kits_lock', action: 'see_patron', lock_section: 'kit' }],
    ])
  })

  it('asks through the confirmation sheet in the app shell, and leaves only on its yes', async () => {
    const { section, onPatronOffer } = customizer('member')
    fireEvent.change(screen.getByLabelText(/^Bio · /), { target: { value: 'Rascunho' } })
    const asked: ConfirmRequest[] = []
    let answer: (yes: boolean) => void = () => {}
    const release = setConfirmHost((request) => { asked.push(request); return new Promise<boolean>((resolve) => { answer = resolve }) })
    try {
      fireEvent.click(within(section).getByRole('button', { name: 'Ver como ter' }))
      expect(asked).toEqual([{
        title: 'Descartar as alterações não salvas?', confirmLabel: 'Descartar', cancelLabel: 'Continuar editando', danger: true, surface: 'club_customizer',
      }])
      // While the sheet waits, and after "Continuar editando", nothing leaves.
      expect(onPatronOffer).not.toHaveBeenCalled()
      answer(false)
      await Promise.resolve()
      await Promise.resolve()
      expect(onPatronOffer).not.toHaveBeenCalled()
      expect((screen.getByLabelText(/^Bio · /) as HTMLTextAreaElement).value).toBe('Rascunho')
      fireEvent.click(within(section).getByRole('button', { name: 'Ver como ter' }))
      answer(true)
      await waitFor(() => expect(onPatronOffer.mock.calls).toEqual([[PATRON_CLUB_KITS_SURFACE]]))
    } finally {
      release()
    }
  })

  it.each(LANGS)('prints the lock in %s', (lang) => {
    setLang(lang)
    const { section } = customizer('member')
    const line = { pt: 'Escolha a camisa e as cores do seu clube.', en: "Pick your club's shirt and its colors.", es: 'Elige la camiseta y los colores de tu club.' }[lang]
    const legend = { pt: 'Uniforme', en: 'Kit', es: 'Uniforme' }[lang]
    const call = { pt: 'Ver como ter', en: 'See how to get it', es: 'Ver cómo tenerlo' }[lang]
    expect(section.querySelector('legend')?.textContent).toBe(legend)
    expect(section.querySelector('.patron-badge')?.textContent).toBe({ pt: 'PATRONO', en: 'PATRON', es: 'PATRONO' }[lang])
    expect(within(section).getByText(line)).toBeTruthy()
    expect(within(section).getByRole('button', { name: call })).toBeTruthy()
    expect(within(section).getAllByRole('radio').map((button) => button.textContent)).toEqual(CLUB_KITS.map(clubKitLabel))
  })

  it('shows no call before the account profile resolves, none where the tier does not sell, and none without a way to the plans page', () => {
    // The rule of every call (patronCallAvailable, src/patronOffer.ts) waits for the profile of the
    // account. Here it answers by that part alone, from the account the editor hands it.
    mocks.patronCallAvailable.mockImplementation(((account: { paidResolved: boolean }) => account.paidResolved) as () => boolean)
    const { section } = customizer('member', DEFAULT_CLUB_IDENTITY, { ready: true, paidResolved: false })
    expect(within(section).getByText('Escolha a camisa e as cores do seu clube.')).toBeTruthy()
    expect(within(section).queryByRole('button', { name: 'Ver como ter' })).toBeNull()
    cleanup()
    const resolved = customizer('member', DEFAULT_CLUB_IDENTITY, { ready: true, paidResolved: true })
    expect(within(resolved.section).getByRole('button', { name: 'Ver como ter' })).toBeTruthy()
    cleanup()
    mocks.patronCallAvailable.mockReset().mockReturnValue(false)
    const unsold = customizer('free')
    expect(within(unsold.section).queryByRole('button', { name: 'Ver como ter' })).toBeNull()
    cleanup()
    mocks.patronCallAvailable.mockReturnValue(true)
    const profile = { ...owner, ...tiers.member }
    const { container } = render(<FallbackAuth override={{ paid: true }}>
      <ClubCustomizer profile={profile} medals={[]} onBack={() => {}} onSaved={() => {}} />
    </FallbackAuth>)
    expect(within(container.querySelector<HTMLElement>('#club-kit')!).queryByRole('button', { name: 'Ver como ter' })).toBeNull()
  })

  it('keeps the stored kit of a lapsed Patrono, shown locked and sent back unchanged', async () => {
    mocks.save.mockResolvedValue({ ok: false, error: 'network' })
    const { section } = customizer('member', { ...DEFAULT_CLUB_IDENTITY, ...KIT })
    expect(radio(section, 'pt', 'sash').getAttribute('aria-checked')).toBe('true')
    fireEvent.change(screen.getByLabelText('Nome do clube'), { target: { value: 'Clube' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce())
    expect(mocks.save.mock.calls[0][0].identity).toMatchObject(KIT)
  })

  // The payload is built from the profile the editor holds now: a kit picked while it was a Patrono's
  // is not sent once it is not. (An editor that never learns of the change sends the pick, and the
  // server refuses it: club-patrons-only, supabase/tests/club-kits.sql.)
  it('sends the stored kit, not the pick, once the profile it holds is no longer a Patrono\'s', async () => {
    mocks.save.mockResolvedValue({ ok: false, error: 'network' })
    const { section, profile, rerender } = customizer('patron')
    fireEvent.click(radio(section, 'pt', 'halves'))
    rerender(<FallbackAuth override={{ patron: false, paid: true }}>
      <ClubCustomizer profile={{ ...profile, isPatron: false }} medals={[]} onBack={() => {}} onSaved={() => {}} />
    </FallbackAuth>)
    fireEvent.change(screen.getByLabelText('Nome do clube'), { target: { value: 'Clube' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce())
    expect(mocks.save.mock.calls[0][0].identity).toMatchObject({ kit: 'plain', kitPrimary: '#245b3d', kitSecondary: '#f4ecd3' })
  })
})

describe('where the kit shows', () => {
  function publicProfile(tier: Tier, identity: Partial<ClubIdentity>) {
    const profile = {
      slug: 'vila', userKey: 'a'.repeat(64), displayName: 'Jogador da Vila', bio: '', theme: 'stadium', isOwner: false,
      ...tiers[tier], memberSince: null, equippedFrameKey: null, equippedMedalKey: null, medals: [], currentSeason: null,
      earnedTitles: [], identity: { ...DEFAULT_CLUB_IDENTITY, clubName: 'Vila FC', ...identity },
    } as ClubProfile
    mocks.profile.mockResolvedValue({ ok: true, profile })
    mocks.club.mockResolvedValue(profile)
    return render(<MultiplayerProfile slug="vila" onBack={() => {}} onSignIn={() => {}} onSlugChange={() => {}} />)
  }

  it('puts the Patrono\'s kit beside the crest in the profile header, for any visitor', async () => {
    const { container } = publicProfile('patron', KIT)
    await screen.findByRole('heading', { name: 'Vila FC', level: 1 })
    const header = container.querySelector<HTMLElement>('.club-profile-header')!
    expect(within(header).getByRole('img', { name: 'Camisa com faixa diagonal' })).toBeTruthy()
    expect(header.querySelector('.club-crest + .club-kit, .player-actions-profile-frame + .club-kit')).toBeTruthy()
  })

  it.each([['member', KIT], ['free', KIT], ['patron', {}]] as const)('shows no kit in the header of a %s profile (%o)', async (tier, identity) => {
    const { container } = publicProfile(tier, identity)
    await screen.findByRole('heading', { name: 'Vila FC', level: 1 })
    expect(container.querySelector('.club-profile-header .club-kit')).toBeNull()
  })

  function sheet(target: Partial<MultiplayerPlayer>) {
    mocks.request.mockResolvedValue({ ok: false, error: 'test-stop' })
    const player = { id: 'p2', display_name: 'Rival', is_member: true, user_key: null, ...target } as MultiplayerPlayer
    return render(<PlayerActionsSheet userId="me" session={null} roomCode="ABC123" target={player} header={<span>Rival</span>}
      canAdmin={false} onClose={() => {}} onSnapshot={() => {}} onMuteChange={() => {}} />)
  }

  it('shows the kit of a Patrono in the room sheet, and of nobody else', async () => {
    const identity = { ...DEFAULT_CLUB_IDENTITY, ...KIT }
    const patron = sheet({ is_patron: true, club_identity: identity })
    expect(within(patron.container.querySelector<HTMLElement>('.player-actions-head')!).getByRole('img', { name: 'Camisa com faixa diagonal' })).toBeTruthy()
    await waitFor(() => expect(mocks.request).toHaveBeenCalled())
    cleanup()
    for (const target of [{ is_patron: false, club_identity: identity }, { is_patron: true, club_identity: DEFAULT_CLUB_IDENTITY }, { is_patron: true }]) {
      const view = sheet(target)
      expect(view.container.querySelector('.club-kit')).toBeNull()
      cleanup()
    }
  })
})

describe('a kit counts for nothing', () => {
  it('stays out of the engine, the game flow and the server replay', () => {
    const engineDir = resolve(__dirname, '../src/engine')
    const files = [
      ...readdirSync(engineDir, { recursive: true }).filter((name) => String(name).endsWith('.ts')).map((name) => resolve(engineDir, String(name))),
      resolve(__dirname, '../src/gameFlow.ts'),
      resolve(__dirname, '../supabase/functions/_shared/engineBundle.entry.ts'),
    ]
    expect(files.length).toBeGreaterThan(3)
    for (const file of files) {
      const text = readFileSync(file, 'utf8')
      expect(text, file).not.toMatch(/clubIdentity|clubKit|kitPrimary|club_identity/)
    }
  })
})

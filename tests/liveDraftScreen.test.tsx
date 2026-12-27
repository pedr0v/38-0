// @vitest-environment jsdom
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { setLang } from '../src/i18n'
import type { LiveDraftMeView, LiveDraftPick, LiveDraftPos, LiveDraftView } from '../src/multiplayerLiveDraft'
import {
  LIVE_DRAFT_POLLING,
  formatClock,
  liveDraftPollDelayMs,
  liveDraftServerList,
  newerLiveDraftView,
  toggleLiveDraftList,
  type LiveDraftClientView,
} from '../src/multiplayerLiveDraftClient'
import { LiveDraft } from '../src/screens/LiveDraft'

const mocks = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('../src/multiplayerClient', () => ({ multiplayerRequest: mocks.request }))

const SLOTS: LiveDraftPos[] = ['GOL', 'LD', 'ZAG', 'ZAG', 'LE', 'VOL', 'MEI', 'MEI', 'PD', 'CA', 'PE']

function pick(overrides: Partial<LiveDraftPick>): LiveDraftPick {
  return {
    round: 1,
    playerId: 'p1',
    slot: 0,
    pos: 'GOL',
    source: 'priority',
    squadIndex: 0,
    name: 'Marcos',
    overall: 86,
    squadId: 'palmeiras-1999',
    club: 'Palmeiras',
    year: 1999,
    at: 0,
    ...overrides,
  }
}

function meView(overrides: Partial<LiveDraftMeView> = {}): LiveDraftMeView {
  const goalkeeper = pick({ round: 1, source: 'priority' })
  return {
    playerId: 'p1',
    rank: 5,
    choice: null,
    list: [],
    pick: null,
    eligible: [1, 2, 3, 4],
    slots: SLOTS.map((pos, index) => ({ pos, pick: index === 0 ? goalkeeper : null })),
    absent: false,
    ...overrides,
  }
}

function view(overrides: Partial<LiveDraftView> = {}, version = 3): LiveDraftClientView {
  const now = Date.now()
  return {
    v: 1,
    rules: 1,
    version,
    serverNow: now,
    round: 4,
    rounds: 11,
    phase: 'choose',
    phaseEndsAt: now + 12_000,
    raceStartsAt: null,
    squad: {
      id: 'brasil-1994',
      club: 'Brasil',
      year: 1994,
      players: [
        { i: 0, name: 'Taffarel', overall: 85, pos: ['GOL'] },
        { i: 1, name: 'Jorginho', overall: 88, pos: ['LD'] },
        { i: 2, name: 'Branco', overall: 86, pos: ['LE'] },
        { i: 3, name: 'Romário', overall: 94, pos: ['CA'] },
        { i: 4, name: 'Dunga', overall: 87, pos: ['VOL'] },
      ],
    },
    roundPicks: [],
    contested: [],
    order: Array.from({ length: 16 }, (_, index) => ({
      playerId: `p${index + 1}`,
      displayName: index === 1 ? 'Fulano' : `Técnico ${index + 1}`,
      rank: [5, 3, 2, 4, 1][index] ?? index + 1,
      absent: false,
      picked: false,
    })).sort((a, b) => a.rank - b.rank),
    me: meView(),
    done: false,
    ...overrides,
  }
}

function respondWith(state: LiveDraftClientView, extra: Record<string, unknown> = {}) {
  mocks.request.mockImplementation(async () => ({ ok: true, liveDraft: state, roomStatus: 'drafting', ...extra }))
}

beforeEach(() => {
  setLang('pt')
  mocks.request.mockReset()
})
afterEach(() => vi.useRealTimers())

describe('Live draft screen', () => {
  it('shows the round, the priority and the fit, and sends one tap as the choice', async () => {
    const initial = view()
    mocks.request.mockImplementation(async (action: string) => action === 'live_draft_act'
      ? { ok: true, result: 'chosen', roomStatus: 'drafting', liveDraft: view({ me: meView({ choice: 3 }) }, 4) }
      : { ok: true, roomStatus: 'drafting', liveDraft: initial })
    render(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" />)

    expect(await screen.findByText('Rodada 4/11')).toBeTruthy()
    expect(mocks.request).toHaveBeenCalledWith('live_draft_state', expect.objectContaining({ code: 'ROOM1', playerId: 'p1', playerToken: 't1' }), LIVE_DRAFT_POLLING.stuckMs)
    expect(screen.getByText(/Sua prioridade: 5ª de 16\./)).toBeTruthy()
    const fit = screen.getByText('4 jogadores servem pra você')
    expect(fit.closest('.live-draft-fit')?.className).toContain('is-amber')
    expect(screen.getByRole('list', { name: 'Fases da rodada' }).querySelector('[aria-current="step"]')?.textContent).toContain('Escolha')

    // Fit first (best overall first), then the players that do not fit, dimmed and disabled.
    const rows = screen.getAllByRole('button', { name: /Taffarel|Jorginho|Branco|Romário|Dunga/ })
    expect(rows.map((row) => row.querySelector('.live-draft-player-name')?.textContent)).toEqual(['Romário', 'Jorginho', 'Dunga', 'Branco', 'Taffarel'])
    // The divider is its own list item, so it spans a full row of the card grid.
    const divider = screen.getByText('Não servem pra você').closest('li')!
    expect(divider.className).toBe('live-draft-divider-row')
    expect(divider.querySelector('button')).toBeNull()
    expect(divider.nextElementSibling?.querySelector('.live-draft-player-name')?.textContent).toBe('Taffarel')
    expect((rows[4] as HTMLButtonElement).disabled).toBe(true)
    expect(rows[4].className).toContain('is-unfit')

    fireEvent.click(rows[0])
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith('live_draft_act', { code: 'ROOM1', playerId: 'p1', playerToken: 't1', round: 4, squadIndex: 3 }))
    expect(await screen.findByText('✓ sua escolha')).toBeTruthy()
    expect(screen.getByText('Escolha registrada. Você pode trocar até o fim do tempo.')).toBeTruthy()
    const romario = screen.getByRole('button', { name: /Romário/ })
    expect(romario.getAttribute('aria-pressed')).toBe('true')
    expect(romario.className).toContain('is-chosen')
    expect(mocks.request.mock.calls.filter(([action]) => action === 'live_draft_act')).toHaveLength(1)
  })

  it('reveals a lost choice and keeps the taken player in place', async () => {
    const now = Date.now()
    respondWith(view({
      phase: 'reveal',
      phaseEndsAt: now + 2_000,
      raceStartsAt: now + 2_000,
      contested: [{ i: 3, winner: 'p2', contenders: 2 }],
      roundPicks: [{ playerId: 'p2', displayName: 'Fulano', name: 'Romário', overall: 94, pos: 'CA', source: 'priority', squadIndex: 3 }],
      me: meView({ choice: 3, eligible: [1, 2, 4] }),
    }))
    render(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" />)

    expect(await screen.findByText(/Você perdeu Romário para Fulano \(prioridade 3\)/)).toBeTruthy()
    const romario = screen.getByRole('button', { name: /Romário/ })
    expect(within(romario).getByText('levado por Fulano')).toBeTruthy()
    expect(within(romario).getByText('2 na disputa')).toBeTruthy()
    expect(romario.className).toContain('is-taken')
    // The server rejects claims during the reveal, so no row accepts a tap.
    for (const row of screen.getAllByRole('button', { name: /Taffarel|Jorginho|Branco|Romário|Dunga/ })) {
      expect((row as HTMLButtonElement).disabled).toBe(true)
    }
    expect(screen.getByText('Corrida abre em')).toBeTruthy()
  })

  it('opens the race to a manager without a pick and shows the fallback sources', async () => {
    respondWith(view({ phase: 'race', me: meView({ eligible: [1, 2] }) }))
    const race = render(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" />)
    expect(await screen.findByText('Corrida! Toque num jogador livre — quem tocar primeiro leva.')).toBeTruthy()
    expect(screen.getByText('2 jogadores servem pra você').closest('.live-draft-fit')?.className).toContain('is-red')
    expect((screen.getByRole('button', { name: /Jorginho/ }) as HTMLButtonElement).disabled).toBe(false)
    expect((screen.getByRole('button', { name: /Romário/ }) as HTMLButtonElement).disabled).toBe(true)
    race.unmount()

    const random = pick({ round: 4, slot: 1, pos: 'LD', source: 'random', squadIndex: 1, name: 'Jorginho', overall: 88 })
    respondWith(view({ phase: 'gap', me: meView({ pick: random, eligible: [] }) }))
    const draw = render(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" />)
    expect(await screen.findByText('Sorteio: você recebeu Jorginho (88).')).toBeTruthy()
    draw.unmount()

    const filler = pick({ round: 4, slot: 1, pos: 'LD', source: 'filler', squadIndex: null, name: 'Zé Reserva', overall: 70 })
    respondWith(view({ phase: 'choose', me: meView({ pick: filler, eligible: [] }) }))
    render(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" />)
    expect(await screen.findByText('Reforço: ninguém do elenco servia — você recebeu Zé Reserva (70) (pior que o elenco).')).toBeTruthy()
    expect(document.querySelector('.live-draft-fit')).toBeNull()
  })

  it('shows my XI with source badges and the priority order sheet', async () => {
    respondWith(view())
    render(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" />)
    const xi = await screen.findByRole('region', { name: /Meu XI · 1\/11/ })
    const badge = within(xi).getByTitle('prioridade')
    expect(badge.textContent).toBe('P')
    expect(within(xi).getByText('Marcos')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Prioridade 5ª' }))
    const order = await screen.findByRole('dialog', { name: 'Prioridade desta rodada' })
    const items = within(order).getAllByRole('listitem')
    expect(items).toHaveLength(16)
    expect(items[0].textContent).toContain('Técnico 5')
    expect(within(order).getByText(/você/).closest('li')?.className).toContain('is-me')
  })

  it('lets a spectator watch without actions and hands the room back when the draft ends', async () => {
    const onRoomChanged = vi.fn()
    respondWith(view({ me: null }))
    const watching = render(<LiveDraft code="ROOM1" />)
    expect(await screen.findByText(/Os técnicos escolhem em segredo/)).toBeTruthy()
    expect(mocks.request).toHaveBeenCalledWith('live_draft_state', { code: 'ROOM1' }, LIVE_DRAFT_POLLING.stuckMs)
    for (const row of screen.getAllByRole('button', { name: /Taffarel|Jorginho|Branco|Romário|Dunga/ })) {
      expect((row as HTMLButtonElement).disabled).toBe(true)
    }
    expect(screen.queryByRole('region', { name: /Meu XI/ })).toBeNull()
    watching.unmount()

    respondWith(view({ phase: 'done', done: true, phaseEndsAt: null, squad: null }), { roomStatus: 'ready' })
    render(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" onRoomChanged={onRoomChanged} />)
    expect(await screen.findByText('Draft encerrado')).toBeTruthy()
    await waitFor(() => expect(onRoomChanged).toHaveBeenCalled())
  })

  it('hands the room back once per room status, not again when the parent passes a new callback', async () => {
    const first = vi.fn()
    const second = vi.fn()
    respondWith(view({ phase: 'done', done: true, phaseEndsAt: null, squad: null }), { roomStatus: 'ready' })
    const screenView = render(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" onRoomChanged={first} />)
    await waitFor(() => expect(first).toHaveBeenCalledTimes(1))
    screenView.rerender(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" onRoomChanged={second} />)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).not.toHaveBeenCalled()
  })

  it('says it waits for the server when the phase clock reaches zero', async () => {
    respondWith(view({ phaseEndsAt: Date.now() - 500 }))
    render(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" />)
    expect(await screen.findByText('aguardando servidor')).toBeTruthy()
    expect(screen.getByRole('timer').textContent).toContain('0:00')
  })
})

// Rules 2: the human ranks up to 5 players, then the result shows.
const BIG_SQUAD = {
  id: 'brasil-1970',
  club: 'Brasil',
  year: 1970,
  players: ['Alfa', 'Bravo', 'Charlie', 'Delta', 'Eco', 'Foxtrot', 'Golf', 'Hotel'].map((name, i) => ({ i, name, overall: 90 - i, pos: ['MEI'] as LiveDraftPos[] })),
}

function listView(overrides: Partial<LiveDraftView> = {}, list: number[] = [], version = 3, meOverrides: Partial<LiveDraftMeView> = {}): LiveDraftClientView {
  return view({ rules: 2, me: meView({ list, choice: list[0] ?? null, ...meOverrides }), ...overrides }, version)
}

// A fake server for rules 2. It stores the last list it applied. With `gate`, a send waits until
// the test releases it, so the test can tap while a send is in flight.
function serveLists(options: { gate?: boolean; base?: Partial<LiveDraftView>; eligible?: number[]; rejectNext?: boolean } = {}) {
  let stored: number[] = []
  let version = 3
  let running = 0
  let most = 0
  const sends: number[][] = []
  const releases: Array<() => void> = []
  const snapshot = () => listView(options.base, stored, version, options.eligible ? { eligible: options.eligible } : {})
  let rejectNext = options.rejectNext ?? false
  mocks.request.mockImplementation(async (action: string, payload: { squadIndexes?: number[] }) => {
    if (action !== 'live_draft_act') return { ok: true, roomStatus: 'drafting', liveDraft: snapshot() }
    sends.push([...(payload.squadIndexes ?? [])])
    running += 1
    most = Math.max(most, running)
    if (options.gate) await new Promise<void>((resolve) => releases.push(resolve))
    running -= 1
    if (rejectNext) {
      rejectNext = false
      return { ok: true, result: 'not-eligible', roomStatus: 'drafting', liveDraft: snapshot() }
    }
    stored = [...(payload.squadIndexes ?? [])]
    version += 1
    return { ok: true, result: 'chosen', roomStatus: 'drafting', liveDraft: snapshot() }
  })
  return { sends, releases, concurrent: () => most, reject: () => { rejectNext = true } }
}

function listNames(): string[] {
  return Array.from(document.querySelectorAll('.live-draft-list-items .live-draft-list-name')).map((node) => node.textContent ?? '')
}

function placeBadges(): Record<string, string> {
  const places: Record<string, string> = {}
  for (const card of Array.from(document.querySelectorAll('.live-draft-player'))) {
    const rank = card.querySelector('.live-draft-rank')
    if (rank) places[card.querySelector('.live-draft-player-name')?.textContent ?? ''] = rank.textContent ?? ''
  }
  return places
}

describe('Live draft screen, rules 2', () => {
  it('shows two steps, the list instruction and the clocks of the choose phase', async () => {
    serveLists()
    render(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" />)
    expect(await screen.findByText('Rodada 4/11')).toBeTruthy()
    const steps = screen.getByRole('list', { name: 'Fases da rodada' })
    expect(Array.from(steps.querySelectorAll('li')).map((step) => step.textContent)).toEqual(['1Escolha', '2Resultado'])
    expect(steps.className).toContain('is-two')
    expect(steps.querySelector('[aria-current="step"]')?.textContent).toContain('Escolha')
    expect(screen.getByText('Escolha termina em')).toBeTruthy()
    expect(screen.getByText(/Toque até 5 jogadores, na ordem que você prefere\. No fim, quem tem prioridade maior escolhe primeiro: você leva o primeiro da sua lista que ainda estiver livre\. Sua prioridade: 5ª de 16\./)).toBeTruthy()
    expect(screen.getByText('Toque num jogador para começar a lista.')).toBeTruthy()
    expect(screen.getByText(/0\/5/)).toBeTruthy()
    // The legend of the XI has no race badge in rules 2.
    expect(document.querySelector('.live-draft-legend')?.textContent).not.toContain('corrida')
  })

  it('builds the list in tap order and sends the full list', async () => {
    const server = serveLists()
    render(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" />)
    await screen.findByText('Rodada 4/11')

    fireEvent.click(screen.getByRole('button', { name: /Romário/ }))
    await waitFor(() => expect(server.sends).toEqual([[3]]))
    expect(await screen.findByText('Lista salva. Você pode mudar até o fim do tempo.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Jorginho/ }))
    await waitFor(() => expect(server.sends).toEqual([[3], [3, 1]]))
    fireEvent.click(screen.getByRole('button', { name: /Dunga/ }))
    await waitFor(() => expect(server.sends).toEqual([[3], [3, 1], [3, 1, 4]]))
    await waitFor(() => expect(screen.queryByText('salvando…')).toBeNull())

    // The payload is the full list; it never carries the rules 1 field.
    const acts = mocks.request.mock.calls.filter(([action]) => action === 'live_draft_act')
    expect(acts[2][1]).toEqual({ code: 'ROOM1', playerId: 'p1', playerToken: 't1', round: 4, squadIndexes: [3, 1, 4] })
    expect(listNames()).toEqual(['Romário', 'Jorginho', 'Dunga'])
    expect(placeBadges()).toEqual({ Romário: '1', Jorginho: '2', Dunga: '3' })
    const romario = screen.getByRole('button', { name: /Romário/ })
    expect(romario.getAttribute('aria-pressed')).toBe('true')
    expect(romario.className).toContain('is-chosen')
    expect(within(romario).getByText('✓ opção 1')).toBeTruthy()
    expect(screen.getByRole('button', { name: /Branco/ }).getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByText(/3\/5/)).toBeTruthy()
  })

  it('sends nothing for a tap after the clock ends, and says the last saved list counts', async () => {
    const server = serveLists({ base: { phaseEndsAt: Date.now() - 100 } })
    render(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" />)
    await screen.findByText('Rodada 4/11')
    fireEvent.click(screen.getByRole('button', { name: /Romário/ }))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(server.sends).toEqual([])

    // A send that reaches the server after the settle gets 'reveal': the screen uses the rules 2 copy.
    const now = Date.now()
    mocks.request.mockImplementation(async (action: string) => action === 'live_draft_act'
      ? { ok: true, result: 'reveal', roomStatus: 'drafting', liveDraft: listView({ phase: 'reveal', phaseEndsAt: now + 4_000 }, [], 5) }
      : { ok: true, roomStatus: 'drafting', liveDraft: listView({ phaseEndsAt: now + 10_000 }, [], 4) })
    cleanup()
    render(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" />)
    await screen.findByText('Rodada 4/11')
    fireEvent.click(screen.getByRole('button', { name: /Romário/ }))
    expect(await screen.findByText('O tempo acabou. Valeu a última lista salva.')).toBeTruthy()
    expect(screen.queryByText('Calma: a corrida ainda não abriu.')).toBeNull()
  })

  it('removes a player from the middle of the list and moves the later ones up', async () => {
    const server = serveLists()
    render(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" />)
    await screen.findByText('Rodada 4/11')
    for (const name of [/Romário/, /Jorginho/, /Dunga/]) {
      const before = server.sends.length
      fireEvent.click(screen.getByRole('button', { name }))
      await waitFor(() => expect(server.sends.length).toBeGreaterThan(before))
      await waitFor(() => expect(screen.queryByText('salvando…')).toBeNull())
    }
    expect(server.sends[server.sends.length - 1]).toEqual([3, 1, 4])

    fireEvent.click(screen.getByRole('button', { name: /Jorginho/ }))
    await waitFor(() => expect(server.sends[server.sends.length - 1]).toEqual([3, 4]))
    await waitFor(() => expect(screen.queryByText('salvando…')).toBeNull())
    expect(listNames()).toEqual(['Romário', 'Dunga'])
    expect(placeBadges()).toEqual({ Romário: '1', Dunga: '2' })
    expect(screen.getByRole('button', { name: /Jorginho/ }).getAttribute('aria-pressed')).toBe('false')

    // The last player out leaves an empty list, and the list is still sent.
    fireEvent.click(screen.getByRole('button', { name: /Romário/ }))
    await waitFor(() => expect(server.sends[server.sends.length - 1]).toEqual([4]))
    fireEvent.click(screen.getByRole('button', { name: /Dunga/ }))
    await waitFor(() => expect(server.sends[server.sends.length - 1]).toEqual([]))
    await waitFor(() => expect(screen.getByText('Toque num jogador para começar a lista.')).toBeTruthy())
  })

  it('stops at 5 players and says the list is full', async () => {
    const server = serveLists({ base: { squad: BIG_SQUAD }, eligible: [0, 1, 2, 3, 4, 5, 6, 7] })
    render(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" />)
    await screen.findByText('Rodada 4/11')
    for (const name of ['Alfa', 'Bravo', 'Charlie', 'Delta', 'Eco']) {
      const before = server.sends.length
      fireEvent.click(screen.getByRole('button', { name: new RegExp(name) }))
      await waitFor(() => expect(server.sends.length).toBeGreaterThan(before))
    }
    await waitFor(() => expect(screen.queryByText('salvando…')).toBeNull())
    expect(listNames()).toEqual(['Alfa', 'Bravo', 'Charlie', 'Delta', 'Eco'])
    const hint = screen.getByText(/Lista cheia: 5 de 5\./)
    expect(hint.className).not.toContain('is-alert')

    const sent = server.sends.length
    fireEvent.click(screen.getByRole('button', { name: /Foxtrot/ }))
    await waitFor(() => expect(screen.getByText(/Lista cheia: 5 de 5\./).className).toContain('is-alert'))
    expect(server.sends).toHaveLength(sent)
    expect(listNames()).toEqual(['Alfa', 'Bravo', 'Charlie', 'Delta', 'Eco'])
    expect(screen.getByRole('button', { name: /Foxtrot/ }).getAttribute('aria-pressed')).toBe('false')

    // A tap on a player of the list makes room again.
    fireEvent.click(screen.getByRole('button', { name: /Charlie/ }))
    await waitFor(() => expect(server.sends[server.sends.length - 1]).toEqual([0, 1, 3, 4]))
    await waitFor(() => expect(screen.queryByText(/Lista cheia/)).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: /Foxtrot/ }))
    await waitFor(() => expect(server.sends[server.sends.length - 1]).toEqual([0, 1, 3, 4, 5]))
  })

  it('keeps the local list while a send is in flight and sends the newest list once', async () => {
    const server = serveLists({ gate: true })
    render(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" />)
    await screen.findByText('Rodada 4/11')

    fireEvent.click(screen.getByRole('button', { name: /Romário/ }))
    await waitFor(() => expect(server.releases).toHaveLength(1))
    // The cards stay open during the send, so the human can keep tapping.
    expect((screen.getByRole('button', { name: /Jorginho/ }) as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: /Jorginho/ }))
    fireEvent.click(screen.getByRole('button', { name: /Dunga/ }))
    expect(listNames()).toEqual(['Romário', 'Jorginho', 'Dunga'])
    expect(screen.getByText('salvando…')).toBeTruthy()
    expect(server.sends).toEqual([[3]])

    // A poll that returns now holds the old list. The local list stays on screen.
    document.dispatchEvent(new Event('visibilitychange'))
    await waitFor(() => expect(mocks.request.mock.calls.filter(([action]) => action === 'live_draft_state').length).toBeGreaterThan(1))
    expect(listNames()).toEqual(['Romário', 'Jorginho', 'Dunga'])
    expect(server.sends).toEqual([[3]])

    // The first send ends. The loop sends the newest list, not the steps in between.
    server.releases[0]()
    await waitFor(() => expect(server.releases).toHaveLength(2))
    expect(server.sends).toEqual([[3], [3, 1, 4]])
    expect(listNames()).toEqual(['Romário', 'Jorginho', 'Dunga'])
    server.releases[1]()
    await waitFor(() => expect(screen.queryByText('salvando…')).toBeNull())
    expect(server.sends).toEqual([[3], [3, 1, 4]])
    expect(server.concurrent()).toBe(1)
    expect(listNames()).toEqual(['Romário', 'Jorginho', 'Dunga'])
  })

  it('lets the list of the server view win when nothing is pending', async () => {
    const stored = { list: [4, 2] }
    mocks.request.mockImplementation(async () => ({ ok: true, roomStatus: 'drafting', liveDraft: listView({}, stored.list) }))
    render(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" />)
    await screen.findByText('Rodada 4/11')
    expect(listNames()).toEqual(['Dunga', 'Branco'])
    expect(placeBadges()).toEqual({ Dunga: '1', Branco: '2' })

    // The next poll brings another list (for example from another device).
    stored.list = [1]
    document.dispatchEvent(new Event('visibilitychange'))
    await waitFor(() => expect(listNames()).toEqual(['Jorginho']))
    expect(placeBadges()).toEqual({ Jorginho: '1' })
  })

  it('falls back to the server list and shows an error when the server rejects the list', async () => {
    const server = serveLists()
    render(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" />)
    await screen.findByText('Rodada 4/11')
    fireEvent.click(screen.getByRole('button', { name: /Romário/ }))
    await waitFor(() => expect(server.sends).toEqual([[3]]))
    await waitFor(() => expect(screen.queryByText('salvando…')).toBeNull())

    server.reject()
    fireEvent.click(screen.getByRole('button', { name: /Jorginho/ }))
    await waitFor(() => expect(server.sends).toEqual([[3], [3, 1]]))
    expect(await screen.findByText('Um jogador da lista não cabe mais no seu XI. A lista voltou ao último estado salvo.')).toBeTruthy()
    await waitFor(() => expect(listNames()).toEqual(['Romário']))
    expect(screen.getByRole('button', { name: /Jorginho/ }).getAttribute('aria-pressed')).toBe('false')
  })

  it('keeps the absence banner and the connection banner working', async () => {
    let fail = false
    mocks.request.mockImplementation(async () => {
      if (fail) throw new Error('offline')
      return { ok: true, roomStatus: 'drafting', liveDraft: listView({}, [3], 3, { absent: true }) }
    })
    render(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" />)
    expect(await screen.findByText('Você ficou fora nas últimas rodadas. Toque num jogador para voltar.')).toBeTruthy()
    fail = true
    document.dispatchEvent(new Event('visibilitychange'))
    expect(await screen.findByText('Conexão instável. Tentando de novo…')).toBeTruthy()
    // The list stays on screen while the connection is bad.
    expect(listNames()).toEqual(['Romário'])
  })

  it('shows the reveal: the clock of the next round, two steps, and the priority pick with its place', async () => {
    const now = Date.now()
    const jorginho = pick({ round: 4, slot: 1, pos: 'LD', source: 'priority', squadIndex: 1, name: 'Jorginho', overall: 88 })
    mocks.request.mockImplementation(async () => ({
      ok: true,
      roomStatus: 'drafting',
      liveDraft: listView({
        phase: 'reveal',
        phaseEndsAt: now + 3_000,
        contested: [{ i: 3, winner: 'p2', contenders: 3 }],
        roundPicks: [
          { playerId: 'p2', displayName: 'Fulano', name: 'Romário', overall: 94, pos: 'CA', source: 'priority', squadIndex: 3 },
          { playerId: 'p1', displayName: 'Eu', name: 'Jorginho', overall: 88, pos: 'LD', source: 'priority', squadIndex: 1 },
        ],
      }, [3, 1, 4], 3, { pick: jorginho, eligible: [] }),
    }))
    render(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" />)

    expect(await screen.findByText('✓ Você levou Jorginho (sua 2ª opção)')).toBeTruthy()
    expect(document.querySelector('.live-draft-banner')?.className).toContain('is-win')
    expect(screen.getByText('Próxima rodada em')).toBeTruthy()
    expect(screen.queryByText('Corrida abre em')).toBeNull()
    const steps = screen.getByRole('list', { name: 'Fases da rodada' })
    expect(steps.querySelector('[aria-current="step"]')?.textContent).toContain('Resultado')
    expect(steps.querySelectorAll('li.is-done')).toHaveLength(1)

    const romario = screen.getByRole('button', { name: /Romário/ })
    expect(within(romario).getByText('levado por Fulano')).toBeTruthy()
    expect(within(romario).getByText('3 na disputa')).toBeTruthy()
    expect(romario.className).toContain('is-taken')
    expect(within(screen.getByRole('button', { name: /Jorginho/ })).getByText('✓ seu')).toBeTruthy()
    // My places stay on the cards, so I can read where each option went.
    expect(placeBadges()).toEqual({ Romário: '1', Jorginho: '2', Dunga: '3' })
    // The reveal accepts no tap, and the list panel is gone.
    for (const row of screen.getAllByRole('button', { name: /Taffarel|Jorginho|Branco|Romário|Dunga/ })) {
      expect((row as HTMLButtonElement).disabled).toBe(true)
    }
    expect(document.querySelector('.live-draft-list')).toBeNull()
  })

  it('says when nobody of the list is left, and when the list was empty', async () => {
    const now = Date.now()
    const best = pick({ round: 4, slot: 6, pos: 'MEI', source: 'best', squadIndex: 4, name: 'Dunga', overall: 87 })
    const reveal = (list: number[], mine = best) => listView({ phase: 'reveal', phaseEndsAt: now + 3_000 }, list, 3, { pick: mine, eligible: [] })

    mocks.request.mockImplementation(async () => ({ ok: true, roomStatus: 'drafting', liveDraft: reveal([3, 1]) }))
    const lost = render(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" />)
    expect(await screen.findByText('✗ Ninguém da sua lista sobrou. Ficou com o melhor que sobrou: Dunga (87)')).toBeTruthy()
    expect(document.querySelector('.live-draft-banner')?.className).toContain('is-lose')
    // The XI dock marks the pick with the best-left badge; the rules 2 legend explains it.
    expect(document.querySelector('.live-draft-legend')?.textContent).toContain('M=melhor que sobrou')
    expect(document.querySelector('.live-draft-legend')?.textContent).not.toContain('sorteio')
    lost.unmount()

    mocks.request.mockImplementation(async () => ({ ok: true, roomStatus: 'drafting', liveDraft: reveal([]) }))
    const empty = render(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" />)
    expect(await screen.findByText('Você não escolheu. Ficou com o melhor que sobrou: Dunga (87)')).toBeTruthy()
    expect(document.querySelector('.live-draft-banner')?.className).toContain('is-info')
    empty.unmount()

    // A rules 2 draft from before the change can still hold a draw.
    const draw = pick({ round: 4, slot: 6, pos: 'MEI', source: 'random', squadIndex: 4, name: 'Dunga', overall: 87 })
    mocks.request.mockImplementation(async () => ({ ok: true, roomStatus: 'drafting', liveDraft: reveal([3, 1], draw) }))
    render(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" />)
    expect(await screen.findByText('✗ Ninguém da sua lista sobrou. Sorteio: Dunga')).toBeTruthy()
  })

  it('keeps the filler copy and shows a first-option win', async () => {
    const now = Date.now()
    const filler = pick({ round: 4, slot: 1, pos: 'LD', source: 'filler', squadIndex: null, name: 'Zé Reserva', overall: 70 })
    mocks.request.mockImplementation(async () => ({
      ok: true,
      roomStatus: 'drafting',
      liveDraft: listView({ phase: 'reveal', phaseEndsAt: now + 3_000 }, [], 3, { pick: filler, eligible: [] }),
    }))
    const reveal = render(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" />)
    expect(await screen.findByText('Reforço: ninguém do elenco servia — você recebeu Zé Reserva (70) (pior que o elenco).')).toBeTruthy()
    expect(document.querySelector('.live-draft-banner')).toBeNull()
    reveal.unmount()

    const win = pick({ round: 4, slot: 9, pos: 'CA', source: 'priority', squadIndex: 3, name: 'Romário', overall: 94 })
    mocks.request.mockImplementation(async () => ({
      ok: true,
      roomStatus: 'drafting',
      liveDraft: listView({ phase: 'reveal', phaseEndsAt: now + 3_000 }, [3, 1], 3, { pick: win, eligible: [] }),
    }))
    render(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" />)
    expect(await screen.findByText('✓ Você levou Romário (sua 1ª opção)')).toBeTruthy()
  })

  it('explains rules 2 in the rules sheet and keeps the rules 1 text for an old draft', async () => {
    serveLists()
    const next = render(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" />)
    await screen.findByText('Rodada 4/11')
    fireEvent.click(screen.getByRole('button', { name: 'Como funciona' }))
    const sheet = await screen.findByRole('dialog', { name: 'Como funciona o draft ao vivo' })
    expect(within(sheet).getByText(/20 s para montar uma lista de até 5 jogadores, na ordem que você prefere/)).toBeTruthy()
    expect(within(sheet).getByText(/A prioridade gira a cada rodada\. Cada técnico leva o primeiro jogador da sua lista que ainda estiver livre\./)).toBeTruthy()
    expect(within(sheet).getByText(/Se ninguém da sua lista sobrar, você leva o jogador de maior OVR que ainda estiver livre e servir pro seu XI\. Não tem sorteio\./)).toBeTruthy()
    expect(within(sheet).getByText(/Se nenhum jogador do elenco servir pro seu XI, você recebe um reforço/)).toBeTruthy()
    expect(within(sheet).queryByText('Corrida')).toBeNull()
    next.unmount()

    respondWith(view())
    render(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" />)
    await screen.findByText('Rodada 4/11')
    fireEvent.click(screen.getByRole('button', { name: 'Como funciona' }))
    const old = await screen.findByRole('dialog', { name: 'Como funciona o draft ao vivo' })
    expect(within(old).getByText(/15 s para escolher 1 jogador em segredo/)).toBeTruthy()
    expect(within(old).getByText('Corrida')).toBeTruthy()
  })

  it('treats a view without the rules field as rules 1, and keeps a spectator out of the list', async () => {
    const old = view()
    delete (old as Partial<LiveDraftView>).rules
    respondWith(old)
    const first = render(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" />)
    await screen.findByText('Rodada 4/11')
    expect(screen.getByRole('list', { name: 'Fases da rodada' }).querySelectorAll('li')).toHaveLength(3)
    expect(document.querySelector('.live-draft-list')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Romário/ }))
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith('live_draft_act', expect.objectContaining({ squadIndex: 3 })))
    expect(mocks.request.mock.calls.some(([, payload]) => payload && 'squadIndexes' in payload)).toBe(false)
    first.unmount()

    mocks.request.mockClear()
    respondWith(listView({ me: null }))
    render(<LiveDraft code="ROOM1" />)
    expect(await screen.findByText(/Os técnicos montam a lista em segredo/)).toBeTruthy()
    expect(document.querySelector('.live-draft-list')).toBeNull()
    for (const row of screen.getAllByRole('button', { name: /Taffarel|Jorginho|Branco|Romário|Dunga/ })) {
      expect((row as HTMLButtonElement).disabled).toBe(true)
    }
    expect(mocks.request.mock.calls.some(([action]) => action === 'live_draft_act')).toBe(false)
  })

  it('shows nobody else list or choice on the screen', async () => {
    const now = Date.now()
    mocks.request.mockImplementation(async () => ({
      ok: true,
      roomStatus: 'drafting',
      liveDraft: listView({
        phase: 'reveal',
        phaseEndsAt: now + 3_000,
        contested: [{ i: 3, winner: 'p2', contenders: 2 }],
        roundPicks: [{ playerId: 'p2', displayName: 'Fulano', name: 'Romário', overall: 94, pos: 'CA', source: 'priority', squadIndex: 3 }],
      }, [1], 3, { pick: null, eligible: [] }),
    }))
    render(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" />)
    await screen.findByText('Rodada 4/11')
    // Only my own list marks cards: Jorginho has my badge, Romário (the winner's pick) has none.
    expect(placeBadges()).toEqual({ Jorginho: '1' })
    expect(screen.getByRole('button', { name: /Romário/ }).querySelector('.live-draft-rank')).toBeNull()
  })
})

describe('Live draft client, rules 2', () => {
  it('adds at the end, removes in place, and refuses a sixth player', () => {
    expect(toggleLiveDraftList([], 4)).toEqual({ list: [4], outcome: 'added' })
    expect(toggleLiveDraftList([4, 2], 7)).toEqual({ list: [4, 2, 7], outcome: 'added' })
    expect(toggleLiveDraftList([4, 2, 7], 2)).toEqual({ list: [4, 7], outcome: 'removed' })
    expect(toggleLiveDraftList([1, 2, 3, 4, 5], 6)).toEqual({ list: [1, 2, 3, 4, 5], outcome: 'full' })
    expect(toggleLiveDraftList([1, 2, 3, 4, 5], 5)).toEqual({ list: [1, 2, 3, 4], outcome: 'removed' })
  })

  it('reads my list from the view, and from the choice when the server has no list', () => {
    expect(liveDraftServerList(null)).toEqual([])
    expect(liveDraftServerList(view({ me: null }))).toEqual([])
    expect(liveDraftServerList(listView({}, [2, 1]))).toEqual([2, 1])
    const old = view({ me: meView({ choice: 3 }) })
    delete (old.me as Partial<LiveDraftMeView>).list
    expect(liveDraftServerList(old)).toEqual([3])
  })
})

describe('Live draft screen, rules 3 (2 picks + race)', () => {
  it('builds a list of 2 in the choose phase and shows three steps', async () => {
    const server = serveLists({ base: { rules: 3 } })
    render(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" />)
    await screen.findByText('Rodada 4/11')
    const steps = screen.getByRole('list', { name: 'Fases da rodada' })
    expect(Array.from(steps.querySelectorAll('li')).map((step) => step.textContent)).toEqual(['1Escolha', '2Corrida', '3Sobra'])
    expect(screen.getByText(/Toque até 2 jogadores, em ordem\..*Se levarem os 2, você vai pra corrida\./)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Romário/ }))
    await waitFor(() => expect(server.sends).toEqual([[3]]))
    fireEvent.click(screen.getByRole('button', { name: /Jorginho/ }))
    await waitFor(() => expect(server.sends).toEqual([[3], [3, 1]]))
    await waitFor(() => expect(screen.queryByText('salvando…')).toBeNull())
    expect(screen.getByText(/2\/2/)).toBeTruthy()
    // A third tap changes nothing and says the list is full.
    fireEvent.click(screen.getByRole('button', { name: /Dunga/ }))
    expect(await screen.findByText('Lista cheia: 2 de 2. Toque num jogador da lista para tirar.')).toBeTruthy()
    expect(server.sends).toEqual([[3], [3, 1]])
    expect(document.querySelector('.live-draft-legend')?.textContent).toContain('C=corrida')
    expect(document.querySelector('.live-draft-legend')?.textContent).toContain('M=melhor que sobrou')
  })

  it('races with one claim, like rules 1', async () => {
    const now = Date.now()
    const race = listView({ rules: 3, phase: 'race', phaseEndsAt: now + 10_000 }, [], 5)
    mocks.request.mockImplementation(async (action: string) => action === 'live_draft_act'
      ? { ok: true, result: 'claimed', roomStatus: 'drafting', liveDraft: race }
      : { ok: true, roomStatus: 'drafting', liveDraft: race })
    render(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" />)
    await screen.findByText('Rodada 4/11')
    expect(document.querySelector('.live-draft-list')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Romário/ }))
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith('live_draft_act', { code: 'ROOM1', playerId: 'p1', playerToken: 't1', round: 4, squadIndex: 3 }))
  })

  it('shows the place of a list win, and sends a lost list to the race', async () => {
    const now = Date.now()
    const win = pick({ round: 4, slot: 1, pos: 'LD', source: 'priority', squadIndex: 1, name: 'Jorginho', overall: 88 })
    mocks.request.mockImplementation(async () => ({ ok: true, roomStatus: 'drafting', liveDraft: listView({ rules: 3, phase: 'reveal', phaseEndsAt: now + 3_000 }, [3, 1], 3, { pick: win, eligible: [] }) }))
    const first = render(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" />)
    expect(await screen.findByText(/Você levou Jorginho \(sua 2ª opção\)/)).toBeTruthy()
    first.unmount()
    mocks.request.mockImplementation(async () => ({ ok: true, roomStatus: 'drafting', liveDraft: listView({ rules: 3, phase: 'reveal', phaseEndsAt: now + 3_000 }, [3, 1], 3) }))
    render(<LiveDraft code="ROOM1" playerId="p1" playerToken="t1" />)
    expect(await screen.findByText(/Levaram os jogadores da sua lista\. Prepare-se pra corrida!/)).toBeTruthy()
  })
})

describe('Live draft client', () => {
  it('polls just after the phase end when it comes before the next regular poll', () => {
    const base = view({ phaseEndsAt: 10_000 })
    expect(liveDraftPollDelayMs(base, 9_500, false, () => 0)).toBe(650)
    // The phase-end poll gets up to 300 ms of jitter.
    expect(liveDraftPollDelayMs(base, 9_500, false, () => 0.5)).toBe(800)
    expect(liveDraftPollDelayMs(base, 5_000, false, () => 0)).toBe(1_500)
    expect(liveDraftPollDelayMs(base, 11_000, false, () => 0.5)).toBe(1_700)
    expect(liveDraftPollDelayMs(base, 9_500, true, () => 0)).toBe(3_000)
  })

  it('polls less often for a spectator, and still just after the phase end', () => {
    const base = view({ phaseEndsAt: 100_000 })
    expect(liveDraftPollDelayMs(base, 5_000, false, () => 0, true)).toBe(4_000)
    expect(liveDraftPollDelayMs(base, 5_000, false, () => 0.5, true)).toBe(4_500)
    expect(liveDraftPollDelayMs(base, 98_000, false, () => 0, true)).toBe(2_150)
    expect(liveDraftPollDelayMs(base, 5_000, true, () => 0, true)).toBe(3_000)
  })

  it('keeps the newest view by version, then by server time', () => {
    const current = view({ serverNow: 1_000 }, 5)
    expect(newerLiveDraftView(null, current)).toBe(true)
    expect(newerLiveDraftView(current, view({ serverNow: 500 }, 6))).toBe(true)
    expect(newerLiveDraftView(current, view({ serverNow: 2_000 }, 4))).toBe(false)
    expect(newerLiveDraftView(current, view({ serverNow: 1_200 }, 5))).toBe(true)
    expect(newerLiveDraftView(current, view({ serverNow: 900 }, 5))).toBe(false)
    expect(formatClock(14_001)).toBe('0:15')
    expect(formatClock(-5)).toBe('0:00')
  })
})

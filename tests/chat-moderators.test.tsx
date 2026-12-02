// @vitest-environment jsdom
// Chat moderators (migration 0161): server rule, client gate and the admin audit view.
import './dom-setup'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  applyModeratorChatBan,
  chatModerationErrorCode,
  chatModerationRole,
  listChatModerationLog,
  MODERATION_LOG_COLUMNS,
} from '../supabase/functions/_shared/chatModerators'
import { PlayerActionsSheet } from '../src/components/PlayerActionsSheet'
import {
  canModerateChatTarget,
  forgetChatModerationAccess,
  type ChatModerationAccess,
} from '../src/chatModerationAccess'
import { setLang } from '../src/i18n'
import type { MultiplayerPlayer } from '../src/multiplayer'
import { AdminDashboard } from '../src/screens/AdminDashboard'
import { fetchAdminDashboard, listChatModerationLog as listLogClient, listNameResets, type AdminChatModerationLogEntry } from '../src/admin'

const request = vi.hoisted(() => vi.fn())
vi.mock('../src/multiplayerClient', () => ({ multiplayerRequest: request }))
vi.mock('../src/authContext', () => ({
  useAuth: () => ({ cloudEnabled: true, ready: true, isRegistered: true, email: 'viewer@example.com' }),
}))
vi.mock('../src/lib/supabase', () => ({ getSupabase: async () => null }))
vi.mock('../src/admin', async (original) => ({
  ...await original<typeof import('../src/admin')>(),
  fetchAdminDashboard: vi.fn(),
  listChatModerationLog: vi.fn(),
  listNameResets: vi.fn(async () => ({ ok: true, data: { entries: [] } })),
}))

const root = process.cwd()
const migration = readFileSync(join(root, 'supabase/migrations/0161_chat_moderators.sql'), 'utf8')
const roomFunction = readFileSync(join(root, 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
const adminMembers = readFileSync(join(root, 'supabase/functions/admin-members/index.ts'), 'utf8')

const MOD_KEY = 'a'.repeat(64)
const OTHER_MOD_KEY = 'b'.repeat(64)
const TROLL_KEY = 'c'.repeat(64)
const moderator: ChatModerationAccess = { role: 'moderator', protectedUserKeys: [MOD_KEY, OTHER_MOD_KEY] }

function player(id: string, overrides: Partial<MultiplayerPlayer> = {}): MultiplayerPlayer {
  return { id, display_name: id, is_cpu: false, is_admin: false, user_key: TROLL_KEY, ...overrides } as MultiplayerPlayer
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? sourceFiles(path) : [path]
  })
}

describe('chat moderator migration', () => {
  it('keeps both tables and the function private to the service role', () => {
    expect(migration).toMatch(/^begin;$/m)
    expect(migration).toMatch(/^commit;$/m)
    for (const table of ['multiplayer_chat_moderators', 'multiplayer_chat_moderation_log']) {
      expect(migration).toContain(`alter table public.${table} enable row level security;`)
      expect(migration).toContain(`revoke all on table public.${table} from anon, authenticated;`)
      expect(migration).toContain(`grant all on table public.${table} to service_role;`)
    }
    expect(migration).toContain('security definer')
    expect(migration).toMatch(/revoke all on function public\.multiplayer_chat_moderator_ban\([^)]*\)\s+from public, anon, authenticated;/)
    expect(migration).toMatch(/grant execute on function public\.multiplayer_chat_moderator_ban\([^)]*\)\s+to service_role;/)
  })

  it('seeds the moderator from auth.users and never from the client bundle', () => {
    expect(migration).toContain("from auth.users users\nwhere lower(trim(users.email)) = 'moderator@example.invalid'")
    for (const file of sourceFiles(join(root, 'src'))) {
      expect(readFileSync(file, 'utf8'), file).not.toContain('FixtureChampion')
    }
  })

  it('checks the moderator row on each call and protects the admin, moderators and self', () => {
    expect(migration).toContain('perform 1 from public.multiplayer_chat_moderators where auth_user_id = p_actor_user_id;')
    expect(migration).toContain("raise exception 'forbidden'")
    expect(migration).toContain('v_target.auth_user_id = p_actor_user_id')
    expect(migration).toContain('coalesce(v_target.is_admin, false)')
    expect(migration).toContain("coalesce(v_target_email, '') = v_admin_email")
    expect(migration).toContain("raise exception 'chat-moderation-protected-target'")
    // Fail closed when the function has no admin e-mail to compare with.
    expect(migration).toContain("raise exception 'invalid-admin-email'")
    // The ban and its audit row commit together.
    expect(migration).toContain('insert into public.multiplayer_chat_moderation_log (')
    expect(migration).toContain("'created_by', v_previous.created_by")
  })
})

describe('multiplayer-room moderator path', () => {
  const banBlock = roomFunction.slice(roomFunction.indexOf('async function moderatorChatBan'), roomFunction.indexOf('async function listChat'))
  const dispatch = roomFunction.slice(roomFunction.indexOf("if (action === 'admin_chat_ban')"), roomFunction.indexOf("if (action === 'leave_room')"))

  it('keeps the admin path and sends every other account to the SQL check', () => {
    expect(dispatch).toContain('if (!isAdminUser(actor)) return respond({ ok: true, ...await moderatorChatBan(admin, body, actor) })')
    expect(dispatch).toContain('return respond({ ok: true, ...await adminChatBan(admin, body, actor) })')
    expect(roomFunction).toContain("async function adminChatBan(admin: AdminClient, body: Row, user: AuthedUser) {\n  if (!isAdminUser(user)) throw new Error('forbidden')")
  })

  it('requires the moderator seat in the room and passes the server admin e-mail', () => {
    expect(banBlock).toContain('requirePlayer: true')
    expect(banBlock).toContain('authUserId: user.id')
    expect(banBlock).toContain('actorUserId: user.id')
    expect(banBlock).toContain("adminEmail: Deno.env.get('ADMIN_EMAIL') ?? DEFAULT_ADMIN_EMAIL")
  })

  it('opens name resets to moderators through the SQL check (0234) and keeps the report queue admin-only', () => {
    const resetBlock = roomFunction.slice(roomFunction.indexOf('async function moderationResetName'), roomFunction.indexOf('async function listChat'))
    // An ordinary account is refused before any room read, and the SQL function decides the rest.
    expect(resetBlock).toContain("if (!actorIsAdmin && !(await chatModeratorIds(admin)).includes(user.id)) throw new Error('forbidden')")
    expect(resetBlock.indexOf("throw new Error('forbidden')")).toBeLessThan(resetBlock.indexOf('loadAdminRoomSession'))
    expect(resetBlock).toContain('await applyModerationNameReset(admin, {')
    expect(resetBlock).toContain('actorUserId: user.id')
    expect(resetBlock).toContain("adminEmail: Deno.env.get('ADMIN_EMAIL') ?? DEFAULT_ADMIN_EMAIL")
    // The caller needs no seat: the admin or a moderator may only be watching the room.
    expect(resetBlock).not.toContain('requirePlayer')
    expect(roomFunction).not.toContain('list_chat_reports')
    expect(roomFunction).not.toContain('resolve_chat_report')
    const adminGate = adminMembers.indexOf("if (!isAdminEmail(user.email, allowedEmail)) return json({ error: 'forbidden' }, 403)")
    expect(adminGate).toBeGreaterThan(-1)
    expect(adminMembers.indexOf("action === 'list_chat_moderation_log'")).toBeGreaterThan(adminGate)
    expect(adminMembers.indexOf("action === 'list_chat_reports'")).toBeGreaterThan(adminGate)
  })
})

describe('chat moderator server helpers', () => {
  function moderatorsClient(rows: () => Array<{ auth_user_id: string }>) {
    return {
      from: (table: string) => {
        expect(table).toBe('multiplayer_chat_moderators')
        return { select: async () => ({ data: rows(), error: null }) }
      },
    }
  }
  const keyOf = async (id: string) => `key:${id}`

  it('gives the admin role without a table read', async () => {
    const client = { from: () => { throw new Error('no table read') } }
    expect(await chatModerationRole(client, { id: 'admin' }, true, keyOf))
      .toEqual({ chatModerationRole: 'admin', protectedUserKeys: [] })
  })

  it('gives a moderator the role and the keys of every moderator', async () => {
    const client = moderatorsClient(() => [{ auth_user_id: 'harry' }, { auth_user_id: 'other' }])
    expect(await chatModerationRole(client, { id: 'harry' }, false, keyOf))
      .toEqual({ chatModerationRole: 'moderator', protectedUserKeys: ['key:harry', 'key:other'] })
  })

  it('removes the role at once when the moderator row goes away', async () => {
    let rows = [{ auth_user_id: 'harry' }]
    const client = moderatorsClient(() => rows)
    expect((await chatModerationRole(client, { id: 'harry' }, false, keyOf)).chatModerationRole).toBe('moderator')
    rows = []
    expect(await chatModerationRole(client, { id: 'harry' }, false, keyOf))
      .toEqual({ chatModerationRole: null, protectedUserKeys: [] })
  })

  it('sends one moderator change to the SQL function', async () => {
    const rpc = vi.fn(async () => ({ data: { action: 'ban', banned_until: '2026-10-24T12:00:00.000Z' }, error: null }))
    const result = await applyModeratorChatBan({ rpc }, {
      actorUserId: 'harry',
      adminEmail: 'admin@example.com',
      roomId: 'room',
      targetPlayerId: 'target',
      banHours: 24,
      reason: 'flood',
      now: new Date('2026-10-23T12:00:00.000Z'),
    })
    expect(result).toEqual({ banned_until: '2026-10-24T12:00:00.000Z' })
    expect(rpc).toHaveBeenCalledWith('multiplayer_chat_moderator_ban', {
      p_actor_user_id: 'harry',
      p_admin_email: 'admin@example.com',
      p_room_id: 'room',
      p_target_player_id: 'target',
      p_ban_hours: 24,
      p_ban_permanent: false,
      p_unban: false,
      p_reason: 'flood',
      p_now: '2026-10-23T12:00:00.000Z',
    })
  })

  it('rejects a bad duration before the SQL call', async () => {
    const rpc = vi.fn()
    await expect(applyModeratorChatBan({ rpc }, {
      actorUserId: 'harry', adminEmail: 'admin@example.com', roomId: 'room', targetPlayerId: 'target', banHours: '24',
    })).rejects.toThrow('invalid-chat-ban')
    expect(rpc).not.toHaveBeenCalled()
  })

  it('returns only known error codes to the client', async () => {
    const rpc = vi.fn(async () => ({ data: null, error: { message: 'chat-moderation-protected-target' } }))
    await expect(applyModeratorChatBan({ rpc }, {
      actorUserId: 'harry', adminEmail: 'admin@example.com', roomId: 'room', targetPlayerId: 'admin', unban: true,
    })).rejects.toThrow('chat-moderation-protected-target')
    expect(chatModerationErrorCode('forbidden')).toBe('forbidden')
    expect(chatModerationErrorCode('relation "x" does not exist')).toBe('chat-moderation-failed')
  })

  it('lists the newest audit rows for the admin', async () => {
    const calls: unknown[] = []
    const client = {
      from: (table: string) => {
        calls.push(table)
        return {
          select: (columns: string) => {
            calls.push(columns)
            return {
              order: (column: string, options: { ascending: boolean }) => {
                calls.push([column, options])
                return {
                  limit: async (count: number) => {
                    calls.push(count)
                    return { data: [{ id: 'log-1' }], error: null }
                  },
                }
              },
            }
          },
        }
      },
    }
    expect(await listChatModerationLog(client)).toEqual({ entries: [{ id: 'log-1' }] })
    expect(calls).toEqual([
      'multiplayer_chat_moderation_log',
      MODERATION_LOG_COLUMNS,
      ['created_at', { ascending: false }],
      100,
    ])
  })
})

describe('moderator control gate', () => {
  it('shows the controls only for an ordinary account target', () => {
    expect(canModerateChatTarget(moderator, player('troll'), 'me')).toBe(true)
    expect(canModerateChatTarget(moderator, player('pedro', { is_admin: true }), 'me')).toBe(false)
    expect(canModerateChatTarget(moderator, player('me', { user_key: MOD_KEY }), 'me')).toBe(false)
    expect(canModerateChatTarget(moderator, player('me-elsewhere', { user_key: MOD_KEY }), 'seat')).toBe(false)
    expect(canModerateChatTarget(moderator, player('other-mod', { user_key: OTHER_MOD_KEY }), 'me')).toBe(false)
    expect(canModerateChatTarget(moderator, player('cpu', { is_cpu: true }), 'me')).toBe(false)
    expect(canModerateChatTarget(moderator, player('guest', { user_key: null }), 'me')).toBe(false)
    expect(canModerateChatTarget({ role: null, protectedUserKeys: [] }, player('troll'), 'me')).toBe(false)
    expect(canModerateChatTarget({ role: 'admin', protectedUserKeys: [] }, player('troll'), 'me')).toBe(false)
    expect(canModerateChatTarget(null, player('troll'), 'me')).toBe(false)
  })
})

describe('player sheet for a chat moderator', () => {
  const session = { roomCode: 'ABC123', playerId: 'mod-seat', playerToken: 'token' }

  function mockRole(role: 'moderator' | null, banResponse: Record<string, unknown> = { ok: true }) {
    request.mockImplementation(async (action: string) => {
      if (action === 'player_profile') return { ok: true, profile: { medals: [] } }
      if (action === 'chat_moderation_role') return { ok: true, chatModerationRole: role, protectedUserKeys: [MOD_KEY, OTHER_MOD_KEY] }
      if (action === 'admin_chat_ban') return banResponse
      return { ok: true }
    })
  }

  function mount(target: MultiplayerPlayer, canAdmin = false) {
    return render(
      <PlayerActionsSheet
        userId="harry"
        session={session}
        roomCode="ABC123"
        target={target}
        header={target.display_name}
        canAdmin={canAdmin}
        viewerPlayerId="mod-seat"
        onClose={() => {}}
        onSnapshot={() => {}}
        onMuteChange={() => {}}
      />,
    )
  }

  beforeEach(() => {
    setLang('pt')
    request.mockReset()
    forgetChatModerationAccess()
  })

  it('shows ban, unban and the name resets (0234) without the admin label', async () => {
    mockRole('moderator')
    mount(player('troll-seat', { display_name: 'Troll' }))
    expect(await screen.findByRole('heading', { name: 'Moderação do chat' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Desbanir do chat' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Resetar nome' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Resetar nome do clube' })).toBeTruthy()
    expect(screen.queryByText('Moderação (admin)')).toBeNull()

    fireEvent.change(screen.getByPlaceholderText('Motivo do ban...'), { target: { value: 'flood' } })
    fireEvent.click(screen.getByRole('button', { name: 'Banir do chat por 24h' }))
    await screen.findByText('Banimento do chat aplicado.')
    expect(request).toHaveBeenCalledWith('admin_chat_ban', {
      code: 'ABC123',
      playerId: 'mod-seat',
      playerToken: 'token',
      target_player_id: 'troll-seat',
      target_user_key: TROLL_KEY,
      ban_hours: 24,
      reason: 'flood',
    })
  })

  it('hides the controls for the admin, another moderator and a guest', async () => {
    mockRole('moderator')
    for (const target of [
      player('pedro-seat', { is_admin: true }),
      player('other-mod-seat', { user_key: OTHER_MOD_KEY }),
      player('guest-seat', { user_key: null }),
    ]) {
      const view = mount(target)
      await waitFor(() => expect(request).toHaveBeenCalledWith('chat_moderation_role'))
      await screen.findByText('Medalhas')
      expect(screen.queryByRole('heading', { name: 'Moderação do chat' })).toBeNull()
      view.unmount()
    }
  })

  it('hides the controls from ordinary players', async () => {
    mockRole(null)
    mount(player('troll-seat'))
    await waitFor(() => expect(request).toHaveBeenCalledWith('chat_moderation_role'))
    expect(screen.queryByRole('heading', { name: 'Moderação do chat' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Banir do chat por 24h' })).toBeNull()
  })

  it('does not ask for the role when the admin opens the sheet', async () => {
    mockRole('moderator')
    mount(player('troll-seat'), true)
    expect(await screen.findByRole('heading', { name: 'Moderação (admin)' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Resetar nome' })).toBeTruthy()
    expect(request).not.toHaveBeenCalledWith('chat_moderation_role')
  })

  it('shows the server refusal for a protected target', async () => {
    mockRole('moderator', { ok: false, error: 'chat-moderation-protected-target' })
    mount(player('troll-seat'))
    fireEvent.click(await screen.findByRole('button', { name: 'Desbanir do chat' }))
    expect(await screen.findByText('Moderadores não podem banir este jogador.')).toBeTruthy()
    expect(screen.queryByText('Banimento do chat removido.')).toBeNull()
  })

  it('asks for the role again after the server refuses a removed moderator', async () => {
    mockRole('moderator', { ok: false, error: 'forbidden' })
    const view = mount(player('troll-seat'))
    fireEvent.click(await screen.findByRole('button', { name: 'Banir do chat pra sempre' }))
    expect(await screen.findByText('Sem permissão.')).toBeTruthy()
    view.unmount()

    mockRole(null)
    mount(player('troll-seat'))
    await waitFor(() => expect(request.mock.calls.filter(([action]) => action === 'chat_moderation_role')).toHaveLength(2))
    expect(screen.queryByRole('heading', { name: 'Moderação do chat' })).toBeNull()
  })
})

describe('admin audit of moderator actions', () => {
  const entry: AdminChatModerationLogEntry = {
    id: 'log-1',
    created_at: '2026-10-23T20:00:00.000Z',
    actor_auth_user_id: '11111111-1111-4111-8111-111111111111',
    actor_email: 'moderator@example.com',
    actor_name: 'Harry',
    action: 'unban',
    target_auth_user_id: '22222222-2222-4222-8222-222222222222',
    target_player_id: 'troll-seat',
    target_name: 'Troll',
    room_id: 'room-id',
    room_code: 'WKND01',
    banned_until: null,
    ban_permanent: false,
    reason: 'appeal',
    previous_ban: {
      banned_until: null,
      reason: 'racism',
      created_at: '2026-10-22T20:00:00.000Z',
      created_by: 'admin@example.com',
    },
    context: [
      { display_name: 'Troll', body: 'spam spam', created_at: '2026-10-23T19:59:00.000Z', is_target: true },
      { display_name: 'Lia', body: 'stop it', created_at: '2026-10-23T19:59:30.000Z', is_target: false },
    ],
  }

  it('shows moderator, target, room, reason, previous ban and the chat with the target lines marked', async () => {
    setLang('pt')
    vi.mocked(fetchAdminDashboard).mockResolvedValue({ ok: false, error: 'network' })
    vi.mocked(listLogClient).mockResolvedValue({ ok: true, data: { entries: [entry] } })
    render(<AdminDashboard onHome={() => {}} onSignIn={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Banidos' }))
    const heading = await screen.findByRole('heading', { name: 'Ações de moderadores' })
    const section = heading.closest('section')!
    const roomCell = await within(section).findByText('WKND01')
    const cells = roomCell.closest('tr')!
    expect(within(cells).getAllByText('Troll', { selector: 'strong' })).toHaveLength(2)
    expect(within(cells).getByText('Harry')).toBeTruthy()
    expect(within(cells).getByText('moderator@example.com')).toBeTruthy()
    expect(within(cells).getByText('Desbaniu')).toBeTruthy()
    expect(within(cells).getByText('appeal')).toBeTruthy()
    expect(within(cells).getByText('permanente · por admin@example.com')).toBeTruthy()
    expect(within(cells).getByText('Contexto (2)')).toBeTruthy()
    expect(within(cells).getByText('spam spam').closest('p')?.classList.contains('is-target')).toBe(true)
    expect(within(cells).getByText('stop it').closest('p')?.classList.contains('is-target')).toBe(false)
  })

  it('shows the name resets next to the moderator actions in the Banidos tab', async () => {
    setLang('pt')
    vi.mocked(fetchAdminDashboard).mockResolvedValue({ ok: false, error: 'network' })
    vi.mocked(listLogClient).mockResolvedValue({ ok: true, data: { entries: [entry] } })
    vi.mocked(listNameResets).mockResolvedValue({
      ok: true,
      data: {
        entries: [{
          id: '9', created_at: '2026-10-23T20:00:00.000Z', actor_auth_user_id: entry.actor_auth_user_id, actor_role: 'moderator',
          actor_email: 'moderator@example.com', actor_name: 'Harry', target_auth_user_id: entry.target_auth_user_id, target_name: 'Jogador01',
          kind: 'display_name', previous: { display_name: 'Troll' }, replacement: 'Jogador01', room_code: 'WKND01',
        }],
      },
    })
    render(<AdminDashboard onHome={() => {}} onSignIn={() => {}} />)
    expect(screen.queryByRole('heading', { name: 'Resets de nome' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Banidos' }))
    const resets = (await screen.findByRole('heading', { name: 'Resets de nome' })).closest('section')!
    const actions = screen.getByRole('heading', { name: 'Ações de moderadores' }).closest('section')!
    // The reset log comes right after the moderator actions.
    expect(actions.nextElementSibling).toBe(resets)
    const row = within((await within(resets).findByText('Troll')).closest('tr')!)
    expect(row.getByText('Harry')).toBeTruthy()
    expect(row.getByText('Moderador · moderator@example.com')).toBeTruthy()
    expect(row.getAllByText('Jogador01')).toHaveLength(2)
    expect(row.getByText('WKND01')).toBeTruthy()
  })
})

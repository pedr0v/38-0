// @vitest-environment jsdom
// Moderation name resets (migration 0234): the shared server module, the migration's rules and the
// search + reset tool of the admin dashboard. The router is in multiplayer-room-behavior.test.ts,
// the player sheet in player-name-reset.test.tsx and the SQL in supabase/tests/moderation-name-reset.sql.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  applyModerationNameReset,
  findModerationUsers,
  listModerationNameResets,
  NAME_RESET_LOG_COLUMNS,
  nameResetErrorCode,
  nameResetKind,
} from '../supabase/functions/_shared/moderationNameReset'
import type { AdminNameResetLogEntry } from '../src/admin'
import { AdminNameResetLog } from '../src/components/AdminNameResetLog'
import { AdminNameResets } from '../src/components/AdminNameResets'
import { setLang } from '../src/i18n'

const adminMocks = vi.hoisted(() => ({
  findNameResetUsers: vi.fn(),
  listNameResets: vi.fn(),
  resetAdminClubName: vi.fn(),
  resetAdminDisplayName: vi.fn(),
}))
vi.mock('../src/admin', () => adminMocks)

const root = process.cwd()
const migration = readFileSync(join(root, 'supabase/migrations/0234_moderation_name_resets.sql'), 'utf8')
const ceiling = readFileSync(join(root, 'supabase/migrations/0236_moderation_name_reset_rate_limit.sql'), 'utf8')
const cacheLock = readFileSync(join(root, 'supabase/migrations/0242_name_reset_h2h_slug.sql'), 'utf8')
const adminMembers = readFileSync(join(root, 'supabase/functions/admin-members/index.ts'), 'utf8')
const dashboard = readFileSync(join(root, 'src/screens/AdminDashboard.tsx'), 'utf8')

describe('moderation name reset server module', () => {
  it('reads the kind of a request: no kind is the name, and an unknown kind is refused', () => {
    expect(nameResetKind(undefined)).toBe('display_name')
    expect(nameResetKind(null)).toBe('display_name')
    expect(nameResetKind('display_name')).toBe('display_name')
    expect(nameResetKind('club_name')).toBe('club_name')
    expect(nameResetKind('club')).toBeNull()
    expect(nameResetKind('')).toBeNull()
    expect(nameResetKind(1)).toBeNull()
  })

  it('keeps only the known refusal codes', () => {
    for (const code of ['forbidden', 'invalid-reset-name', 'invalid-reset-name-target', 'chat-moderation-protected-target']) {
      expect(nameResetErrorCode(code)).toBe(code)
      // The SQL function raises each of them.
      expect(migration).toContain(`raise exception '${code}'`)
    }
    // The ceiling of a moderator (0236).
    expect(nameResetErrorCode('rate-limited')).toBe('rate-limited')
    expect(ceiling).toContain("raise exception 'rate-limited'")
    expect(nameResetErrorCode('duplicate key value violates unique constraint')).toBe('reset-name-failed')
    expect(nameResetErrorCode(null)).toBe('reset-name-failed')
  })

  it('passes the actor, the role claim, the admin e-mail and the target to the SQL function', async () => {
    const rpc = vi.fn(async () => ({ data: { kind: 'display_name', changed: true, auth_user_id: 'target', display_name: 'JogadorABC' }, error: null }))
    expect(await applyModerationNameReset({ rpc }, {
      actorUserId: 'actor', actorIsAdmin: false, adminEmail: 'admin@example.com', kind: 'display_name', roomId: 'room', targetPlayerId: 'seat',
    })).toEqual({ kind: 'display_name', auth_user_id: 'target', changed: true, display_name: 'JogadorABC' })
    expect(rpc).toHaveBeenCalledWith('moderation_reset_name', {
      p_actor_user_id: 'actor',
      p_actor_is_admin: false,
      p_admin_email: 'admin@example.com',
      p_kind: 'display_name',
      p_target_user_id: null,
      p_room_id: 'room',
      p_target_player_id: 'seat',
    })
    await applyModerationNameReset({ rpc }, { actorUserId: 'actor', actorIsAdmin: true, adminEmail: 'admin@example.com', kind: 'club_name', targetUserId: 'target' })
    expect(rpc).toHaveBeenLastCalledWith('moderation_reset_name', expect.objectContaining({
      p_actor_is_admin: true, p_kind: 'club_name', p_target_user_id: 'target', p_room_id: null, p_target_player_id: null,
    }))
  })

  it('throws the refusal as a code and logs the reason', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const refusal = (message: string) => applyModerationNameReset(
        { rpc: async () => ({ data: null, error: { message } }) },
        { actorUserId: 'actor', actorIsAdmin: false, adminEmail: 'admin@example.com', kind: 'club_name', roomId: 'room', targetPlayerId: 'seat' },
      )
      await expect(refusal('forbidden')).rejects.toThrow('forbidden')
      await expect(refusal('chat-moderation-protected-target')).rejects.toThrow('chat-moderation-protected-target')
      await expect(refusal('permission denied for table profiles')).rejects.toThrow('reset-name-failed')
      expect(logged).toHaveBeenCalledWith('[moderation-name-reset]', 'club_name', 'permission denied for table profiles')
    } finally {
      logged.mockRestore()
    }
  })

  it('searches with a trimmed query of two characters or more', async () => {
    const rpc = vi.fn(async () => ({
      data: [
        { auth_user_id: 'u1', display_name: 'Rival', club_name: 'Clube', initials: 'CL', stadium: '', slug: 'rival' },
        { display_name: 'no id' },
      ],
      error: null,
    }))
    expect(await findModerationUsers({ rpc }, ' a ')).toEqual([])
    expect(await findModerationUsers({ rpc }, 42)).toEqual([])
    expect(rpc).not.toHaveBeenCalled()
    expect(await findModerationUsers({ rpc }, '  riv ')).toEqual([
      { auth_user_id: 'u1', display_name: 'Rival', club_name: 'Clube', initials: 'CL', stadium: '', slug: 'rival' },
    ])
    expect(rpc).toHaveBeenCalledWith('moderation_find_users', { p_query: 'riv' })
  })
  it('lists the latest resets with the names the actor and the target have now', async () => {
    const calls: unknown[][] = []
    const resets = [
      {
        id: 7, created_at: '2026-11-24T18:00:00+00:00', actor_auth_user_id: 'mod', actor_role: 'moderator', actor_email: 'mod@example.com',
        target_auth_user_id: 'troll', kind: 'club_name', previous: { clubName: 'Clube Ruim', initials: 'CR', stadium: '' },
        replacement: '', room_id: 'room', room_code: 'ABC123',
      },
      {
        id: 6, created_at: '2026-11-24T17:00:00+00:00', actor_auth_user_id: 'admin', actor_role: 'admin', actor_email: null,
        target_auth_user_id: 'troll', kind: 'display_name', previous: { display_name: 'Troll' },
        replacement: 'JogadorABC', room_id: null, room_code: null,
      },
    ]
    const client = {
      from: (table: string) => ({
        select: (columns: string) => ({
          order: (column: string, options: unknown) => ({
            limit: async (count: number) => {
              calls.push([table, columns, column, options, count])
              return { data: resets, error: null }
            },
          }),
          in: async (column: string, values: string[]) => {
            calls.push([table, columns, column, values])
            return { data: [{ id: 'mod', display_name: 'Harry' }, { id: 'troll', display_name: 'JogadorABC' }], error: null }
          },
        }),
      }),
    }
    const { entries } = await listModerationNameResets(client)
    expect(calls).toEqual([
      ['moderation_name_resets', NAME_RESET_LOG_COLUMNS, 'created_at', { ascending: false }, 100],
      ['profiles', 'id,display_name', 'id', ['mod', 'troll', 'admin']],
    ])
    expect(entries).toEqual([
      {
        id: '7', created_at: '2026-11-24T18:00:00+00:00', actor_auth_user_id: 'mod', actor_role: 'moderator', actor_email: 'mod@example.com',
        actor_name: 'Harry', target_auth_user_id: 'troll', target_name: 'JogadorABC', kind: 'club_name',
        previous: { clubName: 'Clube Ruim', initials: 'CR', stadium: '' }, replacement: '', room_code: 'ABC123',
      },
      {
        id: '6', created_at: '2026-11-24T17:00:00+00:00', actor_auth_user_id: 'admin', actor_role: 'admin', actor_email: null,
        actor_name: null, target_auth_user_id: 'troll', target_name: 'JogadorABC', kind: 'display_name',
        previous: { display_name: 'Troll' }, replacement: 'JogadorABC', room_code: null,
      },
    ])
    // Every column the list reads exists in the table of 0234.
    for (const column of NAME_RESET_LOG_COLUMNS.split(',')) expect(migration).toMatch(new RegExp(`^  ${column} `, 'm'))
  })

  it('keeps the rows when the names fail, and throws when the log itself fails', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const client = (logError: unknown, namesError: unknown) => ({
        from: (table: string) => ({
          select: () => ({
            order: () => ({
              limit: async () => ({ data: logError ? null : [{ id: 1, actor_auth_user_id: 'mod', target_auth_user_id: 'troll', kind: 'display_name', previous: { display_name: 'Troll' }, replacement: 'JogadorABC' }], error: logError }),
            }),
            in: async () => {
              expect(table).toBe('profiles')
              return { data: null, error: namesError }
            },
          }),
        }),
      })
      const { entries } = await listModerationNameResets(client(null, { message: 'timeout' }))
      expect(entries).toHaveLength(1)
      expect(entries[0]).toMatchObject({ id: '1', actor_name: null, target_name: null, previous: { display_name: 'Troll' } })
      expect(logged).toHaveBeenCalledWith('[moderation-name-reset-log]', 'timeout')
      await expect(listModerationNameResets(client({ message: 'permission denied' }, null))).rejects.toThrow('permission denied')
    } finally {
      logged.mockRestore()
    }
  })
})

describe('migration 0236', () => {
  it('only adds an index and the ceiling block to moderation_reset_name, with the same grants', () => {
    const body = (text: string) => text.slice(text.indexOf('public.moderation_reset_name(\n'), text.indexOf('$$;', text.indexOf('public.moderation_reset_name(\n')))
    const statements = ceiling.replace(body(ceiling), 'public.moderation_reset_name(<body>').split('\n').filter((line) => !line.trimStart().startsWith('--')).join('\n')
    // Outside the function body: no data or schema change.
    expect(statements).not.toMatch(/\b(drop|alter|truncate|update|delete|insert)\b/i)
    expect(statements.match(/^create (or replace )?(table|function|index)( if not exists)? \S+/gm)).toEqual([
      'create index if not exists moderation_name_resets_actor_idx',
      'create or replace function public.moderation_reset_name(<body>$$;',
    ])
    const signature = 'public.moderation_reset_name(uuid, boolean, text, text, uuid, uuid, uuid)'
    expect(ceiling).toContain(`revoke all on function ${signature}\n  from public, anon, authenticated;`)
    expect(ceiling).toContain(`grant execute on function ${signature}\n  to service_role;`)
    // The body is the one of 0234 plus the variable and the block of the ceiling.
    const block = ceiling.slice(ceiling.indexOf('  if not v_is_admin then\n    -- The ceiling'), ceiling.indexOf("  select jsonb_build_object('display_name'"))
    expect(block).toContain('if v_recent >= 10 then')
    expect(block).toContain('pg_advisory_xact_lock(')
    expect(body(ceiling).replace(block, '').replace('  v_recent integer;\n', '')).toBe(body(migration))
  })
})

describe('migration 0242', () => {
  it('only adds the lock of the season cache refresh to moderation_reset_name, before the profile row, with the same grants', () => {
    const body = (text: string) => text.slice(text.indexOf('public.moderation_reset_name(\n'), text.indexOf('$$;', text.indexOf('public.moderation_reset_name(\n')))
    const lock = "    perform pg_advisory_xact_lock(hashtextextended('multiplayer-profile-season-cache', 0));\n"
    const profileRow = "  select jsonb_build_object('display_name', profiles.display_name), profiles.club_identity\n  into v_previous, v_identity\n  from public.profiles profiles\n  where profiles.id = v_target_user\n  for update;\n"
    const block = body(cacheLock).slice(body(cacheLock).indexOf("  if p_kind = 'display_name' then\n    -- The lock of the season cache refresh"), body(cacheLock).indexOf(profileRow))
    // Only the name reset takes it, and it is the last thing before the row lock of the profile.
    expect(block.split('\n').filter((line) => line.trim() !== '' && !line.trimStart().startsWith('--')).join('\n'))
      .toBe(`  if p_kind = 'display_name' then\n${lock.trimEnd()}\n  end if;`)
    expect(body(cacheLock).replace(block, '')).toBe(body(ceiling))
    // The reset itself takes the same lock, as its first statement, with the key of the refresh (0279).
    const reset = cacheLock.slice(cacheLock.indexOf('create or replace function public.admin_reset_display_name('))
    const firstStatement = reset.slice(reset.indexOf('begin\n') + 'begin\n'.length).split('\n').find((line) => !line.trimStart().startsWith('--'))
    expect(`${firstStatement}\n`).toBe(lock.slice(2))
    const refresh = readFileSync(join(root, 'supabase/migrations/0279_season_cache_skip_unchanged.sql'), 'utf8')
    expect(refresh).toContain("pg_try_advisory_xact_lock(hashtextextended('multiplayer-profile-season-cache', 0))")
    const signature = 'public.moderation_reset_name(uuid, boolean, text, text, uuid, uuid, uuid)'
    const after = cacheLock.slice(cacheLock.indexOf('public.moderation_reset_name(\n'))
    expect(after).toContain(`revoke all on function ${signature}\n  from public, anon, authenticated;`)
    expect(after).toContain(`grant execute on function ${signature}\n  to service_role;`)
  })
})

describe('migration 0234', () => {
  it('is additive and closed to clients', () => {
    const rls = 'alter table public.moderation_name_resets enable row level security;'
    expect(migration).toContain(rls)
    // Nothing that exists changes: no drop, no other alter, no function replaced, no row rewritten.
    const statements = migration.replace(rls, '').split('\n').filter((line) => !line.trimStart().startsWith('--')).join('\n')
    expect(statements).not.toMatch(/\b(drop|alter|truncate)\b/i)
    expect(statements).not.toMatch(/create or replace/i)
    expect(statements.match(/^create (table|function|index) \S+/gm)).toEqual([
      'create table public.moderation_name_resets',
      'create index moderation_name_resets_created_idx',
      'create index moderation_name_resets_target_idx',
      'create function public.moderation_reset_name(',
      'create function public.moderation_find_users(p_query',
    ])
    expect(migration).toContain('revoke all on table public.moderation_name_resets from anon, authenticated;')
    for (const signature of [
      'public.moderation_reset_name(uuid, boolean, text, text, uuid, uuid, uuid)',
      'public.moderation_find_users(text)',
    ]) {
      expect(migration).toContain(`revoke all on function ${signature}\n  from public, anon, authenticated;`)
      expect(migration).toContain(`grant execute on function ${signature}\n  to service_role;`)
    }
  })

  it('resets the name through the function that renames every stored copy', () => {
    expect(migration).toContain('v_replacement := public.admin_reset_display_name(v_target_user, p_actor_user_id);')
  })
})

describe('admin-members actions', () => {
  it('lists the resets behind the admin gate', () => {
    const gate = adminMembers.indexOf("if (!isAdminEmail(user.email, allowedEmail)) return json({ error: 'forbidden' }, 403)")
    expect(gate).toBeGreaterThan(-1)
    expect(adminMembers.indexOf("if (action === 'list_name_resets') return json({ ok: true, ...await listModerationNameResets(admin) })")).toBeGreaterThan(gate)
  })

  it('runs the name reset of the dashboard through the audited function, so the log lists it', () => {
    const action = adminMembers.slice(adminMembers.indexOf('async function resetDisplayName('), adminMembers.indexOf('// The promo window'))
    expect(action).toContain('await applyModerationNameReset(admin, {')
    expect(action).toContain('actorIsAdmin: true')
    expect(action).toContain("kind: 'display_name'")
    expect(action).toContain('targetUserId: userId')
    expect(action).not.toContain("rpc('admin_reset_display_name'")
    expect(adminMembers).toContain("if (action === 'reset_display_name') return json({ ok: true, ...await resetDisplayName(admin, body, user.id, allowedEmail) })")
  })

  it('runs the club reset as the admin, by account id, behind the admin gate', () => {
    const gate = adminMembers.indexOf("if (!isAdminEmail(user.email, allowedEmail)) return json({ error: 'forbidden' }, 403)")
    expect(gate).toBeGreaterThan(-1)
    expect(adminMembers.indexOf("action === 'reset_club_name'")).toBeGreaterThan(gate)
    expect(adminMembers.indexOf("action === 'find_name_reset_users'")).toBeGreaterThan(gate)
    const action = adminMembers.slice(adminMembers.indexOf('async function resetClubName('), adminMembers.indexOf('async function resetDisplayName('))
    expect(action).toContain('actorIsAdmin: true')
    expect(action).toContain("kind: 'club_name'")
    expect(action).toContain('targetUserId: userId')
    expect(action).toContain('actorUserId: actorId')
  })
})

describe('admin dashboard: reset a name by user', () => {
  const user = { auth_user_id: '12345678-aaaa-4aaa-8aaa-aaaaaaaaaaaa', display_name: 'Rival', club_name: 'Clube Ruim', initials: 'CR', stadium: 'Arena', slug: 'rival' }
  let confirmSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    setLang('pt')
    for (const mock of Object.values(adminMocks)) mock.mockReset()
    adminMocks.findNameResetUsers.mockResolvedValue({ ok: true, data: { users: [user] } })
    adminMocks.resetAdminClubName.mockResolvedValue({ ok: true, data: { auth_user_id: user.auth_user_id, changed: true } })
    adminMocks.resetAdminDisplayName.mockResolvedValue({ ok: true, data: { auth_user_id: user.auth_user_id, display_name: 'JogadorABC' } })
    confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
  })
  afterEach(() => { confirmSpy.mockRestore() })

  async function searchFor(text: string, onReset?: () => void) {
    render(<AdminNameResets onReset={onReset} />)
    fireEvent.change(screen.getByLabelText('Buscar usuário'), { target: { value: text } })
    fireEvent.click(screen.getByRole('button', { name: 'Buscar' }))
    return within(await screen.findByRole('row', { name: /Rival/ }))
  }

  it('does not search with less than two characters', () => {
    render(<AdminNameResets />)
    fireEvent.change(screen.getByLabelText('Buscar usuário'), { target: { value: ' a ' } })
    expect((screen.getByRole('button', { name: 'Buscar' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.submit(screen.getByLabelText('Buscar usuário').closest('form') as HTMLFormElement)
    expect(adminMocks.findNameResetUsers).not.toHaveBeenCalled()
  })

  it('finds the account and resets its club name after one confirmation', async () => {
    const row = await searchFor(' rival ')
    expect(adminMocks.findNameResetUsers).toHaveBeenCalledWith('rival')
    expect(row.getByText('clube: Clube Ruim · sigla: CR · estádio: Arena')).toBeTruthy()
    fireEvent.click(row.getByRole('button', { name: 'Resetar nome do clube' }))
    expect(await row.findByText('Nome do clube resetado.')).toBeTruthy()
    expect(String(confirmSpy.mock.calls[0][0])).toContain('Resetar o nome do clube de Rival?')
    expect(adminMocks.resetAdminClubName).toHaveBeenCalledWith(user.auth_user_id)
    expect(row.getByText('clube sem nome')).toBeTruthy()
  })

  it('tells the dashboard after a reset that changed something', async () => {
    const onReset = vi.fn()
    const row = await searchFor('rival', onReset)
    fireEvent.click(row.getByRole('button', { name: 'Resetar nome' }))
    await screen.findByText('Nome redefinido: JogadorABC')
    expect(onReset).toHaveBeenCalledTimes(1)
    adminMocks.resetAdminClubName.mockResolvedValueOnce({ ok: true, data: { auth_user_id: user.auth_user_id, changed: false } })
    fireEvent.click(row.getByRole('button', { name: 'Resetar nome do clube' }))
    await row.findByText('O clube já estava sem nome.')
    expect(onReset).toHaveBeenCalledTimes(1)
    fireEvent.click(row.getByRole('button', { name: 'Resetar nome do clube' }))
    await row.findByText('Nome do clube resetado.')
    expect(onReset).toHaveBeenCalledTimes(2)
  })

  it('resets the name and shows the new one', async () => {
    const row = await searchFor('rival')
    fireEvent.click(row.getByRole('button', { name: 'Resetar nome' }))
    expect(await screen.findByText('Nome redefinido: JogadorABC')).toBeTruthy()
    expect(adminMocks.resetAdminDisplayName).toHaveBeenCalledWith(user.auth_user_id)
    expect(screen.getByRole('row', { name: /JogadorABC/ })).toBeTruthy()
  })

  it('resets nothing when the confirmation is refused, and shows a server refusal', async () => {
    confirmSpy.mockReturnValue(false)
    const row = await searchFor('rival')
    fireEvent.click(row.getByRole('button', { name: 'Resetar nome' }))
    fireEvent.click(row.getByRole('button', { name: 'Resetar nome do clube' }))
    expect(adminMocks.resetAdminDisplayName).not.toHaveBeenCalled()
    expect(adminMocks.resetAdminClubName).not.toHaveBeenCalled()

    confirmSpy.mockReturnValue(true)
    adminMocks.resetAdminClubName.mockResolvedValue({ ok: false, error: 'forbidden' })
    fireEvent.click(row.getByRole('button', { name: 'Resetar nome do clube' }))
    expect((await row.findByRole('alert')).textContent).toBe('forbidden')
    expect(row.getByText('clube: Clube Ruim · sigla: CR · estádio: Arena')).toBeTruthy()
  })

  it('says when no account matches and when the search fails', async () => {
    adminMocks.findNameResetUsers.mockResolvedValueOnce({ ok: true, data: { users: [] } })
    render(<AdminNameResets />)
    fireEvent.change(screen.getByLabelText('Buscar usuário'), { target: { value: 'ninguem' } })
    fireEvent.click(screen.getByRole('button', { name: 'Buscar' }))
    expect(await screen.findByText('Nenhuma conta encontrada.')).toBeTruthy()
    adminMocks.findNameResetUsers.mockResolvedValueOnce({ ok: false, error: 'network' })
    fireEvent.click(screen.getByRole('button', { name: 'Buscar' }))
    await waitFor(() => expect(screen.getByText('Erro: network')).toBeTruthy())
  })
})

describe('admin dashboard: the log of name resets', () => {
  const entries: AdminNameResetLogEntry[] = [
    {
      id: '7', created_at: '2026-11-24T18:00:00.000Z', actor_auth_user_id: '11111111-1111-4111-8111-111111111111', actor_role: 'moderator',
      actor_email: 'mod@example.com', actor_name: 'Harry', target_auth_user_id: '22222222-2222-4222-8222-222222222222', target_name: 'JogadorABC',
      kind: 'club_name', previous: { clubName: 'Clube Ruim', initials: 'CR', stadium: '' }, replacement: '', room_code: 'ABC123',
    },
    {
      id: '6', created_at: '2026-11-24T17:00:00.000Z', actor_auth_user_id: '33333333-3333-4333-8333-333333333333', actor_role: 'admin',
      actor_email: null, actor_name: null, target_auth_user_id: '22222222-2222-4222-8222-222222222222', target_name: 'JogadorABC',
      kind: 'display_name', previous: { display_name: 'Troll' }, replacement: 'JogadorABC', room_code: null,
    },
  ]

  beforeEach(() => {
    setLang('pt')
    for (const mock of Object.values(adminMocks)) mock.mockReset()
  })

  it('shows when, who with the role, what, the target, before and after, and the room', async () => {
    adminMocks.listNameResets.mockResolvedValue({ ok: true, data: { entries } })
    render(<AdminNameResetLog />)
    const section = (await screen.findByRole('heading', { name: 'Resets de nome' })).closest('section')!
    const club = within((await within(section).findByText('ABC123')).closest('tr')!)
    expect(club.getByText('Harry')).toBeTruthy()
    expect(club.getByText('Moderador · mod@example.com')).toBeTruthy()
    expect(club.getByText('Nome do clube')).toBeTruthy()
    expect(club.getByText('JogadorABC')).toBeTruthy()
    expect(club.getByText('clube: Clube Ruim · sigla: CR')).toBeTruthy()
    expect(club.getByText('clube sem nome')).toBeTruthy()
    expect(club.getByText('24 de nov. de 26, 15:00')).toBeTruthy()

    const name = within(within(section).getByText('painel').closest('tr')!)
    expect(name.getByText('33333333')).toBeTruthy()
    expect(name.getByText('Admin · 33333333')).toBeTruthy()
    expect(name.getByText('Nome')).toBeTruthy()
    expect(name.getByText('Troll')).toBeTruthy()
    expect(name.getAllByText('JogadorABC')).toHaveLength(2)
    expect(adminMocks.listNameResets).toHaveBeenCalledTimes(1)
  })

  it('loads again on a new version and on Atualizar, and shows an error but not forbidden', async () => {
    adminMocks.listNameResets.mockResolvedValue({ ok: true, data: { entries: [] } })
    const view = render(<AdminNameResetLog version={0} />)
    expect(await screen.findByText('Nenhum reset de nome.')).toBeTruthy()
    view.rerender(<AdminNameResetLog version={1} />)
    await waitFor(() => expect(adminMocks.listNameResets).toHaveBeenCalledTimes(2))
    adminMocks.listNameResets.mockResolvedValueOnce({ ok: false, error: 'network' })
    fireEvent.click(await screen.findByRole('button', { name: 'Atualizar' }))
    expect(await screen.findByText('Erro: network')).toBeTruthy()
    adminMocks.listNameResets.mockResolvedValueOnce({ ok: false, error: 'forbidden' })
    fireEvent.click(await screen.findByRole('button', { name: 'Atualizar' }))
    await waitFor(() => expect(adminMocks.listNameResets).toHaveBeenCalledTimes(4))
    expect(screen.queryByText('Erro: forbidden')).toBeNull()
  })

  it('sits in the Banidos tab and reloads after a reset made in the dashboard', () => {
    expect(dashboard).toContain("{activeTab === 'bans' && <AdminNameResetLog version={nameResetLogVersion} />}")
    expect(dashboard).toContain('<AdminNameResets onReset={() => setNameResetLogVersion((version) => version + 1)} />')
    const banReset = dashboard.slice(dashboard.indexOf('const runBanNameReset = async'), dashboard.indexOf('useEffect(', dashboard.indexOf('const runBanNameReset = async')))
    expect(banReset).toContain('setNameResetLogVersion((version) => version + 1)')
  })
})

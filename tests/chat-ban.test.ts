// The dashboard's chat ban (supabase/functions/_shared/chatBan.ts, used by admin-members and by the
// admin in a legacy room): an unban goes through mp_room_chat_ban_lift (migration 0248), which also
// records an unban of an account with no ban row, so a Durable Object room's older ban that arrives
// later does not undo it. Before 0248 is applied PostgREST answers PGRST202 and the plain delete
// runs, as before. The function itself runs against Postgres in tests/deno/mpRoomChatDb.ts.
import { describe, expect, it } from 'vitest'
import { updateChatBan } from '../supabase/functions/_shared/chatBan.ts'

const TARGET = '00000000-0000-4000-8000-000000000077'

function fakeAdmin(rpcError: { message?: string; code?: string } | null) {
  const calls: string[] = []
  const client = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      calls.push(`rpc ${fn} ${JSON.stringify(args)}`)
      return { error: rpcError }
    },
    from: (table: string) => ({
      delete: () => ({
        eq: async (column: string, value: string) => {
          calls.push(`delete ${table} ${column}=${value}`)
          return { error: null }
        },
      }),
      upsert: async (values: Record<string, unknown>, options: { onConflict: string }) => {
        calls.push(`upsert ${table} ${options.onConflict} ${String(values.auth_user_id)}`)
        return { error: null }
      },
    }),
  }
  return { client, calls }
}

describe('updateChatBan', () => {
  it('an unban lifts through mp_room_chat_ban_lift, in one call', async () => {
    const { client, calls } = fakeAdmin(null)
    await expect(updateChatBan(client, { authUserId: TARGET, unban: true })).resolves.toEqual({})
    expect(calls).toEqual([`rpc mp_room_chat_ban_lift {"p_user_id":"${TARGET}"}`])
  })

  it('before 0248 (PGRST202) the plain delete runs, as before', async () => {
    const { client, calls } = fakeAdmin({ code: 'PGRST202', message: 'Could not find the function' })
    await expect(updateChatBan(client, { authUserId: TARGET, unban: true })).resolves.toEqual({})
    expect(calls).toEqual([
      `rpc mp_room_chat_ban_lift {"p_user_id":"${TARGET}"}`,
      `delete multiplayer_chat_bans auth_user_id=${TARGET}`,
    ])
  })

  it('any other error of the lift fails the unban, with no second write', async () => {
    const { client, calls } = fakeAdmin({ code: '57014', message: 'canceling statement due to statement timeout' })
    await expect(updateChatBan(client, { authUserId: TARGET, unban: true })).rejects.toThrow('canceling statement')
    expect(calls).toHaveLength(1)
  })

  it('a ban is still the upsert of the row (the 0245 trigger records it)', async () => {
    const { client, calls } = fakeAdmin(null)
    const answer = await updateChatBan(client, { authUserId: TARGET, banHours: 2, createdBy: 'admin@example.test' })
    expect(answer).toMatchObject({ banned_until: expect.any(String) })
    expect(calls).toEqual([`upsert multiplayer_chat_bans auth_user_id ${TARGET}`])
  })
})

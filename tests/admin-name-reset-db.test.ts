import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { isDeletedAccountError } from '../src/deletedAccountError'
import * as admin from '../supabase/functions/_shared/admin'
import * as moderationNameReset from '../supabase/functions/_shared/moderationNameReset'
import { loadEdgeFunction } from './edge-function'

// Run by db:verify. Stub the auth/transport, not the RPC result or the HTTP response.
// CI dependency: 'supabase/functions/admin-members/index.ts' (loaded by name below).
const container = process.env.ADMIN_NAME_RESET_DB_CONTAINER

function panelReset({ deleted }: { deleted: boolean }) {
  const actor = { id: randomUUID(), email: 'panel-reset-admin@example.test' }
  const target = randomUUID()
  const handler = loadEdgeFunction('admin-members', {
    'https://esm.sh/@supabase/supabase-js@2.108.2': {
      createClient: (_url: string, key: string) => key === 'service' ? {
        rpc: async (fn: string, args: Record<string, unknown>) => {
          expect(fn).toBe('moderation_reset_name')
          const output = execFileSync('docker', [
            'exec', '-i', container!, 'psql', '-XqAt', '-U', 'postgres', '-d', 'postgres',
            '-v', 'ON_ERROR_STOP=1', '-v', `actor=${actor.id}`, '-v', `email=${actor.email}`,
            '-v', `target=${target}`, '-v', `args=${JSON.stringify(args)}`,
          ], {
            encoding: 'utf8',
            input: `
              begin;
              insert into auth.users (id, email) values
                (:'actor', :'email'), (:'target', 'panel-reset-target@example.test');
              ${deleted ? "delete from auth.users where id = :'target';" : ''}
              create function pg_temp.reset_name(args jsonb) returns jsonb language plpgsql as $$
              begin
                return jsonb_build_object('data', public.moderation_reset_name(
                  p_actor_user_id => (args->>'p_actor_user_id')::uuid,
                  p_actor_is_admin => (args->>'p_actor_is_admin')::boolean,
                  p_admin_email => args->>'p_admin_email',
                  p_kind => args->>'p_kind',
                  p_target_user_id => (args->>'p_target_user_id')::uuid,
                  p_room_id => (args->>'p_room_id')::uuid,
                  p_target_player_id => (args->>'p_target_player_id')::uuid
                ), 'error', null);
              exception when invalid_parameter_value then
                return jsonb_build_object('data', null, 'error', jsonb_build_object('message', sqlerrm));
              end;
              $$;
              grant execute on function pg_temp.reset_name(jsonb) to service_role;
              set local role service_role;
              select pg_temp.reset_name(:'args');
              rollback;
            `,
          })
          return JSON.parse(output)
        },
      } : { auth: { getUser: async () => ({ data: { user: actor } }) } },
    },
    '../_shared/admin.ts': admin,
    '../_shared/moderationNameReset.ts': moderationNameReset,
    // The other actions' dependencies aren't reached by a reset_display_name request.
    '../_shared/chatBan.ts': {},
    '../_shared/adminChatReports.ts': {},
    '../_shared/chatModerators.ts': {},
    '../_shared/adminMembers.ts': {},
    '../_shared/billingAudit.ts': {},
    '../_shared/adminPayments.ts': {},
    '../_shared/adminCheckoutHealth.ts': {},
    '../_shared/membership.ts': {},
  }, { ADMIN_EMAIL: actor.email, SUPABASE_URL: 'https://example.test', SUPABASE_SERVICE_ROLE_KEY: 'service' })
  return {
    target,
    reset: (id: string = target) => handler(new Request('https://example.test/admin-members', {
      method: 'POST',
      body: JSON.stringify({ action: 'reset_display_name', auth_user_id: id }),
    })),
  }
}

describe.skipIf(!container)('admin-members: display name reset with PostgreSQL', () => {
  it('returns the deleted-account error for a profile removed before the reset', async () => {
    const response = await panelReset({ deleted: true }).reset()
    expect(response.status).toBe(400)
    const { error } = await response.json()
    expect(error).toBe('Error: profile-not-found')
    expect(isDeletedAccountError(error)).toBe(true)
  })

  it('still resets the name of an existing profile', async () => {
    const { target, reset } = panelReset({ deleted: false })
    const response = await reset()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      ok: true, auth_user_id: target, display_name: expect.stringMatching(/^Jogador[0-9A-F]{16}$/),
    })
  })

  it('does not classify a malformed id as a deleted account', async () => {
    const response = await panelReset({ deleted: false }).reset('not-a-uuid')
    expect(response.status).toBe(400)
    const { error } = await response.json()
    expect(error).toBe('Error: invalid-display-name-reset-target')
    expect(isDeletedAccountError(error)).toBe(false)
  })
})

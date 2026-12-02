import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  CLIENT_BUILD_ID,
  CLIENT_BUILD_STALE_ERROR,
  actionRequiresCurrentClientBuild,
  clientBuildAllowsAction,
  serverAcceptsThisClientBuild,
} from '../src/clientBuild'
import { currentClientBuildReloadUrl } from '../src/clientBuildReload'

describe('server-authoritative client build compatibility', () => {
  it('requires the current build for every seat and gameplay transition', () => {
    const gatedActions = [
      'create_room',
      'enter_daily',
      'join_room',
      'start_draft',
      'draft_progress',
      'confirm_draft',
      'set_speed',
      'start_live_round',
      'mark_live_ready',
      'live_draft_act',
    ]

    for (const action of gatedActions) {
      expect(actionRequiresCurrentClientBuild(action), action).toBe(true)
      expect(clientBuildAllowsAction(action, undefined), `${action}: missing build`).toBe(false)
      expect(clientBuildAllowsAction(action, '2026-08-08.0'), `${action}: stale build`).toBe(false)
      expect(clientBuildAllowsAction(action, CLIENT_BUILD_ID), `${action}: current build`).toBe(true)
    }
    expect(serverAcceptsThisClientBuild(CLIENT_BUILD_ID)).toBe(true)
    expect(serverAcceptsThisClientBuild(`${CLIENT_BUILD_ID}-spoof`)).toBe(false)
  })

  it('keeps spectator, read, chat, heartbeat, and leave/recovery paths fail-open', () => {
    for (const action of [
      'list_public',
      'list_my_rooms',
      'get_room',
      'list_chat',
      'player_profile',
      'send_chat',
      'report_chat_message',
      'heartbeat',
      'leave_room',
    ]) {
      expect(actionRequiresCurrentClientBuild(action), action).toBe(false)
      expect(clientBuildAllowsAction(action, undefined), action).toBe(true)
    }
  })

  // The Edge Function wiring (409 client-build-stale before any seat or gameplay transition, and
  // the clientBuildId/acceptedClientBuildIds stamp) is covered in
  // tests/multiplayer-room-behavior.test.ts, which runs the real router under Deno.
  it('names the stale-build error the client turns into a reload', () => {
    expect(CLIENT_BUILD_STALE_ERROR).toBe('client-build-stale')
  })

  it('builds a same-route cache-busted reload URL from the server build identity', () => {
    const url = new URL(currentClientBuildReloadUrl(
      'https://38zero.com.br/multi/ABC123?via=invite',
      '2026-08-08.2',
      12345,
    ))
    expect(url.pathname).toBe('/multi/ABC123')
    expect(url.searchParams.get('via')).toBe('invite')
    expect(url.searchParams.get('__client_build')).toBe('2026-08-08.2')
    expect(url.searchParams.get('__client_reload')).toBe('12345')
  })

  // Skipped in the public repository: it pins sentences of the private README.
  it.skip('keeps the manual build-bump and non-tamper rollout contract documented', () => {
    const readme = readFileSync(join(process.cwd(), 'README.md'), 'utf8')
    expect(readme).toContain('Every release that changes a gated multiplayer/Daily flow must bump `CLIENT_BUILD_ID`')
    expect(readme).toContain('it is not an anti-tamper claim')
    expect(readme).toContain('automatically hashing whole React/CSS files')
  })
})

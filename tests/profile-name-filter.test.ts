// The profile-name Edge Function, run from its real entrypoint: a nickname the name filter refuses
// is answered with the code 'name-not-allowed' and never written.
import { describe, expect, it, vi } from 'vitest'

import { membershipOf } from '../supabase/functions/_shared/membership'
import * as nameFilter from '../supabase/functions/_shared/nameFilter'
import * as profanity from '../supabase/functions/_shared/profanity'
import { loadEdgeFunction } from './edge-function'

type Row = Record<string, unknown>

const userId = '11111111-1111-4111-8111-111111111111'

function world(profile: Row) {
  const row: Row = { id: userId, display_name: null, display_name_changed_at: null, display_name_locked: false, ...profile }
  const updates: Row[] = []
  const admin = {
    from: () => ({
      upsert: async () => ({ error: null }),
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }),
      update: (values: Row) => ({
        eq: async () => {
          updates.push(values)
          Object.assign(row, values)
          return { error: null }
        },
      }),
    }),
  }
  const authed = { auth: { getUser: async () => ({ data: { user: { id: userId } }, error: null }) } }
  const handler = loadEdgeFunction('profile-name', {
    'https://esm.sh/@supabase/supabase-js@2.108.2': {
      createClient: (_url: string, key: string) => key === 'service' ? admin : authed,
    },
    '../_shared/membership.ts': { membershipOf },
    '../_shared/nameFilter.ts': nameFilter,
    '../_shared/profanity.ts': profanity,
  }, { SUPABASE_URL: 'https://example.invalid', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service' })
  const save = async (displayName: unknown) => {
    const response = await handler(new Request('https://example.invalid/profile-name', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test' },
      body: JSON.stringify({ displayName }),
    }))
    return { status: response.status, body: await response.json() as Row }
  }
  return { save, updates, row }
}

describe('profile-name: the name filter', () => {
  it.each([
    'Porra Louca',
    'p.o.r.r.a',
    'P0RR@',
    'p0rr4',
    // The four spellings of the review, as typed and as a form that cleans the name first sends
    // them (the lobby of Multi before this filter, and every build already installed).
    'p0rr@',
    'p0rr',
    'p.0.r.r.a',
    'p0rra',
    'porr4',
    'P0RR 10',
    'merd',
    'Pooorra',
    'porra10',
    'Cu FC',
    'FDP',
    'Shit United',
    'f u c k',
    'Mierda FC',
    // The display-name tier, refused before this filter existed: now with the same code.
    'Nescau XTUPRADOR',
    'e5tupr4dor',
    'Nate Higgers',
  ])('refuses %s with the code and writes nothing', async (name) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { save, updates } = world({ display_name: 'Craque' })
      const answer = await save(name)
      // Status 200, as the other refusals of this function: the client reads the code from the body.
      expect(answer).toEqual({ status: 200, body: { ok: false, error: 'name-not-allowed' } })
      expect(updates).toEqual([])
      // The refusal leaves evidence, with the account and without the text.
      expect(warn).toHaveBeenCalledWith('[profile-name]', 'name-not-allowed', userId)
      expect(JSON.stringify(warn.mock.calls)).not.toContain(name)
    } finally {
      warn.mockRestore()
    }
  })

  it.each([
    ['Cuiaba 1907', 'Cuiaba 1907'],
    ['Cuiabá EC', 'Cuiaba EC'],
    ['Curitiba', 'Curitiba'],
    ['Scunthorpe Utd', 'Scunthorpe Utd'],
    ['Ponta Porã', 'Ponta Pora'],
    ['Enver Marić', 'Enver Maric'],
    ['Put It In', 'Put It In'],
    ['Zé Pequeno', 'Ze Pequeno'],
    ['Sub 20', 'Sub 20'],
  ])('saves %s', async (name, stored) => {
    const { save, updates } = world({ display_name: 'Craque' })
    const answer = await save(name)
    expect(answer.status).toBe(200)
    expect(answer.body).toMatchObject({ ok: true, displayName: stored })
    expect(updates).toHaveLength(1)
    expect(updates[0]).toMatchObject({ display_name: stored })
  })

  it('does not judge the name the account already has', async () => {
    const { save, updates } = world({ display_name: 'Porra Louca' })
    expect((await save('Porra Louca')).body).toMatchObject({ ok: true, displayName: 'Porra Louca' })
    expect(updates).toEqual([])
    // Another refused name is a new name.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect((await save('Porra Louca 2')).body).toEqual({ ok: false, error: 'name-not-allowed' })
    } finally {
      warn.mockRestore()
    }
    expect(updates).toEqual([])
  })

  it('refuses a name after a moderation reset gave the account a default one', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      // The reset clears display_name_changed_at, so no cooldown stands between the account and a
      // new name: the filter is what stops the same name from coming back.
      const { save, updates } = world({ display_name: 'JogadorA1B2', display_name_changed_at: null })
      expect((await save('Porra Louca')).body).toEqual({ ok: false, error: 'name-not-allowed' })
      expect(updates).toEqual([])
      expect((await save('Craque Novo')).body).toMatchObject({ ok: true, displayName: 'Craque Novo' })
    } finally {
      warn.mockRestore()
    }
  })

  it('answers the code before the cooldown, so a free account reads why the name was refused', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { save } = world({ display_name: 'Craque', display_name_changed_at: new Date().toISOString() })
      expect((await save('Porra Louca')).body).toEqual({ ok: false, error: 'name-not-allowed' })
      expect((await save('Outro Craque')).body).toMatchObject({ ok: false, error: 'display-name-cooldown' })
    } finally {
      warn.mockRestore()
    }
  })

  it('keeps the earlier refusals: a locked account and a name too short', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect((await world({ display_name: 'Craque', display_name_locked: true }).save('Porra')).body)
        .toEqual({ ok: false, error: 'display-name-locked' })
      const short = await world({ display_name: 'Craque' }).save('@')
      expect(short).toEqual({ status: 400, body: { ok: false, error: 'invalid-display-name' } })
    } finally {
      error.mockRestore()
    }
  })
})

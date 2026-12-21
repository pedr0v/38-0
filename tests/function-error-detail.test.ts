// The admin and Discord clients read a failed Edge Function call from its `context` (a
// FunctionsHttpError's Response) without trusting its shape.
import { afterEach, describe, expect, it, vi } from 'vitest'

const invoke = vi.fn()

vi.mock('../src/lib/supabase', () => ({
  cloudEnabled: true,
  getSupabase: () => Promise.resolve({
    auth: { getSession: () => Promise.resolve({ data: { session: { user: { id: 'u' } } } }) },
    functions: { invoke },
  }),
}))

const { fetchAdminDashboard } = await import('../src/admin')
const { startDiscordLink } = await import('../src/discord')

function failure(context: unknown) {
  return { data: null, error: { message: 'Edge Function returned a non-2xx status code', context } }
}

afterEach(() => invoke.mockReset())

describe('admin-members failure detail', () => {
  it.each([
    ['a 403', { status: 403, json: () => Promise.resolve({ error: 'other' }) }, 'forbidden'],
    ['the body error', { status: 400, json: () => Promise.resolve({ error: 'bad-filter' }) }, 'bad-filter'],
    ['the message for an empty body error', { json: () => Promise.resolve({ error: '' }) }, 'Edge Function returned a non-2xx status code'],
    ['the message for a non-text body error', { json: () => Promise.resolve({ error: { code: 1 } }) }, 'Edge Function returned a non-2xx status code'],
    ['the message for a body that is not JSON', { json: () => Promise.reject(new SyntaxError('bad json')) }, 'Edge Function returned a non-2xx status code'],
    ['the message without a readable context', 'not-a-response', 'Edge Function returned a non-2xx status code'],
    ['the message without a context', undefined, 'Edge Function returned a non-2xx status code'],
  ])('answers %s', async (_case, context, error) => {
    invoke.mockResolvedValue(failure(context))
    expect(await fetchAdminDashboard()).toEqual({ ok: false, error })
  })
})

describe('discord-link failure detail', () => {
  it.each([
    ['the body error', { json: () => Promise.resolve({ error: 'discord-not-configured' }) }, 'discord-not-configured'],
    ['the message for a blank body error', { json: () => Promise.resolve({ error: '  ' }) }, 'Edge Function returned a non-2xx status code'],
    ['the message for a body that is not JSON', { json: () => Promise.reject(new SyntaxError('bad json')) }, 'Edge Function returned a non-2xx status code'],
    ['the message without a readable context', { json: 'not-a-function' }, 'Edge Function returned a non-2xx status code'],
  ])('answers %s', async (_case, context, error) => {
    invoke.mockResolvedValue(failure(context))
    expect(await startDiscordLink()).toEqual({ ok: false, error })
  })
})

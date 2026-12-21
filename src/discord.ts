import { failureCause } from './backendStatus'
import { cloudEnabled, getSupabase, type InvokeAnswer } from './lib/supabase'
import { hasJsonBody } from './rpcAnswer'

export const DISCORD_INVITE_URL = 'https://discord.gg/DSvbKmnUPJ'

function record(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' ? v as Record<string, unknown> : {}
}

async function detailOf(error: NonNullable<InvokeAnswer['error']>): Promise<string> {
  try {
    const body = record(hasJsonBody(error.context) ? await error.context.json() : undefined)
    const detail = body.error
    if (typeof detail === 'string' && detail.trim()) return detail
  } catch {
    // Keep the generic Functions error.
  }
  return failureCause(error)
}

export async function startDiscordLink(): Promise<{ ok: boolean; error?: string }> {
  if (!cloudEnabled) return { ok: false, error: 'cloud-disabled' }
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, error: 'cloud-disabled' }
  const reply: InvokeAnswer = await supabase.functions.invoke('discord-link', { body: {} })
  const { data, error } = reply
  if (error) return { ok: false, error: await detailOf(error) }
  const url = record(data).url
  if (typeof url !== 'string' || !url) return { ok: false, error: 'no-discord-url' }
  location.href = url
  return { ok: true }
}

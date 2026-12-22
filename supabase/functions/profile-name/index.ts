import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { membershipOf } from '../_shared/membership.ts'
import { NAME_NOT_ALLOWED, isDisplayNameNotAllowed } from '../_shared/nameFilter.ts'
import { sanitizeDisplayName } from '../_shared/profanity.ts'
import { withSentry } from '../_shared/sentry.ts'

const DISPLAY_NAME_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

function text(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null
}

function record(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' ? v as Record<string, unknown> : {}
}

function uniqueViolation(error: unknown): boolean {
  const e = record(error)
  return e.code === '23505' || String(e.message ?? '').includes('duplicate key')
}

function cleanDisplayName(v: unknown): string {
  const name = sanitizeDisplayName(typeof v === 'string' ? v : '').slice(0, 24)
  if (name.length < 2) throw new Error('invalid-display-name')
  return name
}

Deno.serve(withSentry('profile-name', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')
    const serviceRole = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
    if (!supabaseUrl || !anonKey || !serviceRole) throw new Error('missing-supabase-env')

    const supa = createClient(
      supabaseUrl,
      anonKey,
      { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } },
    )
    const { data: { user }, error: userError } = await supa.auth.getUser()
    if (userError || !user) return json({ ok: false, error: 'unauthorized' }, 401)

    const body = record(await req.json().catch(() => ({})))
    const admin = createClient(supabaseUrl, serviceRole, { auth: { persistSession: false } })
    const now = Date.now()
    await admin.from('profiles').upsert({ id: user.id }, { onConflict: 'id', ignoreDuplicates: true })
    const { data, error } = await admin
      .from('profiles')
      .select('*')
      .eq('id', user.id)
      .maybeSingle()
    if (error) throw new Error(error.message)

    const profile = record(data)
    if (profile.display_name_locked === true) {
      return json({ ok: false, error: 'display-name-locked' }, 200)
    }

    const displayName = cleanDisplayName(body.displayName)
    const currentName = text(profile.display_name)
    const changedAt = text(profile.display_name_changed_at)
    const member = membershipOf(profile, now).active
    const nextChangeAt = changedAt ? new Date(Date.parse(changedAt) + DISPLAY_NAME_COOLDOWN_MS).toISOString() : null

    if (currentName === displayName) {
      return json({ ok: true, displayName, displayNameChangedAt: changedAt, nextDisplayNameChangeAt: member ? null : nextChangeAt })
    }

    // After the unchanged name: the name an account already has is not judged again here.
    if (isDisplayNameNotAllowed(body.displayName, displayName)) {
      console.warn('[profile-name]', NAME_NOT_ALLOWED, user.id)
      return json({ ok: false, error: NAME_NOT_ALLOWED }, 200)
    }

    if (!member && changedAt && Date.parse(changedAt) + DISPLAY_NAME_COOLDOWN_MS > now) {
      return json({ ok: false, error: 'display-name-cooldown', nextDisplayNameChangeAt: nextChangeAt }, 200)
    }

    const changed = new Date(now).toISOString()
    const { error: updateError } = await admin
      .from('profiles')
      .update({ display_name: displayName, display_name_changed_at: changed })
      .eq('id', user.id)
    if (uniqueViolation(updateError)) return json({ ok: false, error: 'display-name-taken' }, 200)
    if (updateError) throw new Error(updateError.message)

    return json({ ok: true, displayName, displayNameChangedAt: changed, nextDisplayNameChangeAt: member ? null : new Date(now + DISPLAY_NAME_COOLDOWN_MS).toISOString() })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error('[profile-name]', message)
    return json({ ok: false, error: message }, message === 'invalid-display-name' ? 400 : 200)
  }
}))

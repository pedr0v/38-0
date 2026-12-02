// Stands in for src/lib/supabase.ts inside the load-test bundle (scripts/mp-refactor/room-load.mjs).
// The app keeps one Supabase client per page. The load test loads the bundle once per simulated
// player, so each copy of this module holds the client of one player.
import type { SupabaseClient } from '@supabase/supabase-js'

let client: SupabaseClient | null = null

export const cloudEnabled = true

export function setLoadTestSupabase(next: SupabaseClient | null): void {
  client = next
}

export async function getSupabase(): Promise<SupabaseClient | null> {
  return client
}

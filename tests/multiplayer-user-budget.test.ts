import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const migrationPath = join(process.cwd(), 'supabase/migrations/0105_multiplayer_user_budget.sql')
const edgePath = join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts')

function migration(): string {
  return readFileSync(migrationPath, 'utf8')
}

describe('multiplayer user request budget', () => {
  it('passes requests through the limit and raises the existing rate-limit error above it', () => {
    const sql = migration()
    expect(sql).toContain('else budget.request_count + 1')
    expect(sql).toContain('over := request_count > p_limit;')
    expect(sql.match(/if v_over then/g)).toHaveLength(3)
    expect(sql.match(/raise exception 'rate-limit'/g)).toHaveLength(3)
  })

  it('rolls the one-minute bucket back to one', () => {
    const sql = migration()
    expect(sql).toContain("budget.bucket_started_at <= excluded.bucket_started_at - interval '1 minute'")
    expect(sql).toMatch(/request_count = case[\s\S]*?then 1[\s\S]*?else budget\.request_count \+ 1/)
  })

  it('gives two users independent primary-key buckets', () => {
    const sql = migration()
    expect(sql).toContain('user_id uuid primary key')
    expect(sql).toContain('on conflict (user_id) do update')
    expect(sql).toContain('p_user_id,\n    p_now,\n    1')
  })

  it('keys every write budget on the authenticated user and never an IP header', () => {
    const sql = migration()
    const edge = readFileSync(edgePath, 'utf8')
    expect(sql.match(/consume_multiplayer_user_budget\(p_user_id, p_now, p_budget_limit\)/g)).toHaveLength(3)
    expect(edge.match(/p_user_id: text\(body\._authUserId\)/g)).toHaveLength(3)
    expect(sql).not.toContain('cf-connecting-ip')
    expect(sql).not.toContain('x-forwarded-for')
  })

  it('keeps every action at one Edge RPC and passes the environment limit', () => {
    const sql = migration()
    const edge = readFileSync(edgePath, 'utf8')
    expect(edge).toContain("integerEnv('MULTIPLAYER_USER_BUDGET_PER_MINUTE', 240)")
    expect(edge.match(/p_budget_limit: MULTIPLAYER_USER_BUDGET_PER_MINUTE/g)).toHaveLength(3)
    expect(edge.match(/recordMultiplayerDraftProgress\(multiplayerWriteRpcAdapter\(admin\)/g)).toHaveLength(1)
    expect(edge.match(/sendMultiplayerChat\(multiplayerWriteRpcAdapter\(admin\)/g)).toHaveLength(1)
    expect(edge.match(/beatMultiplayerPresence\(multiplayerWriteRpcAdapter\(admin\)/g)).toHaveLength(1)
    expect(sql.match(/from public, anon, authenticated, service_role;/g)).toHaveLength(3)
    expect(sql).not.toMatch(/grant execute on function public\.[a-z_]+_unbudgeted/)
  })

  it('stores the spoofable client report without using it as a gate', () => {
    const sql = migration()
    const reportStart = sql.indexOf('-- The client can spoof this value.')
    const reportBlock = sql.slice(reportStart, sql.indexOf('v_result :=', reportStart))
    expect(reportBlock).toContain('client_reported_request_count = greatest(')
    expect(reportBlock).toContain('client_reported_at = p_now')
    expect(reportBlock).not.toContain('raise exception')
    expect(reportBlock).not.toContain('consume_multiplayer_user_budget')
  })
})

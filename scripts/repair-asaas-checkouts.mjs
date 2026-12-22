import postgres from 'postgres'

// The payment audit precedes the grant. Only the grant proves that the payment gave access.
const candidates = `
  with paid as (
    select p.checkout_id, p.user_id, p.provider_status,
      row_number() over (partition by p.checkout_id, p.user_id order by g.created_at, p.attempt_key) as position_in_checkout
    from public.billing_attempts p
    join public.billing_webhook_events g on g.provider = p.provider
      and g.grant_key = p.attempt_key and g.user_id = p.user_id
    where p.provider = 'asaas' and p.status = 'approved'
      and p.payment_id <> '' and p.attempt_key = 'payment:' || p.payment_id
      and p.provider_status in ('CONFIRMED', 'RECEIVED', 'RECEIVED_IN_CASH')
      and trim(p.checkout_id) <> ''
  )`
const match = `paid.position_in_checkout = 1 and c.provider = 'asaas' and c.status = 'started'
  and c.checkout_id = paid.checkout_id and c.user_id = paid.user_id
  and c.attempt_key = 'checkout:' || paid.checkout_id`

export async function repairCheckouts(args, query, preview = () => {}) {
  const apply = args.length === 1 && args[0] === '--apply'
  if (args.length && !apply) throw new Error('Usage: node scripts/repair-asaas-checkouts.mjs [--apply]')
  const [row] = await query(`${candidates} select count(*) as total from public.billing_attempts c join paid on ${match}`)
  const count = Number(row.total)
  preview(count)
  if (!apply || !count) return { candidates: count, updated: 0 }
  const changes = await query(`${candidates}
    update public.billing_attempts as c set status = 'approved', event_type = 'CHECKOUT_PAYMENT_ALIAS',
      provider_status = paid.provider_status, updated_at = current_timestamp
    from paid where ${match} returning 1`)
  if (changes.length !== count) throw new Error('Checkout count changed')
  return { candidates: count, updated: changes.length }
}

if (import.meta.main) {
  const url = process.env.CHECKOUT_DATABASE_URL
  if (!url) throw new Error('Set CHECKOUT_DATABASE_URL explicitly.')
  const args = process.argv.slice(2)
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} })
  try {
    const mode = args.length ? 'isolation level repeatable read' : 'isolation level repeatable read read only'
    const result = await sql.begin(mode, (tx) => repairCheckouts(args, (query) => tx.unsafe(query),
      (count) => console.log(`Asaas checkouts to change from started to approved: ${count}`)))
    console.log(args.length ? `Updated: ${result.updated}` : 'Preview only. Add --apply to confirm.')
  } catch {
    console.error('Repair failed. Usage: node scripts/repair-asaas-checkouts.mjs [--apply]')
    process.exitCode = 1
  } finally {
    await sql.end()
  }
}

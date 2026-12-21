import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { repairCheckouts } from '../scripts/repair-asaas-checkouts.mjs'

it('previews only granted payments, requires confirmation and repairs each started checkout once', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    attach database ':memory:' as public;
    create table public.billing_attempts(provider, attempt_key, checkout_id, user_id, status, provider_status, payment_id, updated_at, event_type default null);
    create table public.billing_webhook_events(provider, grant_key, user_id, created_at default current_timestamp);
    insert into public.billing_attempts(provider, attempt_key, checkout_id, user_id, status, provider_status, payment_id, updated_at) values
      ('asaas','checkout:a','a','one','started',null,null,null),
      ('asaas','payment:p','a','one','approved','CONFIRMED','p',null),
      ('asaas','payment:q','a','one','approved','RECEIVED','q',null),
      ('asaas','checkout:b','b','one','started',null,null,null),
      ('asaas','payment:r','b','one','approved','CONFIRMED','r',null),
      ('asaas','checkout:c','c','one','canceled',null,null,null),
      ('asaas','payment:s','c','one','approved','CONFIRMED','s',null),
      ('asaas','checkout:d','d','two','started',null,null,null),
      ('asaas','payment:t','d','one','approved','CONFIRMED','t',null),
      ('stripe','checkout:a','a','one','started',null,null,null);
    insert into public.billing_webhook_events(provider, grant_key, user_id) values
      ('asaas','payment:p','one'),('asaas','payment:q','one'),('asaas','payment:r','two'),
      ('asaas','payment:s','one'),('asaas','payment:t','one');
  `)
  const run = (args: string[]) => repairCheckouts(args, async (sql: string) => db.prepare(sql).all())
  const changed = () => db.prepare('select provider, attempt_key, status, event_type from public.billing_attempts where updated_at is not null').all()
  try {
    await expect(run([])).resolves.toEqual({ candidates: 1, updated: 0 })
    await expect(run(['--apply', '--dry-run'])).rejects.toThrow('Usage')
    expect(changed()).toEqual([])
    await expect(run(['--apply'])).resolves.toEqual({ candidates: 1, updated: 1 })
    expect(changed()).toEqual([{ provider: 'asaas', attempt_key: 'checkout:a', status: 'approved', event_type: 'CHECKOUT_PAYMENT_ALIAS' }])
    await expect(run(['--apply'])).resolves.toEqual({ candidates: 0, updated: 0 })
  } finally {
    db.close()
  }
})

import { readFileSync, readdirSync } from 'fs'
import { resolve } from 'path'
import { describe, expect, it } from 'vitest'

const rootDir = resolve(__dirname, '..')
const read = (path: string) => readFileSync(resolve(rootDir, path), 'utf8')
const withoutDiacritics = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
const compact = (s: string) => s.replace(/\s+/g, ' ')

describe('account deletion compliance', () => {
  it('atomically purges app-local data in the auth deletion transaction', () => {
    const fn = read('supabase/functions/delete-account/index.ts')
    const migration = read('supabase/migrations/0036_backend_security_integrity.sql')
    const authDelete = fn.indexOf('await admin.auth.admin.deleteUser(user.id)')

    expect(authDelete).toBeGreaterThan(-1)
    expect(fn).not.toContain("admin.rpc('prepare_account_deletion'")
    expect(fn).not.toContain('purgeAppData')
    expect(fn).not.toContain("admin.from('profiles').delete()")
    expect(migration).toContain('before delete on auth.users')
    expect(migration).toContain('prepare_account_deletion_internal(old.id)')
    expect(migration).toContain('delete from public.billing_attempts')
    expect(migration).toContain('attempt.email = v_email')
    expect(migration).toContain('attempt.checkout_id = any(v_checkout_ids)')
    expect(migration).toContain('attempt.customer_id = any(v_customer_ids)')
    expect(migration).toContain('attempt.subscription_id = any(v_subscription_ids)')
    expect(migration).toContain('attempt.payment_id = any(v_payment_ids)')
    expect(migration).toContain('delete from public.billing_webhook_events')
    expect(migration).toContain('event.grant_key = any(v_grant_keys)')
    expect(migration).toContain('delete from public.asaas_checkout_sessions')
    expect(migration).toContain("values (p_user_id, v_profile.discord_id, 'remove', 'pending'")
    expect(migration).toContain("display_name = 'Deleted player'")
  })

  it('deletes the chat messages the account wrote, not the ones of the seat rows it holds (0239)', () => {
    // The latest definition wins: the last migration that (re)creates the function.
    const definer = readdirSync(resolve(rootDir, 'supabase/migrations'))
      .filter((name) => name.endsWith('.sql'))
      .sort()
      .filter((name) => read(`supabase/migrations/${name}`).includes('create or replace function public.prepare_account_deletion_internal('))
      .at(-1)!
    const sql = read(`supabase/migrations/${definer}`)
    const body = sql.slice(sql.indexOf('create or replace function public.prepare_account_deletion_internal('))
    const fn = body.slice(0, body.indexOf('\n$$;') + 4)

    expect(definer >= '0239').toBe(true)
    expect(fn).toContain('delete from public.multiplayer_chat_messages where author_auth_user_id = p_user_id;')
    expect(fn).not.toMatch(/delete from public\.multiplayer_chat_messages where player_id/)
    // Unconditional: a message the account wrote in a row it no longer holds goes too.
    expect(fn.indexOf('author_auth_user_id = p_user_id')).toBeLessThan(fn.indexOf('if cardinality(v_room_ids) > 0 then'))
    expect(fn).toContain("display_name = 'Deleted player'")
  })

  it('keeps the account UI clear that deletion is separate from provider cancellation', () => {
    // The drawer asks the question of src/accountDeletion.ts.
    const account = read('src/components/AccountModal.tsx') + read('src/accountDeletion.ts')

    expect(account).toContain('accountDeletionQuestion(auth)')
    expect(account).toContain('Delete your 38-0 account and trophy room?')
    expect(account).toContain('This does not cancel active Apple/Google subscriptions.')
    expect(account).toContain('This does not cancel active subscriptions with payment providers.')
    expect(account).not.toContain('Apple/Google/Stripe/Asaas/AbacatePay')
    expect(account).toContain('Your Apple/Google subscription is still active')
    expect(account).toContain('Deleting now only removes 38-0 app data')
    expect(account).toContain('Cancel the store subscription before deleting the account')
    expect(account).toContain('Apagar conta')
  })

  it('documents deletion of app-local account and billing references in privacy pages', () => {
    const english = compact(read('public/privacy-policy.html'))
    const portuguese = compact(withoutDiacritics(read('public/privacidade.html')))
    const englishDeletion = compact(read('public/account-deletion.html'))
    const portugueseDeletion = compact(withoutDiacritics(read('public/apagar-conta.html')))
    const sitemap = read('public/sitemap.xml')

    expect(english).toContain('/account-deletion.html')
    expect(english).toContain('/terms.html')
    expect(english).toContain('we remove the 38-0 account, trophy room and app-local')
    expect(english).toContain('payment references linked to it from our database')
    expect(portuguese).toContain('/apagar-conta.html')
    expect(portuguese).toContain('/termos.html')
    expect(portuguese).toContain('removemos do banco do 38-0 a conta, a sala de trofeus')
    expect(portuguese).toContain('referencias de pagamento ligadas a ela')
    expect(englishDeletion).toContain('Open 38-0 and sign in to the account you want to delete.')
    expect(englishDeletion).toContain('Delete account')
    expect(englishDeletion).toContain('request account deletion from the web without reinstalling the app')
    expect(englishDeletion).toContain('latest store receipt/order reference')
    expect(englishDeletion).toContain('within 30 days')
    expect(englishDeletion).toContain('Deleting a 38-0 account does not cancel an active subscription')
    expect(englishDeletion).toContain('Restore purchases')
    expect(englishDeletion).toContain('checkout sessions and app-local billing references')
    expect(portugueseDeletion).toContain('Abra o 38-0 e entre na conta que voce quer apagar.')
    expect(portugueseDeletion).toContain('Apagar conta')
    expect(portugueseDeletion).toContain('solicitar a exclusao pela web sem reinstalar o app')
    expect(portugueseDeletion).toContain('referencia do recibo/pedido mais recente da loja')
    expect(portugueseDeletion).toContain('em ate 30 dias')
    expect(portugueseDeletion).toContain('Apagar a conta do 38-0 nao cancela uma assinatura ativa')
    expect(portugueseDeletion).toContain('Restaurar compras')
    expect(portugueseDeletion).toContain('sessoes de checkout e referencias de pagamento locais')
    expect(sitemap).toContain('https://38nil.fun/account-deletion')
    expect(sitemap).toContain('https://38zero.com.br/apagar-conta')
  })
})

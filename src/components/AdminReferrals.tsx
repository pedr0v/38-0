import { useEffect, useMemo, useState } from 'react'
import {
  createAdminReferralCode, fetchAdminReferrals, recordAdminReferralPayout, setAdminReferralCodeActive,
  type AdminReferrals,
} from '../admin'
import { L } from '../i18n'
import './AdminReferrals.css'

const currencyLabel = (amount: number, currency: string) =>
  new Intl.NumberFormat(currency === 'BRL' ? 'pt-BR' : 'en-US', { style: 'currency', currency }).format(amount)

export function AdminReferrals() {
  const [data, setData] = useState<AdminReferrals | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [payoutCode, setPayoutCode] = useState('')
  const [payoutCurrency, setPayoutCurrency] = useState('BRL')
  const [payoutAmount, setPayoutAmount] = useState('')
  const [payoutReference, setPayoutReference] = useState('')
  const [payoutNote, setPayoutNote] = useState('')

  const reload = async () => {
    const result = await fetchAdminReferrals()
    if (result.ok) { setData(result.data); setError('') }
    else setError(result.error)
  }
  useEffect(() => { void reload() }, [])

  const balances = useMemo(() => {
    const grouped = new Map<string, { sales: number; gross: number; earned: number; reversed: number; paid: number }>()
    if (!data) return grouped
    for (const purchase of data.purchases) {
      if (!purchase.code_id || !purchase.currency || purchase.amount === null) continue
      const key = `${purchase.code_id}:${purchase.currency}`
      const row = grouped.get(key) ?? { sales: 0, gross: 0, earned: 0, reversed: 0, paid: 0 }
      row.sales++
      if (purchase.reversed_at) row.reversed += purchase.commission
      else { row.gross += purchase.amount - (purchase.refunded_amount ?? 0); row.earned += purchase.commission }
      grouped.set(key, row)
    }
    for (const payout of data.payouts) {
      const key = `${payout.code_id}:${payout.currency}`
      const row = grouped.get(key) ?? { sales: 0, gross: 0, earned: 0, reversed: 0, paid: 0 }
      row.paid += payout.amount
      grouped.set(key, row)
    }
    return grouped
  }, [data])
  const currencies = useMemo(() => [...new Set(['BRL', 'USD', ...(data?.purchases.map(p => p.currency).filter((currency): currency is string => !!currency) ?? [])])].sort(), [data])

  const create = async () => {
    if (!name.trim()) return
    setBusy(true); setError(''); setNotice('')
    const result = await createAdminReferralCode(name.trim(), email.trim(), code.trim())
    if (result.ok) { setName(''); setEmail(''); setCode(''); setNotice(L('Código criado.', 'Code created.', 'Código creado.')); await reload() }
    else setError(result.error)
    setBusy(false)
  }

  const toggle = async (id: string, active: boolean) => {
    setBusy(true); setError('')
    const result = await setAdminReferralCodeActive(id, active)
    if (result.ok) await reload()
    else setError(result.error)
    setBusy(false)
  }

  const payout = async () => {
    if (!payoutCode || !payoutReference.trim() || !payoutAmount) return
    setBusy(true); setError(''); setNotice('')
    const result = await recordAdminReferralPayout({
      codeId: payoutCode, currency: payoutCurrency, amount: Number(payoutAmount),
      reference: payoutReference.trim(), note: payoutNote.trim(), paidAt: new Date().toISOString(),
    })
    if (result.ok) {
      setPayoutAmount(''); setPayoutReference(''); setPayoutNote('')
      setNotice(L('Pagamento registrado.', 'Payout recorded.', 'Pago registrado.'))
      await reload()
    } else setError(result.error)
    setBusy(false)
  }

  return <section className="admin-section admin-referrals" aria-label={L('Indicações de influencers', 'Influencer referrals', 'Referidos de influencers')}>
    <div className="admin-section-head"><h2>{L('Indicações · 20% da primeira compra', 'Referrals · 20% of first purchase', 'Referidos · 20% de la primera compra')}</h2>
      <button type="button" onClick={() => { void reload() }}>{L('Atualizar', 'Refresh', 'Actualizar')}</button></div>
    <p>{L('Comissão sobre o valor realmente pago. Renovações, compras grátis e testes não geram comissão.', 'Commission on the amount actually paid. Renewals, free purchases and tests do not earn commission.', 'Comisión sobre el importe realmente pagado. Renovaciones, compras gratis y pruebas no generan comisión.')}</p>
    {error && <p className="admin-error" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <div className="admin-referral-form">
      <label>{L('Influencer', 'Influencer', 'Influencer')}<input value={name} onChange={e => setName(e.target.value)} maxLength={120} /></label>
      <label>Email<input type="email" value={email} onChange={e => setEmail(e.target.value)} /></label>
      <label>{L('Código (opcional)', 'Code (optional)', 'Código (opcional)')}<input value={code} onChange={e => setCode(e.target.value.toUpperCase())} maxLength={24} placeholder="REF…" /></label>
      <button type="button" disabled={busy || !name.trim() || !email.trim()} onClick={() => { void create() }}>{L('Criar código', 'Create code', 'Crear código')}</button>
    </div>
    <div className="admin-table-wrap"><table className="admin-table">
      <thead><tr><th>{L('Influencer', 'Influencer', 'Influencer')}</th><th>{L('Código / link', 'Code / link', 'Código / enlace')}</th><th>{L('Indicados', 'Referred', 'Referidos')}</th><th>{L('Vendas / receita', 'Sales / revenue', 'Ventas / ingresos')}</th><th>{L('Comissão / saldo', 'Commission / balance', 'Comisión / saldo')}</th><th>{L('Status', 'Status', 'Estado')}</th></tr></thead>
      <tbody>{data?.codes.map(item => {
        const rows = [...balances.entries()].filter(([key]) => key.startsWith(`${item.id}:`))
        const referred = data.attributions.filter(a => a.code_id === item.id).length
        const link = `${location.origin}/?ref=${encodeURIComponent(item.code)}`
        return <tr key={item.id}>
          <td><strong>{item.influencer_name}</strong><small>{item.influencer_email ?? '—'}</small></td>
          <td><strong>{item.code}</strong><small><a href={link} target="_blank" rel="noreferrer">{link}</a></small><button type="button" onClick={() => { void navigator.clipboard?.writeText(link) }}>{L('Copiar link', 'Copy link', 'Copiar enlace')}</button></td>
          <td>{referred}</td>
          <td>{rows.length ? rows.map(([key, row]) => <div key={key}>{row.sales} · {currencyLabel(row.gross, key.split(':')[1])}</div>) : '—'}</td>
          <td>{rows.length ? rows.map(([key, row]) => <div key={key}>{currencyLabel(row.earned, key.split(':')[1])} / <strong>{currencyLabel(row.earned - row.paid, key.split(':')[1])}</strong>{row.reversed > 0 && <small>{L('Estornado:', 'Reversed:', 'Revertido:')} {currencyLabel(row.reversed, key.split(':')[1])}</small>}</div>) : '—'}</td>
          <td><button type="button" disabled={busy} onClick={() => { void toggle(item.id, !item.active) }}>{item.active ? L('Ativo · pausar', 'Active · pause', 'Activo · pausar') : L('Pausado · ativar', 'Paused · activate', 'Pausado · activar')}</button></td>
        </tr>
      }) ?? null}</tbody>
    </table></div>
    {data && !data.codes.length && <p>{L('Nenhum código criado.', 'No codes created.', 'No hay códigos.')}</p>}
    <h3>{L('Registrar pagamento ao influencer', 'Record influencer payout', 'Registrar pago al influencer')}</h3>
    <div className="admin-referral-form">
      <label>{L('Código', 'Code', 'Código')}<select value={payoutCode} onChange={e => setPayoutCode(e.target.value)}><option value="">—</option>{data?.codes.map(item => <option key={item.id} value={item.id}>{item.code} · {item.influencer_name}</option>)}</select></label>
      <label>{L('Moeda', 'Currency', 'Moneda')}<select value={payoutCurrency} onChange={e => setPayoutCurrency(e.target.value)}>{currencies.map(currency => <option key={currency}>{currency}</option>)}</select></label>
      <label>{L('Valor', 'Amount', 'Importe')}<input type="number" min="0.01" step="0.01" value={payoutAmount} onChange={e => setPayoutAmount(e.target.value)} /></label>
      <label>{L('Comprovante / referência', 'Receipt / reference', 'Comprobante / referencia')}<input value={payoutReference} onChange={e => setPayoutReference(e.target.value)} /></label>
      <label>{L('Nota', 'Note', 'Nota')}<input value={payoutNote} onChange={e => setPayoutNote(e.target.value)} /></label>
      <button type="button" disabled={busy || !payoutCode || !payoutAmount || !payoutReference.trim()} onClick={() => { void payout() }}>{L('Registrar pagamento', 'Record payout', 'Registrar pago')}</button>
    </div>
    <h3>{L('Primeiras compras', 'First purchases', 'Primeras compras')}</h3>
    <div className="admin-table-wrap"><table className="admin-table"><thead><tr><th>{L('Data', 'Date', 'Fecha')}</th><th>{L('Código', 'Code', 'Código')}</th><th>{L('Conta', 'Account', 'Cuenta')}</th><th>{L('Pagamento', 'Payment', 'Pago')}</th><th>{L('Receita', 'Revenue', 'Ingreso')}</th><th>{L('Comissão', 'Commission', 'Comisión')}</th></tr></thead>
      <tbody>{data?.purchases.map(p => <tr key={`${p.provider}:${p.payment_key}`}><td>{new Date(p.purchased_at).toLocaleString()}</td><td>{data.codes.find(c => c.id === (p.code_id ?? data.attributions.find(a => a.user_id === p.user_id)?.code_id))?.code ?? '—'}</td><td><small>{p.user_id}</small></td><td>{p.provider}<small>{p.payment_key}</small></td><td>{p.amount !== null && p.currency ? currencyLabel(p.amount, p.currency) : L('Valor pendente', 'Amount pending', 'Importe pendiente')}{p.refunded_amount > 0 && p.currency && <small>{L('Reembolso:', 'Refund:', 'Reembolso:')} {currencyLabel(p.refunded_amount, p.currency)}</small>}</td><td>{p.reversed_at ? L('Estornada', 'Reversed', 'Revertida') : p.code_id && p.currency ? currencyLabel(p.commission, p.currency) : L('Sem comissão', 'No commission', 'Sin comisión')}</td></tr>) ?? null}</tbody></table></div>
    <h3>{L('Pagamentos registrados', 'Recorded payouts', 'Pagos registrados')}</h3>
    <div className="admin-table-wrap"><table className="admin-table"><thead><tr><th>{L('Data', 'Date', 'Fecha')}</th><th>{L('Código', 'Code', 'Código')}</th><th>{L('Valor', 'Amount', 'Importe')}</th><th>{L('Referência', 'Reference', 'Referencia')}</th></tr></thead><tbody>
      {data?.payouts.map(p => <tr key={p.id}><td>{new Date(p.paid_at).toLocaleString()}</td><td>{data.codes.find(c => c.id === p.code_id)?.code ?? '—'}</td><td>{currencyLabel(p.amount, p.currency)}</td><td>{p.external_reference}<small>{p.note}</small></td></tr>) ?? null}
    </tbody></table></div>
  </section>
}

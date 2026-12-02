// Admin dashboard: find an account and reset its name or the name of its club (migration 0234).
// The same two resets as the player sheet of a room, for an account that is in no room now.
import { useState, type FormEvent } from 'react'

import {
  findNameResetUsers,
  nameResetErrorText,
  resetAdminClubName,
  resetAdminDisplayName,
  type AdminNameResetUser,
} from '../admin'
import { confirmThen } from '../confirm'
import { resetNameQuestion, type NameResetKind } from '../nameResetConfirm'

type Feedback = { kind: 'success' | 'error'; text: string }

function clubLine(user: AdminNameResetUser): string {
  const parts = [
    user.club_name && `clube: ${user.club_name}`,
    user.initials && `sigla: ${user.initials}`,
    user.stadium && `estádio: ${user.stadium}`,
  ].filter(Boolean)
  return parts.length ? parts.join(' · ') : 'clube sem nome'
}

export function AdminNameResets({ onReset }: { onReset?: () => void } = {}) {
  const [query, setQuery] = useState('')
  const [users, setUsers] = useState<AdminNameResetUser[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<Record<string, Feedback | undefined>>({})

  const search = async (event: FormEvent) => {
    event.preventDefault()
    const text = query.trim()
    if (text.length < 2 || searching) return
    setSearching(true)
    setError(null)
    setFeedback({})
    const result = await findNameResetUsers(text)
    setSearching(false)
    if (!result.ok) {
      setError(result.error)
      return
    }
    setUsers(result.data.users ?? [])
  }

  const reset = async (user: AdminNameResetUser, kind: NameResetKind) => {
    const id = user.auth_user_id
    setPending(`${id}:${kind}`)
    setFeedback((current) => ({ ...current, [id]: undefined }))
    if (kind === 'club_name') {
      const result = await resetAdminClubName(id)
      setPending(null)
      if (!result.ok) {
        setFeedback((current) => ({ ...current, [id]: { kind: 'error', text: result.error } }))
        return
      }
      setUsers((current) => current?.map((row) => row.auth_user_id === id
        ? { ...row, club_name: '', initials: '', stadium: '' }
        : row) ?? null)
      setFeedback((current) => ({
        ...current,
        [id]: { kind: 'success', text: result.data.changed ? 'Nome do clube resetado.' : 'O clube já estava sem nome.' },
      }))
      if (result.data.changed) onReset?.()
      return
    }
    const result = await resetAdminDisplayName(id)
    setPending(null)
    if (!result.ok) {
      setFeedback((current) => ({ ...current, [id]: { kind: 'error', text: nameResetErrorText(result.error) } }))
      return
    }
    setUsers((current) => current?.map((row) => row.auth_user_id === id
      ? { ...row, display_name: result.data.display_name }
      : row) ?? null)
    setFeedback((current) => ({ ...current, [id]: { kind: 'success', text: `Nome redefinido: ${result.data.display_name}` } }))
    onReset?.()
  }

  const ask = (user: AdminNameResetUser, kind: NameResetKind) => {
    if (pending) return
    confirmThen(resetNameQuestion(kind, user.display_name ?? 'sem nome'), () => { void reset(user, kind) })
  }

  return (
    <section className="admin-section admin-name-resets">
      <div className="admin-section-head">
        <h2>Resetar nome</h2>
      </div>
      <form className="admin-report-actions" onSubmit={(event) => { void search(event) }}>
        <input
          type="search"
          value={query}
          maxLength={120}
          aria-label="Buscar usuário"
          placeholder="Nome, nome do clube, e-mail ou id da conta"
          onChange={(event) => setQuery(event.target.value)}
        />
        <button type="submit" className="btn mini" disabled={searching || query.trim().length < 2}>
          {searching ? 'Buscando…' : 'Buscar'}
        </button>
      </form>
      {error && <div className="admin-alert">Erro: {error}</div>}
      {users && (
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr><th>Nome</th><th>Clube</th><th>Ações</th></tr>
            </thead>
            <tbody>
              {users.length ? users.map((user) => {
                const busy = pending?.startsWith(`${user.auth_user_id}:`) === true
                const rowFeedback = feedback[user.auth_user_id]
                return (
                  <tr key={user.auth_user_id} aria-busy={busy}>
                    <td>
                      <strong>{user.display_name ?? 'sem nome'}</strong>
                      <small>{user.auth_user_id.slice(0, 8)}{user.slug ? ` · /${user.slug}` : ''}</small>
                    </td>
                    <td>{clubLine(user)}</td>
                    <td>
                      <div className="admin-report-actions">
                        <button type="button" className="btn mini" disabled={!!pending} onClick={() => ask(user, 'display_name')}>
                          {pending === `${user.auth_user_id}:display_name` ? '…' : 'Resetar nome'}
                        </button>
                        <button type="button" className="btn mini" disabled={!!pending} onClick={() => ask(user, 'club_name')}>
                          {pending === `${user.auth_user_id}:club_name` ? '…' : 'Resetar nome do clube'}
                        </button>
                        {rowFeedback && (
                          <span
                            className={`admin-report-feedback is-${rowFeedback.kind}`}
                            role={rowFeedback.kind === 'error' ? 'alert' : 'status'}
                          >
                            {rowFeedback.text}
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>
                )
              }) : (
                <tr><td colSpan={3}>Nenhuma conta encontrada.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

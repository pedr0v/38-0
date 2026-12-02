// Admin dashboard, Banidos tab: the latest name and club name resets (moderation_name_resets, 0234),
// so the admin can audit what each moderator reset. The dashboard bumps `version` after a reset it
// made itself, and the list loads again.
import { useEffect, useState } from 'react'

import { listNameResets, type AdminNameResetLogEntry } from '../admin'
import { L } from '../i18n'

const dateFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' })

function fmtDate(iso: string | null): string {
  return iso ? dateFmt.format(new Date(iso)) : '—'
}

function shortId(id: string | null): string {
  return id ? id.slice(0, 8) : '—'
}

function roleLabel(role: AdminNameResetLogEntry['actor_role']): string {
  if (role === 'admin') return L('Admin', 'Admin', 'Admin')
  if (role === 'moderator') return L('Moderador', 'Moderator', 'Moderador')
  return '—'
}

function kindLabel(kind: AdminNameResetLogEntry['kind']): string {
  if (kind === 'club_name') return L('Nome do clube', 'Club name', 'Nombre del club')
  if (kind === 'display_name') return L('Nome', 'Name', 'Nombre')
  return '—'
}

function clubLine(texts: Record<string, string>): string {
  const parts = [
    texts.clubName && L(`clube: ${texts.clubName}`, `club: ${texts.clubName}`, `club: ${texts.clubName}`),
    texts.initials && L(`sigla: ${texts.initials}`, `initials: ${texts.initials}`, `sigla: ${texts.initials}`),
    texts.stadium && L(`estádio: ${texts.stadium}`, `stadium: ${texts.stadium}`, `estadio: ${texts.stadium}`),
  ].filter(Boolean)
  return parts.length ? parts.join(' · ') : L('clube sem nome', 'unnamed club', 'club sin nombre')
}

function nameResetBefore(entry: AdminNameResetLogEntry): string {
  if (entry.kind === 'club_name') return clubLine(entry.previous)
  return entry.previous.display_name || L('sem nome', 'no name', 'sin nombre')
}

function nameResetAfter(entry: AdminNameResetLogEntry): string {
  if (entry.kind === 'club_name') return clubLine({})
  return entry.replacement || '—'
}

export function AdminNameResetLog({ version = 0 }: { version?: number }) {
  const [entries, setEntries] = useState<AdminNameResetLogEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reloads, setReloads] = useState(0)

  useEffect(() => {
    let alive = true
    queueMicrotask(() => {
      if (!alive) return
      setLoading(true)
      void listNameResets().then((result) => {
        if (!alive) return
        setLoading(false)
        if (result.ok) {
          setEntries(Array.isArray(result.data.entries) ? result.data.entries : [])
          setError(null)
        } else if (result.error !== 'forbidden') {
          // A forbidden answer is already shown by the dashboard itself.
          setError(result.error)
        }
      })
    })
    return () => { alive = false }
  }, [version, reloads])

  return (
    <section className="admin-section admin-bans admin-name-reset-log">
      <div className="admin-section-head">
        <h2>{L('Resets de nome', 'Name resets', 'Restablecimientos de nombre')}</h2>
        <button type="button" className="btn mini" disabled={loading} onClick={() => setReloads((count) => count + 1)}>
          {loading ? L('Carregando…', 'Loading…', 'Cargando…') : L('Atualizar', 'Refresh', 'Actualizar')}
        </button>
      </div>
      {error && <div className="admin-alert">{L('Erro', 'Error', 'Error')}: {error}</div>}
      <div className="admin-table-wrap">
        <table className="admin-table">
          <thead>
            <tr>
              <th>{L('Quando', 'When', 'Cuándo')}</th>
              <th>{L('Quem', 'Who', 'Quién')}</th>
              <th>{L('O quê', 'What', 'Qué')}</th>
              <th>{L('Alvo', 'Target', 'Objetivo')}</th>
              <th>{L('Antes', 'Before', 'Antes')}</th>
              <th>{L('Depois', 'After', 'Después')}</th>
              <th>{L('Sala', 'Room', 'Sala')}</th>
            </tr>
          </thead>
          <tbody>
            {entries.length ? entries.map((entry) => (
              <tr key={entry.id}>
                <td>{fmtDate(entry.created_at)}</td>
                <td>
                  <strong>{entry.actor_name ?? entry.actor_email ?? shortId(entry.actor_auth_user_id)}</strong>
                  <small>{roleLabel(entry.actor_role)} · {entry.actor_email ?? shortId(entry.actor_auth_user_id)}</small>
                </td>
                <td>{kindLabel(entry.kind)}</td>
                <td>
                  <strong>{entry.target_name ?? L('sem nome', 'no name', 'sin nombre')}</strong>
                  <small>{shortId(entry.target_auth_user_id)}</small>
                </td>
                <td>{nameResetBefore(entry)}</td>
                <td>{nameResetAfter(entry)}</td>
                <td>{entry.room_code ?? L('painel', 'dashboard', 'panel')}</td>
              </tr>
            )) : (
              <tr>
                <td colSpan={7}>
                  {loading
                    ? L('Carregando resets…', 'Loading resets…', 'Cargando restablecimientos…')
                    : L('Nenhum reset de nome.', 'No name resets.', 'Ningún restablecimiento de nombre.')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  )
}

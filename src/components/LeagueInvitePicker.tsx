import { useEffect, useState } from 'react'
import { friendDisplayName, type FriendsOverview } from '../friends'
import { refreshFriends, subscribeFriends } from '../friendsStore'
import { sendLeagueInvite } from '../leagueInvites'
import { L } from '../i18n'

export function LeagueInvitePicker({ leagueKey }: { leagueKey: string }) {
  const [friends, setFriends] = useState<FriendsOverview | null>(null)
  const [selected, setSelected] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<'idle' | 'sent' | 'error'>('idle')
  useEffect(() => {
    const unsubscribe = subscribeFriends(setFriends)
    void refreshFriends()
    return unsubscribe
  }, [])
  const invite = async () => {
    if (!selected || busy) return
    setBusy(true); setStatus('idle')
    try { await sendLeagueInvite(leagueKey, selected); setStatus('sent') }
    catch { setStatus('error') }
    finally { setBusy(false) }
  }
  return <div className="league-invite-picker">
    <label>{L('Convidar um amigo', 'Invite a friend', 'Invitar a un amigo')}
      <select value={selected} disabled={busy} onChange={event => { setSelected(event.target.value); setStatus('idle') }}>
        <option value="">{L('Escolha um amigo', 'Choose a friend', 'Elige un amigo')}</option>
        {friends?.friends.map(friend => <option key={friend.userKey} value={friend.userKey}>{friendDisplayName(friend)}</option>)}
      </select>
    </label>
    <button className="btn mini green" disabled={!selected || busy || status === 'sent'} onClick={() => { void invite() }}>{busy ? L('Enviando…', 'Sending…', 'Enviando…') : L('Enviar convite', 'Send invitation', 'Enviar invitación')}</button>
    {friends?.friends.length === 0 && <p>{L('Adicione amigos para convidá-los individualmente.', 'Add friends to invite them individually.', 'Añade amigos para invitarlos individualmente.')}</p>}
    {status === 'sent' && <p role="status">{L('Convite enviado. Ele aparece nas notificações do seu amigo.', 'Invitation sent. It appears in your friend’s notifications.', 'Invitación enviada. Aparece en las notificaciones de tu amigo.')}</p>}
    {status === 'error' && <p role="alert">{L('Não foi possível convidar. Confira se ele já está na liga e tente novamente.', 'Could not invite. Check whether your friend already joined and try again.', 'No se pudo invitar. Comprueba si ya está en la liga e inténtalo de nuevo.')}</p>}
  </div>
}

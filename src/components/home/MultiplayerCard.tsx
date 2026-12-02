import { useState, type FormEvent } from 'react'
import { fmtNum, L } from '../../i18n'
import { MembershipBadge } from '../MembershipBadge'
import { MULTIPLAYER_PRIVATE_ROOM_UPSELL_SURFACE, multiplayerCreateUpsellSurface } from '../../membershipCopy'
import type { MultiplayerCompetition } from '../../multiplayer'
import { multiplayerCreatePerkTier } from '../../multiplayerCreateLock'
import { useQuickPlayLive } from '../../quickPlayLaunch'

interface MultiplayerCardProps {
  paid: boolean
  /** Opens the lobby. A code joins that room. */
  onMultiplayer: (code?: string) => void
  /**
   * "Jogar agora": the lobby enters the single queue. The button is "Jogar agora" only while the
   * server offers the queue (src/quickPlayLaunch.ts); otherwise, and without this handler, it is
   * "Jogar" and opens the lobby.
   */
  onQuickPlay?: () => void
  /** Sends a locked chip to the member offer with its surface. */
  onUpsell: (surface: string) => void
  onFriends?: () => void
  friendsUnread?: number
}

// The competitions the card names. A member-only one (the Champions, the Libertadores) carries the
// ★ for a free player. A chip whose rooms only a Patrono creates now (src/multiplayerCreateLock.ts;
// none of these four has a launch lock) carries the PATRONO badge instead, as its page of the
// Passport does, and the click of a free player leads to the Patrono section of the plans page, as
// the lock of the lobby does; a member goes to the lobby, which shows that lock.
const CHIPS: { competition: MultiplayerCompetition; label: () => string }[] = [
  { competition: 'worldcup', label: () => L('Copa do Mundo', 'World Cup', 'Copa del Mundo') },
  { competition: 'brasileirao', label: () => L('Brasileirão', 'Brasileirão', 'Brasileirão') },
  { competition: 'champions', label: () => L('Champions', 'Champions', 'Champions') },
  { competition: 'libertadores', label: () => L('Libertadores', 'Libertadores', 'Libertadores') },
]

// Room codes are short and alphanumeric. The lobby cleans the code again before it joins.
function cleanRoomCode(value: string): string {
  return value.replace(/[^a-z0-9]/gi, '').slice(0, 8).toUpperCase()
}

export function MultiplayerCard({ paid, onMultiplayer, onQuickPlay, onUpsell, onFriends, friendsUnread = 0 }: MultiplayerCardProps) {
  const [code, setCode] = useState('')
  const quickPlay = useQuickPlayLive() && !!onQuickPlay
  const join = (event: FormEvent) => {
    event.preventDefault()
    const clean = cleanRoomCode(code)
    onMultiplayer(clean || undefined)
  }

  return (
    <section className="h1a-multi" aria-labelledby="home-multiplayer-title">
      <div className="h1a-multi-top">
        <p className="h1a-multi-kicker">{L('Multiplayer · ao vivo', 'Multiplayer · live', 'Multijugador · en vivo')}</p>
        {onFriends && (
          <button type="button" className="h1a-multi-friends" onClick={onFriends}>
            {L('Amigos', 'Friends', 'Amigos')}
            {friendsUnread > 0 && (
              <span
                className="h1a-multi-unread"
                aria-label={L(`${fmtNum(friendsUnread)} não lidas`, `${fmtNum(friendsUnread)} unread`, `${fmtNum(friendsUnread)} sin leer`)}
              >
                {fmtNum(friendsUnread)}
              </span>
            )}
            <span aria-hidden="true"> →</span>
          </button>
        )}
      </div>

      <div className="h1a-multi-copy">
        <h2 id="home-multiplayer-title">
          {L('Chama os amigos.', 'Call your friends.', 'Llama a tus amigos.')}
          {/* The phone card keeps only the first sentence, as in the design. */}
          <span className="h1a-multi-title-more"> {L('A melhor campanha leva.', 'The best campaign wins.', 'Gana la mejor campaña.')}</span>
        </h2>
        <p>
          {L(
            'Cada um faz o próprio sorteio e joga o mesmo campeonato. Vaga vazia vira CPU.',
            'Everyone rolls their own draft and plays the same competition. Empty seats become CPU.',
            'Cada uno hace su propio sorteo y juega el mismo campeonato. Los lugares vacíos son CPU.',
          )}
        </p>
      </div>

      <div className="h1a-multi-actions">
        {/* "Jogar agora": one queue for everyone, the server picks the competition. */}
        <button type="button" className="h1a-multi-create" onClick={() => (quickPlay ? onQuickPlay?.() : onMultiplayer())}>
          {quickPlay ? L('Jogar agora →', 'Play now →', 'Jugar ahora →') : L('Jogar →', 'Play →', 'Jugar →')}
        </button>
        <form className="h1a-multi-code" onSubmit={join}>
          <input
            value={code}
            onChange={(event) => setCode(cleanRoomCode(event.target.value))}
            placeholder={L('CÓDIGO', 'CODE', 'CÓDIGO')}
            aria-label={L('Código da sala', 'Room code', 'Código de la sala')}
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            maxLength={8}
          />
          <button type="submit" aria-label={L('Entrar na sala', 'Join the room', 'Entrar a la sala')}>
            <span className="h1a-multi-code-long">{L('Entrar', 'Join', 'Entrar')}</span>
            <span className="h1a-multi-code-short" aria-hidden="true">→</span>
          </button>
        </form>
      </div>

      <ul className="h1a-multi-chips" aria-label={L('Competições nas salas', 'Room competitions', 'Competiciones en las salas')}>
        {CHIPS.map(({ competition, label }) => {
          // The mark of a free player (multiplayerCreatePerkTier). A page of the Passport marks
          // what the account itself lacks, a member included (passportPagePerk).
          const perk = multiplayerCreatePerkTier(competition, paid)
          const locked = perk !== null
          const patronOnly = perk === 'patron'
          return (
            <li key={competition}>
              <button
                type="button"
                className={locked ? 'is-member' : ''}
                data-multiplayer-chip={competition}
                onClick={() => (perk ? onUpsell(multiplayerCreateUpsellSurface(competition, perk)) : onMultiplayer())}
              >
                {/* The badge is a mark, as the ★: the screen reader hears the perk line below. */}
                {patronOnly && (
                  <span aria-hidden="true">
                    <MembershipBadge tier="patron" className="h1a-multi-patron-mark" />
                  </span>
                )}
                {locked && !patronOnly && <span aria-hidden="true">★ </span>}
                {label()}
                {locked && (
                  <span className="h1a-sr">
                    {patronOnly
                      ? L(' · vantagem de Patrono', ' · Patron perk', ' · ventaja de Patrono')
                      : L(' · vantagem de membro', ' · member perk', ' · ventaja de miembro')}
                  </span>
                )}
              </button>
            </li>
          )
        })}
        <li>
          <button
            type="button"
            className={paid ? '' : 'is-member'}
            data-multiplayer-chip="private"
            onClick={() => (paid ? onMultiplayer() : onUpsell(MULTIPLAYER_PRIVATE_ROOM_UPSELL_SURFACE))}
          >
            {!paid && <span aria-hidden="true">★ </span>}
            {L('Sala privada', 'Private room', 'Sala privada')}
            {!paid && <span className="h1a-sr">{L(' · vantagem de membro', ' · member perk', ' · ventaja de miembro')}</span>}
          </button>
        </li>
      </ul>
    </section>
  )
}

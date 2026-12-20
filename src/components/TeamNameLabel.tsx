import type { ReactNode } from 'react'
import { teamNameLabel } from './teamNameLabelNode'

export function ChatAuthorLabel({ message, player, children }: {
  message: { is_member?: boolean; is_admin?: boolean }
  player?: { is_member?: boolean; is_admin?: boolean; is_patron?: boolean }
  children: ReactNode
}) {
  return teamNameLabel(children, player?.is_member ?? message.is_member,
    player?.is_admin ?? message.is_admin, player?.is_patron)
}

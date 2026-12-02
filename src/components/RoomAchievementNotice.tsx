import { useEffect, useState } from 'react'
import { fetchMultiplayerAchievements, markAchievementAwardsSeen, unseenAchievementAwards } from '../multiplayerAchievements'
import type { MultiplayerMedalAward } from '../multiplayerMedals'
import { AchievementNotice } from './AchievementNotice'

// The finished snapshot can arrive before the room's results commit (the awards commit with them),
// and a read can fail on a flaky connection: keep reading for about two minutes, until the awards
// come or the server says this account's result is stored without any.
const ROOM_ACHIEVEMENT_RETRY_MS = [1_500, 3_000, 5_000, 8_000, 13_000, 21_000, 34_000, 55_000] as const

interface Props {
  roomId: string
  userId: string | null
  finished: boolean
  revealed: boolean
  seated: boolean
  visible: boolean
  onPassport?: () => void
}

export function RoomAchievementNotice(props: Props) {
  const { roomId, userId } = props
  if (!userId) return null
  return <RoomVisitNotice key={`${userId}:${roomId}`} {...props} userId={userId} />
}

function RoomVisitNotice({ roomId, userId, finished, revealed, seated, visible, onPassport }: Props & { userId: string }) {
  const [hadSeat, setHadSeat] = useState(seated)
  // Auto-abandon clears the seat, not the visit. Leaving or changing identity resets this state.
  if (seated && !hadSeat) setHadSeat(true)
  if (!finished || !revealed || !hadSeat) return null
  return <FinishedRoomNotice {...{ userId, roomId, visible, onPassport }} />
}

function FinishedRoomNotice({ userId, roomId, visible, onPassport }: { userId: string } & Pick<Props, 'roomId' | 'visible' | 'onPassport'>) {
  const [awards, setAwards] = useState<MultiplayerMedalAward[]>([])
  useEffect(() => {
    let active = true
    let retry: number | undefined
    async function read(attempt: number) {
      const response = await fetchMultiplayerAchievements(roomId)
      if (!active) return
      if (response?.awards.length) {
        setAwards(unseenAchievementAwards('room', userId, response.awards))
        return
      }
      if (response?.resultRecorded === true) return
      const delay = ROOM_ACHIEVEMENT_RETRY_MS[attempt]
      if (delay !== undefined) retry = window.setTimeout(() => { void read(attempt + 1) }, delay)
    }
    void read(0)
    return () => { active = false; window.clearTimeout(retry) }
  }, [roomId, userId])

  useEffect(() => {
    if (visible && awards.length) markAchievementAwardsSeen('room', userId, awards)
  }, [awards, userId, visible])

  return <AchievementNotice awards={visible ? awards : []} onPassport={onPassport} />
}

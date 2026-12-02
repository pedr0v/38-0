import { useEffect, useRef, useState } from 'react'
import { L } from '../i18n'
import { equipAchievementFrame, fetchMultiplayerAchievements, markAchievementAwardsSeen, unseenAchievementAwards, type MultiplayerAchievements } from '../multiplayerAchievements'
import type { MultiplayerMedalAward } from '../multiplayerMedals'

export function usePassportAchievements(userId: string | null, reload: number) {
  const [loaded, setLoaded] = useState<{ userId: string; data: MultiplayerAchievements } | null>(null)
  const [notices, setNotices] = useState<MultiplayerMedalAward[]>([])
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<string | null>(null)
  const operation = useRef<symbol | null>(null)
  const equipping = useRef(false)
  const equipVersion = useRef(0)

  useEffect(() => {
    const token = Symbol()
    operation.current = token
    equipping.current = false
    return () => { operation.current = null }
  }, [userId])

  useEffect(() => {
    if (!userId) return
    let active = true
    const version = equipVersion.current
    void fetchMultiplayerAchievements().then((data) => {
      if (!data || !active || version !== equipVersion.current) return
      setLoaded({ userId, data })
      setNotices(unseenAchievementAwards('passport', userId, data.awards))
    })
    return () => { active = false }
  }, [userId, reload])

  async function equip(award: MultiplayerMedalAward) {
    if (equipping.current || !userId) return
    equipping.current = true
    const token = operation.current
    equipVersion.current += 1
    setBusy(true)
    setFeedback(null)
    const result = await equipAchievementFrame(award.id)
    if (token !== operation.current) return
    // A background read started before success may still contain the previous equipped award.
    equipVersion.current += 1
    equipping.current = false
    setBusy(false)
    // Only a frame the server reads back as the public one counts as equipped.
    if (!result.ok || result.frameKey !== award.medalKey) {
      setFeedback(L('Não foi possível equipar a moldura. Tente de novo.', 'Could not equip the frame. Try again.', 'No se pudo equipar el marco. Inténtalo de nuevo.'))
      return
    }
    setLoaded((current) => current?.userId !== userId ? current : ({
      userId,
      data: {
        ...current.data,
        equippedFrameKey: result.frameKey,
        awards: current.data.awards.map((item) => ({ ...item, equipped: item.id === award.id })),
      },
    }))
    setFeedback(L('Moldura equipada.', 'Frame equipped.', 'Marco equipado.'))
  }

  function dismiss() {
    if (!userId || loaded?.userId !== userId) return
    markAchievementAwardsSeen('passport', userId, notices)
    setNotices([])
  }

  const current = !!userId && loaded?.userId === userId
  return { data: current ? loaded.data : null, notices: current ? notices : [], busy: current && busy, feedback: current ? feedback : null, equip, dismiss }
}

// The club notices in the app shell. There no notice opens by itself (the owner's decision for the
// mobile rework): each one that would have opened is an item of Notificações, unread, and counts in
// the bell until the player opens it there. "Would have opened" is what each notice checks before
// it claims its one showing: its window is on, and this device keeps no receipt of it for the
// account. Opening the item is that one showing: it claims the notice on the server and writes the
// same receipt (src/campaignNotice.ts), so the notice does not open by itself anywhere afterwards.
//
// Temporary exception, valid until 27/11/2026 23:59 in Brasília (Pedro, 26/11): the reminder
// "Últimos dias da Black Friday" (src/components/BlackFridayLastDaysNotice.tsx,
// src/blackFridayLastDays.ts) opens by itself in the shell of the website, once per browser and
// account, on the clear Home, and never in the store apps. It has no item here. Its window ends with
// the campaign (and earlier if the server closes the offers); remove it with the Black Friday code.

import { useCallback, useState } from 'react'
import { useAuth } from './authContext'
import {
  BLACK_FRIDAY_CAMPAIGN,
  blackFridayAccount,
  blackFridayAccountKey,
  useBlackFridayOffers,
  useFinishedCampaign,
} from './blackFriday'
import { campaignNoticeSeen, claimCampaignNotice, markCampaignNoticeShown } from './campaignNotice'
import { PATRON_NEWS_CAMPAIGN } from './components/PatronNewsNotice'
import type { WeekendEvent } from './multiplayerClient'
import { patronNewsOn } from './patronNewsWindow'
import { isWeekendOpen, weekendEditionTheme, weekendNoticeCampaign, type WeekendRotationStatus } from './weekendLeague'

export type ClubNoticeId = 'weekend' | 'patron' | 'blackFriday'

export interface ClubNoticeInbox {
  /** The notices that would have opened by themselves and the player has not opened here yet. */
  unread: readonly ClubNoticeId[]
  /** The Black Friday has an item: its campaign is on for this account, where it sells. */
  blackFriday: boolean
  /**
   * The player opened the item of a notice: the notice is read from now on. The answer is false when
   * the Black Friday notice will not open (another device of the account already showed it): that
   * notice opens only through its own claim.
   */
  read: (id: ClubNoticeId) => Promise<boolean>
}

/** The club notices as items of Notificações. Only the app shell calls it. */
export function useClubNoticeInbox(weekendEvent: WeekendEvent | null, weekendRotation: WeekendRotationStatus | null): ClubNoticeInbox {
  const auth = useAuth()
  const userId = auth.userId
  // A read notice is a receipt in localStorage, which tells nobody: this draws the list again.
  const [, setReads] = useState(0)
  const [startedAt] = useState(Date.now)

  // The same facts each notice reads before it opens (WeekendLeagueNotice, PatronNewsNotice,
  // BlackFridayNotice). The Black Friday is never on in the store apps: it has no offers there.
  const weekendCampaign = weekendNoticeCampaign(weekendEvent?.id, !!weekendRotation, weekendEditionTheme(weekendEvent))
  const account = blackFridayAccount(auth)
  const { offers } = useBlackFridayOffers(blackFridayAccountKey({ ...account, userId }), { countdown: false })
  const finishedCampaign = useFinishedCampaign(userId)
  const blackFriday = auth.ready && !!auth.paidResolved && offers.length > 0 && finishedCampaign

  const unread: ClubNoticeId[] = []
  if (blackFriday && !campaignNoticeSeen(BLACK_FRIDAY_CAMPAIGN, userId)) unread.push('blackFriday')
  if (auth.ready && !!weekendCampaign && isWeekendOpen(weekendEvent) && !campaignNoticeSeen(weekendCampaign, userId)) unread.push('weekend')
  if (auth.ready && !!auth.paidResolved && patronNewsOn(startedAt) && !campaignNoticeSeen(PATRON_NEWS_CAMPAIGN, userId)) unread.push('patron')

  const read = useCallback((id: ClubNoticeId): Promise<boolean> => {
    const listAgain = () => setReads((count) => count + 1)
    if (id === 'blackFriday') {
      // The notice makes this same claim when it mounts and shares its answer (claimCampaignNotice
      // keeps one claim per notice and account). On a yes the notice opens and writes the receipt
      // itself: a receipt written here first would make its claim answer no.
      const { key, result } = claimCampaignNotice(BLACK_FRIDAY_CAMPAIGN, userId, 'claim_black_friday_notice')
      return result.then((opens) => {
        if (!opens) markCampaignNoticeShown(key)
        listAgain()
        return opens
      })
    }
    // These two open here whatever the server answers (their `manual` mode): the claim only tells
    // the other devices of the account that the notice was shown.
    if (id === 'weekend' && weekendCampaign) markCampaignNoticeShown(claimCampaignNotice(weekendCampaign, userId, 'claim_weekend_league_notice').key)
    if (id === 'patron') markCampaignNoticeShown(claimCampaignNotice(PATRON_NEWS_CAMPAIGN, userId, 'claim_patron_news_notice').key)
    listAgain()
    return Promise.resolve(true)
  }, [userId, weekendCampaign])

  return { unread, blackFriday, read }
}

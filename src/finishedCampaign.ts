import { createDailySubmissionId } from './dailyLeaderboard'
import type { SeasonState } from './engine/season'

interface FinishedCampaign {
  saved: boolean
  submissionId: string | null
}

// Back and Forward mount the season screen again on a campaign that already ended, so what was done
// with its result cannot live in the screen. Keyed on the teams, which every round keeps and a new
// campaign creates: `season.id` is -1 in all the seasons restored from a save.
const campaigns = new WeakMap<SeasonState['teams'], FinishedCampaign>()

function finishedCampaign(season: SeasonState): FinishedCampaign {
  let campaign = campaigns.get(season.teams)
  if (!campaign) {
    campaign = { saved: false, submissionId: null }
    campaigns.set(season.teams, campaign)
  }
  return campaign
}

/** True for the first caller of each campaign only: the one that saves its result. */
export function claimCampaignSave(season: SeasonState): boolean {
  const campaign = finishedCampaign(season)
  if (campaign.saved) return false
  campaign.saved = true
  return true
}

/** The one id the campaign goes to the Daily ranking with. */
export function campaignSubmissionId(season: SeasonState): string {
  const campaign = finishedCampaign(season)
  campaign.submissionId ??= createDailySubmissionId()
  return campaign.submissionId
}

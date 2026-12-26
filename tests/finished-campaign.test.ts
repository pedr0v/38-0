import { expect, it } from 'vitest'
import { campaignSubmissionId, claimCampaignSave } from '../src/finishedCampaign'
import { POOLS, runSeason } from './harness'

// The same drafted XI and the same matches every time, with the id of a season restored from a save.
const restoredCampaign = () => ({ ...runSeason('roundRobin', 'english', POOLS.english(), 5, 0)!.season, id: -1 })

it('is saved once and keeps one submission id through the updates of the season', () => {
  const season = restoredCampaign()
  const id = campaignSubmissionId(season)
  expect(claimCampaignSave(season)).toBe(true)
  expect(claimCampaignSave(season)).toBe(false)
  expect(claimCampaignSave({ ...season })).toBe(false)
  expect(campaignSubmissionId({ ...season })).toBe(id)
})

it('takes another campaign with the same id and the same result as another one', () => {
  const first = restoredCampaign()
  const second = restoredCampaign()
  expect(second.history.map((match) => match.score)).toEqual(first.history.map((match) => match.score))
  expect(claimCampaignSave(first)).toBe(true)
  expect(claimCampaignSave(second)).toBe(true)
  expect(campaignSubmissionId(second)).not.toBe(campaignSubmissionId(first))
})

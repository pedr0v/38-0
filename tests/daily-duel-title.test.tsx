// @vitest-environment jsdom
//
// The opening squad of a Daily Duel is named after the clubs of its two duelists, in the English of
// the data, and a draft in progress keeps that name in its snapshot.
import './dom-setup'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { createDailyChallengeTrace } from '../src/dailyLeaderboard'
import { dailyDuelDayIndexForDate } from '../src/data/dailyDuels'
import { dailyChallengeFor } from '../src/engine/daily'
import { startDraftFlow } from '../src/gameFlow'
import { LANGS, setLang, type Lang } from '../src/i18n'
import { loadDraftSnapshot, saveDraftSnapshot } from '../src/persistence'
import { Draft } from '../src/screens/Draft'
import type { GameConfig } from '../src/screens/Home'

/** Starts the Daily of a past date, saves the draft and returns what a reload restores. */
async function savedDuelDraft(date: string, teamName = 'Test XI') {
  const { league, mode, formationId, style, stars, seed, number } = dailyChallengeFor('wc', dailyDuelDayIndexForDate(date))
  const config: GameConfig = { league, mode, formationId, style, stars, seed, daily: number, teamName, encyclopedia: false, manager: false }
  const dailyTrace = createDailyChallengeTrace({ formationId, style, attempt: 1 })
  const { draft, rosterDraft } = await startDraftFlow(config, false, dailyTrace)
  expect(saveDraftSnapshot({ config, draft, rosterDraft, dailyTrace }, null)).toBe(true)
  const restored = loadDraftSnapshot(null)!
  return { teamName: restored.config.teamName, draft: restored.draft! }
}

function renderIn(lang: Lang, { draft, teamName }: Awaited<ReturnType<typeof savedDuelDraft>>) {
  setLang(lang)
  return render(<Draft draft={draft} teamName={teamName} encyclopedia={false} onChange={() => {}} onDone={() => {}} />)
}

const albumTitle = (container: HTMLElement) => container.querySelector('.album-title h2')?.textContent

afterEach(() => {
  cleanup()
  localStorage.clear()
  setLang('en')
})

describe('the title of the Daily Duel in the draft album', () => {
  it('names both national teams in the current language, also in a saved draft', async () => {
    const saved = await savedDuelDraft('2026-07-30')
    expect(saved.draft.current.club).toBe('Greece × Denmark')

    const titles = LANGS.map((lang) => {
      const { container, unmount } = renderIn(lang, saved)
      const title = albumTitle(container)
      unmount()
      return [lang, title]
    })
    expect(Object.fromEntries(titles)).toEqual({
      pt: 'Grécia × Dinamarca',
      en: 'Greece × Denmark',
      es: 'Grecia × Dinamarca',
    })
  })

  it.each(LANGS)('leaves a duel between clubs and the name the user typed as they are (%s)', async (lang) => {
    const saved = await savedDuelDraft('2026-08-07', 'Greece × Denmark')
    const { container } = renderIn(lang, saved)

    expect(albumTitle(container)).toBe(saved.draft.current.club)
    expect(saved.draft.current.club).toBe('Manchester City × Arsenal')
    expect(container.querySelector('.lineup-panel .team-name')?.textContent).toBe('Greece × Denmark')
  })
})

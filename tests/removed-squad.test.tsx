// @vitest-environment jsdom
//
// A squad can leave the pool while a save still names it. A draft snapshot, the World Cup draft of a
// Season save and every pick keep the squad itself (club, year, players), but its title and
// curiosity are references into the language chunks of the squad loader (src/data/squads.ts), and
// that chunk no longer has the id. The loader used to throw on such a reference, which took the
// draft screen down on every reload of that save. Now it answers no text, warns once in the
// console, and the screens show what the record itself stores (club and year) or a neutral label.
//
// A removed squad is simulated by renaming one squad of a real run to an id the pool does not have
// (REMOVED_ID): to the loader that is exactly a squad that left the pool after the save was written.
import './dom-setup'
import { act, cleanup, render, waitFor, type RenderResult } from '@testing-library/react'
import { createElement, Suspense } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import type { LocalizedText, Squad } from '../src/data/types'
import { LANGS, type Lang } from '../src/i18n'
import type { GameConfig } from '../src/screens/Home'
import { ALL_LEAGUES } from '../src/gameModes'
import { ENGINE_VERSION, PREVIOUS_ENGINE_VERSION } from '../src/engine/engineVersion'
import { mulberry32 } from '../src/engine/rng'
import type { DraftState, RosterDraftState } from '../src/engine/draft'

const REF_KEY = '__38_0_localized_text_ref__'
const REMOVED_ID = '2022-squad-removed-from-the-pool'

const NEUTRAL: Record<Lang, string> = {
  pt: 'Elenco fora do jogo',
  en: 'Squad no longer in the game',
  es: 'Plantel fuera del juego',
}

const solo: GameConfig = {
  league: 'brasileirao', mode: 'roundRobin', formationId: '4-3-3', style: 'balanced',
  teamName: 'Meu Esquadrão', encyclopedia: false, manager: false, stars: false,
}
const manager: GameConfig = { ...solo, manager: true }
// Premier League › Temporada: the Season mode that stops for a World Cup draft.
const season: GameConfig = { ...solo, league: 'english', mode: 'season' }

function refOf(text: LocalizedText): string | undefined {
  return typeof text === 'string' ? undefined : (text as Record<string, string>)[REF_KEY]
}

// The same squad as if it had left the pool after the save: a new id, its references pointing at
// that id in the same language chunk.
function asRemoved(squad: Squad): Squad {
  const retarget = (text: LocalizedText) => {
    const ref = refOf(text)
    expect(ref, `${squad.id} keeps a reference`).toMatch(/^squad-lore:/)
    const [prefix, source, field] = ref!.split(':')
    return { pt: '', en: '', es: '', [REF_KEY]: `${prefix}:${source}:${field}:${encodeURIComponent(REMOVED_ID)}` } as LocalizedText
  }
  return { ...squad, id: REMOVED_ID, title: retarget(squad.title), curiosity: retarget(squad.curiosity) }
}

type WarnSpy = MockInstance<(...args: unknown[]) => void>

function warnedRefs(warn: WarnSpy): string[] {
  return warn.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('Squad text not in this build'))
}

let warn: WarnSpy

beforeEach(() => {
  localStorage.clear()
  // The browser value: the loader registers its resolver only outside SSR.
  vi.stubEnv('SSR', false)
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  cleanup()
  warn.mockRestore()
  vi.unstubAllEnvs()
  localStorage.clear()
})

describe('localized squad text of a squad that is not in the pool', () => {
  it('answers the caller text or a neutral label, never throws, and warns once per reference', async () => {
    vi.resetModules()
    const { loadPool } = await import('../src/data/squads')
    const { createLocalizedTextRef, setLang, tr } = await import('../src/i18n')
    const refs = [
      // The id left the chunk.
      `squad-lore:libertadores:title:${REMOVED_ID}`,
      `squad-lore:libertadores:curiosity:${REMOVED_ID}`,
      // A chunk edition this build no longer has (the frozen v7 chunks go away one day).
      `squad-lore:libertadores.v6:title:${REMOVED_ID}`,
      'squad-lore:no-such-chunk:title:2019-flamengo',
      // Not a squad reference at all.
      'something-else',
    ]
    for (const lang of LANGS) {
      setLang(lang)
      await loadPool('libertadores', false, ENGINE_VERSION)
      for (const ref of refs) {
        const text = createLocalizedTextRef(ref)
        expect(tr(text), `${ref} (${lang})`).toBe(NEUTRAL[lang])
        expect(tr(text, 'Deportes Tolima 2022'), `${ref} (${lang})`).toBe('Deportes Tolima 2022')
        expect(tr(text, ''), `${ref} (${lang})`).toBe('')
        // A save serializes the reference: the restored copy reads the same.
        expect(tr(JSON.parse(JSON.stringify(text)) as LocalizedText), `${ref} (${lang})`).toBe(NEUTRAL[lang])
      }
    }
    expect(warnedRefs(warn)).toHaveLength(refs.length)
    for (const ref of refs) expect(warnedRefs(warn).some((line) => line.includes(ref)), ref).toBe(true)
  })

  it('still loads a chunk that is not in memory before it decides the id is gone', async () => {
    vi.resetModules()
    const { createLocalizedTextRef, setLang, tr } = await import('../src/i18n')
    await import('../src/data/squads')
    setLang('es')
    const text = createLocalizedTextRef(`squad-lore:mls:title:${REMOVED_ID}`)
    let pending: unknown
    try {
      tr(text)
    } catch (error) {
      pending = error
    }
    // Suspense: the chunk loads first, as for any squad text.
    expect(pending).toBeInstanceOf(Promise)
    await pending
    expect(tr(text, 'LA Galaxy 2024')).toBe('LA Galaxy 2024')
    expect(warnedRefs(warn)).toHaveLength(1)
  })

  it('keeps the text of every squad that is in the pool, in every pool, version and language', async () => {
    vi.resetModules()
    const { loadPool } = await import('../src/data/squads')
    const { displayText, setLang, tr } = await import('../src/i18n')
    const sources = import.meta.glob<{ SQUADS: Squad[] }>('../src/data/squadsData.*.ts', { eager: true })
    const frozen = import.meta.glob<{ default: Squad[] }>(['../src/data/v8-legacy/*.json', '!../src/data/v8-legacy/homonyms.json'], { eager: true })
    const sourceSquad = (source: string, id: string) => {
      const [chunk] = source.split('.')
      const squads = source.endsWith('.v8-legacy')
        ? frozen[`../src/data/v8-legacy/${chunk}.json`]?.default
        : sources[`../src/data/squadsData.${source}.ts`]?.SQUADS
      return squads?.find((squad) => squad.id === id)
    }
    const expected = (text: LocalizedText, lang: Lang) => typeof text === 'string' ? text : text[lang] ?? text.en ?? text.pt
    let checked = 0
    for (const lang of LANGS) {
      setLang(lang)
      for (const engineVersion of [PREVIOUS_ENGINE_VERSION, ENGINE_VERSION]) {
        for (const league of ALL_LEAGUES) {
          for (const isCup of [false, true]) {
            const pool = await loadPool(league, isCup, engineVersion)
            for (const squad of pool) {
              for (const field of ['title', 'curiosity'] as const) {
                const ref = refOf(squad[field])
                if (!ref) continue
                const [, source, refField, id] = ref.split(':')
                expect(refField).toBe(field)
                const original = sourceSquad(source, decodeURIComponent(id))
                expect(original, ref).toBeDefined()
                expect(tr(squad[field], 'unused'), `${ref} (${lang})`).toBe(displayText(expected(original![field], lang)))
                checked++
              }
            }
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(10_000)
    expect(warnedRefs(warn)).toEqual([])
  })
})

/** The session before the reload: a real draft whose drawn squad then leaves the pool. */
async function saveDraftWithRemovedSquad(config: GameConfig): Promise<{ removed: Squad; raw: string }> {
  vi.resetModules()
  const { startDraftFlow } = await import('../src/gameFlow')
  const { saveDraftSnapshot } = await import('../src/persistence')
  const { draft, rosterDraft } = await startDraftFlow({ ...config, seed: 7 }, false)
  const removed = asRemoved((draft ?? rosterDraft)!.current)
  const snapshot = draft
    ? { config: { ...config, seed: 7 }, draft: { ...draft, current: removed }, rosterDraft: null }
    : { config: { ...config, seed: 7 }, draft: null, rosterDraft: { ...rosterDraft!, current: removed } }
  expect(saveDraftSnapshot(snapshot, null)).toBe(true)
  return { removed, raw: localStorage.getItem('38-0:draft-progress')! }
}

// The album of the open draft. The World Cup draft opens in a dialog, so read the whole document.
function albumHeader() {
  return {
    stamp: document.querySelector('.album-header .title-stamp')?.textContent,
    trivia: document.querySelector('.album-header .trivia')?.textContent ?? null,
    stickers: document.querySelectorAll('.album-page .sticker-shell').length,
  }
}

describe('a draft snapshot whose drawn squad left the pool', () => {
  for (const [label, config] of [['solo draft', solo], ['manager draft', manager]] as const) {
    it.each(LANGS)(`reopens the ${label} with the stored club and year, and goes on (%s)`, async (lang) => {
      const { removed, raw } = await saveDraftWithRemovedSquad(config)

      // The reload: only the draft screen, in the saved language.
      vi.resetModules()
      localStorage.setItem('38-0:lang', lang)
      const { loadDraftSnapshot, saveDraftSnapshot } = await import('../src/persistence')
      const { preloadPoolForConfig } = await import('../src/gameFlow')
      const { Draft } = await import('../src/screens/Draft')
      const { RosterDraft } = await import('../src/screens/RosterDraft')
      const { teamLabel } = await import('../src/i18n')
      const { eligibleSlotsFor, pickPlayer, canSign, sign } = await import('../src/engine/draft')
      const restored = loadDraftSnapshot(null)
      // The snapshot is not dropped as corrupt.
      expect(restored).not.toBeNull()
      await act(async () => { await preloadPoolForConfig(restored!.config) })

      const { draft, rosterDraft } = restored!
      let view!: RenderResult
      await act(async () => {
        view = render(
          <Suspense fallback={<p className="loading">…</p>}>
            {draft && <Draft draft={draft} teamName={config.teamName} encyclopedia={false} onChange={() => {}} onDone={() => {}} />}
            {rosterDraft && <RosterDraft draft={rosterDraft} teamName={config.teamName} encyclopedia={false} onChange={() => {}} onDone={() => {}} />}
          </Suspense>,
        )
      })
      await waitFor(() => expect(view.container.querySelector('.album-page')).not.toBeNull())
      expect(albumHeader()).toEqual({
        stamp: `★ ${teamLabel(removed.club, removed.year)}`,
        trivia: null,
        stickers: removed.players.length,
      })
      expect(warnedRefs(warn).length).toBeGreaterThan(0)
      expect(warnedRefs(warn).every((line) => line.includes(REMOVED_ID))).toBe(true)
      // Rendering read the save and wrote nothing over it.
      expect(localStorage.getItem('38-0:draft-progress')).toBe(raw)

      // The draft goes on: a player of the removed squad can still be signed, and the next save loads.
      if (draft) {
        const player = removed.players.find((candidate) => eligibleSlotsFor(candidate, draft).length > 0)!
        const next = pickPlayer(draft, player, eligibleSlotsFor(player, draft)[0])
        expect(next.picks.filter(Boolean).map((pick) => pick!.squadId)).toEqual([REMOVED_ID])
        expect(next.current.id).not.toBe(REMOVED_ID)
        expect(saveDraftSnapshot({ ...restored!, draft: next }, null)).toBe(true)
        expect(loadDraftSnapshot(null)?.draft?.picks.filter(Boolean)).toHaveLength(1)
      } else {
        const player = removed.players.find((candidate) => canSign(rosterDraft!, candidate, REMOVED_ID))!
        const next: RosterDraftState = sign(rosterDraft!, player)
        expect(next.roster.map((p) => p.squadId)).toContain(REMOVED_ID)
        expect(saveDraftSnapshot({ ...restored!, rosterDraft: next }, null)).toBe(true)
        expect(loadDraftSnapshot(null)?.rosterDraft?.roster.map((p) => p.squadId)).toContain(REMOVED_ID)
      }
    })
  }
})

describe('a Season save in progress that names a squad that left the pool', () => {
  it.each(LANGS)('loads as saved and reopens the World Cup draft with the stored club and year (%s)', async (lang) => {
    vi.resetModules()
    const { startDraftFlow, buildSeasonFlow, startWorldCupDraftFlow, buildUserTeam, xiFromDraft } = await import('../src/gameFlow')
    const { saveGame } = await import('../src/persistence')
    const { eligibleSlotsFor, isDraftDone, pickPlayer } = await import('../src/engine/draft')
    const config: GameConfig = { ...season, seed: 11 }

    // The club draft: the first squad drawn is the one that later leaves the pool, and the first
    // signing comes from it.
    const start = await startDraftFlow(config, false)
    let draft: DraftState = { ...start.draft!, current: asRemoved(start.draft!.current) }
    while (!isDraftDone(draft)) {
      const player = draft.current.players.find((candidate) => eligibleSlotsFor(candidate, draft).length > 0)!
      draft = pickPlayer(draft, player, eligibleSlotsFor(player, draft)[0])
    }
    expect(draft.picks.filter((pick) => pick!.squadId === REMOVED_ID)).toHaveLength(1)
    const xi = xiFromDraft(draft)
    const userTeam = buildUserTeam(config, xi)
    const { season: state } = await buildSeasonFlow(config, userTeam, xi, mulberry32(11))
    // The World Cup break, saved while its draft is open on a squad that then leaves the pool.
    const worldCup = await startWorldCupDraftFlow(config, mulberry32(12))
    const worldCupDraft: DraftState = { ...worldCup, current: asRemoved(worldCup.current) }
    expect(saveGame({
      config, season: state, picks: draft.picks.map((pick) => pick!), userXI: xi, userTeam, worldCupDraft,
      savedAt: '01/12 10:00',
    }, null)).toBe(true)
    const raw = localStorage.getItem('38-0:save')!

    // The reload.
    vi.resetModules()
    localStorage.setItem('38-0:lang', lang)
    const persistence = await import('../src/persistence')
    const { Season } = await import('../src/screens/Season')
    const { teamLabel } = await import('../src/i18n')
    const save = persistence.loadGame(null)
    expect(save).not.toBeNull()
    const stored = JSON.parse(raw)
    expect(JSON.parse(JSON.stringify(save!.picks))).toEqual(stored.picks)
    expect(JSON.parse(JSON.stringify(save!.worldCupDraft))).toEqual(stored.worldCupDraft)
    expect(persistence.saveSummary(null)?.teamName).toBe(config.teamName)

    await act(async () => {
      render(
        <Suspense fallback={<p className="loading">…</p>}>
          {createElement(Season, {
            season: save!.season, config: save!.config, picks: save!.picks, teamName: config.teamName, encyclopedia: false,
            initialWorldCupDraft: save!.worldCupDraft, rng: mulberry32(13),
            onChange: () => {}, onHome: () => {}, onRematch: () => {},
          })}
        </Suspense>,
      )
    })
    await act(async () => { await import('../src/gameFlow').then(({ preloadPoolForConfig }) => preloadPoolForConfig(save!.config)) })
    const removed = worldCupDraft.current
    await waitFor(() => expect(document.querySelector('.album-page')).not.toBeNull())
    expect(albumHeader()).toEqual({
      stamp: `★ ${teamLabel(removed.club, removed.year)}`,
      trivia: null,
      stickers: removed.players.length,
    })
    expect(warnedRefs(warn).every((line) => line.includes(REMOVED_ID))).toBe(true)
    // The screen autosaves its state; the save it writes still loads, with the removed squad in it.
    const again = persistence.loadGame(null)
    expect(again).not.toBeNull()
    expect(again!.picks.map((pick) => pick.squadId)).toContain(REMOVED_ID)
    expect(again!.worldCupDraft?.current.id).toBe(REMOVED_ID)
  })
})

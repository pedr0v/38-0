// @vitest-environment jsdom
//
// When the practice picker loads its pool. The parent may hand it a new config object on any
// render; only the competition (league, mode, engine) picks the pool, so only a change there loads
// it again, with the config of that render.
import './dom-setup'
import { cleanup, render, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { getPool, loadPool } from '../src/data/squads'
import type { DraftState } from '../src/engine/draft'
import { FORMATIONS } from '../src/engine/formations'
import { startFreeDraft } from '../src/engine/freeDraft'
import { ENGINE_VERSION } from '../src/engine/engineVersion'
import { freeDraftPoolFlow } from '../src/gameFlow'
import { setLang } from '../src/i18n'
import { practiceConfig } from '../src/practiceRun'
import { FreeDraft } from '../src/screens/FreeDraft'
import type { GameConfig } from '../src/screens/Home'

vi.mock('../src/gameFlow', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/gameFlow')>(),
  freeDraftPoolFlow: vi.fn(async () => []),
}))

const noop = () => {}
const CONFIG: GameConfig = {
  ...practiceConfig({ league: 'english', mode: 'roundRobin', formationId: '4-4-2', style: 'offensive', teamName: 'Galáticos' }),
  seed: 7,
  engineVersion: ENGINE_VERSION,
}
let draft: DraftState
const picker = (config: GameConfig) => createElement(FreeDraft, { draft, config, onChange: noop, onDone: noop })

beforeAll(async () => {
  await loadPool('english', false, ENGINE_VERSION)
  draft = startFreeDraft(getPool('english', false, ENGINE_VERSION), FORMATIONS.find((item) => item.id === '4-4-2')!)
})
beforeEach(() => { setLang('pt') })
afterEach(() => { cleanup(); vi.clearAllMocks() })

it('loads the pool again for a new competition only, not for a new config object of the same one', async () => {
  const view = render(picker(CONFIG))
  await waitFor(() => expect(freeDraftPoolFlow).toHaveBeenCalledTimes(1))

  view.rerender(picker({ ...CONFIG, teamName: 'Outro nome' }))
  view.rerender(picker({ ...CONFIG, teamName: 'Mais um nome' }))
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(freeDraftPoolFlow).toHaveBeenCalledTimes(1)

  view.rerender(picker({ ...CONFIG, league: 'brasileirao', teamName: 'Novo campeonato' }))
  await waitFor(() => expect(freeDraftPoolFlow).toHaveBeenCalledTimes(2))
  expect(freeDraftPoolFlow).toHaveBeenLastCalledWith(expect.objectContaining({ league: 'brasileirao', teamName: 'Novo campeonato' }))
})

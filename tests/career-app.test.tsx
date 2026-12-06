// @vitest-environment jsdom
import './dom-setup'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AuthValue } from '../src/authContext'

const flags = vi.hoisted(() => ({ enabled: true, runtimeLoads: 0 }))
vi.mock('../src/career/flag', () => ({ get CAREER_MODE_ENABLED() { return flags.enabled } }))
vi.mock('../src/career/runtime', async (original) => {
  flags.runtimeLoads++
  return original<typeof import('../src/career/runtime')>()
})
vi.mock('../src/screens/Home', () => ({
  Home: ({ onCareer }: { onCareer?: () => void }) => <div>Home{onCareer && <button onClick={onCareer}>Manager career</button>}</div>,
}))
vi.mock('../src/screens/CareerHub', () => ({
  CareerHub: (props: Parameters<typeof import('../src/screens/CareerHub')['CareerHub']>[0]) => <div>
    <span>Career hub: {props.career?.seasonNumber ?? 'new'}</span>
    {!props.career && <button onClick={() => props.onCreate({ managerName: 'Test Manager', clubName: 'Test FC', division: 'A', region: 'brazil' })}>Create Career</button>}
    {props.career?.status === 'ready' && <button onClick={props.onStartSeason}>Start Career</button>}
    {props.career?.status === 'in-season' && <button onClick={props.onContinueSeason}>Resume Career</button>}
  </div>,
}))
vi.mock('../src/screens/CareerDraft', () => ({
  CareerDraft: (props: Parameters<typeof import('../src/screens/CareerDraft')['CareerDraft']>[0]) => <div>
    <span>Picked: {props.draft.picked.length}</span>
    {props.draft.options[0] && <button onClick={() => props.onPick(props.draft.options[0].id)}>Pick player</button>}
    {props.draft.picked.length === 22 && <button onClick={props.onFinish}>Finish draft</button>}
  </div>,
}))
vi.mock('../src/components/career/CareerSeasonDesk', () => ({ CareerSeasonDesk: () => null }))
vi.mock('../src/screens/Season', async () => {
  const { useSeasonAutosave } = await import('../src/seasonAutosave')
  const { playLeagueRound, playPlayoffLeg } = await import('../src/engine/season')
  return {
    Season: (props: Parameters<typeof import('../src/screens/Season')['Season']>[0]) => {
      useSeasonAutosave({
        season: props.season, config: props.config, formationId: props.config.formationId,
        lineup: props.initialLineup ?? [], managerRoster: props.manager?.roster, picks: [],
        storageScope: props.storageScope, broadcasting: false,
        isOver: ['champion', 'eliminated', 'failed'].includes(props.season.phase),
      })
      return <div>
        <span>Playing {props.config.careerCompetition}</span>
        <button onClick={() => {
          const season = structuredClone(props.season)
          for (let count = 0; count < 200 && !['champion', 'eliminated', 'failed'].includes(season.phase); count++) {
            if (season.phase === 'league') playLeagueRound(season, props.rng!)
            else playPlayoffLeg(season, props.rng!)
          }
          props.onChange(season)
        }}>Finish competition</button>
        {props.careerNextCompetition}
      </div>
    },
  }
})

beforeEach(async () => {
  flags.enabled = true
  flags.runtimeLoads = 0
  localStorage.clear()
  history.replaceState(null, '', '/')
  Object.defineProperty(window, 'scrollTo', { configurable: true, value: vi.fn() })
  const { setActiveStorageUser } = await import('../src/storageScope')
  setActiveStorageUser(null)
})
afterEach(async () => {
  cleanup()
  await vi.dynamicImportSettled()
  vi.resetModules()
})

async function mount(path = '/', userId: string | null = null) {
  history.replaceState(null, '', path)
  const [{ default: App }, { AuthCtx }, { setLang }] = await Promise.all([import('../src/App'), import('../src/authContext'), import('../src/i18n')])
  setLang('en')
  const auth = {
    ready: true, paidResolved: true, session: null, userId, email: null,
    isRegistered: false, paid: false, cloudEnabled: false, wakeAuth: () => {},
  } as AuthValue
  const view = render(<AuthCtx.Provider value={auth}><App /></AuthCtx.Provider>)
  return {
    ...view,
    async signIn(nextUser: string) {
      const { setActiveStorageUser } = await import('../src/storageScope')
      setActiveStorageUser(nextUser)
      view.rerender(<AuthCtx.Provider value={{ ...auth, userId: nextUser }}><App /></AuthCtx.Provider>)
    },
  }
}

it('does not expose the Career route or Home entry, or import its controller, with the flag off', async () => {
  flags.enabled = false
  await mount('/carreira')
  expect(await screen.findByText('Home')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Manager career' })).toBeNull()
  await vi.dynamicImportSettled()
  expect(flags.runtimeLoads).toBe(0)
  expect(document.querySelector('.match-pitch-viewer')).toBeNull()
})

it.each([false, true])('handles a fresh Home sign-in with existing account Career=%s', async (hasAccountCareer) => {
  const { createCareer } = await import('../src/career/create')
  const { loadCareer, saveCareer } = await import('../src/career/persistence')
  const anonymous = { ...createCareer({ managerName: 'Test Manager', clubName: 'Visitor FC', seed: 2 }), seasonNumber: 2 }
  const account = { ...createCareer({ managerName: 'Test Manager', clubName: 'Account FC', seed: 3 }), seasonNumber: 3 }
  expect(saveCareer(anonymous, null)).toBe(true)
  if (hasAccountCareer) expect(saveCareer(account, 'account-a')).toBe(true)

  const view = await mount()
  const careerButton = () => screen.findByRole('button', { name: 'Manager career' })
  const beforeSignIn = await careerButton()
  expect(screen.queryByText(/Career hub:/)).toBeNull()

  await view.signIn('account-a')
  // Home is keyed by the authenticated user. Wait for the new Home before opening Career.
  await waitFor(() => expect(beforeSignIn.isConnected).toBe(false))
  const expected = hasAccountCareer ? account : anonymous
  await waitFor(() => expect(loadCareer('account-a')).toEqual(expected))
  expect(loadCareer(null)).toEqual(hasAccountCareer ? anonymous : null)
  fireEvent.click(await careerButton())
  expect(await screen.findByText(`Career hub: ${expected.seasonNumber}`)).toBeTruthy()
})

it('drives the App create → 22-player draft → league → cup → next-season hub flow without replacing a campaign', async () => {
  // Even an unrelated opaque campaign record must not be touched by the Career flow.
  localStorage.setItem('38-0:save', '{"regular-campaign":"preserve"}')
  const view = await mount('/carreira')
  fireEvent.click(await screen.findByRole('button', { name: 'Create Career' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Start Career' }))
  for (let count = 0; count < 22; count++) {
    await screen.findByText(`Picked: ${count}`)
    fireEvent.click(await screen.findByRole('button', { name: 'Pick player' }))
  }
  fireEvent.click(await screen.findByRole('button', { name: 'Finish draft' }))
  await screen.findByText('Playing league')
  expect(location.pathname).toBe('/carreira/jogo')
  view.unmount()
  const restored = await mount('/carreira/jogo')
  await screen.findByText('Playing league')
  await restored.signIn('account-a')
  await waitFor(() => expect(localStorage.getItem('38-0:career:user:account-a')).not.toBeNull())
  expect(localStorage.getItem('38-0:career')).toBeNull()
  expect(localStorage.getItem('38-0:career-season:v1:user:account-a')).not.toBeNull()
  expect(localStorage.getItem('38-0:save')).toBe('{"regular-campaign":"preserve"}')
  fireEvent.click(screen.getByRole('button', { name: 'Finish competition' }))
  const next = await screen.findByRole('button', { name: /Next competition/ })
  await waitFor(() => expect(next.hasAttribute('disabled')).toBe(false))
  fireEvent.click(next)
  await screen.findByText('Playing domesticCup')
  fireEvent.click(screen.getByRole('button', { name: 'Finish competition' }))
  await screen.findByText('Career hub: 2')
  const { loadCareer } = await import('../src/career/persistence')
  const career = loadCareer('account-a')
  expect(career?.status).toBe('ready')
  expect(career?.seasons[0].competitions?.map((result) => result.competition)).toEqual(['league', 'domesticCup'])
  expect(localStorage.getItem('38-0:save')).toBe('{"regular-campaign":"preserve"}')
}, 60_000)

it('reports a missing checkpoint without resetting the season or its rewards', async () => {
  const { createCareer, beginCareerSeasonDraft, startCareerSeason } = await import('../src/career/create')
  const { saveCareer, loadCareer } = await import('../src/career/persistence')
  const career = { ...startCareerSeason(beginCareerSeasonDraft(createCareer({ managerName: 'Test Manager', clubName: 'Test FC', seed: 2 }), 2), 2), matchesPlayedInSeason: 3 }
  saveCareer(career, null)
  const alert = vi.spyOn(window, 'alert').mockImplementation(() => {})
  await mount('/carreira')
  fireEvent.click(await screen.findByRole('button', { name: 'Resume Career' }))
  await waitFor(() => expect(alert).toHaveBeenCalledOnce())
  expect(loadCareer(null)).toEqual(career)
  expect(screen.queryByText('Playing league')).toBeNull()
  alert.mockRestore()
})

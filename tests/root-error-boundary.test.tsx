// @vitest-environment jsdom
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import type { ReactNode } from 'react'

const mainMocks = vi.hoisted(() => ({
  bootstrapRender: vi.fn(),
  initializeAnalytics: vi.fn(),
  reportFatalAnalyticsError: vi.fn(),
}))

// Runs before main.tsx is imported: a boot that failed once and reloaded left this key behind.
vi.hoisted(() => sessionStorage.setItem('38-0:boot-reload', '1'))

vi.mock('react-dom/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-dom/client')>()
  return {
    ...actual,
    createRoot: (
      container: Parameters<typeof actual.createRoot>[0],
      options?: Parameters<typeof actual.createRoot>[1],
    ) => container
      ? actual.createRoot(container, options)
      : { render: mainMocks.bootstrapRender },
  }
})

vi.mock('../src/ga4', () => ({ installGa4: vi.fn() }))

vi.mock('../src/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/analytics')>()),
  initializeAnalytics: mainMocks.initializeAnalytics,
  reportFatalAnalyticsError: mainMocks.reportFatalAnalyticsError,
}))

vi.mock('../src/nativeChrome', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/nativeChrome')>()),
  configureNativeChrome: vi.fn(),
}))

import {
  CHUNK_RELOAD_STORAGE_KEY,
  reloadForStaleChunk,
  type ChunkReloadStorage,
} from '../src/App'
import { chunkReloadPageVersion } from '../src/lazyScreen'
import { RootErrorBoundary } from '../src/main'
import { L, setLang } from '../src/i18n'

function Throws({ error }: { error: Error }): ReactNode {
  throw error
}

const MODULE_BINDING_ERROR_MESSAGES = [
  ['WebKit', "Importing binding name 't' is not found."],
  ['V8', "The requested module './x.js' does not provide an export named 'y'"],
  ['Firefox missing export', "The requested module 'https://38zero.test/assets/x.js' doesn't provide an export named: 'y'"],
  ['Firefox missing import', 'import not found: y'],
  ['Firefox ambiguous export', 'ambiguous indirect export: y'],
] as const

function storageMock(flagAlreadySet = false) {
  const values = new Map<string, string>()
  if (flagAlreadySet) values.set(CHUNK_RELOAD_STORAGE_KEY, chunkReloadPageVersion())
  const storage: ChunkReloadStorage = {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => { values.set(key, value) }),
    removeItem: vi.fn((key: string) => { values.delete(key) }),
  }
  return { storage, values }
}

let consoleError: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  setLang('en')
  mainMocks.reportFatalAnalyticsError.mockClear()
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  consoleError.mockRestore()
})

describe('main entry', () => {
  it('gives the next boot failure its own reload once the entry runs', () => {
    expect(sessionStorage.getItem('38-0:boot-reload')).toBeNull()
  })
})

describe('RootErrorBoundary', () => {
  it('gives the global runtime listeners the shared stale-chunk recovery', () => {
    expect(mainMocks.initializeAnalytics).toHaveBeenCalledWith(reloadForStaleChunk)
  })

  it.each(MODULE_BINDING_ERROR_MESSAGES)('reloads exactly once for %s wording', (_engine, message) => {
    const reload = vi.fn()
    const { storage, values } = storageMock()
    const error = new SyntaxError(message)

    render(
      <RootErrorBoundary reloadPage={reload} chunkReloadStorage={storage}>
        <Throws error={error} />
      </RootErrorBoundary>,
    )

    expect(reload).toHaveBeenCalledTimes(1)
    expect(storage.setItem).toHaveBeenCalledWith(CHUNK_RELOAD_STORAGE_KEY, chunkReloadPageVersion())
    expect(values.get(CHUNK_RELOAD_STORAGE_KEY)).toBe(chunkReloadPageVersion())
  })

  it('shows the crash UI instead of reloading a stale chunk twice', () => {
    const reload = vi.fn()
    const { storage } = storageMock(true)
    const error = new SyntaxError("Importing binding name 't' is not found.")
    const view = render(
      <RootErrorBoundary reloadPage={reload} chunkReloadStorage={storage}>
        <Throws error={error} />
      </RootErrorBoundary>,
    )

    expect(reload).not.toHaveBeenCalled()
    expect(view.getByRole('alert')).toBeTruthy()
    expect(view.getByText(L(
      'Falha ao carregar o jogo',
      'Failed to load the game',
      'No se pudo cargar el juego',
    ))).toBeTruthy()
  })

  it.each([
    new TypeError('x.map is not a function'),
    new SyntaxError('Unexpected token'),
  ])('shows technical details for an ordinary $name without reloading', (error) => {
    const reload = vi.fn()
    const { storage } = storageMock()
    const view = render(
      <RootErrorBoundary reloadPage={reload} chunkReloadStorage={storage}>
        <Throws error={error} />
      </RootErrorBoundary>,
    )

    expect(reload).not.toHaveBeenCalled()
    expect(storage.setItem).not.toHaveBeenCalled()
    expect(mainMocks.reportFatalAnalyticsError).toHaveBeenCalledWith(error)
    expect(view.getByText(L(
      'Detalhes técnicos',
      'Technical details',
      'Detalles técnicos',
    ))).toBeTruthy()
    expect(view.getByText((text) => text.includes(`${error.name}: ${error.message}`))).toBeTruthy()
  })

  it.each([
    ['a plain object', { code: 7 }, 'Error: [object Object]'],
    ['an Error with no message', new RangeError(''), 'RangeError: RangeError'],
    ['a string', 'disk full', 'disk full'],
    ['a number', 0, '0'],
    ['undefined', undefined, 'Unknown error'],
    ['a symbol', Symbol('boom'), 'Symbol(boom)'],
  ])('writes the technical details of %s', (_kind, error, details) => {
    const view = render(
      <RootErrorBoundary reloadPage={vi.fn()} chunkReloadStorage={storageMock().storage}>
        <Throws error={error as Error} />
      </RootErrorBoundary>,
    )
    expect(view.getByText((text) => text.startsWith(details))).toBeTruthy()
  })

  it('writes the tag, not its own toString, for a thrown object with no message', () => {
    const thrown = { toString: () => 'custom failure text' }
    const view = render(
      <RootErrorBoundary reloadPage={vi.fn()} chunkReloadStorage={storageMock().storage}>
        <Throws error={thrown as unknown as Error} />
      </RootErrorBoundary>,
    )
    expect(view.getByText((text) => text.startsWith('Error: [object Object]'))).toBeTruthy()
    expect(view.queryByText((text) => text.includes('custom failure text'))).toBeNull()
  })
})

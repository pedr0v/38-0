import { afterEach, expect, it, vi } from 'vitest'

const platform = vi.hoisted(() => ({ native: false }))
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => platform.native } }))

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); platform.native = false })

it.each([
  ['website, including mobile browsers', '', false, 'Copa do Mundo'],
  ['native build and screenshot preview', '1', false, 'Copa das Seleções'],
  ['Capacitor device', '', true, 'Copa das Seleções'],
] as const)('initializes branding for %s', async (_name, buildFlag, native, expected) => {
  vi.stubEnv('VITE_NATIVE_APP', buildFlag)
  platform.native = native
  await import('../src/nativeCompetitionBranding')
  const { L, setLang } = await import('../src/i18n')
  setLang('pt')
  expect(L('Copa do Mundo', 'World Cup', 'Copa del Mundo')).toBe(expected)
})

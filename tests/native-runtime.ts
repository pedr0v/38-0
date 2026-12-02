import { vi } from 'vitest'
import * as nativeRuntime from '../src/native'

// A native bundle and the store it runs in, set whole: `isNativeExperience`, `isNativeApp` and
// `nativeStoreProvider` together. A test that turns on only `isNativeExperience` is not a store app:
// it is a native bundle without a recognized store, which sells nothing.
//
// With a store the app sells through it. With none (`bridge` says whether the Capacitor bridge is
// even there) the store is not recognized and the bundle is not a website either.
export type NativeStore = { store: 'apple' | 'google' } | { store: null; bridge: boolean }

export const STORE_APPS: readonly NativeStore[] = [{ store: 'apple' }, { store: 'google' }]
export const STORELESS_NATIVE: readonly NativeStore[] = [{ store: null, bridge: false }, { store: null, bridge: true }]

export const nativeStoreName = (native: NativeStore) => native.store ?? (native.bridge ? 'no store, bridge up' : 'no store, no bridge')

/** Sets the runtime of `native` and returns the call that puts the website back. */
export function nativeRuntimeOf(native: NativeStore): () => void {
  const spies = [
    vi.spyOn(nativeRuntime, 'isNativeExperience').mockReturnValue(true),
    vi.spyOn(nativeRuntime, 'isNativeApp').mockReturnValue(native.store ? true : native.bridge),
    vi.spyOn(nativeRuntime, 'nativeStoreProvider').mockReturnValue(native.store),
  ]
  return () => spies.forEach((spy) => spy.mockRestore())
}

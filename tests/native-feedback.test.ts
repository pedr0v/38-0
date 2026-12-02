import { afterEach, describe, expect, it, vi } from 'vitest'
import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics'
import { isNativeApp } from '../src/native'
import { nativeImpact, nativeNotify } from '../src/nativeFeedback'

vi.mock('@capacitor/haptics', () => ({
  Haptics: {
    impact: vi.fn(),
    notification: vi.fn(),
  },
  ImpactStyle: {
    Heavy: 'HEAVY',
    Medium: 'MEDIUM',
    Light: 'LIGHT',
  },
  NotificationType: {
    Success: 'SUCCESS',
    Warning: 'WARNING',
    Error: 'ERROR',
  },
}))

vi.mock('../src/native', () => ({
  isNativeApp: vi.fn(() => false),
}))

describe('native haptic feedback', () => {
  afterEach(() => {
    vi.mocked(isNativeApp).mockReturnValue(false)
    vi.mocked(Haptics.impact).mockReset()
    vi.mocked(Haptics.notification).mockReset()
  })

  it('does not call the haptics plugin on the web', async () => {
    await nativeImpact(ImpactStyle.Medium)
    await nativeNotify(NotificationType.Success)

    expect(Haptics.impact).not.toHaveBeenCalled()
    expect(Haptics.notification).not.toHaveBeenCalled()
  })

  it('sends impact and notification feedback in native builds', async () => {
    vi.mocked(isNativeApp).mockReturnValue(true)
    vi.mocked(Haptics.impact).mockResolvedValue()
    vi.mocked(Haptics.notification).mockResolvedValue()

    await nativeImpact(ImpactStyle.Medium)
    await nativeNotify(NotificationType.Warning)

    expect(Haptics.impact).toHaveBeenCalledWith({ style: ImpactStyle.Medium })
    expect(Haptics.notification).toHaveBeenCalledWith({ type: NotificationType.Warning })
  })

  it('swallows native plugin failures', async () => {
    vi.mocked(isNativeApp).mockReturnValue(true)
    vi.mocked(Haptics.impact).mockRejectedValue(new Error('haptics unavailable'))
    vi.mocked(Haptics.notification).mockRejectedValue(new Error('haptics unavailable'))

    await expect(nativeImpact()).resolves.toBeUndefined()
    await expect(nativeNotify()).resolves.toBeUndefined()
  })
})

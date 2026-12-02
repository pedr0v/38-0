// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AD_CLIENT, loadAdSense } from '../src/ads'

afterEach(() => {
  vi.useRealTimers()
})

describe('AdSense script late-load recovery', () => {
  it('keeps the original caller pending until a late script load, without another script request', async () => {
    vi.useFakeTimers()

    const first = loadAdSense()
    let resolved = false
    void first.then(() => { resolved = true })
    const script = Array.from(document.scripts)
      .find((candidate) => candidate.src.includes('pagead2.googlesyndication.com/pagead/js/adsbygoogle.js'))

    expect(script).toBeTruthy()
    expect(script?.src).toBe(`https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${AD_CLIENT}`)

    await vi.advanceTimersByTimeAsync(10_000)
    expect(resolved).toBe(false)
    expect(script?.getAttribute('data-paper-insert-state')).toBeNull()
    expect(loadAdSense()).toBe(first)
    expect(Array.from(document.scripts).filter((candidate) => candidate.src === script?.src)).toHaveLength(1)
    script?.dispatchEvent(new Event('load'))

    await expect(first).resolves.toBe('ready')
    expect(resolved).toBe(true)
    expect(script?.getAttribute('data-paper-insert-state')).toBe('ready')
    await expect(loadAdSense()).resolves.toBe('ready')
    expect(Array.from(document.scripts).filter((candidate) => candidate.src === script?.src)).toHaveLength(1)
  })
})

import { describe, expect, it } from 'vitest'
import { lazyFilePreloads } from '../vite.module-preload'

describe('lazyFilePreloads', () => {
  it('leaves out the lazy file, so a failed load can be tried again in WebKit', () => {
    expect(lazyFilePreloads('assets/client.js', ['assets/client.js', 'assets/shared.js'])).toEqual(['assets/shared.js'])
  })

  it('keeps it while the import waits for a stylesheet', () => {
    const dependencies = ['assets/screen.js', 'assets/shared.js', 'assets/screen.css']
    expect(lazyFilePreloads('assets/screen.js', dependencies)).toEqual(dependencies)
  })
})

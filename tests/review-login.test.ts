import { describe, expect, it } from 'vitest'
import {
  reviewCredentialMatches,
  validReviewCredentialShape,
} from '../supabase/functions/_shared/reviewLogin'

describe('review login credential', () => {
  it('normalizes the email but requires the exact server-side code', async () => {
    await expect(reviewCredentialMatches(
      '  REVIEW@38ZERO.COM.BR ',
      '12345678',
      'review@38zero.com.br',
      '12345678',
    )).resolves.toBe(true)
    await expect(reviewCredentialMatches(
      'review@38zero.com.br',
      '12345679',
      'review@38zero.com.br',
      '12345678',
    )).resolves.toBe(false)
  })

  it('accepts only the longer numeric credential supported by the native code field', () => {
    expect(validReviewCredentialShape('review@38zero.com.br', '1234567')).toBe(true)
    expect(validReviewCredentialShape('review@38zero.com.br', '1234567890')).toBe(true)
    expect(validReviewCredentialShape('review@38zero.com.br', '123456')).toBe(false)
    expect(validReviewCredentialShape('review@38zero.com.br', '1234abcd')).toBe(false)
  })
})

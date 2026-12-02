const encoder = new TextEncoder()

function normalizedEmail(value: string): string {
  return value.trim().toLowerCase()
}

async function digest(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)))
}

export function validReviewCredentialShape(email: string, code: string): boolean {
  return email.length <= 320 && /^\d{7,10}$/.test(code)
}

export async function reviewCredentialMatches(
  email: string,
  code: string,
  expectedEmail: string,
  expectedCode: string,
): Promise<boolean> {
  if (!expectedEmail || !expectedCode || !validReviewCredentialShape(email, code)) return false

  const [actual, expected] = await Promise.all([
    digest(`${normalizedEmail(email)}\0${code}`),
    digest(`${normalizedEmail(expectedEmail)}\0${expectedCode}`),
  ])
  let difference = actual.length ^ expected.length
  for (let index = 0; index < actual.length; index += 1) {
    difference |= actual[index] ^ expected[index]
  }
  return difference === 0
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const md5Shifts = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
]
const md5Table = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x1_0000_0000) >>> 0)

function rotateLeft(value: number, bits: number): number {
  return ((value << bits) | (value >>> (32 - bits))) >>> 0
}

function md5Hex(input: string): string {
  const bytes = new TextEncoder().encode(input)
  const paddedLength = (((bytes.length + 8) >>> 6) + 1) << 6
  const padded = new Uint8Array(paddedLength)
  padded.set(bytes)
  padded[bytes.length] = 0x80
  const view = new DataView(padded.buffer)
  const bitLength = bytes.length * 8
  view.setUint32(paddedLength - 8, bitLength >>> 0, true)
  view.setUint32(paddedLength - 4, Math.floor(bitLength / 0x1_0000_0000), true)

  let a0 = 0x67452301
  let b0 = 0xefcdab89
  let c0 = 0x98badcfe
  let d0 = 0x10325476
  const words = new Uint32Array(16)

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i++) words[i] = view.getUint32(offset + i * 4, true)
    let a = a0
    let b = b0
    let c = c0
    let d = d0

    for (let i = 0; i < 64; i++) {
      let f: number
      let g: number
      if (i < 16) {
        f = (b & c) | (~b & d)
        g = i
      } else if (i < 32) {
        f = (d & b) | (~d & c)
        g = (5 * i + 1) % 16
      } else if (i < 48) {
        f = b ^ c ^ d
        g = (3 * i + 5) % 16
      } else {
        f = c ^ (b | ~d)
        g = (7 * i) % 16
      }
      const sum = (a + f + md5Table[i] + words[g]) >>> 0
      a = d
      d = c
      c = b
      b = (b + rotateLeft(sum, md5Shifts[i])) >>> 0
    }

    a0 = (a0 + a) >>> 0
    b0 = (b0 + b) >>> 0
    c0 = (c0 + c) >>> 0
    d0 = (d0 + d) >>> 0
  }

  const out = new Uint8Array(16)
  const outView = new DataView(out.buffer)
  outView.setUint32(0, a0, true)
  outView.setUint32(4, b0, true)
  outView.setUint32(8, c0, true)
  outView.setUint32(12, d0, true)
  return Array.from(out, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function nativeStoreAccountId(userId: string): string {
  const hash = md5Hex(userId)
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    `3${hash.slice(13, 16)}`,
    `8${hash.slice(17, 20)}`,
    hash.slice(20, 32),
  ].join('-')
}

export function assertNativeStoreAccount(
  platform: 'apple' | 'google',
  storeAccountId: string | undefined,
  userId: string,
) {
  if (storeAccountId && storeAccountId.toLowerCase() !== nativeStoreAccountId(userId)) {
    throw new Error(`${platform}-account-mismatch`)
  }
}

export function requireNativeStoreAccount(
  platform: 'apple' | 'google',
  storeAccountId: string | undefined,
  userId: string,
) {
  if (!storeAccountId) throw new Error(`${platform}-account-missing`)
  assertNativeStoreAccount(platform, storeAccountId, userId)
}

export async function requireRestorableNativeStoreAccount(
  platform: 'apple' | 'google',
  storeAccountId: string | undefined,
  userId: string,
  owners: {
    userIdForStoreAccount: (storeAccountId: string) => Promise<string | undefined>
    userIdForReceipt: () => Promise<string | undefined>
  },
) {
  if (!storeAccountId) throw new Error(`${platform}-account-missing`)
  const normalized = storeAccountId.toLowerCase()
  if (normalized === nativeStoreAccountId(userId)) return

  const storeOwner = await owners.userIdForStoreAccount(normalized)
  if (storeOwner && storeOwner !== userId) throw new Error(`${platform}-account-mismatch`)

  const receiptOwner = await owners.userIdForReceipt()
  if (receiptOwner && receiptOwner !== userId) throw new Error(`${platform}-account-mismatch`)
}

export async function userIdFromStoreAccount(admin: { from: (table: string) => unknown }, storeAccountId: string | undefined): Promise<string | undefined> {
  if (!storeAccountId || !uuidPattern.test(storeAccountId)) return undefined
  const query = admin.from('profiles') as {
    select: (columns: string) => {
      eq: (column: string, value: string) => {
        maybeSingle: () => PromiseLike<{ data?: Record<string, unknown> | null }>
      }
    }
  }
  const { data } = await query
    .select('id')
    .eq('native_store_account_id', storeAccountId.toLowerCase())
    .maybeSingle()
  return typeof data?.id === 'string' ? data.id : undefined
}

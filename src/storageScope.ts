// Local gameplay data is partitioned by account. Anonymous play keeps the legacy key so existing
// installs migrate without losing progress; authenticated accounts use an explicit user suffix.
// Callers doing asynchronous account work should pass the user id instead of relying on the active
// scope, which may change while a request is in flight.

export type StorageScope = string | null

let activeUserId: string | null = null

export function setActiveStorageUser(userId: string | null): void {
  activeUserId = userId
}

export function activeStorageUser(): string | null {
  return activeUserId
}

// During anonymous -> account adoption, Auth has already exposed the new id while App still owns
// the anonymous in-memory run. Keeping that one transition render mounted avoids losing live match
// state; all persistence remains pinned to App's old explicit scope until ownership is resolved.
export function storageOwnerReadyForRender(
  authReady: boolean,
  storageOwner: string | null | undefined,
  authUserId: string | null,
  safeAnonymousAdoption = false,
): boolean {
  // `undefined` means a cold boot has never resolved an owner. Once App has settled either the
  // anonymous or an account bucket, keep that tree mounted while Auth temporarily resolves a login
  // flow; explicit persistence scopes prevent the in-memory run from writing into a new identity.
  if (storageOwner === undefined) return false
  if (!authReady && storageOwner !== authUserId) {
    return storageOwner === null && authUserId !== null && safeAnonymousAdoption
  }
  if (storageOwner === authUserId) return true
  // A resolved or resolving anonymous -> account handoff may keep the old tree only after the
  // synchronous claim proved that the destination has no progress to overwrite.
  if (storageOwner === null && authUserId !== null && safeAnonymousAdoption) return true
  return false
}

export function scopedStorageKey(base: string, scope: StorageScope | undefined = undefined): string {
  const userId = scope === undefined ? activeUserId : scope
  return userId ? `${base}:user:${encodeURIComponent(userId)}` : base
}

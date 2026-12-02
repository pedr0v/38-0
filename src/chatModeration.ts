import { scopedStorageKey, type StorageScope } from './storageScope'

const CHAT_MUTES_KEY = '38-0:chat-mutes'
const CHAT_FILTER_KEY = '38-0:chat-filter'
const CHAT_CONSENT_KEY = '38-0:chat-consent'
const MULTIPLAYER_AUTO_READY_KEY = '38-0:multiplayer-auto-ready'
const MULTIPLAYER_AUTO_START_KEY = '38-0:multiplayer-auto-start'

export interface ChatMute {
  until: number | null
  name: string
}

export type ChatMuteMap = Record<string, ChatMute>

const memoryFallback = new Map<string, string>()
const fallbackOnlyKeys = new Set<string>()

function readStorage(key: string): string | null {
  try {
    const value = localStorage.getItem(key)
    if (value !== null) {
      memoryFallback.set(key, value)
      fallbackOnlyKeys.delete(key)
      return value
    }
    if (!fallbackOnlyKeys.has(key)) memoryFallback.delete(key)
    return fallbackOnlyKeys.has(key) ? memoryFallback.get(key) ?? null : null
  } catch {
    return memoryFallback.get(key) ?? null
  }
}

function writeStorage(key: string, value: string): void {
  memoryFallback.set(key, value)
  try {
    localStorage.setItem(key, value)
    fallbackOnlyKeys.delete(key)
  } catch {
    fallbackOnlyKeys.add(key)
  }
}

function parseMutes(raw: string | null): ChatMuteMap {
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const mutes: ChatMuteMap = {}
    for (const [userKey, value] of Object.entries(parsed)) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue
      const candidate = value as { until?: unknown; name?: unknown }
      const validUntil = candidate.until === null || (typeof candidate.until === 'number' && Number.isFinite(candidate.until))
      if (!validUntil || typeof candidate.name !== 'string') continue
      mutes[userKey] = { until: candidate.until as number | null, name: candidate.name }
    }
    return mutes
  } catch {
    return {}
  }
}

function activeMutes(userId: StorageScope, nowMs: number): { key: string; mutes: ChatMuteMap; changed: boolean } {
  const key = scopedStorageKey(CHAT_MUTES_KEY, userId)
  const mutes = parseMutes(readStorage(key))
  let changed = false
  for (const [userKey, mute] of Object.entries(mutes)) {
    if (mute.until !== null && mute.until <= nowMs) {
      delete mutes[userKey]
      changed = true
    }
  }
  return { key, mutes, changed }
}

function persistMutes(key: string, mutes: ChatMuteMap): void {
  writeStorage(key, JSON.stringify(mutes))
}

export function muteUser(
  userId: StorageScope,
  userKey: string,
  name: string,
  durationMs: number | null,
): void {
  const nowMs = Date.now()
  const current = activeMutes(userId, nowMs)
  current.mutes[userKey] = {
    until: durationMs === null ? null : nowMs + Math.max(0, durationMs),
    name,
  }
  persistMutes(current.key, current.mutes)
}

export function unmuteUser(userId: StorageScope, userKey: string): void {
  const current = activeMutes(userId, Date.now())
  if (userKey in current.mutes) delete current.mutes[userKey]
  persistMutes(current.key, current.mutes)
}

export function isMuted(userId: StorageScope, userKey: string, nowMs = Date.now()): boolean {
  const current = activeMutes(userId, nowMs)
  if (current.changed) persistMutes(current.key, current.mutes)
  return userKey in current.mutes
}

export function listMutes(userId: StorageScope, nowMs = Date.now()): ChatMuteMap {
  const current = activeMutes(userId, nowMs)
  if (current.changed) persistMutes(current.key, current.mutes)
  return current.mutes
}

export function chatFilterEnabled(): boolean {
  return readStorage(CHAT_FILTER_KEY) !== 'false'
}

export function setChatFilterEnabled(enabled: boolean): void {
  writeStorage(CHAT_FILTER_KEY, String(enabled))
}

export function hasChatConsent(userId: StorageScope): boolean {
  const stored = readStorage(scopedStorageKey(CHAT_CONSENT_KEY, userId))
  return stored !== null && Number.isFinite(Date.parse(stored))
}

export function grantChatConsent(userId: StorageScope): void {
  writeStorage(scopedStorageKey(CHAT_CONSENT_KEY, userId), new Date().toISOString())
}

export function getAutoReady(userId: StorageScope): boolean {
  return readStorage(scopedStorageKey(MULTIPLAYER_AUTO_READY_KEY, userId)) === 'true'
}

export function setAutoReady(userId: StorageScope, enabled: boolean): void {
  writeStorage(scopedStorageKey(MULTIPLAYER_AUTO_READY_KEY, userId), String(enabled))
}

export function getAutoStart(userId: StorageScope): boolean {
  return readStorage(scopedStorageKey(MULTIPLAYER_AUTO_START_KEY, userId)) === 'true'
}

export function setAutoStart(userId: StorageScope, enabled: boolean): void {
  writeStorage(scopedStorageKey(MULTIPLAYER_AUTO_START_KEY, userId), String(enabled))
}

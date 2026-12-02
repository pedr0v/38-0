// The first open of the mobile rework (phase 3, flag `onboarding_v1`). The flow, in order:
//
//   intro   three short screens with "Pular" and "Já tenho conta" (store app only)
//   daily   today's Daily Challenge, played as a visitor, with three tips in the draft
//   result  the final paper of that run ("edição extra"), then the account: "Salvar e entrar no
//           ranking" or "Agora não", and no member offer
//   push    the question before the phone's permission, at the `first_result` moment (store app,
//           signed in)
//   invite  "Agora jogue contra os amigos": a room created at a tap, with its link for the group
//   done    the flow is over (or was left): nothing of it shows again on this device
//
// The store app runs it once per install, at the first open (`firstOpenCandidate`), waiting for
// the flag under the native splash. The site has no intro: a visitor who never played and lands on
// the Home goes straight into the Daily, and the rest follows (the push step is app only).
//
// The step is kept on the device, so a flow cut by the system (the app killed during the draft)
// goes on from where it was; an intro left half-way is not shown again.

import { isFirstSession } from './analytics'
import { remoteFlag, remoteFlagUnexposed } from './remoteFlags'

export const ONBOARDING_STAGES = ['intro', 'daily', 'result', 'push', 'invite', 'done'] as const
export type OnboardingStage = (typeof ONBOARDING_STAGES)[number]

export const ONBOARDING_KEY = '38-0:onboarding:v1'
// The first open of an install waits this long for the answer about its flags, under the native
// splash, before it picks its first screen. Other opens wait APP_SHELL_FLAG_WAIT_MS (appShell.ts).
export const FIRST_OPEN_FLAG_WAIT_MS = 3000
// Whatever happens, the native splash of the first open hides after this long.
export const FIRST_OPEN_SPLASH_LIMIT_MS = 8000

// Keys of a device that already played: a save, a draft, a campaign, a Daily of a past day.
const PLAYED_KEY_PREFIXES = ['38-0:save', '38-0:draft-progress', '38-0:campanhas', '38-0:carreira', '38-0:daily-played']

function storageGet(key: string): string | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(key)
  } catch {
    return null
  }
}

export function readOnboardingStage(): OnboardingStage | null {
  const raw = storageGet(ONBOARDING_KEY)
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    const stage = parsed && typeof parsed === 'object' ? (parsed as { stage?: unknown }).stage : null
    return typeof stage === 'string' && (ONBOARDING_STAGES as readonly string[]).includes(stage) ? stage as OnboardingStage : 'done'
  } catch {
    return 'done'
  }
}

export function writeOnboardingStage(stage: OnboardingStage, now = Date.now()): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(ONBOARDING_KEY, JSON.stringify({ v: 1, stage, at: now }))
  } catch {
    // Storage refused: the flow still runs in this page load.
  }
}

/** A stage of the flow that is still running (not before it, not over). */
export function onboardingActive(stage: OnboardingStage | null): stage is Exclude<OnboardingStage, 'done'> {
  return stage !== null && stage !== 'done'
}

function hasPlayed(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key && PLAYED_KEY_PREFIXES.some((prefix) => key.startsWith(prefix))) return true
    }
  } catch {
    return true
  }
  return false
}

/**
 * The store app: the first open of this install. Read once, at boot, before the flag: a device
 * that is not in its first session never asks for the flow (and is never counted in its A/B test).
 */
export function firstOpenCandidate(): boolean {
  return readOnboardingStage() === null && isFirstSession() && !hasPlayed()
}

/** The site: a visitor who never played and never went through the flow, signed out. */
export function siteOnboardingCandidate(signedIn: boolean): boolean {
  return !signedIn && readOnboardingStage() === null && !hasPlayed()
}

/**
 * The flag of the flow. The exposure event of its A/B test counts only a device that may enter the
 * flow now (`candidate`: one of the two above). Any other device gets the same answer and sends no
 * exposure: a flow that goes on from its kept step (counted when it entered), and the visitor of
 * /multi who already played or already went through the flow.
 */
export function onboardingFlagOn(candidate: boolean): boolean {
  return candidate ? remoteFlag('onboarding_v1') : remoteFlagUnexposed('onboarding_v1')
}

/**
 * The guest lobby of /multi: every visitor with the flag sees it, and only a candidate of the flow
 * is counted in the A/B test. `firstOpen` is the store app's answer, read once at boot.
 */
export function guestLobbyOn(input: { native: boolean; firstOpen: boolean }): boolean {
  return onboardingFlagOn(input.native ? input.firstOpen : siteOnboardingCandidate(false))
}

/**
 * Where the boot of the store app is: the native splash is held while the first open waits for its
 * flag (`hold`), the web boot loader of every other open runs as before (`loader`), and the flow of
 * the first open shows its first screen straight after the splash, with no loader (`splash`).
 */
export type NativeBootPlan = 'hold' | 'loader' | 'splash'

export function nativeBootPlan(input: { firstOpen: boolean; decided: boolean; onboarding: boolean }): NativeBootPlan {
  if (!input.firstOpen) return 'loader'
  if (!input.decided) return 'hold'
  return input.onboarding ? 'splash' : 'loader'
}

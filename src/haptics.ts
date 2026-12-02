import { ImpactStyle, nativeImpact, nativeNotify, NotificationType } from './nativeFeedback'

// The haptic map of the app shell (mobile rework, phase 5): what the player feels, by moment.
//   light  = a tab, a tap, a selection;
//   medium = a signing, a confirmation, someone joining the room;
//   heavy  = a goal, a title, an error (the error is the system's error pattern).
// Outside the store app nativeFeedback does nothing, and with "Vibração" off in Perfil neither.
// The shell is the caller's to check (useAppShell()): with the shell off no moment of this map
// fires that did not fire before.
export const HAPTIC_MAP = {
  tab: 'light',
  tap: 'light',
  select: 'light',
  sign: 'medium',
  confirm: 'medium',
  join: 'medium',
  goal: 'heavy',
  title: 'heavy',
  error: 'heavy',
} as const

export type HapticMoment = keyof typeof HAPTIC_MAP

export function haptic(moment: HapticMoment): void {
  if (moment === 'error') {
    void nativeNotify(NotificationType.Error)
    return
  }
  // Read at the call, not at load: a test may mock nativeFeedback with only the styles it uses.
  const weight = HAPTIC_MAP[moment]
  void nativeImpact(weight === 'light' ? ImpactStyle.Light : weight === 'medium' ? ImpactStyle.Medium : ImpactStyle.Heavy)
}

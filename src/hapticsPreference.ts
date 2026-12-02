// "Vibração" in Perfil › App (the app shell): the player can turn the haptics of the store app off.
// The choice belongs to the device, not to the account. On unless it was turned off.

const KEY = '38-0:haptics'

export function hapticsEnabled(): boolean {
  try {
    return localStorage.getItem(KEY) !== 'off'
  } catch {
    return true
  }
}

export function setHapticsEnabled(on: boolean): void {
  try {
    if (on) localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, 'off')
  } catch {
    // Storage is closed: the haptics stay on.
  }
}

// One drawing-buffer cap for every 3D scene. Phones report a devicePixelRatio of 3, which would
// triple the pixels each frame fills; 1.5 keeps the pitch sharp and the frame time down (#775).
export const MAX_PIXEL_RATIO = 1.5

export function cappedPixelRatio(devicePixelRatio: number | undefined = typeof window === 'undefined' ? 1 : window.devicePixelRatio): number {
  const ratio = devicePixelRatio && Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1
  return Math.min(ratio, MAX_PIXEL_RATIO)
}

// Separate opt-in for the experimental Manager broadcast. Production stays on radio.
export const MATCH_3D_ENABLED = import.meta.env.DEV && import.meta.env.VITE_MATCH_3D === '1'

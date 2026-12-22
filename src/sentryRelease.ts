// One name for a build in Sentry: the client tags its events with it and the Vite plugin uploads the
// source maps under it, so both must come from here.
export function sentryRelease(buildSha: string): string {
  return `38-0@${buildSha || 'unknown'}`
}

// A browser without WebGL stays without it while the page is open: once a match finds none, later
// matches open on radio with 3D off and say why, instead of trying again and reporting the same
// fallback each match. A reload checks again. Renderer and context-lost failures are left to their
// own match.
let missing = false

export function webglKnownMissing(): boolean {
  return missing
}

export function rememberMissingWebGL() {
  missing = true
}

/** Forgets that this page found no WebGL, as a reload does. For tests. */
export function forgetMissingWebGL() {
  missing = false
}

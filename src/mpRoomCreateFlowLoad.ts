// The lazy door to src/mpRoomCreateFlow.ts: the screen loads the record of mp-api requests (and the
// client of Durable Object rooms behind it) only when a create goes through it (src/mpRoomRoute.ts,
// mpRoomCreateUsesRecord). With the switch off and no mark nothing of it is in the page.
export function loadMpRoomCreateFlow(): Promise<typeof import('./mpRoomCreateFlow')> {
  return import('./mpRoomCreateFlow')
}

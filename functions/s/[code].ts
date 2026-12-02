// Short room invite document: /s/<code>. It serves the app shell with a preview of the room.
// The app treats /s/<code> as /multi/<code>?via=invite (src/App.tsx).
// Rationale, bindings and cache policy: functions/_share-document.ts.
// Requires "/s/*" in public/_routes.json `include` so this function runs.
import { onRoomLinkRequest } from '../_share-document'

export const onRequest = onRoomLinkRequest

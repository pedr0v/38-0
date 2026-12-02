// Short challenge link document: /d/<id>. It serves the app shell with a preview of the result.
// Rationale, bindings and cache policy: functions/_share-document.ts.
// Requires "/d/*" in public/_routes.json `include` so this function runs.
import { onChallengeLinkRequest } from '../_share-document'

export const onRequest = onChallengeLinkRequest

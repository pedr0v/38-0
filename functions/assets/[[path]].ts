// Anti-cache-poisoning guard for /assets/*: a missing hashed asset must answer 404 + no-store,
// never the SPA index.html with 200 (which the immutable /assets/* header rule would let the edge
// cache under the .js URL). Full rationale and incident history in functions/_asset-guard.ts.
// Requires "/assets/*" in public/_routes.json `include` so this function actually runs.
import { guardStaticAsset } from '../_asset-guard'

export const onRequest: PagesFunction = guardStaticAsset

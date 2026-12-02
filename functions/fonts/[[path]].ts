// Same guard as /assets/*: /fonts/* is cached at the edge too (max-age=86400 +
// stale-while-revalidate=604800 in public/_headers), so a missing font hitting the SPA fallback
// would poison the URL with HTML for up to a day (plus a week of stale revalidates). Full
// rationale in functions/_asset-guard.ts. Requires "/fonts/*" in public/_routes.json `include`.
import { guardStaticAsset } from '../_asset-guard'

export const onRequest: PagesFunction = guardStaticAsset

// Bindings and variables of the mp-api Worker (workers/mp-api/wrangler.jsonc).
//
// Every binding is optional in the type: the unit tests call the handler with a bare object, and a
// missing binding must degrade (no flags, no metrics, no rate limit), never throw.
import type { SentryEnv } from '../../shared/src/sentry.ts'

export interface Env extends SentryEnv {
  /** 'dev' (wrangler dev and tests), 'staging' or 'production'. */
  MP_ENV?: string
  /**
   * Public URL of the Supabase project (https://<ref>.supabase.co). Not in git, like the front end's
   * VITE_SUPABASE_URL: `npm run mp:deploy` passes it. Without it no JWT is accepted.
   */
  SUPABASE_URL?: string
  /** Extra browser origins for CORS, comma separated (staging and local pages). */
  ALLOWED_ORIGINS?: string
  /** Kill switch: '1' answers 503 on every route except /v1/probe. */
  MP_API_DISABLED?: string
  /** Kill switch: '1' ignores the flag store, so every flag reads as its default (legacy runtime). */
  MP_FORCE_LEGACY?: string
  /** Flag store (decision 10 of docs/multiplayer-refactor-plan.md). */
  FLAGS?: KVNamespace
  /** Analytics Engine dataset `mp_metrics`. */
  METRICS?: AnalyticsEngineDataset
  /** Workers Rate Limiting binding, keyed by client IP. */
  IP_LIMIT?: RateLimit
  /**
   * Hyperdrive config that connects as mp_api_reader (migration 0243). Not in wrangler.jsonc until
   * the first deploy of the read API creates it; without it the read routes answer 503.
   */
  HYPERDRIVE?: Hyperdrive
  /**
   * Hyperdrive config that connects as mp_api_writer (migration 0246): the effect sink of the rooms
   * (roomEffects.ts). Not in wrangler.jsonc until the rollout of the sink creates it; without it
   * every effect is answered `retry` (`db-unavailable`) and waits in the room's outbox.
   */
  HYPERDRIVE_WRITER?: Hyperdrive
  /**
   * The rooms: RoomDO of mp-rooms (`script_name` per environment in wrangler.jsonc). Without it the
   * WebSocket route answers 503 `room-runtime-unavailable`.
   */
  ROOMS?: DurableObjectNamespace
  /**
   * HMAC key of room tickets (mpCore/roomTicket.ts), a Worker secret that mp-rooms holds too. Never
   * in git or in a log. Missing or under 32 characters: the ticket route answers 503.
   */
  MP_TICKET_SECRET?: string
  /** Rate limit of the room routes (ticket and WebSocket), keyed by client IP. */
  ROOM_IP_LIMIT?: RateLimit
  /** Rate limit of GET /v1/client-flags, keyed by client IP (apart from IP_LIMIT). */
  FLAGS_IP_LIMIT?: RateLimit
  /** Rate limit of the ticket route, keyed by account. */
  TICKET_LIMIT?: RateLimit
  /** Rate limit of the create route (`POST /v1/rooms`), keyed by account. */
  CREATE_LIMIT?: RateLimit
}

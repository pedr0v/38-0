import { addEmailRefToBroadcastPayload } from './emailLinks.ts'
import {
  EMAIL_DEFAULT_SENDER_DOMAIN,
  EMAIL_REPLY_TO,
  EMAIL_SENDER_LANGUAGES,
  EMAIL_SENDER_NAME,
  emailMarketingSender,
  emailSenderDomain,
  type EmailSenderLanguage,
} from './emailSender.ts'
import { deriveEmailSendUuid, signEmailUnsubscribeToken } from './emailTokens.ts'
import { escapeEmailHtml } from './emailTemplates.ts'
import { isReservedEmailAddress } from './emailReservedAddress.ts'
import { emailUnsubscribeLinks } from './emailUnsubscribe.ts'

export const AUTH_PAGE_SIZE = 500
export const LOOKUP_CHUNK_SIZE = 150
export const RESEND_BATCH_SIZE = 100
export const BATCH_DELAY_MS = 600
export const MAX_SEND_RUNTIME_MS = 40_000
export const RESEND_REQUEST_TIMEOUT_MS = 10_000
/**
 * How long after the start of the call a batch the provider refused (HTTP 422) may still be sent
 * again in parts. Past MAX_SEND_RUNTIME_MS on purpose: that batch is claimed already, and a
 * recipient left out here is `failed` for good. Parts only start with a full request window
 * left, keeping time for bookkeeping before the 90 s the send script waits for an answer.
 */
export const RECIPIENT_ISOLATION_DEADLINE_MS = 70_000
/**
 * The parts of a refused batch the provider may refuse before it accepts one: its 2 halves, its 4
 * quarters and its 8 eighths. A batch refused that far, with a refused address in every eighth of
 * it or with an email the provider refuses whoever it goes to, fails whole.
 */
export const RECIPIENT_ISOLATION_PROBE_LIMIT = 14
/** The start of `last_error` of a recipient the provider refused alone: no email went to it. */
export const PROVIDER_REFUSED_RECIPIENT_ERROR = 'provider-refused-recipient'
/** The start of `last_error` of a recipient whose part of a refused batch was never sent. */
export const RECIPIENT_NOT_ATTEMPTED_ERROR = 'not-attempted'

const RESEND_BATCH_API = 'https://api.resend.com/emails/batch'
const MAX_CAMPAIGN_LENGTH = 120
const MAX_FROM_LENGTH = 320
const MAX_SUBJECT_LENGTH = 200
const MAX_PREVIEW_LENGTH = 300
const MAX_BLOCKS = 60
const MAX_PARTS_PER_BLOCK = 20
const MAX_PART_LENGTH = 4_000

export const EMAIL_BROADCAST_AUDIENCES = [
  'all',
  'members',
  'non-members',
  'non-members-30d',
  'active-30d',
  'active-90d',
  'active-30d-non-members',
] as const

/**
 * The audiences that reach the whole base, active or not. The engine refuses them, dry run
 * included, unless the function runs with ALLOW_FULL_BASE_BROADCAST=true (email review of
 * 18/11/2026: each 30k send put the login code at risk and brought no player back).
 */
export const FULL_BASE_BROADCAST_AUDIENCES: readonly string[] = ['all', 'non-members']
export const FULL_BASE_BROADCAST_FLAG = 'ALLOW_FULL_BASE_BROADCAST'

export function isFullBaseBroadcastAllowed(flagValue: string | null | undefined): boolean {
  return (flagValue ?? '').trim().toLowerCase() === 'true'
}
export const ACCOUNT_NOTICE_AUDIENCE_PREFIX = 'account-notice:'
export const BENEFITS_VIEWERS_AUDIENCE_PREFIX = 'benefits-viewers:'
export type EmailBroadcastAudience =
  | typeof EMAIL_BROADCAST_AUDIENCES[number]
  | `${typeof ACCOUNT_NOTICE_AUDIENCE_PREFIX}${string}`
  | `${typeof BENEFITS_VIEWERS_AUDIENCE_PREFIX}${string}`

// The notice key format of public.account_notices (0183).
const ACCOUNT_NOTICE_AUDIENCE = /^account-notice:[a-z0-9][a-z0-9._-]{0,99}$/
// A campaign id: the format and the length validatedCampaign() accepts.
const BENEFITS_VIEWERS_AUDIENCE = /^benefits-viewers:[a-z0-9][a-z0-9._-]{0,119}$/

/** The languages a payload can be written in. With one, only the accounts of that language get it. */
export const EMAIL_BROADCAST_LANGUAGES = EMAIL_SENDER_LANGUAGES
export type EmailBroadcastLanguage = EmailSenderLanguage

/**
 * Named server-side audience selectors. Request payloads never become SQL. Every audience keeps
 * only accounts with a confirmed email address, and every named audience drops school addresses
 * (public.email_is_school_address, migration 0192):
 * - all: every account. Locked: see FULL_BASE_BROADCAST_AUDIENCES.
 * - members: accounts that are members now (public.is_member).
 * - non-members: accounts that are not members now, including a missing profile. Locked.
 * - non-members-30d: the non-members subset created in the last 30 days.
 * - active-30d / active-90d: accounts that played in the last 30 / 90 days (a Daily Challenge
 *   result, a multiplayer result or a trophy room save), members or not.
 * - active-30d-non-members: active-30d without the accounts that are members now.
 * - benefits-viewers:<campaign>: the accounts that were sent <campaign>, are still not members and
 *   opened the membership page in the last 7 days (a visit from that email or a membership call
 *   clicked in the game). The audience of a reminder of <campaign> (migration 0201).
 * - account-notice:<key>: the accounts a migration listed for that account notice
 *   (public.account_notices), whether or not they have seen it. The request names the notice,
 *   never the accounts. An account notice still reaches a school address.
 */
export function isEmailBroadcastAudience(value: unknown): value is EmailBroadcastAudience {
  return typeof value === 'string' && (
    (EMAIL_BROADCAST_AUDIENCES as readonly string[]).includes(value) ||
    ACCOUNT_NOTICE_AUDIENCE.test(value) ||
    BENEFITS_VIEWERS_AUDIENCE.test(value)
  )
}

export interface EmailBroadcastTextPart {
  text: string
  bold?: boolean
  href?: string
}

export type EmailBroadcastBlock =
  | {
    type: 'paragraph'
    parts: EmailBroadcastTextPart[]
    style?: 'body' | 'contact'
  }
  | { type: 'cta' }

export interface EmailBroadcastPayload {
  campaign: string
  /**
   * `38-0 <address>` on the sending domain of the function. Leave it out: the engine then sends
   * from that domain (EMAIL_MARKETING_DOMAIN), with the address of the payload's language.
   */
  from?: string
  /**
   * The language the payload is written in. With it, the audience keeps only the accounts of that
   * language, and the unsubscribe link and footer follow it. Without it, the payload goes to every
   * account of the audience, with the Portuguese unsubscribe page.
   */
  language?: EmailBroadcastLanguage
  subject: string
  previewText?: string
  template?: { html: string; text: string }
  blocks: EmailBroadcastBlock[]
  cta: {
    label: string
    url: string
  }
  audience: EmailBroadcastAudience
  dryRun: boolean
  page: number
}

export interface AuthUserLite {
  id: string
  email: string | null
  createdAt: string
}

export interface Recipient {
  userId: string
  email: string
  /** The id of this recipient's email_sends row. The engine sets it before the claim. */
  sendId?: string
  /** The `email_ref` token of this recipient's links (email_sends.attribution_token). */
  attributionToken?: string
}

/** The measurement version of a send whose links carry the token (public.email_funnel_report). */
export const EMAIL_BROADCAST_FUNNEL_VERSION = 'v2'

export interface RecipientPlan {
  pageUsers: number
  emailableUsers: number
  suppressed: number
  alreadySent: number
  /**
   * Addresses no email can go to (`emailReservedAddress.ts`): a reserved domain or a test address
   * of the provider. Never claimed, never sent: one of them fails the whole provider batch.
   */
  reservedAddress: number
  recipients: Recipient[]
}

export interface AuthUserPage {
  users: AuthUserLite[]
  hasMore: boolean
}

export interface RecipientState {
  suppressedUsers: Set<string>
  recordedUsers: Set<string>
}

export interface EmailBroadcastStore {
  campaignState: (
    campaign: string,
    payloadHash: string,
    register: boolean,
  ) => Promise<'matched' | 'registered' | 'unregistered' | 'mismatch'>
  audiencePage: (
    audience: EmailBroadcastAudience,
    page: number,
    pageSize: number,
    language?: EmailBroadcastLanguage,
  ) => Promise<AuthUserPage>
  recipientState: (userIds: string[], campaign: string) => Promise<RecipientState>
  claimRecipients: (
    recipients: Recipient[],
    campaign: string,
    claimedAt: string,
  ) => Promise<Recipient[]>
  /** `providerMessageIds` is parallel to `recipients`: the provider id of each one's email. */
  markRecipientsSent: (
    recipients: Recipient[],
    campaign: string,
    sentAt: string,
    providerMessageIds?: (string | null)[],
  ) => Promise<void>
  markRecipientsFailed: (
    recipients: Recipient[],
    campaign: string,
    error: string,
  ) => Promise<void>
}

interface QueryError {
  code?: string
  message?: string
}

interface QueryResult {
  data: unknown
  error: QueryError | null
}

interface QueryBuilder extends PromiseLike<QueryResult> {
  select: (columns: string) => QueryBuilder
  eq: (column: string, value: unknown) => QueryBuilder
  in: (column: string, values: string[]) => QueryBuilder
  order: (column: string, options: { ascending: boolean }) => QueryBuilder
  upsert: (
    values: Record<string, unknown>[],
    options: { onConflict: string; ignoreDuplicates: boolean },
  ) => QueryBuilder
  update: (values: Record<string, unknown>) => QueryBuilder
}

export interface EmailBroadcastAdminClient {
  rpc: (name: string, args: Record<string, unknown>) => PromiseLike<QueryResult>
  from: (table: string) => QueryBuilder
}

interface BatchEmail {
  from: string
  to: string[]
  reply_to: string
  subject: string
  html: string
  text: string
  headers: Record<string, string>
  tags: { name: string; value: string }[]
}

interface SendBatchResult {
  ok: boolean
  status: number
  data: unknown
  error?: string
}

export interface EmailBroadcastRuntime {
  apiKey: string
  unsubscribeSecret: string
  supabaseUrl: string
  now: () => number
  sleep: (ms: number) => Promise<void>
  fetch: (input: string, init: RequestInit) => Promise<Response>
  signUnsubscribeToken: typeof signEmailUnsubscribeToken
}

export interface EmailBroadcastExecution {
  status: number
  body: Record<string, unknown>
}

export class EmailBroadcastValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EmailBroadcastValidationError'
  }
}

type Row = Record<string, unknown>

function record(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {}
}

function trimmedText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function assertOnlyKeys(row: Row, allowed: readonly string[], label: string): void {
  const unknownKey = Object.keys(row).find((key) => !allowed.includes(key))
  if (unknownKey) throw new EmailBroadcastValidationError(`unknown-${label}-field:${unknownKey}`)
}

function boundedText(
  value: unknown,
  label: string,
  maxLength: number,
  options: { preserveWhitespace?: boolean; singleLine?: boolean } = {},
): string {
  const text = typeof value === 'string' ? value : ''
  if (!text.trim()) throw new EmailBroadcastValidationError(`invalid-${label}`)
  if (text.length > maxLength) throw new EmailBroadcastValidationError(`${label}-too-long`)
  if (options.singleLine && /[\r\n]/.test(text)) {
    throw new EmailBroadcastValidationError(`invalid-${label}`)
  }
  return options.preserveWhitespace ? text : text.trim()
}

function validatedUrl(value: unknown, label: string, protocols: readonly string[]): string {
  const raw = boundedText(value, label, 2_048, { singleLine: true })
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new EmailBroadcastValidationError(`invalid-${label}`)
  }
  if (!protocols.includes(url.protocol)) {
    throw new EmailBroadcastValidationError(`invalid-${label}-protocol`)
  }
  return url.toString()
}

function validatedFrom(value: unknown): string {
  const from = boundedText(value, 'from', MAX_FROM_LENGTH, { singleLine: true })
  const bracketed = from.match(/<([^<>]+)>$/)?.[1]
  const address = bracketed ?? from
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(address)) {
    throw new EmailBroadcastValidationError('invalid-from')
  }
  // One sender name for every email: a new name is a new sender for the mailbox provider.
  if (from !== `${EMAIL_SENDER_NAME} <${address}>`) {
    throw new EmailBroadcastValidationError('invalid-from-name')
  }
  return from
}

function validatedCampaign(value: unknown): string {
  const campaign = boundedText(value, 'campaign', MAX_CAMPAIGN_LENGTH, { singleLine: true })
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(campaign)) {
    throw new EmailBroadcastValidationError('invalid-campaign')
  }
  return campaign
}

function validatedPage(value: unknown): number {
  if (value === undefined) return 1
  if (!Number.isInteger(value) || Number(value) < 1 || Number(value) > 2_147_483_647) {
    throw new EmailBroadcastValidationError('invalid-page')
  }
  return Number(value)
}

function validatedPart(value: unknown): EmailBroadcastTextPart {
  const part = record(value)
  assertOnlyKeys(part, ['text', 'bold', 'href'], 'block-part')
  const text = boundedText(part.text, 'block-text', MAX_PART_LENGTH, { preserveWhitespace: true })
  if (part.bold !== undefined && typeof part.bold !== 'boolean') {
    throw new EmailBroadcastValidationError('invalid-block-bold')
  }
  const href = part.href === undefined
    ? undefined
    : validatedUrl(part.href, 'block-href', ['https:', 'mailto:'])
  return {
    text,
    ...(part.bold === true ? { bold: true } : {}),
    ...(href ? { href } : {}),
  }
}

function validatedBlock(value: unknown): EmailBroadcastBlock {
  const block = record(value)
  const type = trimmedText(block.type)
  if (type === 'cta') {
    assertOnlyKeys(block, ['type'], 'block')
    return { type: 'cta' }
  }
  if (type !== 'paragraph') throw new EmailBroadcastValidationError('invalid-block-type')
  assertOnlyKeys(block, ['type', 'parts', 'style'], 'block')
  if (!Array.isArray(block.parts) || block.parts.length < 1 || block.parts.length > MAX_PARTS_PER_BLOCK) {
    throw new EmailBroadcastValidationError('invalid-block-parts')
  }
  if (block.style !== undefined && block.style !== 'body' && block.style !== 'contact') {
    throw new EmailBroadcastValidationError('invalid-block-style')
  }
  return {
    type: 'paragraph',
    parts: block.parts.map(validatedPart),
    ...(block.style === 'contact' ? { style: 'contact' as const } : {}),
  }
}

export function parseEmailBroadcastPayload(value: unknown): EmailBroadcastPayload {
  const body = record(value)
  assertOnlyKeys(
    body,
    ['campaign', 'from', 'language', 'subject', 'previewText', 'blocks', 'cta', 'audience', 'dryRun', 'page', 'template'],
    'payload',
  )
  if (!isEmailBroadcastAudience(body.audience)) {
    throw new EmailBroadcastValidationError('invalid-audience')
  }
  if (body.dryRun !== undefined && typeof body.dryRun !== 'boolean') {
    throw new EmailBroadcastValidationError('invalid-dry-run')
  }
  if (body.language !== undefined && !(EMAIL_BROADCAST_LANGUAGES as readonly unknown[]).includes(body.language)) {
    throw new EmailBroadcastValidationError('invalid-language')
  }
  const language = body.language as EmailBroadcastLanguage | undefined
  if (!Array.isArray(body.blocks) || body.blocks.length < 1 || body.blocks.length > MAX_BLOCKS) {
    throw new EmailBroadcastValidationError('invalid-blocks')
  }
  const blocks = body.blocks.map(validatedBlock)
  if (blocks.filter((block) => block.type === 'cta').length !== 1) {
    throw new EmailBroadcastValidationError('exactly-one-cta-block-required')
  }

  const cta = record(body.cta)
  assertOnlyKeys(cta, ['label', 'url'], 'cta')
  const previewText = body.previewText === undefined
    ? undefined
    : boundedText(body.previewText, 'preview-text', MAX_PREVIEW_LENGTH)

  let template: EmailBroadcastPayload['template']
  if (body.template !== undefined) {
    const value = record(body.template)
    assertOnlyKeys(value, ['html', 'text'], 'template')
    const html = boundedText(value.html, 'template-html', 100_000)
    const text = boundedText(value.text, 'template-text', 30_000)
    if (!html.includes('href="{{unsubscribe_url}}"') || !text.includes('{{unsubscribe_url}}')) {
      throw new EmailBroadcastValidationError('template-unsubscribe-required')
    }
    if (/{{(?!unsubscribe_url}})[^}]*}}/.test(html + text)) {
      throw new EmailBroadcastValidationError('unresolved-template-placeholder')
    }
    for (const image of html.matchAll(/<img\b[^>]*\bsrc\s*=\s*["']([^"']*)["']/gi)) {
      validatedUrl(image[1], 'template-image', ['https:'])
    }
    template = { html, text }
  }

  return {
    ...(template ? { template } : {}),
    campaign: validatedCampaign(body.campaign),
    ...(body.from !== undefined ? { from: validatedFrom(body.from) } : {}),
    ...(language ? { language } : {}),
    subject: boundedText(body.subject, 'subject', MAX_SUBJECT_LENGTH, { singleLine: true }),
    ...(previewText ? { previewText } : {}),
    blocks,
    cta: {
      label: boundedText(cta.label, 'cta-label', 160, { singleLine: true }),
      url: validatedUrl(cta.url, 'cta-url', ['https:']),
    },
    audience: body.audience,
    // A missing flag is deliberately a dry run. Sending must always be explicit because
    // an accidental broadcast is irreversible and reaches the real user base.
    dryRun: body.dryRun !== false,
    page: validatedPage(body.page),
  }
}

export function parseLegacyBroadcastPage(url: URL): number {
  const raw = url.searchParams.get('page')
  if (raw === null) return 1
  if (!/^[1-9]\d*$/.test(raw)) throw new EmailBroadcastValidationError('invalid-page')
  return validatedPage(Number(raw))
}

function inlineHtml(parts: EmailBroadcastTextPart[]): string {
  return parts.map((part) => {
    let value = escapeEmailHtml(part.text)
    if (part.href) value = `<a href="${escapeEmailHtml(part.href)}">${value}</a>`
    if (part.bold) value = `<strong>${value}</strong>`
    return value
  }).join('')
}

/** The unsubscribe line of an email built from blocks. A template brings its own. */
const UNSUBSCRIBE_FOOTER: Record<EmailBroadcastLanguage, { lead: string; link: string }> = {
  pt: { lead: 'Se você desejar cancelar nossa newsletter, clique', link: 'aqui' },
  en: { lead: 'To unsubscribe from our newsletter, click', link: 'here' },
  es: { lead: 'Si deseas cancelar nuestra newsletter, haz clic', link: 'aquí' },
}

export function renderEmailBroadcast(
  payload: EmailBroadcastPayload,
  unsubscribeUrl: string,
): { html: string; text: string } {
  if (payload.template) {
    return {
      html: payload.template.html.replaceAll('{{unsubscribe_url}}', escapeEmailHtml(unsubscribeUrl)),
      text: payload.template.text.replaceAll('{{unsubscribe_url}}', unsubscribeUrl),
    }
  }
  const htmlBlocks = payload.blocks.map((block) => {
    if (block.type === 'cta') {
      return `<p style="font-size:22px;font-weight:bold;"><a href="${escapeEmailHtml(payload.cta.url)}">${
        escapeEmailHtml(payload.cta.label)
      }</a></p>`
    }
    const style = block.style === 'contact' ? ' style="font-style:italic;font-size:13px;"' : ''
    return `<p${style}>${inlineHtml(block.parts)}</p>`
  }).join('\n    ')
  const preview = payload.previewText
    ? `\n    <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${
      escapeEmailHtml(payload.previewText)
    }</div>`
    : ''
  const escapedUnsubscribeUrl = escapeEmailHtml(unsubscribeUrl)
  const footer = UNSUBSCRIBE_FOOTER[payload.language ?? 'pt']
  const html = `<!doctype html>
<html>
  <body style="margin:0;padding:16px;background:#ffffff;color:#222222;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;">${preview}
    ${htmlBlocks}
    <p style="text-align:center;color:#888888;font-size:12px;margin-top:28px;">${footer.lead} <a href="${escapedUnsubscribeUrl}" style="color:#888888;">${footer.link}</a>.</p>
  </body>
</html>`

  const text = [
    ...payload.blocks.map((block) => {
      if (block.type === 'cta') return `${payload.cta.label}: ${payload.cta.url}`
      return block.parts.map((part) => part.text).join('')
    }),
    `${footer.lead} ${footer.link}: ${unsubscribeUrl}`,
  ].join('\n\n')

  return { html, text }
}

function userOrder(a: AuthUserLite, b: AuthUserLite): number {
  const created = a.createdAt.localeCompare(b.createdAt)
  return created !== 0 ? created : a.id.localeCompare(b.id)
}

export function planEmailBroadcastRecipients(
  users: AuthUserLite[],
  suppressedUsers: Set<string>,
  recordedUsers: Set<string>,
): RecipientPlan {
  const plan: RecipientPlan = {
    pageUsers: users.length,
    emailableUsers: 0,
    suppressed: 0,
    alreadySent: 0,
    reservedAddress: 0,
    recipients: [],
  }
  for (const user of [...users].sort(userOrder)) {
    if (!user.email) continue
    plan.emailableUsers += 1
    const suppressed = suppressedUsers.has(user.id)
    const alreadySent = recordedUsers.has(user.id)
    // WHY: the provider refuses the whole batch for one of these (HTTP 422), and the engine marks
    // every recipient of a refused batch `failed`. The dry run and the send share this plan, so the
    // approved count already leaves them out.
    const reserved = isReservedEmailAddress(user.email)
    if (suppressed) plan.suppressed += 1
    if (alreadySent) plan.alreadySent += 1
    if (reserved) plan.reservedAddress += 1
    if (!suppressed && !alreadySent && !reserved) {
      plan.recipients.push({ userId: user.id, email: user.email })
    }
  }
  return plan
}

export function chunkEmailBroadcastItems<T>(items: T[], size: number): T[][] {
  if (!Number.isInteger(size) || size < 1) throw new Error('invalid-chunk-size')
  const chunks: T[][] = []
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size))
  }
  return chunks
}

export function emailSendDedupePayload(
  recipients: Recipient[],
  campaign: string,
  claimedAt: string,
): Record<string, unknown>[] {
  return recipients.map((recipient) => ({
    user_id: recipient.userId,
    campaign,
    status: 'pending',
    claimed_at: claimedAt,
    attempts: 1,
    last_error: null,
    // The row is born with the id the email's `send_id` tag carries and the token its links carry.
    ...(recipient.sendId && recipient.attributionToken
      ? {
        id: recipient.sendId,
        attribution_token: recipient.attributionToken,
        funnel_version: EMAIL_BROADCAST_FUNNEL_VERSION,
      }
      : {}),
  }))
}

function queryRows(result: QueryResult, label: string): Row[] {
  if (result.error) {
    throw new Error(`${label}:${result.error.message ?? result.error.code ?? 'query-failed'}`)
  }
  return Array.isArray(result.data) ? result.data.map(record) : []
}

function userIdSet(rows: Row[]): Set<string> {
  return new Set(rows.map((row) => trimmedText(row.user_id)).filter((id): id is string => !!id))
}

export function createEmailBroadcastStore(admin: EmailBroadcastAdminClient): EmailBroadcastStore {
  return {
    async campaignState(campaign, payloadHash, register) {
      const result = await admin.rpc('ensure_email_broadcast_campaign', {
        p_campaign: campaign,
        p_payload_hash: payloadHash,
        p_register: register,
      })
      if (result.error) {
        throw new Error(
          `email-broadcast-campaign:${result.error.message ?? result.error.code ?? 'query-failed'}`,
        )
      }
      const state = trimmedText(result.data)
      if (state !== 'matched' && state !== 'registered' && state !== 'unregistered' && state !== 'mismatch') {
        throw new Error('email-broadcast-campaign:invalid-state')
      }
      return state
    },

    async audiencePage(audience, page, pageSize, language) {
      const result = await admin.rpc('email_broadcast_audience_page', {
        p_audience: audience,
        p_page: page,
        p_page_size: pageSize,
        // Named only when the payload has a language: a payload without one reads the audience
        // as before, also on a database that has not got migration 0201 yet.
        ...(language ? { p_language: language } : {}),
      })
      const rows = queryRows(result, 'email-broadcast-audience')
      const hasMore = rows.length > pageSize
      const users: AuthUserLite[] = []
      for (const row of rows.slice(0, pageSize)) {
        const id = trimmedText(row.user_id)
        if (!id) continue
        users.push({
          id,
          email: trimmedText(row.email),
          createdAt: trimmedText(row.created_at) ?? '',
        })
      }
      return { users, hasMore }
    },

    async recipientState(userIds, campaign) {
      const suppressedUsers = new Set<string>()
      const recordedUsers = new Set<string>()
      const uniqueUserIds = [...new Set(userIds)].sort()
      for (const chunk of chunkEmailBroadcastItems(uniqueUserIds, LOOKUP_CHUNK_SIZE)) {
        const [suppressions, sends] = await Promise.all([
          admin.from('email_suppressions')
            .select('user_id')
            .in('user_id', chunk)
            // WHY: explicit ordering prevents paged/chunked reads from silently changing
            // membership between calls if this query is later given a range.
            .order('user_id', { ascending: true }),
          admin.from('email_sends')
            .select('user_id')
            .eq('campaign', campaign)
            .in('user_id', chunk)
            .order('user_id', { ascending: true }),
        ])
        for (const userId of userIdSet(queryRows(suppressions, 'email_suppressions'))) {
          suppressedUsers.add(userId)
        }
        // Any existing row is a claim for this immutable campaign, regardless of status.
        // WHY: retrying an uncertain provider result can mail a real person twice.
        for (const userId of userIdSet(queryRows(sends, 'email_sends'))) {
          recordedUsers.add(userId)
        }
      }
      return { suppressedUsers, recordedUsers }
    },

    async claimRecipients(recipients, campaign, claimedAt) {
      if (!recipients.length) return []
      const result = await admin.from('email_sends')
        .upsert(
          emailSendDedupePayload(recipients, campaign, claimedAt),
          { onConflict: 'user_id,campaign', ignoreDuplicates: true },
        )
        .select('user_id')
      const claimedIds = userIdSet(queryRows(result, 'email_sends-claim'))
      return recipients.filter((recipient) => claimedIds.has(recipient.userId))
    },

    async markRecipientsSent(recipients, campaign, sentAt, providerMessageIds) {
      if (!recipients.length) return
      const completed = await admin.rpc('complete_email_broadcast_batch', {
        p_campaign: campaign,
        p_user_ids: recipients.map((recipient) => recipient.userId),
        p_provider_message_ids: recipients.map((_, index) => providerMessageIds?.[index] ?? null),
        p_sent_at: sentAt,
      })
      if (!completed.error) return
      // The emails are out. If the function is not there yet (functions deployed before migration
      // 0195), complete the sends the old way, without the provider ids, instead of leaving them
      // pending.
      const missingFunction = completed.error.code === 'PGRST202' || completed.error.code === '42883'
      if (!missingFunction) {
        throw new Error(
          `email_sends-complete:${completed.error.message ?? completed.error.code ?? 'query-failed'}`,
        )
      }
      console.warn('[email-broadcast] complete_email_broadcast_batch is missing; provider ids not stored')
      const result = await admin.from('email_sends')
        .update({
          status: 'sent',
          sent_at: sentAt,
          claimed_at: null,
          last_error: null,
        })
        .eq('campaign', campaign)
        .in('user_id', recipients.map((recipient) => recipient.userId))
        .eq('status', 'pending')
      queryRows(result, 'email_sends-complete')
    },

    async markRecipientsFailed(recipients, campaign, error) {
      if (!recipients.length) return
      const result = await admin.from('email_sends')
        .update({
          status: 'failed',
          claimed_at: null,
          last_error: error.slice(0, 2_000),
        })
        .eq('campaign', campaign)
        .in('user_id', recipients.map((recipient) => recipient.userId))
        .eq('status', 'pending')
      queryRows(result, 'email_sends-fail')
    },
  }
}

function canonicalCampaignContent(payload: EmailBroadcastPayload): string {
  // A payload without `from` or `language` leaves the key out, so the hash of every campaign sent
  // before those two became optional stays what it was.
  return JSON.stringify({
    campaign: payload.campaign,
    from: payload.from,
    ...(payload.language ? { language: payload.language } : {}),
    subject: payload.subject,
    previewText: payload.previewText ?? null,
    blocks: payload.blocks,
    cta: payload.cta,
    audience: payload.audience,
    ...(payload.template ? { template: payload.template } : {}),
  })
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value)
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export async function emailBroadcastPayloadHash(payload: EmailBroadcastPayload): Promise<string> {
  return sha256Hex(canonicalCampaignContent(payload))
}

function requiredRuntimeEnv(name: string): string {
  const value = Deno.env.get(name)
  if (!value) throw new Error(`missing-${name.toLowerCase().replaceAll('_', '-')}`)
  return value
}

function defaultRuntime(): EmailBroadcastRuntime {
  const broadcastApiKey = Deno.env.get('RESEND_BROADCAST_API_KEY')?.trim()
  return {
    apiKey: broadcastApiKey || requiredRuntimeEnv('RESEND_API_KEY'),
    unsubscribeSecret: requiredRuntimeEnv('EMAIL_UNSUB_SECRET'),
    supabaseUrl: requiredRuntimeEnv('SUPABASE_URL'),
    now: () => Date.now(),
    sleep: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    fetch: (input, init) => fetch(input, init),
    signUnsubscribeToken: signEmailUnsubscribeToken,
  }
}

async function responsePayload(response: Response): Promise<unknown> {
  const raw = await response.text()
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

/**
 * A provider message without the addresses it may quote: it is stored in `last_error`, logged and
 * answered to the caller, and a refusal can name the `to` it refuses.
 */
export function withoutEmailAddresses(text: string): string {
  return text.replace(/[^\s<>()[\]"'`,;:\\]+@[^\s<>()[\]"'`,;:\\]+/g, '[address]')
}

function withoutEmailAddressesDeep(value: unknown): unknown {
  if (typeof value === 'string') return withoutEmailAddresses(value)
  if (Array.isArray(value)) return value.map(withoutEmailAddressesDeep)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Row).map(([key, entry]) => [key, withoutEmailAddressesDeep(entry)]),
    )
  }
  return value
}

function providerError(data: unknown): string {
  if (typeof data === 'string' && data.trim()) return withoutEmailAddresses(data)
  const row = record(data)
  return withoutEmailAddresses(trimmedText(row.message) ?? trimmedText(row.error) ?? JSON.stringify(data))
}

async function sendResendBatch(
  runtime: EmailBroadcastRuntime,
  batch: BatchEmail[],
  idempotencyKey: string,
): Promise<SendBatchResult> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), RESEND_REQUEST_TIMEOUT_MS)
  try {
    const response = await runtime.fetch(RESEND_BATCH_API, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${runtime.apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify(batch),
      signal: controller.signal,
    })
    const data = await responsePayload(response)
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        data: withoutEmailAddressesDeep(data),
        error: providerError(data),
      }
    }
    return { ok: true, status: response.status, data }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      ok: false,
      status: controller.signal.aborted ? 504 : 502,
      data: null,
      error: controller.signal.aborted ? 'resend-timeout' : message,
    }
  } finally {
    clearTimeout(timeout)
  }
}

async function batchIdempotencyKey(campaign: string, recipients: Recipient[]): Promise<string> {
  const ids = recipients.map((recipient) => recipient.userId).join(',')
  return `${campaign}/${(await sha256Hex(ids)).slice(0, 32)}`
}

/** The recipients with the id and the token of their send, both derived from the secret. */
async function trackedRecipients(
  campaign: string,
  recipients: Recipient[],
  secret: string,
): Promise<Recipient[]> {
  return await Promise.all(recipients.map(async (recipient) => ({
    ...recipient,
    sendId: await deriveEmailSendUuid(secret, 'send-id', campaign, recipient.userId),
    attributionToken: await deriveEmailSendUuid(secret, 'attribution-token', campaign, recipient.userId),
  })))
}

async function batchEmails(
  payload: EmailBroadcastPayload,
  recipients: Recipient[],
  runtime: EmailBroadcastRuntime,
  sender: string,
): Promise<Map<string, BatchEmail>> {
  const entries = await Promise.all(recipients.map(async (recipient) => {
    const token = await runtime.signUnsubscribeToken(
      recipient.userId,
      payload.campaign,
      runtime.unsubscribeSecret,
    )
    const unsubscribe = emailUnsubscribeLinks(runtime.supabaseUrl, token, payload.language ?? 'pt')
    const tracked = recipient.attributionToken
      ? addEmailRefToBroadcastPayload(payload, recipient.attributionToken).payload
      : payload
    const rendered = renderEmailBroadcast(tracked, unsubscribe.pageUrl)
    const entry: [string, BatchEmail] = [recipient.userId, {
      from: sender,
      to: [recipient.email],
      // A reply reaches a person. The sender address itself receives nothing.
      reply_to: EMAIL_REPLY_TO,
      subject: payload.subject,
      html: rendered.html,
      text: rendered.text,
      headers: unsubscribe.headers,
      // The provider webhook returns the tag, which names the email_sends row of this email.
      tags: recipient.sendId ? [{ name: 'send_id', value: recipient.sendId }] : [],
    }]
    return entry
  }))
  return new Map(entries)
}

/**
 * The provider answers a batch with `{ data: [{ id }, ...] }`, one entry per email in the order
 * sent. Any other shape gives no ids: the sends still complete, without the provider id.
 */
export function resendBatchMessageIds(data: unknown, expected: number): (string | null)[] {
  const list = record(data).data
  if (!Array.isArray(list) || list.length !== expected) return Array.from({ length: expected }, () => null)
  return list.map((entry) => trimmedText(record(entry).id))
}

/**
 * Who the campaign is sent as: the `from` of the payload, or the address of the payload's language
 * on the sending domain of the function.
 */
export function emailBroadcastSender(
  payload: Pick<EmailBroadcastPayload, 'from' | 'language'>,
  senderDomain: string = EMAIL_DEFAULT_SENDER_DOMAIN,
): string {
  return payload.from ?? emailMarketingSender(payload.language ?? 'pt', senderDomain)
}

function pageCounters(
  page: number,
  hasMore: boolean,
  plan: RecipientPlan,
  sender: string,
  language: EmailBroadcastLanguage | undefined,
): Record<string, unknown> {
  return {
    // What every email of this campaign carries, so a dry run shows it before anything is sent.
    from: sender,
    replyTo: EMAIL_REPLY_TO,
    language: language ?? null,
    page,
    pageSize: AUTH_PAGE_SIZE,
    hasMore,
    pageUsers: plan.pageUsers,
    emailableUsers: plan.emailableUsers,
    withoutEmail: plan.pageUsers - plan.emailableUsers,
    suppressed: plan.suppressed,
    alreadySent: plan.alreadySent,
    // A count only: the addresses never leave the engine.
    reservedAddress: plan.reservedAddress,
  }
}

function sendProgress(
  page: number,
  hasMore: boolean,
  pending: number,
): { pageDone: boolean; done: boolean; nextPage: number | null } {
  const pageDone = pending === 0
  return {
    pageDone,
    done: pageDone && !hasMore,
    // WHY: a runtime-limited page must be replayed before advancing, otherwise its
    // remaining recipients are silently dropped.
    nextPage: pageDone ? (hasMore ? page + 1 : null) : page,
  }
}

/** The provider read the request and refused it on validation: no email of it went out. */
function isValidationRefusal(result: SendBatchResult): boolean {
  return !result.ok && result.status === 422
}

// Match Resend's field diagnostic, not a bare "to" in an unrelated validation message.
function isToValidationRefusal(result: SendBatchResult): boolean {
  return isValidationRefusal(result)
    && /^(?:(?:invalid|the)\s+['"`]?to['"`]?\s+field|['"`]to['"`]\s+field)\b/i.test(result.error ?? '')
}

function markProviderRefusedRecipient(
  store: EmailBroadcastStore, campaign: string, recipient: Recipient, error: string,
): Promise<void> {
  return store.markRecipientsFailed([recipient], campaign, `${PROVIDER_REFUSED_RECIPIENT_ERROR}:${error}`)
}

function halves<T>(items: T[]): T[][] {
  const middle = Math.ceil(items.length / 2)
  return [items.slice(0, middle), items.slice(middle)]
}

interface RefusedBatchOutcome {
  /** Recipients the provider accepted in a part of the batch: marked `sent`. */
  sent: number
  /** Recipients the provider refused alone: marked `failed`, with its message. */
  refused: number
  /** Provider requests made after the refusal of the whole batch. */
  requests: number
  /** Set when the call must end here, with what the answer says. Unset: the page goes on. */
  stop?: {
    status: number
    error: string
    /** The provider answer the stop comes from, when it comes from one. */
    provider?: SendBatchResult
  }
}

/**
 * Sends again, in parts, a claimed batch the provider refused on validation, so one address it
 * refuses takes down its own row and not the batch.
 *
 * WHY it is safe to send again: the provider validates a batch before it sends any of it, so a
 * 422 means no email of that request went out. Each part is a request of its own, with the
 * idempotency key of the accounts in it and the emails prepared for the first request, byte for
 * byte. A multi-recipient part refused on validation is halved again; a singleton counts as a
 * refused recipient only if the 422 identifies its `to` field.
 *
 * It gives the batch up, as a whole, when nothing of it is accepted: every recipient refused, or
 * the first RECIPIENT_ISOLATION_PROBE_LIMIT parts refused. That refusal is about the email, not
 * about an address, and it ends like any refused batch: every row `failed`, the call answers 502.
 *
 * A singleton 422 outside `to` or any non-422 failure (timeout, 5xx, rate limit) stops isolation.
 * That part is `failed`, and queued parts are marked as not attempted. No part is retried.
 */
async function sendRefusedBatchInParts(options: {
  store: EmailBroadcastStore
  runtime: EmailBroadcastRuntime
  campaign: string
  claimed: Recipient[]
  prepared: Map<string, BatchEmail>
  refusal: SendBatchResult
  startedAt: number
}): Promise<RefusedBatchOutcome> {
  const { store, runtime, campaign, claimed, prepared, refusal, startedAt } = options
  const refusalError = refusal.error ?? 'resend-batch-failed'
  const outcome: RefusedBatchOutcome = { sent: 0, refused: 0, requests: 0 }
  const refusedAlone: { recipient: Recipient; error: string }[] = []
  // First in, first out: the halves are tried before any quarter, the quarters before any eighth,
  // so a refusal of the email itself shows in RECIPIENT_ISOLATION_PROBE_LIMIT requests.
  const queue = halves(claimed)

  const markRefusedAlone = async () => {
    for (const { recipient, error } of refusedAlone) {
      await markProviderRefusedRecipient(store, campaign, recipient, error)
    }
    outcome.refused = refusedAlone.length
  }

  while (queue.length) {
    if (outcome.sent === 0 && outcome.requests >= RECIPIENT_ISOLATION_PROBE_LIMIT) break
    await runtime.sleep(BATCH_DELAY_MS)
    const part = queue[0]
    const key = await batchIdempotencyKey(campaign, part)
    const remainingMs = RECIPIENT_ISOLATION_DEADLINE_MS - (runtime.now() - startedAt)
    if (remainingMs < RESEND_REQUEST_TIMEOUT_MS) {
      await markRefusedAlone()
      await store.markRecipientsFailed(queue.flat(), campaign, 'runtime-budget-exhausted-before-send')
      outcome.stop = { status: 503, error: 'runtime-budget-exhausted-before-send' }
      return outcome
    }

    queue.shift()
    const result = await sendResendBatch(
      runtime,
      part.map((recipient) => prepared.get(recipient.userId)).filter((email): email is BatchEmail => !!email),
      key,
    )
    outcome.requests += 1

    if (result.ok) {
      try {
        await store.markRecipientsSent(
          part,
          campaign,
          new Date(runtime.now()).toISOString(),
          resendBatchMessageIds(result.data, part.length),
        )
      } catch (error) {
        // As in a whole batch: the claims stay in place, so nobody is mailed twice.
        outcome.stop = { status: 500, error: error instanceof Error ? error.message : String(error) }
        return outcome
      }
      outcome.sent += part.length
      continue
    }

    if (part.length > 1 && isValidationRefusal(result)) {
      queue.push(...halves(part))
      continue
    }

    const error = result.error ?? 'resend-batch-failed'
    if (part.length === 1 && isToValidationRefusal(result)) {
      refusedAlone.push({ recipient: part[0], error })
      continue
    }

    await store.markRecipientsFailed(part, campaign, error)
    await markRefusedAlone()
    await store.markRecipientsFailed(queue.flat(), campaign, `${RECIPIENT_NOT_ATTEMPTED_ERROR}:${error}`)
    outcome.stop = { status: 502, error: 'resend-batch-failed', provider: result }
    return outcome
  }

  if (outcome.sent === 0) {
    // Nothing was marked yet, so this is every claimed recipient, with the first message.
    await store.markRecipientsFailed(claimed, campaign, refusalError)
    outcome.stop = { status: 502, error: 'resend-batch-failed', provider: refusal }
    return outcome
  }
  await markRefusedAlone()
  return outcome
}

export async function executeEmailBroadcast(options: {
  store: EmailBroadcastStore
  payload: EmailBroadcastPayload
  runtime?: EmailBroadcastRuntime
  /** True only when the function runs with ALLOW_FULL_BASE_BROADCAST=true. Default: locked. */
  allowFullBase?: boolean
  /** The sending domain of the function (EMAIL_MARKETING_DOMAIN). Default: the root domain. */
  senderDomain?: string
}): Promise<EmailBroadcastExecution> {
  const { store, payload } = options
  const senderDomain = options.senderDomain ?? EMAIL_DEFAULT_SENDER_DOMAIN
  if (FULL_BASE_BROADCAST_AUDIENCES.includes(payload.audience) && options.allowFullBase !== true) {
    // Refused before any read or write, dry run included.
    return {
      status: 403,
      body: {
        ok: false,
        error: 'full-base-broadcast-locked',
        audience: payload.audience,
        hint: `Use active-30d or active-90d. ${FULL_BASE_BROADCAST_FLAG}=true unlocks this audience.`,
      },
    }
  }
  if (payload.from && emailSenderDomain(payload.from) !== senderDomain) {
    // Refused before any read or write, dry run included: a payload that names the sender must
    // not put a campaign on a domain the function no longer sends from (the login domain, once
    // EMAIL_MARKETING_DOMAIN is set).
    return {
      status: 400,
      body: {
        ok: false,
        error: 'from-outside-sender-domain',
        from: payload.from,
        senderDomain,
        hint: 'Leave `from` out of the payload: the engine sends from the sender domain.',
      },
    }
  }
  const sender = emailBroadcastSender(payload, senderDomain)
  const payloadHash = await emailBroadcastPayloadHash(payload)
  const campaignState = await store.campaignState(payload.campaign, payloadHash, !payload.dryRun)
  if (campaignState === 'mismatch') {
    // WHY: reusing an id for different content corrupts dedupe history and can split one
    // supposedly immutable campaign across two real emails.
    return {
      status: 409,
      body: { ok: false, error: 'immutable-campaign-mismatch', campaign: payload.campaign },
    }
  }

  const authPage = await store.audiencePage(payload.audience, payload.page, AUTH_PAGE_SIZE, payload.language)
  const state = await store.recipientState(
    authPage.users.map((user) => user.id),
    payload.campaign,
  )
  const plan = planEmailBroadcastRecipients(
    authPage.users,
    state.suppressedUsers,
    state.recordedUsers,
  )
  const counters = pageCounters(payload.page, authPage.hasMore, plan, sender, payload.language)
  if (plan.reservedAddress > 0) {
    console.log(
      `[email-broadcast] ${payload.campaign} page ${payload.page}: ${plan.reservedAddress} reserved or provider test address(es) left out`,
    )
  }

  if (payload.dryRun) {
    return {
      status: 200,
      body: {
        ok: true,
        mode: 'dry-run',
        dryRun: true,
        ...counters,
        wouldSend: plan.recipients.length,
        pending: plan.recipients.length,
        sent: 0,
        writes: 0,
        pageDone: plan.recipients.length === 0,
        done: plan.recipients.length === 0 && !authPage.hasMore,
        nextPage: authPage.hasMore ? payload.page + 1 : null,
      },
    }
  }

  if (!plan.recipients.length) {
    return {
      status: 200,
      body: {
        ok: true,
        mode: 'send',
        dryRun: false,
        ...counters,
        sent: 0,
        failed: 0,
        invalidRecipient: 0,
        pending: 0,
        claimedElsewhere: 0,
        ...sendProgress(payload.page, authPage.hasMore, 0),
      },
    }
  }

  const runtime = options.runtime ?? defaultRuntime()
  const startedAt = runtime.now()
  let processed = 0
  let sent = 0
  // Recipients the provider refused alone, in batches this call went past: `failed` rows.
  let invalidRecipient = 0
  let claimedElsewhere = 0

  /** The answer of a call that ends in the middle of a page, at `plannedBatch`. */
  const stopped = (
    status: number,
    plannedBatch: Recipient[],
    detail: Record<string, unknown>,
    batch: { sent?: number; failed: number; invalidRecipient?: number },
  ): EmailBroadcastExecution => ({
    status,
    body: {
      ok: false,
      mode: 'send',
      dryRun: false,
      ...counters,
      ...detail,
      sent: sent + (batch.sent ?? 0),
      failed: invalidRecipient + batch.failed,
      invalidRecipient: invalidRecipient + (batch.invalidRecipient ?? 0),
      pending: plan.recipients.length - processed - plannedBatch.length,
      claimedElsewhere,
      pageDone: false,
      done: false,
      nextPage: payload.page,
    },
  })
  const providerFailure = (result: SendBatchResult): Record<string, unknown> => ({
    error: 'resend-batch-failed',
    resendStatus: result.status,
    resendError: result.error ?? 'resend-batch-failed',
    resendResponse: result.data,
  })

  const hasTimeForBatch = () => MAX_SEND_RUNTIME_MS - (runtime.now() - startedAt) >= RESEND_REQUEST_TIMEOUT_MS
  for (const plannedBatch of chunkEmailBroadcastItems(plan.recipients, RESEND_BATCH_SIZE)) {
    if (!hasTimeForBatch()) break

    // Tokens and content are prepared before the durable claim. Check again after rendering
    // so a batch that cannot start with a full request window is left for the next call.
    const trackedBatch = await trackedRecipients(payload.campaign, plannedBatch, runtime.unsubscribeSecret)
    const prepared = await batchEmails(payload, trackedBatch, runtime, sender)
    if (!hasTimeForBatch()) break

    // WHY: this claim is intentionally written before calling Resend. A crash after a real
    // send is uncertain and cannot be rolled back; the unique (user_id,campaign) row makes
    // every replay fail closed instead of risking a second email.
    const claimedAt = new Date(runtime.now()).toISOString()
    const claimed = await store.claimRecipients(trackedBatch, payload.campaign, claimedAt)
    claimedElsewhere += plannedBatch.length - claimed.length
    if (!claimed.length) {
      processed += plannedBatch.length
      continue
    }

    const remainingRuntimeMs = MAX_SEND_RUNTIME_MS - (runtime.now() - startedAt)
    if (remainingRuntimeMs <= 0) {
      await store.markRecipientsFailed(claimed, payload.campaign, 'runtime-budget-exhausted-before-send')
      return stopped(503, plannedBatch, { error: 'runtime-budget-exhausted-before-send' }, { failed: claimed.length })
    }

    // One email per claimed recipient, in the same order: the provider ids come back in it.
    const emails = claimed
      .map((recipient) => prepared.get(recipient.userId))
      .filter((email): email is BatchEmail => !!email)
    // A slow claim may consume part of the reserved window. Never turn that into a short,
    // uncertain provider timeout: once claimed, give the request its full timeout.
    const result = await sendResendBatch(runtime, emails, await batchIdempotencyKey(payload.campaign, claimed))

    if (claimed.length > 1 && isValidationRefusal(result)) {
      // One address the provider refuses must not take the batch with it: send it again in parts.
      const parts = await sendRefusedBatchInParts({
        store,
        runtime,
        campaign: payload.campaign,
        claimed,
        prepared,
        refusal: result,
        startedAt,
      })
      // Counts and the provider message with its addresses masked: never who was refused.
      console.warn(
        `[email-broadcast] ${payload.campaign} page ${payload.page}: the provider refused a batch of ${claimed.length} (HTTP 422: ${
          result.error ?? 'resend-batch-failed'
        }); sent again in ${parts.requests} request(s): ${parts.sent} sent, ${parts.refused} refused alone${
          parts.stop ? `, stopped with ${parts.stop.error}` : ''
        }`,
      )
      if (parts.stop) {
        return stopped(
          parts.stop.status,
          plannedBatch,
          parts.stop.provider ? providerFailure(parts.stop.provider) : { error: parts.stop.error },
          { sent: parts.sent, failed: claimed.length - parts.sent, invalidRecipient: parts.refused },
        )
      }
      sent += parts.sent
      invalidRecipient += parts.refused
      processed += plannedBatch.length
      if (processed < plan.recipients.length) await runtime.sleep(BATCH_DELAY_MS)
      continue
    }

    if (!result.ok) {
      const error = result.error ?? 'resend-batch-failed'
      if (!isToValidationRefusal(result)) {
        await store.markRecipientsFailed(claimed, payload.campaign, error)
        return stopped(502, plannedBatch, providerFailure(result), { failed: claimed.length })
      }
      // Only one address was actually claimed. No split is needed for a refusal of its `to`.
      await markProviderRefusedRecipient(store, payload.campaign, claimed[0], error)
      invalidRecipient += 1
      console.warn(`[email-broadcast] ${payload.campaign} page ${payload.page}: the provider refused one recipient (HTTP 422)`)
    } else {
      try {
        await store.markRecipientsSent(
          claimed,
          payload.campaign,
          new Date(runtime.now()).toISOString(),
          resendBatchMessageIds(result.data, claimed.length),
        )
      } catch (error) {
        // The pre-send claim remains in place if completion bookkeeping fails. That can
        // under-send, but it cannot duplicate an irreversible real-user broadcast.
        const message = error instanceof Error ? error.message : String(error)
        return stopped(500, plannedBatch, { error: message }, { failed: claimed.length })
      }
      sent += claimed.length
    }
    processed += plannedBatch.length
    if (processed < plan.recipients.length) await runtime.sleep(BATCH_DELAY_MS)
  }

  const pending = plan.recipients.length - processed
  return {
    status: 200,
    body: {
      ok: true,
      mode: 'send',
      dryRun: false,
      ...counters,
      sent,
      // The recipients the provider refused alone: nobody else of this call failed.
      failed: invalidRecipient,
      invalidRecipient,
      pending,
      claimedElsewhere,
      ...sendProgress(payload.page, authPage.hasMore, pending),
    },
  }
}

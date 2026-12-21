import data from './data/patronSeasonFrames.json'
import { L } from './i18n'
import { getSupabase, type RpcAnswer } from './lib/supabase'

// Patrono season frames (migration 0218): several frames per multiplayer season, earned by every
// account that is an active Patrono at any moment of that season, once and for good. They are medal
// awards (patron_s<season>_<slug>, final_rank null), so the owner wears them like any earned frame,
// also after the Patrono ends. The sets live in src/data/patronSeasonFrames.json; the server keeps
// the same keys in public.patron_season_frames, and the stylesheet the palettes written by
// scripts/patron-season-frames.mjs. docs/patron-season-frames.md says how to add a season.

interface LocalizedCopy { pt: string; en: string; es: string }

/** The art of a frame: the cloth pattern of its kind, painted in its colours. */
export type PatronSeasonFramePattern = 'stripes' | 'sash' | 'hoops'

export interface PatronSeasonFrame {
  key: string
  season: number
  slug: string
  glyph: string
  pattern: PatronSeasonFramePattern
  /** The place of the frame in its set, from 1. */
  position: number
}

export interface PatronSeasonFrameSet {
  season: number
  frames: readonly PatronSeasonFrame[]
}

interface FrameRow {
  slug: string
  glyph: string
  pattern: PatronSeasonFramePattern
  name: LocalizedCopy
  description: LocalizedCopy
}

interface SeasonRow {
  season: number
  concept: LocalizedCopy
  frames: FrameRow[]
}

const SEASONS = (data as { seasons: SeasonRow[] }).seasons

/** The award key of a frame of a season. */
export function patronSeasonFrameKey(season: number, slug: string): string {
  return `patron_s${season}_${slug}`
}

export const PATRON_SEASON_FRAME_SETS: readonly PatronSeasonFrameSet[] = SEASONS.map((row) => ({
  season: row.season,
  frames: row.frames.map((frame, index) => ({
    key: patronSeasonFrameKey(row.season, frame.slug),
    season: row.season,
    slug: frame.slug,
    glyph: frame.glyph,
    pattern: frame.pattern,
    position: index + 1,
  })),
}))

const FRAMES = new Map(PATRON_SEASON_FRAME_SETS.flatMap((set) => set.frames).map((frame) => [frame.key, frame]))
const ROWS = new Map(SEASONS.flatMap((season) => season.frames.map((frame) => [patronSeasonFrameKey(season.season, frame.slug), frame])))

export function patronSeasonFrame(key: string | null | undefined): PatronSeasonFrame | null {
  return key ? FRAMES.get(key) ?? null : null
}

export function isPatronSeasonFrameKey(key: string | null | undefined): boolean {
  return patronSeasonFrame(key) !== null
}

/** The set of a season, or null when that season has none. */
export function patronSeasonFrameSet(season: number | null | undefined): PatronSeasonFrameSet | null {
  return PATRON_SEASON_FRAME_SETS.find((set) => set.season === season) ?? null
}

/** The newest set: the one the Patrono perk list names. */
export function latestPatronSeasonFrameSet(): PatronSeasonFrameSet | null {
  return PATRON_SEASON_FRAME_SETS.reduce<PatronSeasonFrameSet | null>((latest, set) => (!latest || set.season > latest.season ? set : latest), null)
}

const copy = (text: LocalizedCopy) => L(text.pt, text.en, text.es)

/** The art name of a frame, without its season: "Listrada Grená". */
export function patronSeasonFrameName(key: string): string {
  const row = ROWS.get(key)
  return row ? copy(row.name) : L('Moldura de temporada', 'Season frame', 'Marco de temporada')
}

/** The name of the set of a season: "Uniformes da Temporada 7". */
export function patronSeasonFrameConcept(season: number): string {
  const row = SEASONS.find((item) => item.season === season)
  return row ? copy(row.concept) : L(`Temporada ${season}`, `Season ${season}`, `Temporada ${season}`)
}

/** The label of the frame on cards, the profile header and the seat seal: name and season. */
export function patronSeasonFrameLabel(key: string): string {
  const frame = patronSeasonFrame(key)
  const name = patronSeasonFrameName(key)
  return frame ? L(`${name} · Temporada ${frame.season}`, `${name} · Season ${frame.season}`, `${name} · Temporada ${frame.season}`) : name
}

export function patronSeasonFrameDescription(key: string): string {
  const row = ROWS.get(key)
  return row ? copy(row.description) : L(
    'Moldura exclusiva de quem foi Patrono na temporada.',
    'A frame for those who were Patrons that season.',
    'Marco exclusivo de quien fue Patrono en la temporada.',
  )
}

/**
 * The classes of a season frame: the art frame, the shared art of every season frame, the cloth
 * pattern of its kind and its own palette (scripts/patron-season-frames.mjs).
 */
export function patronSeasonFrameClass(key: string): string {
  const frame = patronSeasonFrame(key)
  if (!frame) return 'is-art-frame is-patron-season-frame'
  return `is-art-frame is-patron-season-frame is-patron-season-${frame.pattern}-frame is-patron-s${frame.season}-${frame.slug}-frame`
}

/** What the server says about the season in progress (patron_season_frame_window, 0218). */
export interface PatronSeasonFrameWindow {
  seasonNumber: number
  /** The frames this season awards, in their order. Empty for a season without a set. */
  medalKeys: string[]
}

export function patronSeasonFrameWindowFromRow(row: unknown): PatronSeasonFrameWindow | null {
  if (!row || typeof row !== 'object') return null
  const value = row as Record<string, unknown>
  const seasonNumber = Number(value.season_number)
  if (!Number.isInteger(seasonNumber) || seasonNumber < 1) return null
  const medalKeys = Array.isArray(value.medal_keys) ? value.medal_keys.filter((key): key is string => typeof key === 'string') : []
  return { seasonNumber, medalKeys }
}

/**
 * The season in progress and its frames, by the server's season calendar. Null when the server
 * cannot answer: the screens then show only the frames the account owns.
 */
export async function fetchPatronSeasonFrameWindow(): Promise<PatronSeasonFrameWindow | null> {
  try {
    const supabase = await getSupabase()
    if (!supabase) return null
    const reply: RpcAnswer = await supabase.rpc('patron_season_frame_window')
    const { data, error } = reply
    if (error) return null
    return patronSeasonFrameWindowFromRow(data)
  } catch {
    return null
  }
}

/**
 * The frames of the season in progress that the account does not own yet, in their order. Only
 * frames this build knows (it has their art). Empty before a season with a set starts.
 */
export function patronSeasonFramesMissing(
  window: PatronSeasonFrameWindow | null,
  ownedKeys: Iterable<string>,
): PatronSeasonFrame[] {
  if (!window) return []
  const owned = new Set(ownedKeys)
  return window.medalKeys
    .map((key) => patronSeasonFrame(key))
    .filter((frame): frame is PatronSeasonFrame => frame !== null && frame.season === window.seasonNumber && !owned.has(frame.key))
}

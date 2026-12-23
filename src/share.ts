// Shareable artifacts: the Wordle-style result grid (clipboard text)
// and the newspaper headline card (canvas-rendered PNG for WhatsApp/socials).
import { Share } from '@capacitor/share'
import type { SupabaseClient } from '@supabase/supabase-js'
import { trackEvent } from './analytics'
import { dailyReplayLabel } from './dailyReplayRun'
import { challengeParamKey } from './engine/challenge'
import { userMatchOutcome, type SeasonCompetitionSummary, type UserMatch } from './engine/season'
import { L } from './i18n'
import { getSupabase, type RpcAnswer } from './lib/supabase'
import { isNativeApp } from './native'
import { ovrTier } from './ovrTier'
import {
  SHARE_REQUEST_PART_LENGTH,
  challengeLinkPath,
  isShareRequestPart,
  normalizeRoomCode,
  normalizeShareLinkId,
  randomShareToken,
  roomLinkPath,
  tokenFromBytes,
} from './shareLinks'
import { parseChallengeLinkPayload, type ChallengeLink, type ChallengeLinkPayload } from './shareMeta'

// The site to brag about + link to: the domain the player is actually on, so the shared link (and the
// card footer) match where they came from and unfurl that domain's social card. Dev/preview hosts fall
// back to the language's canonical home (38zero.com.br in PT, else 38nil.fun).
export const siteUrl = (): string => {
  if (typeof location !== 'undefined') {
    const h = location.hostname.replace(/^www\./, '')
    if (/^(38zero\.com\.br|38nil\.fun|8nil\.fun)$/i.test(h)) return h
  }
  return L('38zero.com.br', '38nil.fun', '38nil.fun')
}

const PALETTE = {
  paper: '#f1e7d3',
  paperCard: '#faf3e3',
  ink: '#221c13',
  inkSoft: '#4d4435',
  green: '#19713a',
  yellow: '#f0b313',
  red: '#bd3327',
}

export type MatchResult = 'w' | 'd' | 'l'

export function matchResults(history: UserMatch[]): MatchResult[] {
  return history.map((match) => {
    const outcome = userMatchOutcome(match)
    return outcome === 'win' ? 'w' : outcome === 'draw' ? 'd' : 'l'
  })
}

// 🟩🟨🟥 in rows of 10 — the Wordle-style grid, in the site's own green/yellow/red. Modern WhatsApp,
// iOS, Android and X all render the coloured squares cleanly; the earlier ✅➖❌ set showed up as "?"
// boxes on some WhatsApp clients. The image card draws its own squares on canvas (not this text).
export function resultGrid(results: MatchResult[]): string {
  const cell = { w: '🟩', d: '🟨', l: '🟥' }
  const rows: string[] = []
  for (let i = 0; i < results.length; i += 10) {
    rows.push(
      results
        .slice(i, i + 10)
        .map((r) => cell[r])
        .join(''),
    )
  }
  return rows.join('\n')
}

export interface SeasonShareTextInput {
  brand: string // "38-0"
  competition: string // competition name; the first line prints it in capitals
  manager: boolean // manager mode tags the first line
  daily?: number // the Daily Challenge number
  archive?: boolean // the Daily was played again as a replay: practice, not the Daily of today
  rematchRival?: string // the replay is a friend's rematch (src/dailyRematch.ts): the rival's name
  team: string
  headline: string // the final headline, e.g. "É CAMPEÃO!" or "PERFEITO! 38-0"
  wins: number
  draws: number
  losses: number
  link: string // the challenge link: short (/d/<id>) when it exists, else long (?desafio=)
  site: string // the bare domain; only the Daily line uses it
}

// The share text of a finished run: the clipboard, the share sheet, WhatsApp and X all send it.
// Plain text without emoji: some WhatsApp Web installs show the colour squares as "?" boxes, so the
// result grid is only on the card. A normal run ends with its challenge link. A Daily run points to
// the challenge of the day instead, because all players get the same one.
export function seasonShareText(input: SeasonShareTextInput): string {
  const { daily, wins: w, draws: d, losses: l } = input
  const record = L(`${w}V ${d}E ${l}D`, `${w}W ${d}D ${l}L`, `${w}G ${d}E ${l}P`)
  // An archive run names the archive and its day, and sends the friend to the Daily of today: the
  // old one is no longer ranked, and only a Patrono opens it.
  const archive = daily !== undefined && input.archive === true
  // A rematch names the rival and says the same thing: the result is between the two of them.
  const rematch = archive && input.rematchRival !== undefined ? { rivalName: input.rematchRival } : null
  const cta = rematch
    ? L(`Foi revanche entre amigos, sem ranking. Joga o Desafio de hoje: ${input.site}`,
        `That was a rematch between friends, no ranking. Play today's Challenge: ${input.site}`,
        `Fue revancha entre amigos, sin ranking. Juega el Desafío de hoy: ${input.site}`)
    : archive
      ? L(`Foi treino, sem ranking. Joga o Desafio de hoje: ${input.site}`,
          `That was practice, no ranking. Play today's Challenge: ${input.site}`,
          `Fue práctica, sin ranking. Juega el Desafío de hoy: ${input.site}`)
      : daily
        ? L(`Joga o Desafio do Dia #${daily} e tenta me bater: ${input.site}`,
            `Play Daily Challenge #${daily} and try to beat me: ${input.site}`,
            `Juega el Desafío del Día #${daily} e intenta superarme: ${input.site}`)
        : L(`Bate essa? ${input.link}`, `Beat this? ${input.link}`, `¿La superas? ${input.link}`)
  const dailyHead = archive
    ? `${dailyReplayLabel(daily, rematch).toUpperCase()} · `
    : daily ? L(`DESAFIO DO DIA #${daily} · `, `DAILY CHALLENGE #${daily} · `, `DESAFÍO DEL DÍA #${daily} · `) : ''
  return [
    `${input.brand} — ${dailyHead}${input.competition.toUpperCase()}${input.manager ? L(' · MODO TÉCNICO', ' · MANAGER MODE', ' · MODO ENTRENADOR') : ''}`,
    `${input.team}: ${input.headline} · ${record}`,
    cta,
  ].join('\n')
}

// The outcome of a finished run for the primary share button and its event (share_primary_clicked).
export type PrimaryShareOutcome = 'title' | 'perfect' | 'out'

export function primaryShareOutcome(result: { wonTitle: boolean; perfect: boolean }): PrimaryShareOutcome {
  if (result.perfect) return 'perfect'
  return result.wonTitle ? 'title' : 'out'
}

// The label of the primary share button. After a title or a perfect run it challenges a friend.
// After a loss it asks the player to send the run to someone who thinks they can do better.
export function primaryShareLabel(outcome: PrimaryShareOutcome): string {
  return outcome === 'out'
    ? L('Manda pra quem acha que faz melhor', 'Send it to someone who thinks they can do better', 'Mándalo a quien crea que lo hace mejor')
    : L('Desafiar um amigo', 'Challenge a friend', 'Desafía a un amigo')
}

export type CardTone = 'perfect' | 'good' | 'bad' | 'bittersweet'

export interface HeadlineCard {
  brand: string // wordmark numeral, usually "38"
  stamp: string // rotated certificate stamp: "★ 38-0 ★" / "INVICTO" / "FIM DE LINHA" …
  headline: string
  tone: CardTone
  team: string
  comp: string // competition name, shown in the scorecard head
  blurb: string // one-line italic subline under the headline
  rec: string // "38-0-0"
  pts: string // "24"
  gd: string // "+13"
  resultIcon: string // 🏆 / 🛡 / 🥈 / ❌ / "4º"
  resultLabel: string // Campeão / Invicto / Vice / Posição …
  note?: string // verdict line: "Bateu Alemanha na final" / "Eliminado por X · Oitavas"
  // The icon before the verdict line on the image; resultIcon when unset. Set it when resultIcon is a
  // place: "2º Campeão: X" reads as if X were a second champion.
  noteIcon?: string
  highlight?: { name: string; detail: string } // ⭐ standout
  seasonSummaries?: SeasonCompetitionSummary[]
  seasonTrophyLabel?: string
  seasonNote?: string
  xi: { name: string; meta: string; ovr: number }[]
  dailyTag?: string // replaces the gazette tagline on a Daily Challenge card
  linkId?: string // short challenge link id (/d/<id>); the footer bar prints the link
}

function fitText(ctx: CanvasRenderingContext2D, text: string, font: (size: number) => string, max: number, start: number, min = 48): number {
  let size = start
  ctx.font = font(size)
  while (size > min && ctx.measureText(text).width > max) {
    size -= 2
    ctx.font = font(size)
  }
  return size
}

// Text that does not fit the last line ends in an ellipsis.
function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxW: number, maxLines: number): string[] {
  const fits = (line: string) => ctx.measureText(line).width <= maxW
  const lines: string[] = []
  let cur = ''
  for (const w of text.split(' ')) {
    const t = cur ? `${cur} ${w}` : w
    if (cur && lines.length < maxLines - 1 && !fits(t)) {
      lines.push(cur)
      cur = w
    } else {
      cur = t
    }
  }
  if (cur && !fits(cur)) {
    // By code point, so the cut never leaves half an emoji.
    const kept = [...cur]
    while (kept.length > 1 && !fits(`${kept.join('').trimEnd()}…`)) kept.pop()
    cur = `${kept.join('').trimEnd()}…`
  }
  if (cur) lines.push(cur)
  return lines
}

// The largest size, from start down to min, at which the text fits whole in the lines.
function fitLines(ctx: CanvasRenderingContext2D, text: string, font: (size: number) => string, maxW: number, maxLines: number, start: number, min: number): { size: number; lines: string[] } {
  for (let size = start; ; size -= 2) {
    ctx.font = font(size)
    const lines = wrapLines(ctx, text, maxW, maxLines)
    const whole = lines.join(' ') === text && lines.every((line) => ctx.measureText(line).width <= maxW)
    if (whole || size <= min) return { size, lines }
  }
}

// How far the accent of an Anton capital rises above the baseline, as a share of the font size: 0 without
// one. The ring, the double acute and stacked marks rise the most. A cedilla hangs below the letter.
function accentRise(letter: string): number {
  const marks = letter.normalize('NFD').match(/(?!\u0327)\p{M}/gu) ?? []
  if (marks.length > 1 || marks.some((mark) => mark === '\u030A' || mark === '\u030B')) return 1.25
  return marks.length ? 1.1 : 0
}

// The dot of an Anton "i" or "j", as a share of the font size: how far it rises above the baseline, which
// is more than any capital (0.87) and less than any accent, and where it ends from the left of the letter.
const DOT_RISE = 0.923
const DOT_END: Record<string, number> = { i: 0.21, j: 0.23 }

const STAMP_TILT = (3 * Math.PI) / 180

// The text of the footer bar of the card, in capitals: "JOGUE EM 38ZERO.COM.BR". When the run has a
// short challenge link, the bar prints that link: "JOGUE EM 38ZERO.COM.BR/D/X7K2M9P". Capitals are
// safe because the app and the edge read /d/ ids without case (parseShareRoute in src/shareLinks.ts).
export function cardFooterText(linkId?: string | null): string {
  const target = linkId ? `${siteUrl()}${challengeLinkPath(linkId)}` : siteUrl()
  return `${L('JOGUE EM ', 'PLAY AT ', 'JUEGA EN ')}${target.toUpperCase()}`
}

// How a headline card is printed. Every player gets the standard print. A Patrono gets the same
// sheet at PATRON_CARD_SCALE times the pixels and without the site bar at the bottom.
export interface HeadlineCardPrint {
  patron: boolean
}

// The size of the standard print, in pixels, and of the layout of every print.
export const HEADLINE_CARD_WIDTH = 1080
export const HEADLINE_CARD_HEIGHT = 1350
// The Patrono print has this many pixels per layout pixel, in each direction.
export const PATRON_CARD_SCALE = 2

// The final paper as a 1080×1350 portrait card, drawn in the site's visual language: halftone paper,
// framed sheet, Anton headline, a rotated stamp, the scorecard (record · points · goal-diff · result
// + verdict/standout) and the XI in two columns — mirrors the in-app result card. The whole card is
// text and shapes, so the Patrono print scales the drawing itself: nothing is enlarged afterwards.
export async function buildHeadlineCard(card: HeadlineCard, print: HeadlineCardPrint = { patron: false }): Promise<Blob> {
  await Promise.all([
    document.fonts.load('400 120px Anton'),
    document.fonts.load('700 36px "Archivo Narrow"'),
    document.fonts.load('italic 400 30px "Archivo Narrow"'),
    document.fonts.load('700 28px "Courier Prime"'),
  ]).catch(() => {})

  const W = HEADLINE_CARD_WIDTH
  const H = HEADLINE_CARD_HEIGHT
  const scale = print.patron ? PATRON_CARD_SCALE : 1
  const canvas = document.createElement('canvas')
  canvas.width = W * scale
  canvas.height = H * scale
  const ctx = canvas.getContext('2d')!
  // The standard print draws straight in pixels: no transform comes between its calls and the canvas.
  if (scale !== 1) ctx.scale(scale, scale)
  const anton = (s: number) => `400 ${s}px Anton, sans-serif`
  const narrow = (s: number, w = 400, italic = false) => `${italic ? 'italic ' : ''}${w} ${s}px "Archivo Narrow", sans-serif`
  const courier = (s: number) => `700 ${s}px "Courier Prime", monospace`

  const greenDark = '#0e4f27'
  const blue = '#1f4e9c'
  const inkDim = 'rgba(34,28,19,0.25)'
  const headlineColor = card.tone === 'bad' ? PALETTE.red : card.tone === 'bittersweet' ? blue : PALETTE.green
  const stampColor = card.tone === 'perfect' ? PALETTE.red : card.tone === 'good' ? greenDark : card.tone === 'bittersweet' ? blue : PALETTE.inkSoft

  // Paper with halftone dots.
  ctx.fillStyle = PALETTE.paper
  ctx.fillRect(0, 0, W, H)
  ctx.fillStyle = 'rgba(34, 28, 19, 0.13)'
  for (let yy = 8; yy < H; yy += 17) {
    for (let xx = 8; xx < W; xx += 17) {
      ctx.beginPath()
      ctx.arc(xx, yy, 1.2, 0, Math.PI * 2)
      ctx.fill()
    }
  }

  // Footer CTA bar (full width, bottom) — drawn first so the sheet sits above it. It is the site
  // mark of the card, and the Patrono print leaves it out.
  const ctaH = 104
  if (!print.patron) {
    ctx.fillStyle = PALETTE.ink
    ctx.fillRect(0, H - ctaH, W, ctaH)
    const full = cardFooterText(card.linkId)
    ctx.font = anton(fitText(ctx, full, anton, W - 96, 44, 30))
    ctx.textBaseline = 'middle'
    const totalW = ctx.measureText(full).width
    let cx = W / 2 - totalW / 2
    ctx.textAlign = 'left'
    for (const ch of full) {
      ctx.fillStyle = ch === '.' || ch === '/' ? PALETTE.red : PALETTE.yellow
      ctx.fillText(ch, cx, H - ctaH / 2 + 3)
      cx += ctx.measureText(ch).width
    }
  }

  // Framed sheet (thick rule + thin inset), closing above the CTA bar. Without the bar it closes at
  // the same margin as the other three sides.
  const sx = 20, sy = 20, sw = W - 40
  const barSheetBottom = H - ctaH - 14
  const sBottom = print.patron ? H - sy : barSheetBottom
  ctx.strokeStyle = PALETTE.ink
  ctx.lineWidth = 3
  ctx.strokeRect(sx, sy, sw, sBottom - sy)
  ctx.lineWidth = 1
  ctx.strokeStyle = 'rgba(34,28,19,0.45)'
  ctx.strokeRect(sx + 6, sy + 6, sw - 12, sBottom - sy - 12)

  const padX = 46
  const left = sx + padX
  const right = sx + sw - padX
  const innerW = right - left
  const cx = W / 2
  let y = sy + 34

  ctx.textAlign = 'center'
  ctx.textBaseline = 'alphabetic'

  // Masthead: wordmark ("38–0") + italic gazette tag, centred as a group.
  ;(() => {
    ctx.font = anton(44)
    const wm = `${card.brand}-0`
    const wmW = ctx.measureText(wm).width
    const tag = card.dailyTag ?? L('o jornal da campanha perfeita · edição extra', 'the perfect-campaign gazette · extra edition', 'el diario de la campaña perfecta · edición extra')
    ctx.font = card.dailyTag ? narrow(23, 700) : narrow(23, 400, true)
    const tagW = ctx.measureText(tag).width
    const gap = 14
    const baseY = y + 38
    const gx = cx - (wmW + gap + tagW) / 2
    ctx.textAlign = 'left'
    ctx.font = anton(44)
    ctx.fillStyle = PALETTE.green
    ctx.fillText(card.brand, gx, baseY)
    const numW = ctx.measureText(card.brand).width
    ctx.fillStyle = PALETTE.red
    ctx.fillText('-0', gx + numW, baseY)
    ctx.fillStyle = card.dailyTag ? PALETTE.red : PALETTE.inkSoft
    ctx.font = card.dailyTag ? narrow(23, 700) : narrow(23, 400, true)
    ctx.fillText(tag, gx + wmW + gap, baseY)
    y = baseY + 16
  })()
  // Double mast rule.
  ctx.fillStyle = PALETTE.ink
  ctx.fillRect(left, y, innerW, 4)
  ctx.fillRect(left, y + 7, innerW, 1.5)
  y += 7

  // Hero: rotated stamp, headline, italic subline.
  ctx.textAlign = 'center'
  y += 56
  const stampW = (() => {
    ctx.font = anton(38)
    const tw = ctx.measureText(card.stamp).width
    const bw = tw + 52, bh = 54
    ctx.save()
    ctx.translate(cx, y)
    ctx.rotate(-STAMP_TILT)
    ctx.strokeStyle = stampColor
    ctx.lineWidth = 5
    ctx.strokeRect(-bw / 2, -bh / 2, bw, bh)
    ctx.fillStyle = stampColor
    ctx.textBaseline = 'middle'
    ctx.fillText(card.stamp, 0, 2)
    ctx.restore()
    ctx.textBaseline = 'alphabetic'
    return bw
  })()

  y += 60
  ctx.fillStyle = headlineColor
  // The cedilla of "TAÇAS" hangs 0.31 of the font size below the baseline, and the accent of "TÍTULOS"
  // rises above it (accentRise), into the stamp when the letter is under it. Each cap makes the headline
  // and the gaps it needs take the height of a headline at 156, so the lineup loses no room.
  const cedilla = card.headline.includes('Ç')
  const headlineCap = cedilla ? 132 : 156
  const fitted = fitText(ctx, card.headline, anton, innerW, headlineCap, 60)
  ctx.font = anton(fitted)
  const headlineW = ctx.measureText(card.headline).width
  const letters = [...card.headline].map((letter, i, all) => {
    const x = ctx.measureText(all.slice(0, i).join('')).width - headlineW / 2
    return { letter, x, end: x + ctx.measureText(letter).width }
  })
  const reach = stampW / 2 + 14
  const rise = Math.max(0, ...letters.map(({ letter, x, end }) => (x < reach && end > -reach ? accentRise(letter) : 0)))
  // The stamp leans up to the right, so the dot of an "i" touches it only when the letter is large and
  // not far to the right. Closer than 2 px reads as touching. Such a headline shrinks on the same
  // baseline, so nothing below it moves.
  const stampEdge = (x: number): number => (27 + 2.5) / Math.cos(STAMP_TILT) - 60 - x * Math.tan(STAMP_TILT)
  const dotTouches = letters.some(({ letter, x }) =>
    letter in DOT_END && x + fitted * DOT_END[letter]! > -stampW / 2 - 2.5 && fitted * (0.74 - DOT_RISE) < stampEdge(x) + 2)
  const hSize = rise
    ? fitText(ctx, card.headline, anton, innerW, Math.floor((156 * 0.74 + 19) / rise), 60)
    : dotTouches ? Math.floor((fitted * 0.74 + 19) / DOT_RISE) : fitted
  const baseline = y + (rise ? hSize * rise - 19 : fitted * 0.74)
  ctx.font = anton(hSize)
  ctx.fillText(card.headline, cx, baseline)
  y = baseline + (cedilla ? Math.max(18, hSize * 0.31 - 5) : 18)

  // Subline (italic, wrapped, team in caps prefix).
  ctx.fillStyle = PALETTE.inkSoft
  const sublineFont = (size: number): string => narrow(size, 400, true)
  const subline = `${card.team} · ${card.blurb}`
  // A long team name costs the lineup a row of height only when a slightly smaller line is not enough.
  const oneLine = fitLines(ctx, subline, sublineFont, innerW - 40, 1, 27, 23)
  const subLines = oneLine.lines[0] === subline ? oneLine.lines : fitLines(ctx, subline, sublineFont, innerW - 80, 3, 27, 27).lines
  for (const ln of subLines) {
    y += 36
    ctx.fillText(ln, cx, y)
  }

  // Scorecard with the signature hard offset shadow.
  y += 34
  const cardX = left, cardW = innerW
  const headH = 54, statsH = 120
  let footLines: string[] = []
  ctx.font = narrow(25, 700)
  if (card.note) footLines.push(`${card.noteIcon ?? card.resultIcon} ${card.note}`)
  if (card.highlight) footLines.push(`★ ${L('Destaque', 'Standout', 'Figura')}: ${card.highlight.name} (${card.highlight.detail})`)
  footLines = footLines.flatMap((ln) => wrapLines(ctx, ln, cardW - 44, 2))
  const footH = footLines.length ? 30 + footLines.length * 30 : 0
  const cardH = headH + statsH + footH
  ctx.fillStyle = PALETTE.ink
  ctx.fillRect(cardX + 8, y + 8, cardW, cardH) // shadow
  ctx.fillStyle = PALETTE.paperCard
  ctx.fillRect(cardX, y, cardW, cardH)
  ctx.strokeStyle = PALETTE.ink
  ctx.lineWidth = 3
  ctx.strokeRect(cardX, y, cardW, cardH)

  // Head bar.
  ctx.fillStyle = PALETTE.ink
  ctx.fillRect(cardX, y, cardW, headH)
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  ctx.fillStyle = PALETTE.paperCard
  ctx.font = anton(25)
  const compMax = cardW - 44 - ctx.measureText(card.team.toUpperCase()).width - 30
  let comp = card.comp.toUpperCase()
  while (comp.length > 4 && ctx.measureText(comp).width > compMax) comp = comp.slice(0, -2)
  if (comp !== card.comp.toUpperCase()) comp = comp.trim() + '…'
  ctx.fillText(comp, cardX + 22, y + headH / 2)
  ctx.textAlign = 'right'
  ctx.fillStyle = PALETTE.yellow
  ctx.font = courier(20)
  ctx.fillText(card.team.toUpperCase(), cardX + cardW - 22, y + headH / 2)

  // Stat cells.
  const statsY = y + headH
  const cells = [
    { n: card.rec, l: L('V-E-D', 'W-D-L', 'G-E-P'), color: PALETTE.ink },
    { n: card.pts, l: L('Pontos', 'Points', 'Puntos'), color: PALETTE.ink },
    { n: card.gd, l: L('Saldo', 'Goal diff.', 'Diferencia'), color: PALETTE.ink },
    { n: card.resultIcon, l: card.resultLabel, color: card.tone === 'bad' ? PALETTE.red : card.tone === 'bittersweet' ? blue : PALETTE.ink },
  ]
  const cw = cardW / 4
  cells.forEach((c, i) => {
    const ccx = cardX + cw * i + cw / 2
    if (i > 0) {
      ctx.fillStyle = inkDim
      ctx.fillRect(cardX + cw * i, statsY + 6, 2, statsH - 12)
    }
    // Big value: shrink slightly for multi-char tokens like "38-0-0".
    const isText = c.n.length > 3
    ctx.font = anton(isText ? 44 : 56)
    ctx.fillStyle = c.color
    ctx.textAlign = 'center'
    ctx.textBaseline = 'alphabetic'
    ctx.fillText(c.n, ccx, statsY + 64)
    ctx.font = courier(17)
    ctx.fillStyle = PALETTE.inkSoft
    ctx.fillText(c.l.toUpperCase(), ccx, statsY + 92)
  })

  // Foot: verdict + standout.
  if (footLines.length) {
    ctx.fillStyle = inkDim
    ctx.fillRect(cardX, statsY + statsH, cardW, 2)
    ctx.fillStyle = PALETTE.ink
    ctx.font = narrow(25, 700)
    ctx.textAlign = 'center'
    let fy = statsY + statsH + 30
    for (const ln of footLines) {
      ctx.fillText(ln, cx, fy)
      fy += 30
    }
  }
  y += cardH + 8

  if (card.seasonSummaries?.length) {
    y += 22
    const summaries = card.seasonSummaries
    const retroX = left
    const retroW = innerW
    const retroHeadH = 50
    const retroGridH = 150
    ctx.font = narrow(23, 700)
    const noteLines = card.seasonNote ? wrapLines(ctx, card.seasonNote, retroW - 44, 2) : []
    const retroNoteH = noteLines.length ? 28 + noteLines.length * 28 : 0
    const retroH = retroHeadH + retroGridH + retroNoteH

    ctx.fillStyle = PALETTE.ink
    ctx.fillRect(retroX + 8, y + 8, retroW, retroH)
    ctx.fillStyle = PALETTE.paperCard
    ctx.fillRect(retroX, y, retroW, retroH)
    ctx.strokeStyle = PALETTE.ink
    ctx.lineWidth = 3
    ctx.strokeRect(retroX, y, retroW, retroH)

    ctx.fillStyle = PALETTE.ink
    ctx.fillRect(retroX, y, retroW, retroHeadH)
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'left'
    ctx.fillStyle = PALETTE.paperCard
    ctx.font = courier(22)
    ctx.fillText(L('RETROSPECTIVA DA TEMPORADA', 'SEASON RETROSPECTIVE', 'RETROSPECTIVA DE TEMPORADA'), retroX + 22, y + retroHeadH / 2 + 1)
    ctx.textAlign = 'right'
    ctx.fillText(card.seasonTrophyLabel?.toUpperCase() ?? '', retroX + retroW - 22, y + retroHeadH / 2 + 1)

    const cols = summaries.length
    const colW = retroW / cols
    const gridY = y + retroHeadH
    const statuses = summaries.map((summary) => fitLines(ctx, summary.status.replace(/\s+·\s+/g, ' - '), anton, colW - 28, 2, 34, 24))
    const [nameY, statusY, numbersY] = statuses.some(({ lines }) => lines.length > 1) ? [30, 68, 131] : [36, 78, 126]
    summaries.forEach((summary, i) => {
      const x = retroX + i * colW
      ctx.fillStyle = summary.trophy ? PALETTE.yellow : PALETTE.paperCard
      ctx.fillRect(x, gridY, colW, retroGridH)
      if (i > 0) {
        ctx.fillStyle = inkDim
        ctx.fillRect(x, gridY, 2, retroGridH)
      }

      ctx.textAlign = 'left'
      ctx.textBaseline = 'alphabetic'
      ctx.fillStyle = PALETTE.inkSoft
      ctx.font = courier(18)
      let comp = summary.name.toUpperCase()
      while (comp.length > 4 && ctx.measureText(comp).width > colW - 28) comp = comp.slice(0, -1)
      if (comp !== summary.name.toUpperCase()) comp = comp.trim() + '…'
      ctx.fillText(comp, x + 14, gridY + nameY)

      ctx.fillStyle = PALETTE.ink
      ctx.font = anton(statuses[i].size)
      let sy2 = gridY + statusY
      for (const line of statuses[i].lines) {
        ctx.fillText(line, x + 14, sy2)
        sy2 += 34
      }

      ctx.fillStyle = PALETTE.inkSoft
      ctx.font = courier(18)
      ctx.fillText(`${summary.w}-${summary.d}-${summary.l} · ${summary.gf}×${summary.ga}`, x + 14, gridY + numbersY)
    })

    if (noteLines.length) {
      const noteY = gridY + retroGridH
      ctx.fillStyle = inkDim
      ctx.fillRect(retroX, noteY, retroW, 2)
      ctx.textAlign = 'left'
      ctx.fillStyle = PALETTE.inkSoft
      ctx.font = narrow(23, 700)
      let ny = noteY + 31
      for (const line of noteLines) {
        ctx.fillText(line, retroX + 22, ny)
        ny += 28
      }
    }
    y += retroH + 8
  }

  // Lineup header with flanking rules.
  y += 30
  ctx.font = narrow(23, 700)
  const lh = L('A ESCALAÇÃO', 'THE LINEUP', 'LA ALINEACIÓN')
  const lhW = ctx.measureText(lh).width
  ctx.fillStyle = PALETTE.inkSoft
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(lh, cx, y)
  ctx.fillStyle = 'rgba(34,28,19,0.4)'
  ctx.fillRect(left, y - 1, innerW / 2 - lhW / 2 - 16, 2)
  ctx.fillRect(cx + lhW / 2 + 16, y - 1, innerW / 2 - lhW / 2 - 16, 2)
  y += 24

  // Two-column lineup grid (row-major), name + meta + colour-coded overall.
  const colGap = 30
  const colW = (innerW - colGap) / 2
  const rowsCount = Math.ceil(card.xi.length / 2)
  const avail = sBottom - 16 - y
  // The lineup is the part of the sheet that stretches. Without the bar its rows share the height
  // the bar held, so the sheet ends as full as the standard one and no empty band takes its place.
  const rowMax = 40 + Math.floor((sBottom - barSheetBottom) / Math.max(1, rowsCount))
  const rowH = Math.min(rowMax, Math.floor(avail / Math.max(1, rowsCount)))
  // On a full sheet the rows get low, and the texts shrink with them so two rows never touch.
  const nameFont = narrow(Math.min(25, rowH - 2), 700)
  const ovrFont = anton(Math.min(30, rowH - 3))
  ctx.textBaseline = 'alphabetic'
  card.xi.forEach((p, i) => {
    const col = i % 2
    const row = Math.floor(i / 2)
    const colX = left + col * (colW + colGap)
    const ry = y + row * rowH + rowH - 12
    ctx.fillStyle = 'rgba(34,28,19,0.13)'
    ctx.fillRect(colX, y + row * rowH + rowH - 2, colW, 1)
    ctx.textAlign = 'left'
    ctx.fillStyle = PALETTE.ink
    ctx.font = nameFont
    const nameW = ctx.measureText(p.name).width
    ctx.fillText(p.name, colX, ry)
    ctx.fillStyle = PALETTE.inkSoft
    ctx.font = courier(15)
    const metaX = colX + nameW + 9
    const tier = ovrTier(p.ovr)
    const ovrColor = tier === 'legend' ? PALETTE.red : tier === 'star' ? PALETTE.green : PALETTE.ink
    ctx.font = ovrFont
    const ovrW = ctx.measureText(String(p.ovr)).width
    ctx.font = courier(15)
    let meta = p.meta
    const metaMax = colX + colW - ovrW - 8 - metaX
    while (meta.length > 1 && ctx.measureText(meta).width > metaMax) meta = meta.slice(0, -1)
    ctx.fillText(meta, metaX, ry)
    ctx.textAlign = 'right'
    ctx.font = ovrFont
    ctx.fillStyle = ovrColor
    ctx.fillText(String(p.ovr), colX + colW, ry)
  })

  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('canvas export failed'))), 'image/png')
  })
}

// ───────── Social share intents (desktop web): X and Facebook open a compose window ─────────
// Instagram has no web share intent — on mobile the native share sheet reaches it; on desktop the
// user posts the saved card, so the IG button just saves the image.
export function tweetIntentUrl(text: string): string {
  return `https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}`
}

export function facebookShareUrl(pageUrl: string): string {
  return `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(pageUrl)}`
}

export function whatsappShareUrl(text: string): string {
  return `https://wa.me/?text=${encodeURIComponent(text)}`
}

// Open a share intent. Safari blocks window.open() popups even from a click, but lets a real anchor
// with target="_blank" through — so route every intent through one.
export function openShareUrl(url: string): void {
  const a = document.createElement('a')
  a.href = url
  a.target = '_blank'
  a.rel = 'noopener noreferrer'
  document.body.appendChild(a)
  a.click()
  a.remove()
}

// The origin for links that leave the app. A web page uses its own origin, so the link matches the
// domain the player is on. The native shell runs on a local origin (capacitor://localhost), so it
// shares the canonical site of the language instead.
export function shareOrigin(): string {
  if (!isNativeApp() && typeof location !== 'undefined' && /^https?:$/.test(location.protocol)) {
    return location.origin
  }
  return `https://${siteUrl()}`
}

// The room invite link (/s/<code>). Its edge document previews the room, and the app opens it as
// /multi/<code>?via=invite. (publicRoomLink() in multiplayer.ts stays unchanged: that file is part
// of the engine bundle fingerprint.)
export function roomInviteUrl(code: string): string {
  return `${shareOrigin()}${roomLinkPath(normalizeRoomCode(code))}`
}

// Full "challenge a friend" URL. The short link (/d/<id>) wins when createShortLink() made one.
// Otherwise the self-contained ?desafio= / ?challenge= link is the fail-open fallback.
export function challengeShareUrl(encoded: string, lang: string, shortLink?: ShortLink | null): string {
  if (shortLink) return shortLink.url
  return `${shareOrigin()}/?${challengeParamKey(lang)}=${encoded}`
}

// ───────── Short links (/d/<id>) ─────────
// API for the share UI (Season today; the printed card link next):
//   createShortLink('challenge', payload) -> { id, url } | null
//   openShortChallengeLink(id)            -> the decoded challenge | null
// Both are fail-open: no backend, an error or the daily limit returns null, and the caller keeps
// the long link. The server draws the id (supabase/migrations/0125_share_links.sql).

export interface ShortLink {
  id: string // 7 characters, see src/shareLinks.ts
  url: string // https://<host>/d/<id>
}

export interface OpenedChallengeLink {
  id: string
  link: ChallengeLink
  authorKey: string | null // pseudonymous author key; the app reports it as the GA4 referral_id
}

const SHARE_DEVICE_KEY_STORAGE = '38-0:share-device:v1'
let memoryShareDeviceKey: string | null = null
const pendingShortLinks = new Map<string, Promise<ShortLink | null>>()

// A random key per browser. The server limits anonymous links per device key.
function shareDeviceKey(): string {
  try {
    const stored = localStorage.getItem(SHARE_DEVICE_KEY_STORAGE)
    if (stored && isShareRequestPart(stored)) return stored
    const fresh = randomShareToken(SHARE_REQUEST_PART_LENGTH)
    localStorage.setItem(SHARE_DEVICE_KEY_STORAGE, fresh)
    return fresh
  } catch {
    memoryShareDeviceKey ??= randomShareToken(SHARE_REQUEST_PART_LENGTH)
    return memoryShareDeviceKey
  }
}

// Only the known fields, in a fixed order: the server compares the payload of a repeated request.
function cleanChallengeLinkPayload(payload: ChallengeLinkPayload): ChallengeLinkPayload {
  const clean: ChallengeLinkPayload = { token: payload.token, outcome: payload.outcome }
  if (payload.stage) clean.stage = payload.stage
  if (payload.trophies !== undefined) clean.trophies = payload.trophies
  return clean
}

// The same device, account and payload always give the same request key. So a remount or a retry
// returns the existing link instead of a second one.
async function shareRequestKey(kind: string, identity: string, payload: ChallengeLinkPayload): Promise<string> {
  const source = JSON.stringify([kind, identity, payload.token, payload.outcome, payload.stage ?? null, payload.trophies ?? null])
  try {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source))
    return tokenFromBytes(new Uint8Array(digest), SHARE_REQUEST_PART_LENGTH)
  } catch {
    return randomShareToken(SHARE_REQUEST_PART_LENGTH)
  }
}

async function requestShortLink(
  supabase: SupabaseClient,
  kind: 'challenge',
  payload: ChallengeLinkPayload,
  requestId: string,
): Promise<ShortLink | null> {
  const reply: RpcAnswer = await supabase.rpc('create_share_link', {
    p_kind: kind,
    p_payload: payload,
    p_client_request_id: requestId,
  })
  const { data, error } = reply
  if (error || !data || typeof data !== 'object') return null
  const row = data as { id?: unknown; created?: unknown }
  const id = typeof row.id === 'string' ? normalizeShareLinkId(row.id) : null
  if (!id) return null
  if (row.created === true) trackEvent('share_link_created', { kind, link_id: id })
  return { id, url: `${shareOrigin()}${challengeLinkPath(id)}` }
}

// Creates (or reuses) the short link for a finished campaign. Call it before the share tap: iOS
// needs navigator.share() inside the tap, so the link must already exist then.
export async function createShortLink(kind: 'challenge', payload: ChallengeLinkPayload): Promise<ShortLink | null> {
  try {
    const supabase = await getSupabase()
    if (!supabase) return null
    const body = cleanChallengeLinkPayload(payload)
    const { data: sessionData } = await supabase.auth.getSession()
    const identity = sessionData.session?.user.id ?? 'anonymous'
    const requestId = `${shareDeviceKey()}-${await shareRequestKey(kind, identity, body)}`
    let pending = pendingShortLinks.get(requestId)
    if (!pending) {
      pending = requestShortLink(supabase, kind, body, requestId).catch(() => null)
      pendingShortLinks.set(requestId, pending)
      // A failed request may succeed later (for example after the daily limit resets).
      void pending.then((link) => { if (!link) pendingShortLinks.delete(requestId) })
    }
    return await pending
  } catch {
    return null
  }
}

// Resolves /d/<id> for the challenge screen. By default the read counts one open of the link.
export async function openShortChallengeLink(id: string, countOpen = true): Promise<OpenedChallengeLink | null> {
  try {
    const normalized = normalizeShareLinkId(id)
    if (!normalized) return null
    const supabase = await getSupabase()
    if (!supabase) return null
    const reply: RpcAnswer = await supabase.rpc('share_link', { p_id: normalized, p_count_open: countOpen })
    const { data, error } = reply
    if (error || !data || typeof data !== 'object') return null
    const row = data as { kind?: unknown; payload?: unknown; author_key?: unknown }
    if (row.kind !== 'challenge') return null
    const link = parseChallengeLinkPayload(row.payload)
    if (!link) return null
    const authorKey = typeof row.author_key === 'string' && /^[0-9a-f]{16}$/.test(row.author_key)
      ? row.author_key
      : null
    return { id: normalized, link, authorKey }
  } catch {
    return null
  }
}

export const cardFileName = (): string => L('38-0-manchete.png', '38-0-headline.png', '38-0-titular.png')

export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  a.click()
  URL.revokeObjectURL(url)
}

// Native share with a PRE-BUILT blob. Must be called synchronously inside the click handler: iOS
// Safari voids the user gesture if anything is awaited before navigator.share, which then throws and
// the UI silently falls back to a download. So the caller builds the image up front (see Season.tsx)
// and hands the ready blob here. Returns true if the share sheet was opened (image + text together).
export function nativeShareCard(blob: Blob, fileName: string, text: string): boolean {
  if (typeof navigator === 'undefined' || !navigator.share) return false
  const file = new File([blob], fileName, { type: 'image/png' })
  if (!navigator.canShare?.({ files: [file] })) return false
  navigator.share({ files: [file], text }).catch(() => {}) // fire-and-forget within the gesture
  return true
}

// The share sheet with the text only, for a browser that cannot share the card file. The same rule
// as nativeShareCard applies: call it synchronously inside the tap. Returns true when the browser
// has a share sheet for the text.
export function webShareText(text: string): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') return false
  if (navigator.canShare && !navigator.canShare({ text })) return false
  navigator.share({ text }).catch(() => {}) // fire-and-forget within the gesture
  return true
}

// The primary share button opens the share sheet on a touch device and copies the text on a
// computer. The native app always has a share sheet. A phone or a tablet has a coarse primary
// pointer (a finger). A computer has a fine primary pointer (a mouse or a trackpad).
export function prefersShareSheet(): boolean {
  if (isNativeApp()) return true
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(pointer: coarse)').matches
  } catch {
    return false
  }
}

export async function nativeShareText(text: string, url?: string): Promise<boolean> {
  if (!isNativeApp()) return false
  try {
    const supported = await Share.canShare()
    if (!supported.value) return false
    await Share.share({
      title: '38-0',
      text,
      url,
      dialogTitle: L('Compartilhar 38-0', 'Share 38-0', 'Compartir 38-0'),
    })
    return true
  } catch {
    return false
  }
}

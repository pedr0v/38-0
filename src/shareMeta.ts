// What a short challenge link carries, and the text of its link preview (og:title, og:description).
// The room invite preview lives in src/roomShareMeta.ts, so the share UI does not load multiplayer.
//
// A challenge link stores the same token as the ?desafio= link (encodeChallenge output), so
// decodeChallenge() still verifies it. The outcome, stage and trophies fields only describe the
// result for the preview. They never change the replay.
//
// All preview text goes through L(). The edge renders it in the language of the host with
// withLang(); tests/share-links.test.ts covers every outcome in PT, EN and ES.
import { decodeChallenge, type ChallengePayload } from './engine/challenge'
import { competitionName } from './engine/sim'
import { L, getLang, setLang, type Lang } from './i18n'

// supabase/migrations/0125_share_links.sql accepts exactly these values.
export const CHALLENGE_LINK_OUTCOMES = ['perfect', 'champion', 'runner_up', 'out', 'finished'] as const
export const CHALLENGE_LINK_STAGES = [
  'group', 'league',
  'phase1', 'phase2', 'phase3', 'phase4', 'phase5',
  'faround1', 'faround2', 'faround3', 'faround4', 'faround5',
  'wcround32', 'championsplayoff', 'round16', 'quarterfinals', 'semifinals', 'playoff',
] as const
export const MAX_CHALLENGE_LINK_TROPHIES = 10
const MAX_CHALLENGE_TOKEN_LENGTH = 2_048

export type ChallengeLinkOutcome = typeof CHALLENGE_LINK_OUTCOMES[number]
export type ChallengeLinkStage = typeof CHALLENGE_LINK_STAGES[number]

// The JSON body of a challenge share link (share_links.payload).
export interface ChallengeLinkPayload {
  token: string
  outcome: ChallengeLinkOutcome
  stage?: ChallengeLinkStage
  trophies?: number
}

// A payload whose token decodes. Only this shape reaches a preview or the challenge screen.
export interface ChallengeLink extends ChallengeLinkPayload {
  challenge: ChallengePayload
}

export type ShareImageKey = 'perfect' | 'champion' | 'out'

// Runs fn in one language, then restores the previous language. The edge (functions/) uses it to
// render a preview in the language of the host. fn must be synchronous: an await inside fn would
// let other code run in the temporary language. setLang() also writes the choice to storage and to
// the document when they exist, so the app itself must not call this helper.
// (The helper is here and not in i18n.ts: i18n.ts is part of the engine bundle fingerprint.)
export function withLang<T>(lang: Lang, fn: () => T): T {
  const previous = getLang()
  setLang(lang)
  try {
    return fn()
  } finally {
    setLang(previous)
  }
}

export function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value)
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function isCount(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max
}

export function isChallengeLinkStage(value: unknown): value is ChallengeLinkStage {
  return isOneOf(CHALLENGE_LINK_STAGES, value)
}

// Validates a stored payload and decodes its token. Returns null for anything malformed, so a
// broken link degrades to the generic preview and the "challenge not found" screen.
export function parseChallengeLinkPayload(value: unknown): ChallengeLink | null {
  if (!isRecord(value)) return null
  const { token, outcome, stage, trophies } = value
  if (typeof token !== 'string' || token.length > MAX_CHALLENGE_TOKEN_LENGTH) return null
  if (!isOneOf(CHALLENGE_LINK_OUTCOMES, outcome)) return null
  if (stage !== undefined && !isChallengeLinkStage(stage)) return null
  if (trophies !== undefined && !isCount(trophies, MAX_CHALLENGE_LINK_TROPHIES)) return null
  const challenge = decodeChallenge(token)
  if (!challenge) return null
  const link: ChallengeLink = { token, outcome, challenge }
  if (stage !== undefined) link.stage = stage
  if (trophies !== undefined) link.trophies = trophies
  return link
}

export interface ChallengeOutcomeInput {
  phase: string // SeasonState phase: champion | eliminated | failed
  perfect: boolean // the headline outcome is PERFEITO
  lostFinal: boolean
  stage?: string | null // playoff stage of the exit, or 'group' / 'league' before the knockout
  trophies?: number // Season mode only: trophies won in the long calendar
}

// Classifies a finished campaign for the link preview. The Season screen calls it once.
export function challengeLinkOutcome(input: ChallengeOutcomeInput): Omit<ChallengeLinkPayload, 'token'> {
  if (input.perfect) return { outcome: 'perfect' }
  if (input.phase === 'champion') return { outcome: 'champion' }
  if (input.trophies !== undefined) {
    const trophies = Math.max(0, Math.min(MAX_CHALLENGE_LINK_TROPHIES, Math.trunc(input.trophies)))
    return { outcome: 'finished', trophies }
  }
  if (input.phase === 'eliminated') {
    if (input.lostFinal || input.stage === 'final') return { outcome: 'runner_up' }
    return isChallengeLinkStage(input.stage) ? { outcome: 'out', stage: input.stage } : { outcome: 'out' }
  }
  return { outcome: 'finished' }
}

/** 1st, 2nd, 3rd, 11th, 21st. */
export function englishOrdinal(n: number): string {
  const lastTwo = n % 100
  if (lastTwo >= 11 && lastTwo <= 13) return `${n}th`
  const last = n % 10
  return `${n}${last === 1 ? 'st' : last === 2 ? 'nd' : last === 3 ? 'rd' : 'th'}`
}

function stagePhrase(stage: ChallengeLinkStage | undefined): string {
  if (!stage) return L('foi eliminado', 'was knocked out', 'quedó eliminado')
  if (stage === 'group') return L('caiu na fase de grupos', 'went out in the group stage', 'cayó en la fase de grupos')
  if (stage === 'league') return L('caiu na fase de liga', 'went out in the league phase', 'cayó en la fase de liga')
  if (stage === 'wcround32') return L('caiu nos 16 avos de final', 'went out in the round of 32', 'cayó en dieciseisavos')
  if (stage === 'championsplayoff') return L('caiu no playoff', 'went out in the play-off', 'cayó en el play-off')
  if (stage === 'playoff') return L('caiu na repescagem', 'went out in the knockout play-off', 'cayó en el repechaje')
  if (stage === 'round16') return L('caiu nas oitavas', 'went out in the round of 16', 'cayó en octavos')
  if (stage === 'quarterfinals') return L('caiu nas quartas', 'went out in the quarter-finals', 'cayó en cuartos')
  if (stage === 'semifinals') return L('caiu na semi', 'went out in the semi-finals', 'cayó en semifinales')
  const n = Number(stage.slice(-1))
  return stage.startsWith('phase')
    ? L(`caiu na ${n}ª fase`, `went out in phase ${n}`, `cayó en la fase ${n}`)
    : L(`caiu na ${n}ª rodada`, `went out in round ${n}`, `cayó en la ronda ${n}`)
}

function resultPhrase(link: ChallengeLink): string {
  const { l, pos } = link.challenge
  switch (link.outcome) {
    case 'perfect':
      return L('fechou a campanha perfeita', 'completed the perfect run', 'cerró la campaña perfecta')
    case 'champion':
      return l === 0
        ? L('foi campeão invicto', 'won the title unbeaten', 'salió campeón invicto')
        : L('foi campeão', 'won the title', 'salió campeón')
    case 'runner_up':
      return L('ficou com o vice', 'finished runner-up', 'quedó subcampeón')
    case 'out':
      return stagePhrase(link.stage)
    case 'finished': {
      const trophies = link.trophies
      if (trophies !== undefined) {
        return trophies > 0
          ? L(
              `ganhou ${trophies} ${trophies === 1 ? 'taça' : 'taças'}`,
              `won ${trophies} ${trophies === 1 ? 'trophy' : 'trophies'}`,
              `ganó ${trophies} ${trophies === 1 ? 'título' : 'títulos'}`,
            )
          : L('terminou a temporada sem taça', 'finished the season without a trophy', 'terminó la temporada sin título')
      }
      return pos > 0
        ? L(`terminou em ${pos}º`, `finished ${englishOrdinal(pos)}`, `terminó ${pos}º`)
        : L('ficou sem a taça', 'missed the title', 'se quedó sin el título')
    }
  }
}

// "<team> fez <W-D-L> e <result>. Bate essa?"
export function challengeShareTitle(link: ChallengeLink): string {
  const { team, w, d, l } = link.challenge
  const record = `${w}-${d}-${l}`
  const result = resultPhrase(link)
  return L(
    `${team} fez ${record} e ${result}. Bate essa?`,
    `${team} went ${record} and ${result}. Beat that?`,
    `${team} hizo ${record} y ${result}. ¿La superas?`,
  )
}

export function challengeShareDescription(link: ChallengeLink): string {
  const { league, mode, pts, gd } = link.challenge
  const comp = competitionName(league, mode)
  const goalDifference = gd > 0 ? `+${gd}` : String(gd)
  return L(
    `${comp} · ${pts} pontos · saldo ${goalDifference}. Mesmo sorteio, mesmos adversários: tente superar essa campanha.`,
    `${comp} · ${pts} points · goal difference ${goalDifference}. Same draw, same opponents: try to beat this run.`,
    `${comp} · ${pts} puntos · diferencia ${goalDifference}. Mismo sorteo, mismos rivales: intenta superar esta campaña.`,
  )
}

// Picks one of the three static preview images (public/og-share-*.png).
export function challengeShareImageKey(link: Pick<ChallengeLinkPayload, 'outcome' | 'trophies'>): ShareImageKey {
  if (link.outcome === 'perfect') return 'perfect'
  if (link.outcome === 'champion' || (link.trophies ?? 0) > 0) return 'champion'
  return 'out'
}

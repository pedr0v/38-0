import { L } from '../i18n'

export function broadcastGoalText({
  ours,
  scorer,
  ownGoal,
  assist,
}: {
  ours: boolean
  scorer: string
  ownGoal?: boolean
  assist?: string
}): string {
  const assistText = !ownGoal && assist
    ? L(` (assist. ${assist})`, ` (assist ${assist})`, ` (asist. ${assist})`)
    : ''
  const goalText = ownGoal
    ? ours
      ? L(`GOOOOOL! gol contra de ${scorer}`, `GOOOAL! own goal by ${scorer}`, `¡GOOOOOL! gol en contra de ${scorer}`)
      : L(`gol deles: gol contra de ${scorer}`, `their goal: own goal by ${scorer}`, `gol de ellos: gol en contra de ${scorer}`)
    : ours
      ? L(`GOOOOOL! ${scorer}`, `GOOOAL! ${scorer}`, `¡GOOOOOL! ${scorer}`)
      : L(`gol deles: ${scorer}`, `their goal: ${scorer}`, `gol de ellos: ${scorer}`)
  return `⚽ ${goalText}${assistText}`
}

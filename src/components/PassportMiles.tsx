import { fmtNum, L } from '../i18n'
import { listText } from '../listText'
import {
  passBonusLabel,
  passFrameKey,
  passLevelLabel,
  passMilesLabel,
  passProgressInLevel,
  passRuleLines,
  passTierLabel,
  passTrailLegs,
  type MultiplayerPassMark,
  type MultiplayerPassProgressMark,
  type MultiplayerPassStatus,
  type PassRules,
} from '../multiplayerPass'
import { passSealLabel } from '../multiplayerPassLabels'
import { clubTitle } from './ClubIdentity'
import { PlayerFrame } from './PlayerFrame'

// The Passport of a season that counts miles (multiplayer season 7 on): the level and its bar, the
// trail (the 30 levels of the bonus in three legs, then the levels after 30, progress only), the
// week goal, the "Passaporte completo" seal and the rule. The Passport screen draws them above the
// pages of the competitions. Every number comes from multiplayer_pass_status(); a visitor without
// an account reads the rule alone.

/** The bar of the current level and the two lines under it, inside the season card. */
export function PassportMilesStatus({ pass }: { pass: MultiplayerPassStatus }) {
  // The level the Passport shows: past 30 from migration 0265, up to `topLevel`.
  const level = pass.progressLevel
  const progress = passProgressInLevel(pass)
  const last = pass.progressNextLevelMiles === null
  const bonus = passBonusLabel(pass.bonus)
  return (
    <>
      <div
        className="passport-stamp-bar passport-miles-bar"
        role="progressbar"
        aria-label={last
          ? L('Último nível do Passaporte', 'Last Passport level', 'Último nivel del Pasaporte')
          : L(`Progresso para o nível ${fmtNum(level + 1)}`, `Progress to level ${fmtNum(level + 1)}`, `Progreso hacia el nivel ${fmtNum(level + 1)}`)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progress.share}
      >
        <span style={{ width: `${progress.share}%` }} />
      </div>
      <div className="passport-status-bottom">
        <span>{passMilesLabel(pass.miles)}</span>
        <span>
          {last
            ? L('nível máximo', 'top level', 'nivel máximo')
            : L(
              `faltam ${fmtNum(progress.left)} para o nível ${fmtNum(level + 1)}`,
              `${fmtNum(progress.left)} to level ${fmtNum(level + 1)}`,
              `faltan ${fmtNum(progress.left)} para el nivel ${fmtNum(level + 1)}`,
            )}
        </span>
      </div>
      {bonus && (
        <p className="passport-miles-bonus">
          {L(
            `Seus pontos da temporada estão valendo ${bonus}.`,
            `Your season points are worth ${bonus}.`,
            `Tus puntos de la temporada valen ${bonus}.`,
          )}
        </p>
      )}
    </>
  )
}

function markPrize(mark: MultiplayerPassMark, last: boolean): string {
  const bonus = passBonusLabel(mark.bonus)
  const frame = last
    ? L('moldura Passaporte ouro', 'gold Passport frame', 'marco Pasaporte oro')
    : mark.tier === 'explorador'
      ? L('moldura Passaporte prata', 'silver Passport frame', 'marco Pasaporte plata')
      : L('moldura Passaporte bronze', 'bronze Passport frame', 'marco Pasaporte bronce')
  const parts = [
    L(`${bonus} nos pontos da temporada`, `${bonus} on your season points`, `${bonus} en tus puntos de la temporada`),
    frame,
  ]
  if (last) {
    const title = clubTitle('passport_master')
    parts.push(L(`título ${title}`, `the ${title} title`, `título ${title}`))
  }
  return listText(parts)
}

/**
 * The trail: one leg for each mark, ten levels a leg. The marks of the bonus (10, 20, 30) come
 * first, then the marks of the Passport after level 30 (40, 50, 60), which give no bonus and no
 * prize. `pass` null draws the trail of a visitor, with no level reached.
 */
export function PassportTrail({
  marks,
  progressMarks = [],
  topLevel,
  pass,
  seasonNumber,
  isMember,
}: {
  marks: readonly MultiplayerPassMark[]
  /** The marks after level 30; empty with a server before them. */
  progressMarks?: readonly MultiplayerPassProgressMark[]
  /** The last level of the Passport. */
  topLevel: number
  pass: MultiplayerPassStatus | null
  seasonNumber: number | null
  isMember: boolean
}) {
  // The level the Passport shows, past 30 too.
  const level = pass?.progressLevel ?? 0
  const miles = pass?.miles ?? 0
  const lastMark = marks[marks.length - 1]
  const legState = (reached: boolean, left: number, markMiles: number) => reached
    ? `✓ ${L('conquistado', 'reached', 'alcanzado')}`
    : pass
      ? L(`faltam ${fmtNum(left)} milhas`, `${fmtNum(left)} miles left`, `faltan ${fmtNum(left)} millas`)
      : passMilesLabel(markMiles)
  const legSteps = (from: number, steps: number, markLevel: number) => (
    // Thirty boxes say nothing one by one: the section title carries the level.
    <ol className="passport-leg-steps" aria-hidden="true">
      {Array.from({ length: steps }, (_, step) => {
        const stepLevel = from + step
        const classes = [
          'passport-step',
          stepLevel <= level ? 'is-reached' : '',
          stepLevel === level + 1 && pass ? 'is-next' : '',
          stepLevel === markLevel ? 'is-mark' : '',
        ].filter(Boolean).join(' ')
        return <li key={stepLevel} className={classes}>{stepLevel === markLevel ? '★' : stepLevel}</li>
      })}
    </ol>
  )
  const legCost = (from: number, markLevel: number, cost: number, markMiles: number) => (
    <p className="passport-leg-cost">
      {L(
        `Níveis ${fmtNum(from)} a ${fmtNum(markLevel)}: ${fmtNum(cost)} milhas cada · ${fmtNum(markMiles)} no total`,
        `Levels ${fmtNum(from)} to ${fmtNum(markLevel)}: ${fmtNum(cost)} miles each · ${fmtNum(markMiles)} in total`,
        `Niveles ${fmtNum(from)} a ${fmtNum(markLevel)}: ${fmtNum(cost)} millas cada uno · ${fmtNum(markMiles)} en total`,
      )}
    </p>
  )
  const keptBonus = lastMark ? passBonusLabel(lastMark.bonus) : ''
  return (
    <section className="passport-trail" aria-labelledby="passport-trail-title">
      <header className="passport-section-head">
        <h2 id="passport-trail-title" className="passport-section-title">
          {L('Trilha da temporada', 'Season trail', 'Ruta de la temporada')}
        </h2>
        <p className="passport-section-note">
          {pass
            ? L(`${passLevelLabel(level)} de ${fmtNum(topLevel)}`, `${passLevelLabel(level)} of ${fmtNum(topLevel)}`, `${passLevelLabel(level)} de ${fmtNum(topLevel)}`)
            : L(`${fmtNum(topLevel)} níveis`, `${fmtNum(topLevel)} levels`, `${fmtNum(topLevel)} niveles`)}
        </p>
      </header>
      <div className="passport-trail-legs">
        {passTrailLegs(marks, level).map(({ mark, from, steps, reached }, index) => {
          const fromMiles = marks[index - 1]?.miles ?? 0
          const cost = Math.round((mark.miles - fromMiles) / steps)
          const left = Math.max(0, mark.miles - miles)
          const last = index === marks.length - 1
          const tier = mark.tier ? passTierLabel(mark.tier) : passLevelLabel(mark.level)
          const frameKey = seasonNumber ? passFrameKey(seasonNumber, mark.level) : null
          return (
            <article key={mark.level} className={`passport-leg ${reached ? 'is-reached' : ''}`.trim()}>
              <header className="passport-leg-head">
                {frameKey && (
                  <PlayerFrame className="passport-leg-frame" frameKey={frameKey} isMember={isMember} iconVariant="seat" />
                )}
                <div className="passport-leg-copy">
                  <h3 className="passport-leg-title">
                    {tier} <span className="passport-leg-level">· {passLevelLabel(mark.level)}</span>
                  </h3>
                  <p className="passport-leg-prize">{markPrize(mark, last)}</p>
                </div>
                <span className="passport-leg-state">{legState(reached, left, mark.miles)}</span>
              </header>
              {legSteps(from, steps, mark.level)}
              {legCost(from, mark.level, cost, mark.miles)}
            </article>
          )
        })}
        {lastMark && passTrailLegs(progressMarks, level, lastMark.level).map(({ mark, from, steps, reached }, index) => {
          const fromMiles = progressMarks[index - 1]?.miles ?? lastMark.miles
          const cost = Math.round((mark.miles - fromMiles) / steps)
          const left = Math.max(0, mark.miles - miles)
          return (
            <article key={mark.level} className={`passport-leg is-progress ${reached ? 'is-reached' : ''}`.trim()}>
              <header className="passport-leg-head">
                <div className="passport-leg-copy">
                  <h3 className="passport-leg-title">{passLevelLabel(mark.level)}</h3>
                  {/* Progress only: the bonus, the frames and the title end at level 30. */}
                  <p className="passport-leg-prize">
                    {keptBonus
                      ? L(
                        `Só progresso do Passaporte: os pontos seguem ${keptBonus}, sem bônus nem prêmio a mais`,
                        `Passport progress only: your points stay ${keptBonus}, with no extra bonus or prize`,
                        `Solo progreso del Pasaporte: los puntos siguen ${keptBonus}, sin bono ni premio extra`,
                      )
                      : L(
                        'Só progresso do Passaporte, sem bônus nem prêmio a mais',
                        'Passport progress only, with no extra bonus or prize',
                        'Solo progreso del Pasaporte, sin bono ni premio extra',
                      )}
                  </p>
                </div>
                <span className="passport-leg-state">{legState(reached, left, mark.miles)}</span>
              </header>
              {legSteps(from, steps, mark.level)}
              {legCost(from, mark.level, cost, mark.miles)}
            </article>
          )
        })}
      </div>
    </section>
  )
}

/** The week goal and the "Passaporte completo" seal, side by side. */
export function PassportMilesGoals({
  pass,
  missingCompetitions,
}: {
  pass: MultiplayerPassStatus
  /** The names of the required competitions without a room this season, in page order. */
  missingCompetitions: readonly string[]
}) {
  const { rules } = pass
  const weekShare = Math.min(100, Math.round((pass.weekMiles / Math.max(1, rules.weekGoal)) * 100))
  const weekLeft = Math.max(0, rules.weekGoal - pass.weekMiles)
  const required = pass.requiredCompetitions.length
  const completeShare = required > 0 ? Math.round((pass.requiredPlayed / required) * 100) : 0
  return (
    <div className="passport-goals">
      <section className={`passport-goal ${pass.weekGoalReached ? 'is-done' : ''}`.trim()} aria-labelledby="passport-week-title">
        <h2 id="passport-week-title" className="passport-goal-title">
          {L(
            `Meta da semana ${fmtNum(pass.week)} de ${fmtNum(pass.weeks)}`,
            `Week ${fmtNum(pass.week)} of ${fmtNum(pass.weeks)} goal`,
            `Meta de la semana ${fmtNum(pass.week)} de ${fmtNum(pass.weeks)}`,
          )}
        </h2>
        <div
          className="passport-goal-bar"
          role="progressbar"
          aria-label={L('Milhas da semana', 'Miles this week', 'Millas de la semana')}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={weekShare}
        >
          <span style={{ width: `${weekShare}%` }} />
        </div>
        <p className="passport-goal-line">
          <strong>{fmtNum(Math.min(pass.weekMiles, rules.weekGoal))}/{fmtNum(rules.weekGoal)}</strong>{' '}
          {pass.weekGoalReached
            ? L(
              `milhas: meta batida, +${fmtNum(rules.weekBonus)} na conta.`,
              `miles: goal reached, +${fmtNum(rules.weekBonus)} added.`,
              `millas: meta cumplida, +${fmtNum(rules.weekBonus)} sumadas.`,
            )
            : L(
              `milhas. Faltam ${fmtNum(weekLeft)} para ganhar +${fmtNum(rules.weekBonus)}. A semana vai de segunda a domingo.`,
              `miles. ${fmtNum(weekLeft)} more for +${fmtNum(rules.weekBonus)}. The week runs from Monday to Sunday.`,
              `millas. Faltan ${fmtNum(weekLeft)} para ganar +${fmtNum(rules.weekBonus)}. La semana va de lunes a domingo.`,
            )}
        </p>
      </section>
      <section className={`passport-goal ${pass.allCompetitions ? 'is-done' : ''}`.trim()} aria-labelledby="passport-complete-title">
        <h2 id="passport-complete-title" className="passport-goal-title">
          {pass.allCompetitions ? `★ ${passSealLabel()}` : passSealLabel()}
        </h2>
        <div
          className="passport-goal-bar"
          role="progressbar"
          aria-label={L('Competições jogadas', 'Competitions played', 'Competiciones jugadas')}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={completeShare}
        >
          <span style={{ width: `${completeShare}%` }} />
        </div>
        <p className="passport-goal-line">
          <strong>{fmtNum(pass.requiredPlayed)}/{fmtNum(required)}</strong>{' '}
          {pass.allCompetitions
            ? L(
              `competições: +${fmtNum(rules.completeMiles)} milhas e o selo no seu perfil e no Ranking.`,
              `competitions: +${fmtNum(rules.completeMiles)} miles and the seal on your profile and on the Ranking.`,
              `competiciones: +${fmtNum(rules.completeMiles)} millas y el sello en tu perfil y en el Ranking.`,
            )
            : L(
              `competições. Jogue uma sala em cada uma e ganhe +${fmtNum(rules.completeMiles)} milhas e o selo no seu perfil e no Ranking.`,
              `competitions. Play one room in each for +${fmtNum(rules.completeMiles)} miles and the seal on your profile and on the Ranking.`,
              `competiciones. Juega una sala en cada una y gana +${fmtNum(rules.completeMiles)} millas y el sello en tu perfil y en el Ranking.`,
            )}
        </p>
        {!pass.allCompetitions && missingCompetitions.length > 0 && (
          <p className="passport-goal-missing">
            {missingCompetitions.length === 1
              ? L(`Falta: ${missingCompetitions[0]}.`, `Left: ${missingCompetitions[0]}.`, `Falta: ${missingCompetitions[0]}.`)
              : L(`Faltam: ${listText(missingCompetitions)}.`, `Left: ${listText(missingCompetitions)}.`, `Faltan: ${listText(missingCompetitions)}.`)}
          </p>
        )}
      </section>
    </div>
  )
}

/** The rule, one line for each source of miles, with what the player already took from each. */
export function PassportMilesRules({
  rules,
  requiredCount,
  pass,
}: {
  rules: PassRules
  requiredCount: number
  pass: MultiplayerPassStatus | null
}) {
  const earned: Record<string, number> | null = pass
    ? {
        room: pass.sources.rooms,
        day: pass.sources.days,
        competition: pass.sources.competitions,
        style: pass.sources.styles,
        complete: pass.sources.complete,
        week: pass.sources.weeks,
        small: pass.sources.smallRooms,
      }
    : null
  return (
    <section className="passport-rules" aria-labelledby="passport-rules-title">
      <header className="passport-section-head">
        <h2 id="passport-rules-title" className="passport-section-title">
          {L('Como ganhar milhas', 'How to earn miles', 'Cómo ganar millas')}
        </h2>
        {pass && <p className="passport-section-note">{L('e o que você já somou', 'and what you have so far', 'y lo que ya sumaste')}</p>}
      </header>
      <ul className="passport-rules-list">
        {passRuleLines(rules, requiredCount).map((line) => (
          <li key={line.id} className={`passport-rule is-${line.id}`}>
            <span className="passport-rule-miles">{line.miles}</span>
            <span className="passport-rule-label">{line.label}</span>
            {earned && <span className="passport-rule-earned">{fmtNum(earned[line.id] ?? 0)}</span>}
          </li>
        ))}
      </ul>
    </section>
  )
}

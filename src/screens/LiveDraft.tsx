import { Fragment, memo, useEffect, useEffectEvent, useMemo, useState } from 'react'
import { OverlaySheet } from '../components/OverlaySheet'
import { L, posLabel, posList, teamLabel } from '../i18n'
import {
  LIVE_DRAFT_LIST_MAX,
  liveDraftListMax,
  LIVE_DRAFT_LIST_TIMING,
  type LiveDraftActResult,
  type LiveDraftMeView,
  type LiveDraftOrderEntry,
  type LiveDraftPick,
  type LiveDraftPickSource,
  type LiveDraftRules,
  type LiveDraftSquadPlayer,
  type LiveDraftView,
} from '../multiplayerLiveDraft'
import { formatClock, liveDraftServerList, useLiveDraft, type LiveDraftLastResult } from '../multiplayerLiveDraftClient'
import { ovrTier } from '../ovrTier'
import { serverNow } from '../serverClock'

// The Weekend League live draft: one shared squad per round, 11 rounds. Phone first (portrait).
// The rules and the view shape live in src/multiplayerLiveDraft.ts. Spectators see the same
// screen without actions.
//
// Two rule sets share this screen. A draft that started before rules 2 ends with rules 1:
//   rules 1: choose one player, race, draw (3 steps).
//   rules 2: rank up to 5 players, then the result (2 steps). The phases are only choose and reveal.
// A view without `rules` comes from a server that only knows rules 1.

interface Props {
  code: string
  playerId?: string | null
  playerToken?: string | null
  // The room left the draft (the server committed every XI). The room screen refreshes.
  onRoomChanged?: () => void
}

type Sheet = 'order' | 'rules' | null
type StepState = 'todo' | 'current' | 'done'

function liveDraftRules(view: LiveDraftView): LiveDraftRules {
  return view.rules === 2 || view.rules === 3 ? view.rules : 1
}

const LIST_CHOOSE_SECONDS = LIVE_DRAFT_LIST_TIMING.chooseMs / 1000
const LIST_REVEAL_SECONDS = LIVE_DRAFT_LIST_TIMING.revealMs / 1000

// "Prioridade" is feminine in PT and ES.
function priorityOrdinal(n: number): string {
  const english = n % 100 >= 11 && n % 100 <= 13
    ? 'th'
    : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th'
  return L(`${n}ª`, `${n}${english}`, `${n}.ª`)
}

function playerLabel(pick: { name: string; overall: number }): string {
  return `${pick.name} (${pick.overall})`
}

function liveDraftSourceBadge(source: LiveDraftPickSource): { letter: string; label: string } {
  if (source === 'priority') return { letter: 'P', label: L('prioridade', 'priority', 'prioridad') }
  if (source === 'race') return { letter: L('C', 'R', 'C'), label: L('corrida', 'race', 'carrera') }
  if (source === 'random') return { letter: L('S', 'D', 'S'), label: L('sorteio', 'draw', 'sorteo') }
  if (source === 'best') return { letter: L('M', 'B', 'M'), label: L('melhor que sobrou', 'best left', 'mejor que quedó') }
  return { letter: L('R', 'F', 'R'), label: L('reforço', 'filler', 'refuerzo') }
}

// Rules 2 has two steps: the choice and the result. A phase of rules 1 shows as the result.
function phaseSteps(phase: LiveDraftView['phase'], rules: LiveDraftRules = 1): StepState[] {
  if (rules === 2) {
    if (phase === 'choose') return ['current', 'todo']
    if (phase === 'done') return ['done', 'done']
    if (phase === 'intro') return ['todo', 'todo']
    return ['done', 'current']
  }
  if (phase === 'choose') return ['current', 'todo', 'todo']
  if (phase === 'reveal') return ['done', 'todo', 'todo']
  if (phase === 'race') return ['done', 'current', 'todo']
  if (phase === 'gap') return ['done', 'done', 'current']
  if (phase === 'done') return ['done', 'done', 'done']
  return ['todo', 'todo', 'todo']
}

function phaseClockLabel(phase: LiveDraftView['phase'], rules: LiveDraftRules = 1): string {
  if (phase === 'intro') return L('Começa em', 'Starts in', 'Empieza en')
  if (phase === 'choose') return L('Escolha termina em', 'Choice ends in', 'La elección termina en')
  if (phase === 'reveal' && rules === 1) return L('Corrida abre em', 'Race opens in', 'La carrera abre en')
  if (phase === 'race') return L('Corrida termina em', 'Race ends in', 'La carrera termina en')
  return L('Próxima rodada em', 'Next round in', 'Próxima ronda en')
}

function orderEntry(view: LiveDraftView, playerId: string): LiveDraftOrderEntry | undefined {
  return view.order.find((entry) => entry.playerId === playerId)
}

function squadPlayer(view: LiveDraftView, index: number | null): LiveDraftSquadPlayer | undefined {
  return index == null ? undefined : view.squad?.players.find((player) => player.i === index)
}

// The pick that ends my round, in the words of the spec: one line per source.
function pickLine(pick: LiveDraftPick): string {
  const label = playerLabel(pick)
  if (pick.source === 'filler') {
    return L(
      `Reforço: ninguém do elenco servia — você recebeu ${label} (pior que o elenco).`,
      `Filler: nobody in the squad fit — you got ${label} (weaker than the squad).`,
      `Refuerzo: nadie del plantel servía — recibiste a ${label} (peor que el plantel).`,
    )
  }
  if (pick.source === 'random') return L(`Sorteio: você recebeu ${label}.`, `Draw: you got ${label}.`, `Sorteo: recibiste a ${label}.`)
  if (pick.source === 'best') return L(`Você ficou com o melhor que sobrou: ${label}.`, `You got the best player left: ${label}.`, `Te quedaste con el mejor que quedó: ${label}.`)
  if (pick.source === 'race') return L(`Você pegou ${label} na corrida.`, `You took ${label} in the race.`, `Tomaste a ${label} en la carrera.`)
  return L(`Você levou ${label}.`, `You got ${label}.`, `Te llevaste a ${label}.`)
}

function spectatorLine(phase: LiveDraftView['phase'], rules: LiveDraftRules = 1): string {
  if (rules === 2) {
    if (phase === 'choose') return L('Os técnicos montam a lista em segredo. Quem tem prioridade maior escolhe primeiro.', 'The managers build their lists in secret. The best priority picks first.', 'Los técnicos arman su lista en secreto. La mejor prioridad elige primero.')
    if (phase === 'reveal') return L('Revelando o resultado da rodada.', 'Revealing the result of the round.', 'Revelando el resultado de la ronda.')
  }
  if (phase === 'intro') return L('O draft ao vivo começa em instantes.', 'The live draft starts in a moment.', 'El draft en vivo empieza en un momento.')
  if (phase === 'choose' && rules === 3) return L('Os técnicos marcam até 2 jogadores em segredo. Quem tem prioridade maior escolhe primeiro.', 'The managers mark up to 2 players in secret. The best priority picks first.', 'Los técnicos marcan hasta 2 jugadores en secreto. La mejor prioridad elige primero.')
  if (phase === 'choose') return L('Os técnicos escolhem em segredo. Quem tem prioridade maior leva o jogador disputado.', 'The managers choose in secret. The best priority takes a contested player.', 'Los técnicos eligen en secreto. La mejor prioridad se lleva al jugador disputado.')
  if (phase === 'reveal') return L('Revelando as escolhas.', 'Revealing the choices.', 'Revelando las elecciones.')
  if (phase === 'race') return L('Corrida! Quem tocar primeiro leva.', 'Race! First tap wins.', '¡Carrera! Quien toque primero se lo lleva.')
  if (phase === 'gap') {
    return rules === 3
      ? L('Quem ficou sem jogador leva o melhor que sobrou.', 'Whoever has no player gets the best one left.', 'Quien quedó sin jugador se lleva el mejor que quedó.')
      : L('Sorteio para quem ficou sem jogador.', 'A draw for whoever has no player.', 'Sorteo para quien quedó sin jugador.')
  }
  return L('Draft encerrado. O campeonato começa em instantes.', 'Draft over. The tournament starts in a moment.', 'Draft terminado. El torneo empieza en un momento.')
}

function liveDraftInstruction(view: LiveDraftView): string {
  const me = view.me
  const rules = liveDraftRules(view)
  if (!me) return spectatorLine(view.phase, rules)
  if (view.phase === 'intro') {
    return L(
      'O draft ao vivo começa em instantes. São 11 rodadas: um elenco por rodada, 1 jogador por técnico.',
      'The live draft starts in a moment. 11 rounds: one squad per round, 1 player per manager.',
      'El draft en vivo empieza en un momento. 11 rondas: un plantel por ronda, 1 jugador por técnico.',
    )
  }
  if (view.phase === 'done') {
    return L('Draft encerrado! Seu XI está pronto. O campeonato começa em instantes.', 'Draft over! Your XI is ready. The tournament starts in a moment.', '¡Draft terminado! Tu XI está listo. El torneo empieza en un momento.')
  }
  const pick = me.pick
  if (pick?.source === 'filler') return pickLine(pick)
  if (view.phase === 'choose') {
    const rank = priorityOrdinal(me.rank)
    const total = view.order.length
    if (rules === 3 && me.eligible.length > 0) {
      return L(
        `Toque até 2 jogadores, em ordem. Quem tem prioridade maior escolhe primeiro: você leva o primeiro da sua lista que estiver livre. Se levarem os 2, você vai pra corrida. Sua prioridade: ${rank} de ${total}.`,
        `Tap up to 2 players, in order. The best priority picks first: you get the first player of your list who is free. If both are taken, you go to the race. Your priority: ${rank} of ${total}.`,
        `Toca hasta 2 jugadores, en orden. Elige primero la mejor prioridad: te llevas al primero de tu lista que esté libre. Si se llevan a los 2, vas a la carrera. Tu prioridad: ${rank} de ${total}.`,
      )
    }
    if (rules === 2 || rules === 3) {
      if (me.eligible.length === 0) {
        return L(
          'Nenhum jogador do elenco serve pro seu XI. No fim da rodada, você recebe um reforço.',
          'No player of the squad fits your XI. At the end of the round, you get a filler.',
          'Ningún jugador del plantel sirve para tu XI. Al final de la ronda, recibes un refuerzo.',
        )
      }
      return L(
        `Toque até ${LIVE_DRAFT_LIST_MAX} jogadores, na ordem que você prefere. No fim, quem tem prioridade maior escolhe primeiro: você leva o primeiro da sua lista que ainda estiver livre. Sua prioridade: ${rank} de ${total}.`,
        `Tap up to ${LIVE_DRAFT_LIST_MAX} players, in the order you prefer. At the end, the best priority picks first: you get the first player of your list who is still free. Your priority: ${rank} of ${total}.`,
        `Toca hasta ${LIVE_DRAFT_LIST_MAX} jugadores, en el orden que prefieras. Al final, elige primero quien tiene mejor prioridad: te llevas al primero de tu lista que siga libre. Tu prioridad: ${rank} de ${total}.`,
      )
    }
    return L(
      `Escolha 1 jogador. Se alguém escolher o mesmo, leva quem tem prioridade maior. Sua prioridade: ${rank} de ${total}.`,
      `Choose 1 player. If somebody chooses the same one, the better priority takes him. Your priority: ${rank} of ${total}.`,
      `Elige 1 jugador. Si alguien elige el mismo, se lo lleva la mejor prioridad. Tu prioridad: ${rank} de ${total}.`,
    )
  }
  if (view.phase === 'reveal') {
    if (rules === 2) {
      return pick
        ? pickLine(pick)
        : L('Revelando o resultado. A próxima rodada abre em instantes.', 'Revealing the result. The next round opens in a moment.', 'Revelando el resultado. La próxima ronda abre en un momento.')
    }
    return pick
      ? pickLine(pick)
      : L('Revelando as escolhas. A corrida abre em instantes.', 'Revealing the choices. The race opens in a moment.', 'Revelando las elecciones. La carrera abre en un momento.')
  }
  if (view.phase === 'race') {
    return pick
      ? L(`Você já tem ${playerLabel(pick)}. Aguarde a corrida.`, `You already have ${playerLabel(pick)}. Wait for the race.`, `Ya tienes a ${playerLabel(pick)}. Espera la carrera.`)
      : L('Corrida! Toque num jogador livre — quem tocar primeiro leva.', 'Race! Tap a free player — the first tap wins.', '¡Carrera! Toca un jugador libre — quien toque primero se lo lleva.')
  }
  return pick ? pickLine(pick) : L('Próxima rodada em instantes.', 'Next round in a moment.', 'Próxima ronda en un momento.')
}

type RevealBanner = { tone: 'win' | 'lose' | 'info'; text: string }

// The reveal banner of rules 2: where my pick stood in my list.
function liveDraftListBanner(view: LiveDraftView, me: LiveDraftMeView): RevealBanner | null {
  const pick = me.pick
  if (!pick || pick.source === 'filler') return null // the instruction line has the filler copy
  if (pick.source === 'priority') {
    const place = pick.squadIndex == null ? -1 : liveDraftServerList(view).indexOf(pick.squadIndex) + 1
    if (place < 1) return { tone: 'win', text: L(`Você levou ${pick.name}`, `You got ${pick.name}`, `Te llevaste a ${pick.name}`) }
    const ordinal = priorityOrdinal(place)
    return {
      tone: 'win',
      text: L(`Você levou ${pick.name} (sua ${ordinal} opção)`, `You got ${pick.name} (your ${ordinal} pick)`, `Te llevaste a ${pick.name} (tu ${ordinal} opción)`),
    }
  }
  // 'best' (or 'random' in a draft from before this change): the list ran out or was empty.
  const how = pick.source === 'best'
    ? L(`Ficou com o melhor que sobrou: ${pick.name} (${pick.overall})`, `You got the best player left: ${pick.name} (${pick.overall})`, `Te quedaste con el mejor que quedó: ${pick.name} (${pick.overall})`)
    : L(`Sorteio: ${pick.name}`, `Draw: ${pick.name}`, `Sorteo: ${pick.name}`)
  if (liveDraftServerList(view).length > 0) {
    return { tone: 'lose', text: L(`Ninguém da sua lista sobrou. ${how}`, `Nobody from your list was left. ${how}`, `Nadie de tu lista quedó libre. ${how}`) }
  }
  return { tone: 'info', text: L(`Você não escolheu. ${how}`, `You chose nobody. ${how}`, `No elegiste a nadie. ${how}`) }
}

// The reveal banner: who won my choice.
function liveDraftRevealBanner(view: LiveDraftView): RevealBanner | null {
  const me = view.me
  if (!me || view.phase !== 'reveal') return null
  if (liveDraftRules(view) === 2) return liveDraftListBanner(view, me)
  if (liveDraftRules(view) === 3) {
    if (me.pick?.source === 'priority') return liveDraftListBanner(view, me)
    if (me.pick) return null
    return liveDraftServerList(view).length > 0
      ? { tone: 'lose', text: L('Levaram os jogadores da sua lista. Prepare-se pra corrida!', 'The players of your list were taken. Get ready for the race!', 'Se llevaron a los jugadores de tu lista. ¡Prepárate para la carrera!') }
      : { tone: 'info', text: L('Você não escolheu. Prepare-se pra corrida!', 'You chose nobody. Get ready for the race!', 'No elegiste a nadie. ¡Prepárate para la carrera!') }
  }
  if (me.pick?.source === 'priority') return { tone: 'win', text: L(`Você levou ${me.pick.name}`, `You got ${me.pick.name}`, `Te llevaste a ${me.pick.name}`) }
  if (me.pick) return null
  const chosen = squadPlayer(view, me.choice)
  if (!chosen) {
    return { tone: 'info', text: L('Você não escolheu ninguém. Prepare-se para a corrida.', 'You chose nobody. Get ready for the race.', 'No elegiste a nadie. Prepárate para la carrera.') }
  }
  const contest = view.contested.find((entry) => entry.i === chosen.i)
  const winner = contest ? orderEntry(view, contest.winner) : undefined
  if (!winner) {
    return { tone: 'info', text: L(`Sua escolha ${chosen.name} não valeu. Prepare-se para a corrida.`, `Your choice ${chosen.name} did not count. Get ready for the race.`, `Tu elección ${chosen.name} no valió. Prepárate para la carrera.`) }
  }
  return {
    tone: 'lose',
    text: L(
      `Você perdeu ${chosen.name} para ${winner.displayName} (prioridade ${winner.rank})`,
      `You lost ${chosen.name} to ${winner.displayName} (priority ${winner.rank})`,
      `Perdiste a ${chosen.name} ante ${winner.displayName} (prioridad ${winner.rank})`,
    ),
  }
}

function actResultLine(last: LiveDraftLastResult | null, view: LiveDraftView): string | null {
  if (!last || last.round !== view.round) return null
  const result: LiveDraftActResult = last.result
  if (liveDraftRules(view) === 3) {
    if (result === 'chosen' && view.phase === 'choose') return L('Lista salva. Você pode mudar até o fim do tempo.', 'List saved. You can change it until the time ends.', 'Lista guardada. Puedes cambiarla hasta el final del tiempo.')
    if (result === 'not-eligible' && view.phase === 'choose') return L('Um jogador da lista não cabe mais no seu XI. A lista voltou ao último estado salvo.', 'A player of the list no longer fits your XI. The list went back to the last saved one.', 'Un jugador de la lista ya no cabe en tu XI. La lista volvió al último estado guardado.')
    if (result === 'reveal') return L('O tempo da escolha acabou. A corrida abre em instantes.', 'The choose time is over. The race opens in a moment.', 'Se acabó el tiempo de elegir. La carrera abre en un momento.')
  }
  if (liveDraftRules(view) === 2) {
    if (result === 'chosen' && view.phase === 'choose') return L('Lista salva. Você pode mudar até o fim do tempo.', 'List saved. You can change it until the time ends.', 'Lista guardada. Puedes cambiarla hasta el final del tiempo.')
    if (result === 'not-eligible') return L('Um jogador da lista não cabe mais no seu XI. A lista voltou ao último estado salvo.', 'A player of the list no longer fits your XI. The list went back to the last saved one.', 'Un jugador de la lista ya no cabe en tu XI. La lista volvió al último estado guardado.')
    if (result === 'reveal' || result === 'closed') return L('O tempo acabou. Valeu a última lista salva.', 'Time is up. The last saved list counts.', 'Se acabó el tiempo. Cuenta la última lista guardada.')
  }
  if (result === 'chosen' && view.phase === 'choose') return L('Escolha registrada. Você pode trocar até o fim do tempo.', 'Choice saved. You can change it until the time ends.', 'Elección guardada. Puedes cambiarla hasta el final del tiempo.')
  if (result === 'taken') return L('Alguém tocou antes. Escolha outro jogador livre.', 'Somebody tapped first. Choose another free player.', 'Alguien tocó antes. Elige otro jugador libre.')
  if (result === 'not-eligible') return L('Esse jogador não cabe no seu XI.', 'This player does not fit your XI.', 'Ese jugador no cabe en tu XI.')
  if (result === 'already-picked') return L('Você já tem um jogador nesta rodada.', 'You already have a player this round.', 'Ya tienes un jugador en esta ronda.')
  if (result === 'reveal') return L('Calma: a corrida ainda não abriu.', 'Wait: the race is not open yet.', 'Calma: la carrera todavía no abrió.')
  if (result === 'closed') return L('Essa fase já terminou.', 'This phase is over.', 'Esta fase ya terminó.')
  if (result === 'not-in-draft') return L('Você não está neste draft.', 'You are not in this draft.', 'No estás en este draft.')
  return null
}

function fitChip(me: LiveDraftMeView): { text: string; tone: 'ok' | 'amber' | 'red' } {
  const n = me.eligible.length
  const text = n === 0
    ? L('Nenhum jogador serve pra você', 'No player fits you', 'Ningún jugador te sirve')
    : n === 1
      ? L('1 jogador serve pra você', '1 player fits you', '1 jugador te sirve')
      : L(`${n} jogadores servem pra você`, `${n} players fit you`, `${n} jugadores te sirven`)
  return { text, tone: n <= 2 ? 'red' : n <= 5 ? 'amber' : 'ok' }
}

// Squad order for the whole round: players that fit my open slots first, then the rest.
// The open slots include the slot of this round's pick, so the order does not move after a pick.
function orderedSquad(view: LiveDraftView): { player: LiveDraftSquadPlayer; fits: boolean }[] {
  const players = view.squad?.players ?? []
  const me = view.me
  const open = new Set(me?.slots.filter((slot) => !slot.pick || slot.pick.round === view.round).map((slot) => slot.pos) ?? [])
  return players
    .map((player) => ({ player, fits: !me || player.pos.some((pos) => open.has(pos)) }))
    .sort((a, b) => Number(b.fits) - Number(a.fits) || b.player.overall - a.player.overall || a.player.name.localeCompare(b.player.name))
}

function LiveDraftCountdown({ endsAt, label }: { endsAt: number | null; label: string }) {
  const [now, setNow] = useState(() => serverNow())
  useEffect(() => {
    if (endsAt == null) return
    setNow(serverNow())
    const timer = window.setInterval(() => setNow(serverNow()), 250)
    return () => window.clearInterval(timer)
  }, [endsAt])
  if (endsAt == null) return null
  const left = Math.max(0, endsAt - now)
  return (
    <div className={`live-draft-clock ${left > 0 && left <= 5_000 ? 'is-urgent' : ''}`} role="timer">
      <span className="live-draft-clock-label">{left > 0 ? label : L('aguardando servidor', 'waiting for the server', 'esperando al servidor')}</span>
      <strong className="live-draft-clock-value">{formatClock(left)}</strong>
    </div>
  )
}

function LiveDraftStepper({ phase, rules }: { phase: LiveDraftView['phase']; rules: LiveDraftRules }) {
  const states = phaseSteps(phase, rules)
  const labels = rules === 2
    ? [L('Escolha', 'Choose', 'Elección'), L('Resultado', 'Result', 'Resultado')]
    : [L('Escolha', 'Choose', 'Elección'), L('Corrida', 'Race', 'Carrera'), rules === 3 ? L('Sobra', 'Leftover', 'Sobra') : L('Sorteio', 'Draw', 'Sorteo')]
  return (
    <ol className={`live-draft-steps ${rules === 2 ? 'is-two' : ''}`} aria-label={L('Fases da rodada', 'Round phases', 'Fases de la ronda')}>
      {labels.map((label, index) => (
        <li key={label} className={`is-${states[index]}`} aria-current={states[index] === 'current' ? 'step' : undefined}>
          <span className="live-draft-step-number" aria-hidden="true">{states[index] === 'done' ? '✓' : index + 1}</span>
          <span className="live-draft-step-label">{label}</span>
        </li>
      ))}
    </ol>
  )
}

function LiveDraftXI({ me, rules }: { me: LiveDraftMeView; rules: LiveDraftRules }) {
  const picked = me.slots.filter((slot) => slot.pick)
  const average = picked.length ? Math.round(picked.reduce((sum, slot) => sum + (slot.pick?.overall ?? 0), 0) / picked.length) : null
  return (
    <section className="live-draft-xi" aria-labelledby="live-draft-xi-title">
      <header>
        <h3 id="live-draft-xi-title">{L('Meu XI', 'My XI', 'Mi XI')} · {picked.length}/{me.slots.length}</h3>
        {average != null && <span>{L('média', 'average', 'media')} {average}</span>}
      </header>
      <ol>
        {me.slots.map((slot, index) => {
          const badge = slot.pick ? liveDraftSourceBadge(slot.pick.source) : null
          return (
            <li key={index} className={slot.pick ? 'is-filled' : 'is-open'}>
              <span className="live-draft-xi-pos">{posLabel(slot.pos)}</span>
              <span className="live-draft-xi-name">{slot.pick ? slot.pick.name : '—'}</span>
              {slot.pick && <span className={`live-draft-ovr ${ovrTier(slot.pick.overall)}`}>{slot.pick.overall}</span>}
              {badge && (
                <abbr className={`live-draft-badge is-${slot.pick?.source}`} title={badge.label} aria-label={badge.label}>{badge.letter}</abbr>
              )}
            </li>
          )
        })}
      </ol>
      <p className="live-draft-legend">
        {(rules === 2 ? (['priority', 'best', 'filler'] as const) : rules === 3 ? (['priority', 'race', 'best', 'filler'] as const) : (['priority', 'race', 'random', 'filler'] as const)).map((source) => {
          const badge = liveDraftSourceBadge(source)
          return <span key={source}><b>{badge.letter}</b>={badge.label}</span>
        })}
      </p>
    </section>
  )
}

function LiveDraftOrderList({ view }: { view: LiveDraftView }) {
  return (
    <ol className="live-draft-order">
      {view.order.map((entry) => (
        <li key={entry.playerId} className={entry.playerId === view.me?.playerId ? 'is-me' : undefined}>
          <span className="live-draft-order-rank">{entry.rank}</span>
          <span className="live-draft-order-name">
            {entry.displayName}
            {entry.playerId === view.me?.playerId && <small> · {L('você', 'you', 'tú')}</small>}
          </span>
          {entry.picked && <span className="live-draft-tag">✓ {L('já tem jogador', 'has a player', 'ya tiene jugador')}</span>}
          {entry.absent && <span className="live-draft-tag is-muted">{L('ausente', 'away', 'ausente')}</span>}
        </li>
      ))}
    </ol>
  )
}

// Rules 2: my ranked list of this round, above the squad. It shows only my list.
function LiveDraftListPanel({ view, list, saving, alert }: { view: LiveDraftView; list: number[]; saving: boolean; alert: boolean }) {
  const max = liveDraftListMax(liveDraftRules(view))
  const full = list.length >= max
  return (
    <div className="live-draft-list" role="group" aria-label={L('Sua lista', 'Your list', 'Tu lista')}>
      <p className="live-draft-list-title">
        <b>{L('Sua lista', 'Your list', 'Tu lista')}</b> · {list.length}/{max}
        {saving && <> · <span className="live-draft-list-saving">{L('salvando…', 'saving…', 'guardando…')}</span></>}
      </p>
      {list.length > 0 && (
        <ol className="live-draft-list-items">
          {list.map((index, place) => (
            <li key={index}>
              <span className="live-draft-rank" aria-hidden="true">{place + 1}</span>
              <span className="live-draft-list-name">{squadPlayer(view, index)?.name ?? '—'}</span>
            </li>
          ))}
        </ol>
      )}
      <p className={`live-draft-hint ${full && alert ? 'is-alert' : ''}`} role="status">
        {full
          ? L(`Lista cheia: ${max} de ${max}. Toque num jogador da lista para tirar.`, `List full: ${max} of ${max}. Tap a player of the list to remove him.`, `Lista llena: ${max} de ${max}. Toca un jugador de la lista para quitarlo.`)
          : list.length === 0
            ? L('Toque num jogador para começar a lista.', 'Tap a player to start the list.', 'Toca un jugador para empezar la lista.')
            : L('Toque de novo num jogador da lista para tirar.', 'Tap a player of the list again to remove him.', 'Toca de nuevo un jugador de la lista para quitarlo.')}
      </p>
    </div>
  )
}

// memo: the room screen re-renders every second for its own clocks.
export const LiveDraft = memo(function LiveDraft({ code, playerId, playerToken, onRoomChanged }: Props) {
  const { view, roomStatus, act, pending, lastResult, error, list, listSaving, toggleListPlayer } = useLiveDraft({ code, playerId, playerToken, enabled: true })
  const [sheet, setSheet] = useState<Sheet>(null)
  // The round of the last tap on a full list. It makes the hint of a full list louder.
  const [fullTapRound, setFullTapRound] = useState<number | null>(null)

  const roomChanged = useEffectEvent(() => { onRoomChanged?.() })
  useEffect(() => {
    if (roomStatus && roomStatus !== 'drafting') roomChanged()
  }, [roomStatus])

  const rows = useMemo(() => (view ? orderedSquad(view) : []), [view])

  if (!view) {
    return (
      <section className="paper-panel live-draft live-draft-loading" aria-busy="true">
        <p className="live-draft-kicker">{L('DRAFT AO VIVO', 'LIVE DRAFT', 'DRAFT EN VIVO')}</p>
        <p role="status">
          {error && error !== 'live-draft-missing'
            ? L('Não foi possível carregar o draft. Tentando de novo…', 'Could not load the draft. Retrying…', 'No se pudo cargar el draft. Reintentando…')
            : L('Preparando o draft ao vivo…', 'Preparing the live draft…', 'Preparando el draft en vivo…')}
        </p>
      </section>
    )
  }

  const me = view.me
  const takenBy = new Map(view.roundPicks.filter((pick) => pick.squadIndex != null).map((pick) => [pick.squadIndex as number, pick]))
  const contested = new Map(view.contested.map((entry) => [entry.i, entry]))
  const rules = liveDraftRules(view)
  const actPhase = view.phase === 'choose' || view.phase === 'race'
  // Rules 2: a tap changes my local list at once, so a send in flight never locks the cards.
  // Rules 3 build the list in the choose phase and race with one claim, like rules 1.
  const listTap = rules === 2 || (rules === 3 && view.phase === 'choose')
  const canAct = !!me && !me.pick && actPhase && (listTap || pending == null)
  const eligible = new Set(me?.eligible ?? [])
  const listOpen = listTap && !!me && !me.pick && view.phase === 'choose'
  const listPlaces = new Map(list.map((index, place) => [index, place]))
  const banner = liveDraftRevealBanner(view)
  const resultLine = actResultLine(lastResult, view)
  const chip = me && !me.pick && view.squad && view.phase !== 'gap' && view.phase !== 'done' ? fitChip(me) : null
  const firstUnfit = rows.findIndex((row) => !row.fits)
  const title = view.phase === 'done'
    ? L('Draft encerrado', 'Draft over', 'Draft terminado')
    : view.round === 0
      ? L('Prepare-se', 'Get ready', 'Prepárate')
      : L(`Rodada ${view.round}/${view.rounds}`, `Round ${view.round}/${view.rounds}`, `Ronda ${view.round}/${view.rounds}`)

  return (
    <section className={`paper-panel live-draft is-${view.phase}${rules !== 1 ? ' is-list-rules' : ''}`} aria-labelledby="live-draft-title">
      <header className="live-draft-head">
        <div className="live-draft-head-row">
          <div>
            <p className="live-draft-kicker">{L('DRAFT AO VIVO', 'LIVE DRAFT', 'DRAFT EN VIVO')}</p>
            <h2 id="live-draft-title">{title}</h2>
          </div>
          <LiveDraftCountdown endsAt={view.phase === 'done' ? null : view.phaseEndsAt} label={phaseClockLabel(view.phase, rules)} />
        </div>
        <LiveDraftStepper phase={view.phase} rules={rules} />
        <p className="live-draft-instruction" role="status" aria-live="polite">{liveDraftInstruction(view)}</p>
        <div className="live-draft-tools">
          {chip && <span className={`live-draft-fit is-${chip.tone}`}>{chip.tone !== 'ok' && <span aria-hidden="true">⚠ </span>}{chip.text}</span>}
          {view.order.length > 0 && (
            <button type="button" className="chip" onClick={() => setSheet('order')}>
              {me ? L(`Prioridade ${priorityOrdinal(me.rank)}`, `Priority ${priorityOrdinal(me.rank)}`, `Prioridad ${priorityOrdinal(me.rank)}`) : L('Ordem de prioridade', 'Priority order', 'Orden de prioridad')}
            </button>
          )}
          <button type="button" className="chip" onClick={() => setSheet('rules')}>{L('Como funciona', 'How it works', 'Cómo funciona')}</button>
        </div>
      </header>

      {banner && <p className={`live-draft-banner is-${banner.tone}`} role="status">{banner.tone === 'win' ? '✓ ' : banner.tone === 'lose' ? '✗ ' : ''}{banner.text}</p>}
      {resultLine && <p className="live-draft-result" role="status">{resultLine}</p>}
      {me?.absent && actPhase && !me.pick && (
        <p className="live-draft-result">{L('Você ficou fora nas últimas rodadas. Toque num jogador para voltar.', 'You were away for the last rounds. Tap a player to come back.', 'Estuviste ausente en las últimas rondas. Toca un jugador para volver.')}</p>
      )}
      {error && <p className="live-draft-result is-muted" role="status">{L('Conexão instável. Tentando de novo…', 'Unstable connection. Retrying…', 'Conexión inestable. Reintentando…')}</p>}

      <div className="live-draft-body">
        <div className="live-draft-squad">
          {view.squad ? (
            <>
              <h3 className="live-draft-squad-title">{teamLabel(view.squad.club, view.squad.year)}</h3>
              {listOpen && <LiveDraftListPanel view={view} list={list} saving={listSaving} alert={fullTapRound === view.round} />}
              <ul className="live-draft-players">
                {rows.map(({ player, fits }, index) => {
                  const taken = takenBy.get(player.i)
                  const mine = !!taken && taken.playerId === me?.playerId
                  // Rules 2: the place in my list (0 = first option). The list shows in the choose and the reveal.
                  const place = rules !== 1 && me && (view.phase === 'choose' || view.phase === 'reveal') ? listPlaces.get(player.i) : undefined
                  const listed = place != null && view.phase === 'choose' && !taken
                  const chosen = rules !== 1 ? listed : view.phase === 'choose' && me?.choice === player.i && !taken
                  const contest = contested.get(player.i)
                  const enabled = canAct && (eligible.has(player.i) || listed)
                  const classes = [
                    'live-draft-player',
                    !fits && 'is-unfit',
                    taken && 'is-taken',
                    mine && 'is-mine',
                    chosen && 'is-chosen',
                    place != null && 'is-listed',
                    pending === player.i && 'is-pending',
                  ].filter(Boolean).join(' ')
                  return (
                    <Fragment key={player.i}>
                      {index === firstUnfit && (
                        <li className="live-draft-divider-row">
                          <p className="live-draft-divider">{L('Não servem pra você', 'Do not fit you', 'No te sirven')}</p>
                        </li>
                      )}
                      <li>
                        <button
                          type="button"
                          className={classes}
                          disabled={!enabled}
                          aria-pressed={me ? chosen : undefined}
                          onClick={() => {
                            if (!listTap) {
                              void act(player.i)
                              return
                            }
                            setFullTapRound(toggleListPlayer(player.i) === 'full' ? view.round : null)
                          }}
                        >
                          {place != null && <span className="live-draft-rank" aria-hidden="true">{place + 1}</span>}
                          <span className={`live-draft-ovr ${ovrTier(player.overall)}`}>{player.overall}</span>
                          <span className="live-draft-player-pos">{posList(player.pos)}</span>
                          <span className="live-draft-player-name">{player.name}</span>
                          <span className="live-draft-player-status">
                            {pending === player.i && L('enviando…', 'sending…', 'enviando…')}
                            {pending !== player.i && taken && (mine
                              ? L('✓ seu', '✓ yours', '✓ tuyo')
                              : L(`levado por ${taken.displayName}`, `taken by ${taken.displayName}`, `se lo llevó ${taken.displayName}`))}
                            {pending !== player.i && !taken && chosen && (place != null
                              ? L(`✓ opção ${place + 1}`, `✓ pick ${place + 1}`, `✓ opción ${place + 1}`)
                              : L('✓ sua escolha', '✓ your choice', '✓ tu elección'))}
                            {contest && contest.contenders > 1 && (
                              <small>{L(`${contest.contenders} na disputa`, `${contest.contenders} contenders`, `${contest.contenders} en disputa`)}</small>
                            )}
                          </span>
                        </button>
                      </li>
                    </Fragment>
                  )
                })}
              </ul>
            </>
          ) : (
              <p className="live-draft-empty">
                {view.phase === 'done'
                  ? L('Todos os XIs estão prontos.', 'Every XI is ready.', 'Todos los XI están listos.')
                  : L('O elenco da rodada aparece aqui.', 'The round squad shows here.', 'El plantel de la ronda aparece aquí.')}
              </p>
          )}
        </div>
        {me && <LiveDraftXI me={me} rules={rules} />}
      </div>

      <OverlaySheet open={sheet === 'order'} onClose={() => setSheet(null)} desktop="modal" labelledBy="live-draft-order-title" className="live-draft-sheet">
        <div className="live-draft-sheet-body">
          <h2 id="live-draft-order-title">{L('Prioridade desta rodada', 'This round’s priority', 'Prioridad de esta ronda')}</h2>
          <p>{L('1 = prioridade maior. A ordem muda a cada rodada.', '1 = best priority. The order changes every round.', '1 = mejor prioridad. El orden cambia en cada ronda.')}</p>
          <LiveDraftOrderList view={view} />
          <button type="button" className="btn" onClick={() => setSheet(null)}>{L('Fechar', 'Close', 'Cerrar')}</button>
        </div>
      </OverlaySheet>
      <OverlaySheet open={sheet === 'rules'} onClose={() => setSheet(null)} desktop="modal" labelledBy="live-draft-rules-title" className="live-draft-sheet">
        <div className="live-draft-sheet-body">
          <h2 id="live-draft-rules-title">{L('Como funciona o draft ao vivo', 'How the live draft works', 'Cómo funciona el draft en vivo')}</h2>
          <p>{L('11 rodadas. Em cada rodada, todos veem o mesmo elenco e cada técnico leva 1 jogador. O jogador entra sozinho numa posição livre do seu esquema.', '11 rounds. Each round, everybody sees the same squad and each manager gets 1 player. The player goes straight into an open position of your formation.', '11 rondas. En cada ronda, todos ven el mismo plantel y cada técnico se lleva 1 jugador. El jugador entra solo en una posición libre de tu esquema.')}</p>
          {rules === 3 ? (
            <ol className="live-draft-rules">
              <li><b>{L('Escolha', 'Choose', 'Elección')}</b> · {L('15 s para marcar até 2 jogadores, em ordem. Ninguém vê a lista dos outros. No fim, os técnicos escolhem um por vez, na ordem de prioridade da rodada: cada um leva o primeiro da sua lista que estiver livre. A prioridade gira a cada rodada.', '15 s to mark up to 2 players, in order. Nobody sees the lists of the others. At the end, the managers pick one at a time, in the priority order of the round: each gets the first player of his list who is free. The priority rotates every round.', '15 s para marcar hasta 2 jugadores, en orden. Nadie ve las listas de los demás. Al final, los técnicos eligen uno por vez, en el orden de prioridad de la ronda: cada uno se lleva al primero de su lista que esté libre. La prioridad rota en cada ronda.')}</li>
              <li><b>{L('Corrida', 'Race', 'Carrera')}</b> · {L('Quem ficou sem jogador tem 15 s para tocar num jogador livre. Quem tocar primeiro leva.', 'Managers without a player get 15 s to tap a free player. The first tap wins.', 'Quien quedó sin jugador tiene 15 s para tocar un jugador libre. Quien toque primero se lo lleva.')}</li>
              <li><b>{L('Sobra', 'Leftover', 'Sobra')}</b> · {L('Quem ainda não tem jogador leva o de maior OVR que sobrou e serve pro seu XI. Não tem sorteio. Se ninguém do elenco servir, recebe um reforço pior que o elenco.', 'Managers still without a player get the free player with the highest OVR who fits. There is no draw. If nobody in the squad fits, they get a filler weaker than the squad.', 'Quien todavía no tiene jugador se lleva al de mayor OVR que quedó y sirve para su XI. No hay sorteo. Si nadie del plantel sirve, recibe un refuerzo peor que el plantel.')}</li>
            </ol>
          ) : rules === 2 ? (
            <ol className="live-draft-rules">
              <li><b>{L('Escolha', 'Choose', 'Elección')}</b> · {L(`${LIST_CHOOSE_SECONDS} s para montar uma lista de até ${LIVE_DRAFT_LIST_MAX} jogadores, na ordem que você prefere. Ninguém vê a lista dos outros.`, `${LIST_CHOOSE_SECONDS} s to build a list of up to ${LIVE_DRAFT_LIST_MAX} players, in the order you prefer. Nobody sees the lists of the others.`, `${LIST_CHOOSE_SECONDS} s para armar una lista de hasta ${LIVE_DRAFT_LIST_MAX} jugadores, en el orden que prefieras. Nadie ve las listas de los demás.`)}</li>
              <li><b>{L('Resultado', 'Result', 'Resultado')}</b> · {L(`No fim do tempo, os técnicos escolhem um por vez, na ordem de prioridade da rodada. A prioridade gira a cada rodada. Cada técnico leva o primeiro jogador da sua lista que ainda estiver livre. O resultado fica ${LIST_REVEAL_SECONDS} s na tela.`, `When the time ends, the managers pick one at a time, in the priority order of the round. The priority rotates every round. Each manager gets the first player of his list who is still free. The result stays ${LIST_REVEAL_SECONDS} s on the screen.`, `Al final del tiempo, los técnicos eligen uno por vez, en el orden de prioridad de la ronda. La prioridad rota en cada ronda. Cada técnico se lleva al primer jugador de su lista que siga libre. El resultado queda ${LIST_REVEAL_SECONDS} s en pantalla.`)}</li>
              <li><b>{L('Melhor que sobrou', 'Best left', 'Mejor que quedó')}</b> · {L('Se ninguém da sua lista sobrar, você leva o jogador de maior OVR que ainda estiver livre e servir pro seu XI. Não tem sorteio.', 'If nobody from your list is left, you get the free player with the highest OVR who fits your XI. There is no draw.', 'Si nadie de tu lista queda libre, te llevas al jugador libre de mayor OVR que sirva para tu XI. No hay sorteo.')}</li>
              <li><b>{L('Reforço', 'Filler', 'Refuerzo')}</b> · {L('Se nenhum jogador do elenco servir pro seu XI, você recebe um reforço pior que o elenco.', 'If no player of the squad fits your XI, you get a filler weaker than the squad.', 'Si ningún jugador del plantel sirve para tu XI, recibes un refuerzo peor que el plantel.')}</li>
            </ol>
          ) : (
          <ol className="live-draft-rules">
            <li><b>{L('Escolha', 'Choose', 'Elección')}</b> · {L('15 s para escolher 1 jogador em segredo. Se mais de um técnico escolher o mesmo, leva quem tem prioridade maior. A prioridade muda a cada rodada.', '15 s to choose 1 player in secret. If more than one manager chooses the same player, the best priority takes him. The priority changes every round.', '15 s para elegir 1 jugador en secreto. Si más de un técnico elige el mismo, se lo lleva la mejor prioridad. La prioridad cambia en cada ronda.')}</li>
            <li><b>{L('Corrida', 'Race', 'Carrera')}</b> · {L('Quem ficou sem jogador tem 15 s para tocar num jogador livre. Quem tocar primeiro leva.', 'Managers without a player get 15 s to tap a free player. The first tap wins.', 'Quien quedó sin jugador tiene 15 s para tocar un jugador libre. Quien toque primero se lo lleva.')}</li>
            <li><b>{L('Sorteio', 'Draw', 'Sorteo')}</b> · {L('Quem ainda não tem jogador recebe um sorteado do elenco. Se ninguém do elenco servir, recebe um reforço pior que o elenco.', 'Managers still without a player get a random one from the squad. If nobody in the squad fits, they get a filler weaker than the squad.', 'Quien todavía no tiene jugador recibe uno sorteado del plantel. Si nadie del plantel sirve, recibe un refuerzo peor que el plantel.')}</li>
          </ol>
          )}
          <button type="button" className="btn" onClick={() => setSheet(null)}>{L('Entendi', 'Got it', 'Entendido')}</button>
        </div>
      </OverlaySheet>
    </section>
  )
})

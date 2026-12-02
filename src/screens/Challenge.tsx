import { competitionName } from '../engine/sim'
import { L } from '../i18n'
import type { ChallengePayload } from '../engine/challenge'

interface Props {
  payload: ChallengePayload | null // null = unknown / malformed / expired link
  loading?: boolean // a short link (/d/<id>) is still resolving its payload
  onAccept: () => void
  onHome: () => void
}

// The landing screen a friend lands on when they open a shared "beat this run" link. Shows the
// original result and a single CTA that replays the same draft + draw. A null payload (broken link)
// degrades to a friendly fallback with a way home — it never crashes.
export function Challenge({ payload, loading = false, onAccept, onHome }: Props) {
  if (!payload && loading) {
    return (
      <section className="challenge-screen" aria-busy="true">
        <div className="challenge-card">
          <div className="challenge-badge">⚔️ {L('DESAFIO', 'CHALLENGE', 'DESAFÍO')}</div>
          <h1 className="final-headline">{L('Carregando o desafio…', 'Loading the challenge…', 'Cargando el desafío…')}</h1>
        </div>
      </section>
    )
  }
  if (!payload) {
    return (
      <section className="challenge-screen">
        <div className="challenge-card is-broken">
          <h1 className="final-headline bad">{L('Desafio não encontrado', 'Challenge not found', 'Desafío no encontrado')}</h1>
          <p className="subtitle">
            {L(
              'Esse link de desafio está quebrado ou expirou. Mas o jogo continua te esperando.',
              "This challenge link is broken or has expired. But the game is still waiting for you.",
              'Este enlace de desafío está roto o expiró. Pero el juego sigue esperándote.',
            )}
          </p>
          <button className="btn green" onClick={onHome}>
            {L('Ir pro início', 'Go to the start', 'Ir al inicio')} →
          </button>
        </div>
      </section>
    )
  }

  const comp = competitionName(payload.league, payload.mode)
  const games = payload.w + payload.d + payload.l
  const aprov = games > 0 ? Math.round((payload.pts / (games * 3)) * 100) : 0
  const isWC = payload.mode === 'worldcup'

  return (
    <section className="challenge-screen">
      <div className="challenge-card">
        <div className="challenge-badge">⚔️ {L('DESAFIO', 'CHALLENGE', 'DESAFÍO')}</div>
        <h1 className="final-headline">{L('Bate essa campanha?', 'Beat this run?', '¿Superas esta campaña?')}</h1>
        <p className="subtitle">
          {payload.daily
            ? L(
                `Alguém te desafiou no Desafio do Dia #${payload.daily}. Mesmo sorteio, mesmos adversários — só falta você jogar melhor.`,
                `Someone challenged you on Daily Challenge #${payload.daily}. Same draw, same opponents — now just play better.`,
                `Alguien te retó en el Desafío del Día #${payload.daily}. Mismo sorteo, mismos rivales — ahora juega mejor.`,
              )
            : L(
                'Alguém te desafiou. Você pega o MESMO sorteio e os MESMOS adversários — escale seu time e tente superar a campanha.',
                'Someone challenged you. You get the SAME draw and the SAME opponents — pick your team and try to top their run.',
                'Alguien te retó. Recibes el MISMO sorteo y los MISMOS rivales — arma tu equipo e intenta superar su campaña.',
              )}
        </p>

        {/* The original result, in the same scorecard language as the end-of-campaign card. */}
        <div className="daily-result">
          <div className="dr-head">
            <span className="dr-id">{comp}</span>
            <span className="dr-club">{payload.team}</span>
          </div>
          <div className="dr-stats">
            <div className="dr-stat">
              <span className="dr-v">{payload.w}-{payload.d}-{payload.l}</span>
              <span className="dr-k">{L('V-E-D', 'W-D-L', 'G-E-P')}</span>
            </div>
            <div className="dr-stat">
              <span className="dr-v">{payload.pts}</span>
              <span className="dr-k">{L('Pontos', 'Points', 'Puntos')}</span>
            </div>
            <div className="dr-stat">
              <span className="dr-v">{payload.gd > 0 ? `+${payload.gd}` : payload.gd}</span>
              <span className="dr-k">{L('Saldo', 'Goal diff.', 'Diferencia')}</span>
            </div>
            <div className="dr-stat">
              <span className="dr-v">{payload.pos > 0 ? `${payload.pos}º` : `${aprov}%`}</span>
              <span className="dr-k">{payload.pos > 0 ? L('Posição', 'Position', 'Posición') : L('Aproveit.', 'Win %', 'Rendim.')}</span>
            </div>
          </div>
          {payload.star && (
            <div className="dr-standout">
              ⭐ {L('Destaque', 'Standout', 'Figura')}: <strong>{payload.star}</strong>
            </div>
          )}
        </div>

        <div className="challenge-actions">
          <button className="btn green big" onClick={onAccept}>
            {L('Tentar bater essa campanha', 'Try to beat this run', 'Intentar superar esta campaña')} →
          </button>
          <button className="btn ghost" onClick={onHome}>
            {L('Ver o jogo primeiro', 'See the game first', 'Ver el juego primero')}
          </button>
        </div>
        <p className="challenge-fineprint">
          {isWC
            ? L('Mesmo sorteio e mesmos grupos — os jogos rolam ao vivo, então o resultado é só seu.',
                'Same draw and same groups — the matches play out live, so the result is yours alone.',
                'Mismo sorteo y mismos grupos — los partidos se juegan en vivo, así que el resultado es solo tuyo.')
            : L('Mesmo elenco no sorteio e mesma tabela — os jogos rolam ao vivo, então o resultado é só seu.',
                'Same draft pool and same table — the matches play out live, so the result is yours alone.',
                'Mismo plantel en el sorteo y misma tabla — los partidos se juegan en vivo, así que el resultado es solo tuyo.')}
        </p>
      </div>
    </section>
  )
}

import { getLang, L } from '../../i18n'
import { quickPlayIsLive } from '../../quickPlayLaunch'

// Shown while the Home chunk loads and while the account resolves. It draws the Home 1A frame with
// the critical CSS of index.html (the Home stylesheet is not loaded yet), so the page does not jump.
// It mirrors the static shell of index.html element by element (tests/home-first-fold.test.tsx).
export function HomeFirstPaintShell() {
  const locale = getLang() === 'pt' ? 'pt-BR' : getLang() === 'es' ? 'es-MX' : 'en-US'
  return (
    <div className="home-screen home-first-paint" aria-busy="true" aria-hidden="true" inert>
      <p className="home-shell-edition">
        <span>{new Date().toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</span>
        <span>{L('Edição nº —', 'Edition no. —', 'Edición n.º —')}</span>
        <span className="home-shell-edition-extra">—</span>
      </p>
      <section className="home-shell-jogar" aria-labelledby="shell-play-title">
        <h2 id="shell-play-title" className="home-shell-play-title">{L('Jogar', 'Play', 'Jugar')}</h2>
        <div className="home-shell-play-grid">
          <section className="home-shell-card home-shell-daily" aria-labelledby="shell-daily-title">
            <div className="home-shell-top">
              <span className="home-shell-kicker is-red">{L('DESAFIO DO DIA #—', 'DAILY CHALLENGE #—', 'DESAFÍO DEL DÍA #—')}</span>
              <span className="home-shell-muted">{L('novo em --:--:--', 'new in --:--:--', 'nuevo en --:--:--')}</span>
            </div>
            <h1 id="shell-daily-title" className="home-shell-daily-title">— × —</h1>
            <p className="home-shell-muted">{L('Mesmo sorteio pra todo mundo.', 'Same draw for everyone.', 'El mismo sorteo para todos.')}</p>
            <span className="home-shell-placeholder home-shell-meta" />
            <div className="home-shell-actions">
              <button type="button" className="btn green home-shell-play">{L('JOGAR O DESAFIO →', 'PLAY THE CHALLENGE →', 'JUGAR EL DESAFÍO →')}</button>
              <span className="home-shell-placeholder home-shell-attempts" />
            </div>
            <p className="home-shell-more">{L('TOP 3, RANKING E COMO FUNCIONA', 'TOP 3, LEADERBOARD AND HOW IT WORKS', 'TOP 3, RANKING Y CÓMO FUNCIONA')}</p>
            <div className="home-shell-board">
              {[1, 2, 3].map((position) => (
                <div className="home-shell-rank-row" key={position}>
                  <span>#{position}</span>
                  <span className="home-shell-placeholder" />
                </div>
              ))}
            </div>
            <span className="home-shell-other" />
          </section>

          <div className="home-shell-ficha">
            <span className="home-shell-kicker is-red is-small">{L('SUA CAMPANHA', 'YOUR CAMPAIGN', 'TU CAMPAÑA')}</span>
            <span className="home-shell-team">{L('MEU ESQUADRÃO · Copa do Mundo', 'MY SQUAD · World Cup', 'MI ESCUADRA · Copa del Mundo')}</span>
            <span className="home-shell-chips"><span /><span /><span /></span>
            <button type="button" className="btn green">{L('ROLAR O SORTEIO →', 'ROLL THE DRAFT →', 'TIRAR EL SORTEO →')}</button>
          </div>

          <section className="home-shell-card home-shell-multi" aria-labelledby="shell-multiplayer-title">
            <p className="home-shell-kicker is-yellow">{L('MULTIPLAYER · AO VIVO', 'MULTIPLAYER · LIVE', 'MULTIJUGADOR · EN VIVO')}</p>
            <h2 id="shell-multiplayer-title">
              {L('Chama os amigos.', 'Call your friends.', 'Llama a tus amigos.')}
              <span className="home-shell-multi-more"> {L('A melhor campanha leva.', 'The best campaign wins.', 'Gana la mejor campaña.')}</span>
            </h2>
            <p className="home-shell-multi-copy">
              {L(
                'Cada um faz o próprio sorteio e joga o mesmo campeonato. Vaga vazia vira CPU.',
                'Everyone rolls their own draft and plays the same competition. Empty seats become CPU.',
                'Cada uno hace su propio sorteo y juega el mismo campeonato. Los lugares vacíos son CPU.',
              )}
            </p>
            <div className="home-shell-actions">
              {/* The button of the Home's multiplayer card: "Jogar agora" while the queue is offered. */}
              <button type="button" className="home-shell-create">{quickPlayIsLive() ? L('Jogar agora →', 'Play now →', 'Jugar ahora →') : L('Jogar →', 'Play →', 'Jugar →')}</button>
              <span className="home-shell-code">{L('CÓDIGO', 'CODE', 'CÓDIGO')}</span>
            </div>
          </section>
        </div>
      </section>

      <section className="home-shell-solo" aria-labelledby="shell-solo-title">
        <h2 id="shell-solo-title">{L('Jogar sozinho', 'Play solo', 'Jugar solo')}</h2>
        <div className="home-shell-grid">
          <div className="home-shell-comp"><strong>{L('Brasileirão', 'Brasileirão', 'Brasileirão')}</strong><small>{L('2026 ou Clássico · 3 formatos', '2026 or Classic · 3 formats', '2026 o Clásico · 3 formatos')}</small></div>
          <div className="home-shell-comp"><strong>{L('Libertadores', 'Libertadores', 'Libertadores')}<span className="home-shell-new">{L('NOVO', 'NEW', 'NUEVO')}</span></strong><small>{L('os maiores campeões da América', 'the greatest champions of the Americas', 'los mayores campeones de América')}</small></div>
          <div className="home-shell-comp"><strong>{L('Premier League', 'Premier League', 'Premier League')}</strong><small>{L('liga inglesa, turno e returno', 'English league, home and away', 'liga inglesa, ida y vuelta')}</small></div>
          <div className="home-shell-comp"><strong>{L('Copa do Mundo', 'World Cup', 'Copa del Mundo')}</strong><small>{L('Clássica ou 2026', 'Classic or 2026', 'Clásica o 2026')}</small></div>
        </div>
      </section>
    </div>
  )
}

import { useState } from 'react'
import { L } from '../../i18n'
import { guideLinks, siteLinks } from '../../siteLinks'

// The static landing pages. Crawlers and players both reach them from here. The native app has
// no landing pages, so it shows the legal links only.
function landingLinks(): { href: string; label: string }[] {
  return [
    { href: L('/draft-brasileirao', '/brasileirao-draft', '/es/draft-brasileirao'), label: L('Draft do Brasileirão', 'Brasileirão Draft', 'Draft del Brasileirão') },
    { href: L('/draft-copa-do-mundo', '/world-cup-draft', '/es/draft-mundial'), label: L('Simulador da Copa do Mundo', 'World Cup Draft', 'Draft del Mundial') },
    { href: L('/draft-premier-league', '/premier-league-draft', '/es/draft-premier-league'), label: L('Draft da Premier League', 'Premier League Draft', 'Draft de la Premier League') },
    { href: L('/draft-copa-do-brasil', '/copa-do-brasil-draft', '/es/draft-copa-de-brasil'), label: L('Draft da Copa do Brasil', 'Copa do Brasil Draft', 'Draft de la Copa de Brasil') },
    { href: L('/draft-fa-cup', '/fa-cup-draft', '/es/draft-fa-cup'), label: L('Draft da FA Cup', 'FA Cup Draft', 'Draft de la FA Cup') },
    { href: L('/jogo-de-draft-de-futebol', '/football-draft-game', '/es/juego-de-draft'), label: L('Jogo de draft de futebol', 'Football draft game', 'Juego de draft de fútbol') },
    { href: L('/jogo-de-draft-de-futebol#multiplayer', '/football-draft-game#multiplayer', '/es/juego-de-draft#multiplayer'), label: L('Multiplayer de futebol', 'Multiplayer football game', 'Multijugador de fútbol') },
  ]
}

export function HomeFooter({ nativeExperience }: { nativeExperience: boolean }) {
  const links = siteLinks(nativeExperience)
  const guides = nativeExperience ? [] : guideLinks()
  // A phone folds the guide and landing links behind one row (Home.css). Wider screens show them
  // and hide the row, so the state only matters up to 640px.
  const [linksOpen, setLinksOpen] = useState(false)
  return (
    <footer className={`h1a-footer${linksOpen ? ' is-links-open' : ''}`}>
      {!nativeExperience && (
        <>
          <button
            type="button"
            className="h1a-footer-toggle"
            aria-expanded={linksOpen}
            aria-controls="home-footer-links"
            onClick={() => setLinksOpen((open) => !open)}
          >
            {guides.length > 0
              ? L('Guias e modos de jogo', 'Guides and game modes', 'Guías y modos de juego')
              : L('Modos de jogo', 'Game modes', 'Modos de juego')}
          </button>
          <div className="h1a-footer-links" id="home-footer-links">
            {guides.length > 0 && (
              <nav className="h1a-footer-seo" aria-label={L('Guias', 'Guides', 'Guías')}>
                {guides.map((link) => <a key={link.href} href={link.href}>{link.label}</a>)}
              </nav>
            )}
            <nav className="h1a-footer-seo" aria-label={L('Modos de jogo', 'Game modes', 'Modos de juego')}>
              {landingLinks().map((link) => <a key={link.href} href={link.href}>{link.label}</a>)}
            </nav>
          </div>
        </>
      )}
      <p className="h1a-footer-site">
        {links.map((link, index) => (
          <span key={link.id}>
            {index > 0 && <span aria-hidden="true"> · </span>}
            <a href={link.href} {...(link.external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>{link.label}</a>
          </span>
        ))}
      </p>
    </footer>
  )
}

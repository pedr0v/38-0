import { isCareerPath } from './careerRoute'
import { resolvePendingCareerBoot, selectCareerAtBoot } from './remoteFlags'

interface EntryGraph {
  entry: string
  preloads: string[]
  styles: string[]
}

const manifest = document.getElementById('career-entry-graphs')
const graphs: { baseline: EntryGraph; career: EntryGraph } = JSON.parse(manifest?.textContent ?? '')

function link(rel: string, href: string) {
  const element = document.createElement('link')
  element.rel = rel
  element.href = href
  element.crossOrigin = 'anonymous'
  document.head.append(element)
}

async function boot() {
  const root = document.documentElement
  const pending = root.getAttribute('data-career-boot-flag') === 'pending'
  if (pending) {
    const decision = await resolvePendingCareerBoot()
    // If the request is still pending, keep all static navigation hidden until React replaces it.
    if (decision.shell) {
      root.classList.toggle('app-shell', decision.shell.phone)
      root.classList.toggle('app-shell-rail', decision.shell.desktop)
      root.removeAttribute('data-career-shell-pending')
    }
    root.setAttribute('data-career-boot-flag', JSON.stringify(decision.career ?? null))
    root.removeAttribute('data-career-deep-link')
  }
  const career = selectCareerAtBoot()
  if (pending) {
    root.classList.toggle('career-first-paint', career)
    document.dispatchEvent(new Event('career-boot-resolved'))
  }
  const graph = career ? graphs.career : graphs.baseline
  if (!career && isCareerPath(location.pathname)) {
    const play = new URL(location.href)
    play.pathname = '/'
    history.replaceState(null, '', play)
  }

  for (const href of graph.styles) link('stylesheet', href)
  for (const href of graph.preloads) link('modulepreload', href)
  const script = document.createElement('script')
  script.type = 'module'
  script.crossOrigin = 'anonymous'
  script.src = graph.entry
  script.addEventListener('load', () => { document.documentElement.dataset.careerEntryLoaded = '' }, { once: true })
  document.head.append(script)
}

void boot()

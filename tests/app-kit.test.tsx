// @vitest-environment jsdom
//
// Mobile rework, phase 4: the building blocks of the four tabs in the app shell of a phone
// (src/components/appShell/AppKit.tsx). The screens that use them have their own tests.
import './dom-setup'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { AppShellProvider, useAppShell, useAppShellPhone, useAppShellRail } from '../src/appShell'
import {
  AppAvatars,
  AppChips,
  AppEmpty,
  AppErrorCard,
  AppGroup,
  AppLoadingNote,
  AppMark,
  AppPill,
  AppRow,
  AppSection,
  AppSectionLink,
  AppSkeletonRows,
} from '../src/components/appShell/AppKit'
import { APP_AVATAR_TONES, appAvatarInitials, appAvatarTone } from '../src/components/appShell/appKitAvatar'
import { setLang } from '../src/i18n'

afterEach(() => {
  cleanup()
  setLang('pt')
})

describe('the app shell of a phone', () => {
  function Probe() {
    return <output>{`${useAppShell()}:${useAppShellRail()}:${useAppShellPhone()}`}</output>
  }
  const read = (value: boolean, rail: boolean) => {
    const { container } = render(<AppShellProvider value={value} rail={rail}><Probe /></AppShellProvider>)
    const text = container.querySelector('output')?.textContent
    cleanup()
    return text
  }

  it('is the shell with the tab bar: off with the flags off, and off beside the rail of a desktop', () => {
    expect(read(false, false)).toBe('false:false:false')
    expect(read(true, false)).toBe('true:false:true')
    expect(read(true, true)).toBe('true:true:false')
    // The rail never counts without the shell.
    expect(read(false, true)).toBe('false:false:false')
  })

  it('is off for a screen rendered with no provider at all', () => {
    const { container } = render(<Probe />)
    expect(container.querySelector('output')?.textContent).toBe('false:false:false')
  })
})

describe('sections and rows', () => {
  it('a section is labelled by its heading and keeps its link on the heading line', () => {
    const onClick = vi.fn()
    render(
      <AppSection title="Com os amigos" titleId="friends-title" action={<AppSectionLink onClick={onClick}>Ver salas</AppSectionLink>}>
        <p>corpo</p>
      </AppSection>,
    )
    const section = screen.getByRole('region', { name: 'Com os amigos' })
    expect(within(section).getByRole('heading', { level: 2, name: 'Com os amigos' })).toBeTruthy()
    fireEvent.click(within(section).getByRole('button', { name: 'Ver salas' }))
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('a minor section has a third-level heading, and a section without a title has none', () => {
    const { container } = render(
      <>
        <AppSection title="Nova campanha" minor><p>chips</p></AppSection>
        <AppSection><p>sem título</p></AppSection>
      </>,
    )
    expect(screen.getByRole('heading', { level: 3, name: 'Nova campanha' })).toBeTruthy()
    expect(container.querySelectorAll('.app-section-head')).toHaveLength(1)
  })

  it('a row that goes somewhere is one button with a chevron; a plain row is not a control', () => {
    const onClick = vi.fn()
    const { container } = render(
      <AppGroup ariaLabel="Seu clube">
        <AppRow title="Troféus" sub="3 títulos" onClick={onClick} />
        <AppRow title="Vibração" trailing={<button type="button" role="switch" aria-checked="true" aria-label="Vibração" />} />
        <AppRow title="Termos" href="/terms" />
        <AppRow title="Fora" href="https://example.com/x" external />
      </AppGroup>,
    )
    const group = screen.getByRole('group', { name: 'Seu clube' })
    const go = within(group).getByRole('button', { name: /Troféus/ })
    expect(go.querySelector('.app-row-chevron')).toBeTruthy()
    fireEvent.click(go)
    expect(onClick).toHaveBeenCalledTimes(1)

    const plain = container.querySelectorAll('div.app-row')
    expect(plain).toHaveLength(1)
    expect(plain[0].querySelector('.app-row-chevron')).toBeNull()
    // The switch is the only control of that row.
    expect(within(plain[0] as HTMLElement).getAllByRole('switch')).toHaveLength(1)

    const inside = within(group).getByRole('link', { name: 'Termos' })
    expect(inside.getAttribute('href')).toBe('/terms')
    expect(inside.getAttribute('target')).toBeNull()
    const outside = within(group).getByRole('link', { name: 'Fora' })
    expect(outside.getAttribute('target')).toBe('_blank')
    expect(outside.getAttribute('rel')).toBe('noopener noreferrer')
  })

  it('a row that opens a block under it says whether it is open, and which block', () => {
    const { rerender } = render(<AppGroup><AppRow title="Ranking" onClick={() => {}} expanded={false} controls="ranking-panel" /></AppGroup>)
    const row = screen.getByRole('button', { name: /Ranking/ })
    expect(row.getAttribute('aria-expanded')).toBe('false')
    expect(row.getAttribute('aria-controls')).toBe('ranking-panel')
    rerender(<AppGroup><AppRow title="Ranking" onClick={() => {}} expanded controls="ranking-panel" /></AppGroup>)
    expect(row.getAttribute('aria-expanded')).toBe('true')
    // A row that only goes somewhere has neither attribute.
    rerender(<AppGroup><AppRow title="Ranking" onClick={() => {}} /></AppGroup>)
    expect(screen.getByRole('button', { name: /Ranking/ }).hasAttribute('aria-expanded')).toBe(false)
  })

  it('the row of the player in a list carries the highlight', () => {
    const { container } = render(<AppGroup><AppRow title="Você" highlight /><AppRow title="Outro" /></AppGroup>)
    expect(container.querySelectorAll('.app-row.is-highlight')).toHaveLength(1)
  })
})

describe('pills, chips, avatars and marks', () => {
  it('a pill says its kind in the class, soft by default', () => {
    const { container } = render(<><AppPill kind="live">Ao vivo</AppPill><AppPill>anfitrião</AppPill></>)
    expect(container.querySelector('.app-pill.is-live')?.textContent).toBe('Ao vivo')
    expect(container.querySelector('.app-pill.is-soft')?.textContent).toBe('anfitrião')
  })

  it('the chips are one choice: the one on view is pressed, and a tap reports the key', () => {
    const onChange = vi.fn()
    render(
      <AppChips
        ariaLabel="Competição"
        value="br"
        onChange={onChange}
        options={[{ key: 'br', label: 'Brasileirão' }, { key: 'lib', label: 'Libertadores', mark: <span aria-hidden="true">★</span> }]}
      />,
    )
    const group = screen.getByRole('group', { name: 'Competição' })
    const chips = within(group).getAllByRole('button')
    expect(chips.map((chip) => chip.getAttribute('aria-pressed'))).toEqual(['true', 'false'])
    fireEvent.click(chips[1])
    expect(onChange).toHaveBeenCalledWith('lib')
  })

  it('reveals the entire keyboard focus ring of a partially visible chip', () => {
    render(<AppChips ariaLabel="Competição" value="br" onChange={vi.fn()}
      options={[{ key: 'br', label: 'Brasil' }, { key: 'lib', label: 'Libertadores' }]} />)
    const group = screen.getByRole('group', { name: 'Competição' })
    const chip = within(group).getByRole('button', { name: 'Libertadores' })
    Object.defineProperties(group, { clientWidth: { value: 390 }, scrollWidth: { value: 500 } })
    vi.spyOn(chip, 'getBoundingClientRect').mockReturnValue(new DOMRect(340, 5, 80, 40))
    fireEvent.keyDown(document.body, { key: 'Tab' })
    chip.focus()
    expect(group.scrollLeft).toBe(420 + 5 - 390)
    expect(group.scrollTop).toBe(0)
  })

  it('the avatars show up to three people by their initials, hidden from a screen reader', () => {
    const { container } = render(<AppAvatars names={['Bia 38', 'JP Craque', 'rafa', 'Nação 1970']} />)
    const avatars = [...container.querySelectorAll('.app-avatar')]
    expect(avatars.map((avatar) => avatar.textContent)).toEqual(['B3', 'JC', 'RA'])
    expect(container.querySelector('.app-avatars')?.getAttribute('aria-hidden')).toBe('true')
    for (const avatar of avatars) expect(APP_AVATAR_TONES).toContain(avatar.getAttribute('data-tone'))
  })

  it('the initials and the colour come from the name alone', () => {
    expect(appAvatarInitials('  ')).toBe('?')
    expect(appAvatarInitials('italo_sampaio')).toBe('IS')
    expect(appAvatarInitials('Érica')).toBe('ÉR')
    expect(appAvatarInitials('x')).toBe('X')
    expect(appAvatarTone('Bia 38')).toBe(appAvatarTone(' bia 38 '))
    const tones = new Set(['Bia 38', 'JP Craque', 'rafa', 'Nação 1970', 'Fcbp', 'AndreRodi', 'italo', 'Zé', 'Craque 10'].map(appAvatarTone))
    expect(tones.size).toBeGreaterThan(2)
  })

  it('a mark is decoration: its tone is an attribute and a screen reader skips it', () => {
    const { container } = render(<AppMark tone="gold">★</AppMark>)
    const mark = container.querySelector('.app-mark')
    expect(mark?.getAttribute('data-tone')).toBe('gold')
    expect(mark?.getAttribute('aria-hidden')).toBe('true')
  })
})

describe('loading, empty and error', () => {
  it('the loading rows are one status with a name, in the language of the player', () => {
    render(<AppSkeletonRows rows={3} />)
    const status = screen.getByRole('status', { name: 'Carregando…' })
    expect(status.querySelectorAll('.app-sk-row')).toHaveLength(3)
    cleanup()
    setLang('en')
    render(<AppSkeletonRows rows={1} />)
    expect(screen.getByRole('status', { name: 'Loading…' })).toBeTruthy()
  })

  it('the empty state has a title, a text and its one action; a note has the text alone', () => {
    const onClick = vi.fn()
    const { container } = render(
      <>
        <AppEmpty glyph="0 × 0" title="Nenhuma sala ainda" action={<button type="button" className="app-btn is-green" onClick={onClick}>Criar a primeira sala</button>}>
          Crie uma sala e mande o link no grupo.
        </AppEmpty>
        <AppEmpty>Nenhuma sala pública aberta agora.</AppEmpty>
      </>,
    )
    expect(screen.getByRole('heading', { level: 3, name: 'Nenhuma sala ainda' })).toBeTruthy()
    expect(container.querySelector('.app-empty-glyph')?.getAttribute('aria-hidden')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Criar a primeira sala' }))
    expect(onClick).toHaveBeenCalledTimes(1)
    expect(container.querySelectorAll('.app-empty.is-note')).toHaveLength(1)
  })

  it('the error card is an alert, with "Tentar de novo" only when there is something to retry', () => {
    const onRetry = vi.fn()
    render(<AppErrorCard title="Não deu para carregar as salas" onRetry={onRetry}>Sem conexão com o servidor.</AppErrorCard>)
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('Não deu para carregar as salas')
    fireEvent.click(within(alert).getByRole('button', { name: 'Tentar de novo' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
    cleanup()
    render(<AppErrorCard title="Sem ranking" />)
    expect(within(screen.getByRole('alert')).queryByRole('button')).toBeNull()
  })
})

describe('the loading note of a screen that also lives outside the shell', () => {
  it('is the grey rows in the shell and the sentence it was outside it', () => {
    const note = <AppLoadingNote rows={4} className="daily-ranking-note" role="status">Carregando ranking...</AppLoadingNote>
    const { container, unmount } = render(<AppShellProvider value>{note}</AppShellProvider>)
    const status = screen.getByRole('status', { name: 'Carregando ranking...' })
    expect(status.classList.contains('app-sk-rows')).toBe(true)
    expect(container.querySelectorAll('.app-sk-row')).toHaveLength(4)
    expect(screen.queryByText('Carregando ranking...')).toBeNull()
    unmount()
    render(<AppShellProvider value={false}>{note}</AppShellProvider>)
    const sentence = screen.getByText('Carregando ranking...')
    expect(sentence.tagName).toBe('P')
    expect(sentence.className).toBe('daily-ranking-note')
    expect(sentence.getAttribute('role')).toBe('status')
  })
})

describe('the stylesheets of the kit', () => {
  const css = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  // Every selector of a rule (the at-rules and the steps of a keyframe aside).
  const selectors = (code: string) => [...code.replace(/@keyframes[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '').matchAll(/(^|[{}])\s*([^{}@]+?)\s*\{/g)]
    .flatMap((match) => match[2].split(',').map((selector) => selector.trim())).filter(Boolean)

  it('AppKit.css styles only the nodes of the kit: with the flags off it sets its tokens and nothing else', () => {
    const list = selectors(css('src/components/appShell/AppKit.css'))
    expect(list.length).toBeGreaterThan(40)
    const tokens = list.filter((selector) => /^:root(\[data-theme='dark'\])?$/.test(selector))
    expect(tokens).toEqual([':root', ":root[data-theme='dark']"])
    for (const selector of list) {
      if (tokens.includes(selector)) continue
      // Every other rule hangs on a class only the kit renders.
      expect(/\.app-(page|sr|seg-sticky|section|btn|group|card|row|pill|avatar|avatars|mark|chips|chip|sk|empty|error)\b/.test(selector), selector).toBe(true)
    }
    // The token rules declare custom properties only.
    const code = css('src/components/appShell/AppKit.css')
    for (const block of code.matchAll(/(?:^|\})\s*:root(?:\[data-theme='dark'\])?\s*\{([^}]*)\}/g)) {
      for (const declaration of block[1].split(';').map((line) => line.trim()).filter(Boolean)) {
        expect(declaration.startsWith('--app-'), declaration).toBe(true)
      }
    }
  })

  it('no class of the kit is one the site already styles', () => {
    const kit = new Set([...css('src/components/appShell/AppKit.css').matchAll(/\.(app-[a-z-]+)/g)].map((match) => match[1]))
    // `app-shell-on` is the mark of the shell itself, set by App.
    kit.delete('app-shell-on')
    expect(kit.size).toBeGreaterThan(20)
    const site = css('src/index.css')
    for (const name of kit) expect(new RegExp(`\\.${name}(?![a-z-])`).test(site), name).toBe(false)
  })

  it('the sticky segments stick under the header, and the page stops being a scroll container for them', () => {
    const kit = css('src/components/appShell/AppKit.css')
    const sticky = /\.app-seg-sticky\s*\{([^}]*)\}/.exec(kit)?.[1] ?? ''
    expect(sticky).toContain('position: sticky')
    expect(sticky).toContain('top: var(--shell-top)')
    expect(kit).toMatch(/@supports \(overflow: clip\)\s*\{\s*\.app\.app-shell-on:has\(\.app-seg-sticky\)\s*\{\s*overflow-x: clip;/)
    // AppShell.css is read by tests that resolve its rules (tests/css-computed.ts): no @supports there.
    expect(css('src/components/appShell/AppShell.css')).not.toContain('@supports')
  })

  it('a segment is drawn 38px tall and takes a touch of 48px: the control around it', () => {
    const shell = css('src/components/appShell/AppShell.css')
    expect(/\.app-seg \[role='tab'\]\s*\{[^}]*min-height: 38px/.test(shell)).toBe(true)
    expect(/\.app-seg\s*\{[^}]*border: 2px solid var\(--ink\)[^}]*padding: 3px/.test(shell)).toBe(true)
    expect(/\.app-seg \[role='tab'\]::before\s*\{[^}]*inset: -5px 0/.test(shell)).toBe(true)
  })

  it('a chip is a touch target of 44px, and the error title reads on its red wash', () => {
    const kit = css('src/components/appShell/AppKit.css')
    expect(/\.app-chip\s*\{[^}]*min-height: 44px/.test(kit)).toBe(true)
    expect(kit).toContain('.app-error-card .app-row-title { color: #b02e23; }')
  })
})

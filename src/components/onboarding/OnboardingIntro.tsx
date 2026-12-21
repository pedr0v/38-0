import { useEffect, useId, useRef, useState, type PointerEvent } from 'react'
import { L } from '../../i18n'
import { useNativeBackHandler } from '../../nativeBack'
import { ImpactStyle, nativeImpact } from '../../nativeFeedback'
import { usePageScrollLock } from '../../pageScrollLock'
import { trackOnboardingStep } from '../../shellEvents'
import { useDialogFocusTrap } from '../useDialogFocusTrap'
import './Onboarding.css'

const SLIDES = 3
// A horizontal drag longer than this changes the slide.
const SWIPE_PX = 40

interface Props {
  // "Pular", or the last slide's button: today's Daily Challenge, as a visitor.
  onPlay: () => void
  // "Já tenho conta": the account sheet.
  onSignIn: () => void
  // The account sheet is open over the flow.
  behind?: boolean
}

function Logo() {
  return (
    <span className="onb-logo" aria-label="38-0">
      <span className="onb-logo-38">38</span>–<span className="onb-logo-0">0</span>
    </span>
  )
}

function DraftArt() {
  const stickers = [
    { cls: 's1', ovr: 86, pos: L('GOL', 'GK', 'POR'), name: 'Raul', club: 'Cruzeiro 76' },
    { cls: 's2 is-star', ovr: 95, pos: L('MEI', 'AM', 'MED'), name: 'Zico', club: 'Flamengo 81' },
    { cls: 's3 is-star', ovr: 90, pos: L('CA', 'ST', 'DC'), name: 'Roberto Dinamite', club: 'Vasco 74' },
  ]
  return (
    <div className="onb-fan" aria-hidden="true">
      {stickers.map((s) => (
        <div key={s.name} className={`onb-sticker ${s.cls}`}>
          <span className="onb-sticker-ovr">{s.ovr}</span>
          <span className="onb-sticker-pos">{s.pos}</span>
          <span>
            <span className="onb-sticker-name">{s.name}</span>
            <span className="onb-sticker-club">{s.club}</span>
          </span>
        </div>
      ))}
    </div>
  )
}

function SeasonArt() {
  return (
    <div className="onb-board" aria-hidden="true">
      <div className="onb-score">
        <span className="onb-score-team">{L('Meu esquadrão', 'My squad', 'Mi escuadra')}</span>
        <span className="onb-score-num">2 × 1</span>
        <span className="onb-score-team is-away">Inter 1979</span>
        <span className="onb-score-minute">88′ · {L('semifinal', 'semi-final', 'semifinal')}</span>
      </div>
      <ul className="onb-ticker">
        <li className="is-goal"><b>81′</b><span><strong>{L('GOL!', 'GOAL!', '¡GOL!')}</strong> {L('Zico cobra falta no ângulo.', 'Zico curls a free kick into the top corner.', 'Zico clava un tiro libre en el ángulo.')}</span></li>
        <li><b>64′</b><span>{L('Falcão domina o meio, mas Raul fecha o gol.', 'Falcão runs the midfield, but Raul shuts the door.', 'Falcão domina el medio, pero Raul cierra el arco.')}</span></li>
      </ul>
    </div>
  )
}

function FriendsArt() {
  return (
    <div className="onb-seats" aria-hidden="true">
      <div className="onb-seat is-gold"><span className="onb-seat-name">Bia 38</span><span className="onb-seat-club">Palmeiras 99</span><span className="onb-pill is-wait">{L('Pronta', 'Ready', 'Lista')}</span></div>
      <div className="onb-seat is-me"><span className="onb-seat-name">{L('Você', 'You', 'Tú')}</span><span className="onb-seat-club">{L('Meu esquadrão', 'My squad', 'Mi escuadra')}</span><span className="onb-pill">{L('Na sala', 'In the room', 'En la sala')}</span></div>
      <div className="onb-seat is-black"><span className="onb-seat-name">JP Craque</span><span className="onb-seat-club">Santos 62</span><span className="onb-pill is-wait">{L('Pronto', 'Ready', 'Listo')}</span></div>
      <div className="onb-seat is-empty">+ {L('convidar', 'invite', 'invitar')}</div>
    </div>
  )
}

/**
 * The three short opening screens of the first open of the store app (onboarding_v1). They lead
 * to today's Daily Challenge, played as a visitor; "Já tenho conta" opens the account sheet.
 */
export function OnboardingIntro({ onPlay, onSignIn, behind = false }: Props) {
  const [slide, setSlide] = useState(0)
  const startX = useRef<number | null>(null)
  const titleId = useId()
  // The dialog takes the focus (not its button: no focus ring on a touch screen).
  const dialogRef = useRef<HTMLElement>(null)

  useEffect(() => {
    trackOnboardingStep('slide', 'viewed', slide + 1)
  }, [slide])
  // Tab stays in the flow. Behind the account sheet, the sheet owns Tab and Escape.
  useDialogFocusTrap(dialogRef, { enabled: !behind, initialFocus: 'panel' })

  const go = (next: number) => {
    const target = Math.max(0, Math.min(SLIDES - 1, next))
    if (target === slide) return
    void nativeImpact(ImpactStyle.Light)
    setSlide(target)
  }
  // The system back steps back through the slides; on the first one it does nothing (the flow has
  // no screen behind it).
  useNativeBackHandler(true, () => { if (slide > 0) go(slide - 1) })
  usePageScrollLock()

  const play = (action: 'done' | 'skipped') => {
    trackOnboardingStep('slide', action, slide + 1)
    void nativeImpact(ImpactStyle.Medium)
    onPlay()
  }
  const next = () => {
    if (slide < SLIDES - 1) {
      trackOnboardingStep('slide', 'done', slide + 1)
      go(slide + 1)
    } else {
      play('done')
    }
  }
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => { startX.current = event.clientX }
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (startX.current === null) return
    const dx = event.clientX - startX.current
    startX.current = null
    if (Math.abs(dx) > SWIPE_PX) go(slide + (dx < 0 ? 1 : -1))
  }

  const copy = [
    {
      kicker: L('1 de 3 · o draft', '1 of 3 · the draft', '1 de 3 · el draft'),
      title: [L('Monte seu time com ', 'Build your team with ', 'Arma tu equipo con '), L('lendas', 'legends', 'leyendas')],
      text: L(
        'Cada rodada sorteia um elenco histórico. Você escolhe 1 jogador por vez até fechar os 11.',
        'Each round draws a historic squad. You pick 1 player at a time until your XI is complete.',
        'Cada ronda sortea un plantel histórico. Eliges 1 jugador por vez hasta completar los 11.',
      ),
      art: <DraftArt />,
    },
    {
      kicker: L('2 de 3 · a temporada', '2 of 3 · the season', '2 de 3 · la temporada'),
      title: [L('A bola rola ', 'The ball rolls ', 'La pelota rueda '), L('sozinha', 'by itself', 'sola')],
      text: L(
        'O motor simula cada jogo, lance a lance. Você escala, torce e vê até onde o seu time chega.',
        'The engine plays every match, move by move. You pick the side, cheer and see how far it goes.',
        'El motor simula cada partido, jugada a jugada. Tú alineas, alientas y ves hasta dónde llega tu equipo.',
      ),
      art: <SeasonArt />,
    },
    {
      kicker: L('3 de 3 · com os amigos', '3 of 3 · with friends', '3 de 3 · con los amigos'),
      title: [L('Melhor com os ', 'Better with ', 'Mejor con los '), L('amigos', 'friends', 'amigos')],
      text: L(
        'Crie uma sala, mande o link no grupo e façam o draft ao vivo. Quem leva o título?',
        'Create a room, send the link to the group and draft live together. Who takes the title?',
        'Crea una sala, manda el enlace al grupo y hagan el draft en vivo. ¿Quién se lleva el título?',
      ),
      art: <FriendsArt />,
    },
  ]

  return (
    <section className={`onb onb-intro${behind ? ' is-behind' : ''}`} ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <div className="onb-top">
        <Logo />
        <button type="button" className="onb-link" onClick={() => play('skipped')}>
          {L('Pular', 'Skip', 'Saltar')}
        </button>
      </div>
      <div className="onb-slides" onPointerDown={onPointerDown} onPointerUp={onPointerUp} onPointerCancel={() => { startX.current = null }}>
        <div className="onb-track" style={{ transform: `translateX(${-100 * slide}%)` }}>
          {copy.map((item, i) => (
            <div key={i} className="onb-slide" aria-hidden={i !== slide || undefined} inert={i !== slide || undefined}>
              <div className="onb-art">{item.art}</div>
              <div className="onb-copy">
                <p className="onb-kicker">{item.kicker}</p>
                <h2 id={i === slide ? titleId : undefined} className="onb-title">
                  {item.title[0]}<em>{item.title[1]}</em>.
                </h2>
                <p className="onb-text">{item.text}</p>
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className="onb-dots" aria-hidden="true">
        {Array.from({ length: SLIDES }, (_, i) => <i key={i} className={i === slide ? 'is-on' : undefined} />)}
      </div>
      <p className="onb-sr" aria-live="polite">{L(`Tela ${slide + 1} de ${SLIDES}`, `Screen ${slide + 1} of ${SLIDES}`, `Pantalla ${slide + 1} de ${SLIDES}`)}</p>
      <div className="onb-actions">
        <button type="button" className="btn green onb-primary" onClick={next}>
          {slide < SLIDES - 1
            ? L('Continuar', 'Continue', 'Continuar')
            : L('Jogar o Desafio de hoje', "Play today's Challenge", 'Jugar el Desafío de hoy')}
          <span aria-hidden="true"> →</span>
        </button>
        <button type="button" className="onb-link onb-secondary" onClick={() => { trackOnboardingStep('account', 'viewed'); onSignIn() }}>
          {L('Já tenho conta', 'I already have an account', 'Ya tengo cuenta')}
        </button>
      </div>
    </section>
  )
}

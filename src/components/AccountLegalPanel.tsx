import { useEffect, useRef, useState, type JSX, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { L } from '../i18n'

export interface AccountLegalPage {
  href: string
  title: string
  /** The link that opened the document. It gets the focus back when the document closes. */
  opener: HTMLElement | null
}

// The legal document over the account drawer. The caller makes what it covers inert, so its two Tab
// stops are the close button and the frame. A key pressed inside the frame belongs to the frame's
// document: the shell of the drawer (OverlaySheet) never hears it, so the last element of the panel
// catches a Tab that leaves the frame and starts the cycle again. Shift+Tab on the close button
// starts from that same element and lets the browser step back into the frame: when a script puts
// the focus on the frame, Firefox keeps every later Shift+Tab inside the document.
// WebKit (Safari, and iOS with a keyboard) leaves buttons out of the Tab order, so a Shift+Tab that
// leaves the frame found nothing before it and went to the page body. While the frame holds the
// focus, an element with its own tabindex sits right before it and hands the focus to the close
// button. At any other time it is out of the Tab order, so a Tab from the close button still goes
// straight into the frame.
export function AccountLegalPanel({ page, onClose }: { page: AccountLegalPage; onClose: () => void }): JSX.Element {
  const closeRef = useRef<HTMLButtonElement>(null)
  const frameRef = useRef<HTMLIFrameElement>(null)
  const guardRef = useRef<HTMLSpanElement>(null)
  const backGuardRef = useRef<HTMLSpanElement>(null)
  const steppingBackRef = useRef(false)
  const { opener } = page
  // No browser matches :focus or :focus-visible on an iframe that holds the focus, so a class draws
  // its ring, and only when a Tab put the focus there. A click in the document shows none.
  const [tabbed, setTabbed] = useState(false)

  useEffect(() => {
    let check: number | undefined
    let blurCheck: number | undefined
    // The catch before the frame is a Tab stop only while the frame holds the focus.
    const syncBackGuard = () => {
      if (backGuardRef.current) backGuardRef.current.tabIndex = document.activeElement === frameRef.current ? 0 : -1
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return
      // After the Tab moved the focus.
      window.clearTimeout(check)
      check = window.setTimeout(() => {
        setTabbed(document.activeElement === frameRef.current)
        syncBackGuard()
      })
    }
    const onFocusIn = (event: FocusEvent) => {
      if (event.target !== frameRef.current) setTabbed(false)
      syncBackGuard()
    }
    // A click in the document moves the focus into the frame and the page only hears its own blur.
    const onWindowBlur = () => {
      window.clearTimeout(blurCheck)
      blurCheck = window.setTimeout(syncBackGuard)
    }
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('focusin', onFocusIn)
    window.addEventListener('blur', onWindowBlur)
    return () => {
      window.clearTimeout(check)
      window.clearTimeout(blurCheck)
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('focusin', onFocusIn)
      window.removeEventListener('blur', onWindowBlur)
    }
  }, [])

  // Runs after the sheet under the document stopped being inert. Not when the whole drawer closed:
  // the link is gone then, and the drawer gives the focus back to its own opener.
  useEffect(() => () => {
    if (opener?.isConnected) opener.focus({ preventScroll: true })
  }, [opener])

  const stepBackIntoFrame = (event: ReactKeyboardEvent) => {
    if (event.key !== 'Tab' || !event.shiftKey) return
    // The default action of the key moves the focus. When the shell hears the key the guard already
    // has the focus, so its trap leaves it alone: this only keeps the shell out of it.
    event.stopPropagation()
    steppingBackRef.current = true
    guardRef.current?.focus()
    steppingBackRef.current = false
  }

  const onGuardFocus = () => {
    if (!steppingBackRef.current) closeRef.current?.focus()
  }

  return (
    <div className="account-legal-panel" role="region" aria-labelledby="account-legal-title">
      <div className="account-legal-head">
        <h5 id="account-legal-title">{page.title}</h5>
        <button ref={closeRef} type="button" className="account-x" onClick={onClose} onKeyDown={stepBackIntoFrame} aria-label={L('fechar documento', 'close document', 'cerrar documento')} autoFocus>×</button>
      </div>
      <span ref={backGuardRef} className="account-legal-back-catch" tabIndex={-1} aria-hidden="true" onFocus={() => closeRef.current?.focus()} />
      <iframe ref={frameRef} className={`account-legal-frame${tabbed ? ' is-tabbed' : ''}`} src={page.href} title={page.title} tabIndex={0} />
      <span ref={guardRef} tabIndex={0} aria-hidden="true" onFocus={onGuardFocus} />
    </div>
  )
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  guestLobbyOn,
  onboardingActive,
  onboardingFlagOn,
  readOnboardingStage,
  siteOnboardingCandidate,
  writeOnboardingStage,
  type OnboardingStage,
} from './onboarding'
import { offerPushOptIn, type PushMoment } from './pushMoments'
import { setReviewPromptHold } from './reviewPrompt'
import type { SeasonOnboarding } from './screens/Season'
import { trackOnboardingStep } from './shellEvents'

// How long the push step waits for its question to open before it moves on to the invite.
export const ONBOARDING_PUSH_WAIT_MS = 15_000

interface Options {
  // The store app (its flow starts with the opening screens).
  native: boolean
  // The store app: this is the first open of the install (read once, at boot).
  firstOpen: boolean
  // The store app waited for its flags (the site never waits).
  flagsDecided: boolean
  // The site: the flags of this page load can be read (the auth state is known).
  authReady: boolean
  signedIn: boolean
  // The screen on view, and whether it is the end of a run.
  screen: string
  // The screen shows a game of the flow (the Daily draft or its season).
  inGame: boolean
  // A game is being drawn (the loader between the Home and the draft).
  loading: boolean
  // A Daily is on view with its game loaded: its draft or its season. A reload of the site comes
  // back there (/play), not on the Home.
  dailyOnView: boolean
  // The app can ask for push permission here.
  pushReady: boolean
  openAccount: () => void
  goPlay: () => void
  createRoom: () => void
}

export interface OnboardingFlow {
  stage: OnboardingStage | null
  active: boolean
  // The store app decides at boot, after its flags (call it in the same tick as the shell flag).
  decideNative: () => void
  // Home: start today's Daily once per request.
  dailyRequest: number | null
  onDailyRequestHandled: (started: boolean) => void
  // The intro screens.
  playDaily: () => void
  signIn: () => void
  // The result of the Daily.
  season: SeasonOnboarding
  // The push question of the first result.
  onPushMomentOpen: (moment: PushMoment) => void
  onPushMomentEnd: (moment: PushMoment) => void
  // The invite to a room.
  invite: () => void
  later: () => void
  // /multi shows a visitor the lobby in place of the account panel.
  guestLobby: boolean
}

/**
 * The state machine of the first open (src/onboarding.ts has the stages and their rules). App owns
 * the screens and passes the few actions the flow needs.
 */
export function useOnboardingFlow(options: Options): OnboardingFlow {
  const { native, firstOpen, flagsDecided, authReady, signedIn, screen, inGame, loading, dailyOnView, pushReady } = options
  const [stage, setStageState] = useState<OnboardingStage | null>(null)
  const [dailyRequest, setDailyRequest] = useState<number | null>(null)
  const decidedRef = useRef(false)
  const stageRef = useRef<OnboardingStage | null>(null)
  const actionsRef = useRef(options)
  useEffect(() => { actionsRef.current = options })

  const setStage = useCallback((next: OnboardingStage) => {
    stageRef.current = next
    writeOnboardingStage(next)
    setStageState(next)
  }, [])

  // A flow that was cut (the app closed by the system) goes on from its step; the opening screens
  // are not shown again, and the result of a run that is gone leads to the invite.
  const resumeStage = (kept: OnboardingStage): OnboardingStage => {
    if (kept === 'intro') return 'done'
    if (kept === 'result' || kept === 'push') return 'invite'
    return kept
  }

  const decideNative = useCallback(() => {
    if (!native || decidedRef.current) return
    decidedRef.current = true
    const kept = readOnboardingStage()
    if (kept !== null) {
      if (!onboardingActive(kept)) return
      const next = onboardingFlagOn(false) ? resumeStage(kept) : 'done'
      stageRef.current = next
      writeOnboardingStage(next)
      setStageState(next)
      return
    }
    if (!firstOpen || !onboardingFlagOn(true)) return
    stageRef.current = 'intro'
    writeOnboardingStage('intro')
    setStageState('intro')
  }, [native, firstOpen])

  // The site: no opening screens. A visitor in the flow who never played lands on the Home and goes
  // straight into today's Daily; a flow cut by a reload goes on from its step. The Home decides,
  // and so does the Daily a reload brought back: with a draft or a season kept, the page opens on
  // that game (/play) and never shows the Home, and its tips and its result card are still due.
  // Any other screen waits for the Home, as does every other step.
  useEffect(() => {
    if (native || decidedRef.current || !authReady) return
    const kept = readOnboardingStage()
    if (screen !== 'home' && !(kept === 'daily' && dailyOnView)) return
    decidedRef.current = true
    if (kept !== null) {
      if (!onboardingActive(kept)) return
      setStage(onboardingFlagOn(false) ? resumeStage(kept) : 'done')
      return
    }
    if (typeof location !== 'undefined' && location.pathname !== '/') return
    if (!siteOnboardingCandidate(signedIn) || !onboardingFlagOn(true)) return
    setStage('daily')
    setDailyRequest(1)
  }, [native, authReady, screen, dailyOnView, signedIn, setStage])

  const active = onboardingActive(stage)

  // The guest lobby of /multi (same flag). Read on that screen only, for a visitor, once the
  // account is known and the store app has its flags, so nobody else is counted in the A/B test.
  const guestLobbyAsked = screen === 'multiplayer' && authReady && !signedIn && flagsDecided
  const guestLobby = useMemo(() => guestLobbyAsked && guestLobbyOn({ native, firstOpen }), [guestLobbyAsked, native, firstOpen])

  // No store review request while the flow runs: its question would sit on the first result.
  useEffect(() => {
    setReviewPromptHold('onboarding', active)
    return () => setReviewPromptHold('onboarding', false)
  }, [active])

  // The Daily of the flow: leaving it (back to the Home after the draft or the season) ends the flow.
  const sawGameRef = useRef(false)
  useEffect(() => {
    if (stage !== 'daily') {
      sawGameRef.current = false
      return
    }
    if (inGame) sawGameRef.current = true
    else if (sawGameRef.current && screen === 'home' && !loading) setStage('done')
  }, [stage, inGame, loading, screen, setStage])

  // The opening screens belong to the Home, the invite to the result (or the Home of a flow that was
  // cut): a link or a push that opens another screen (a room of a friend) ends the flow there.
  useEffect(() => {
    if (stage === 'intro' && screen !== 'home') setStage('done')
    if (stage === 'invite' && screen !== 'home' && screen !== 'season') setStage('done')
  }, [stage, screen, setStage])

  // The member line of the account sheet stays out of the flow (src/components/onboarding/Onboarding.css).
  useEffect(() => {
    if (typeof document === 'undefined') return
    document.documentElement.classList.toggle('onboarding-flow', active)
    return () => document.documentElement.classList.remove('onboarding-flow')
  }, [active])

  // A result left for another screen ends the flow there.
  useEffect(() => {
    if ((stage === 'result' || stage === 'push') && screen !== 'season') setStage('done')
  }, [stage, screen, setStage])

  // "Já tenho conta" on the opening screens: signed in, the flow is over.
  useEffect(() => {
    if (stage !== 'intro' || !signedIn) return
    trackOnboardingStep('account', 'done')
    setStage('done')
    actionsRef.current.goPlay()
  }, [stage, signedIn, setStage])

  // Signed in on the result card.
  const resultAccountAskedRef = useRef(false)
  useEffect(() => {
    if (stage === 'result' && signedIn && resultAccountAskedRef.current) {
      resultAccountAskedRef.current = false
      trackOnboardingStep('account', 'done')
    }
  }, [stage, signedIn])

  // The invite: a visitor signs in first, then the room is created.
  const [inviteAfterSignIn, setInviteAfterSignIn] = useState(false)
  const createAndShare = useCallback(() => {
    trackOnboardingStep('invite', 'done')
    setStage('done')
    actionsRef.current.createRoom()
  }, [setStage])
  useEffect(() => {
    if (!inviteAfterSignIn || !signedIn || stage !== 'invite') return
    setInviteAfterSignIn(false)
    createAndShare()
  }, [inviteAfterSignIn, signedIn, stage, createAndShare])
  useEffect(() => {
    if (stage === 'invite') trackOnboardingStep('invite', 'viewed')
  }, [stage])

  // The push step: the question of the first result, or straight on when it cannot be asked.
  const pushOpenedRef = useRef(false)
  useEffect(() => {
    if (stage !== 'push') return
    pushOpenedRef.current = false
    offerPushOptIn('first_result')
    const timer = window.setTimeout(() => {
      if (stageRef.current === 'push' && !pushOpenedRef.current) {
        trackOnboardingStep('push', 'skipped')
        setStage('invite')
      }
    }, ONBOARDING_PUSH_WAIT_MS)
    return () => window.clearTimeout(timer)
  }, [stage, setStage])

  const afterResult = useCallback(() => {
    setStage(pushReady && signedIn ? 'push' : 'invite')
  }, [pushReady, signedIn, setStage])

  return {
    stage,
    active,
    guestLobby,
    decideNative,
    dailyRequest,
    onDailyRequestHandled: (started) => {
      setDailyRequest(null)
      if (!started && stageRef.current === 'daily') setStage('done')
    },
    playDaily: () => {
      setStage('daily')
      setDailyRequest((request) => (request ?? 0) + 1)
    },
    signIn: () => actionsRef.current.openAccount(),
    season: {
      onResult: () => {
        if (stageRef.current !== 'daily' && stageRef.current !== 'result') return
        trackOnboardingStep('result', 'viewed')
        setStage('result')
      },
      onSave: () => {
        resultAccountAskedRef.current = true
        actionsRef.current.openAccount()
      },
      onLater: () => {
        trackOnboardingStep('result', 'done')
        setStage('invite')
      },
      onContinue: () => {
        trackOnboardingStep('result', 'done')
        afterResult()
      },
    },
    onPushMomentOpen: (moment) => {
      if (moment !== 'first_result' || stageRef.current !== 'push') return
      pushOpenedRef.current = true
      trackOnboardingStep('push', 'viewed')
    },
    onPushMomentEnd: (moment) => {
      if (moment !== 'first_result' || stageRef.current !== 'push') return
      trackOnboardingStep('push', pushOpenedRef.current ? 'done' : 'skipped')
      setStage('invite')
    },
    invite: () => {
      if (signedIn) {
        createAndShare()
        return
      }
      setInviteAfterSignIn(true)
      actionsRef.current.openAccount()
    },
    later: () => {
      if (stageRef.current === 'invite') trackOnboardingStep('invite', 'skipped')
      setStage('done')
      actionsRef.current.goPlay()
    },
  }
}


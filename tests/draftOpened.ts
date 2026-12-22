import { screen } from '@testing-library/react'

// A start outlives its test: it holds the loading screen for a while and then goes to /play, even with the app
// unmounted. A test of App that starts a draft waits for it here, or the next test opens the app on /play.
// The test file stubs the Draft screen with this test id.
export const draftOpened = () => screen.findByTestId('draft-screen')

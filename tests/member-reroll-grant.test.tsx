// @vitest-environment jsdom
//
// The extra re-roll of a player who becomes a member mid-draft (useMemberRerollGrant). It is given
// when membership or the grant's switch turns on, with the draft of that render, and never because
// the draft or the callback changed: a parent that has not applied the grant yet would get it twice.
import { cleanup, render } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { baseRerollCount, useMemberRerollGrant } from '../src/draftUi'

afterEach(cleanup)

type Draft = { rerolls: number; rerollsTotal: number }
type Props = { paid: boolean; draft: Draft; onChange: (next: Draft) => void; enabled?: boolean }

function Probe({ draft, onChange, enabled }: Omit<Props, 'paid'>) {
  useMemberRerollGrant(draft, onChange, false, enabled)
  return null
}

const tree = ({ paid, ...props }: Props) => createElement(AuthCtx.Provider, { value: { paid } as AuthValue }, createElement(Probe, props))
const base = baseRerollCount(false)

it('grants the extra re-roll once when the player becomes a member, whatever the draft does next', () => {
  const first = vi.fn()
  const draft = { rerolls: base, rerollsTotal: base }
  const view = render(tree({ paid: false, draft, onChange: first }))
  expect(first).not.toHaveBeenCalled()

  view.rerender(tree({ paid: true, draft, onChange: first }))
  expect(first).toHaveBeenCalledTimes(1)
  expect(first).toHaveBeenCalledWith({ rerolls: base + 1, rerollsTotal: base + 1 })

  // The parent has not applied the grant yet and passes a new draft and a new callback.
  const second = vi.fn()
  view.rerender(tree({ paid: true, draft: { rerolls: base - 1, rerollsTotal: base }, onChange: second }))
  expect(first).toHaveBeenCalledTimes(1)
  expect(second).not.toHaveBeenCalled()
})

it('grants it when the switch turns on for a member, with the draft of that render', () => {
  const onChange = vi.fn()
  const view = render(tree({ paid: true, draft: { rerolls: base, rerollsTotal: base }, onChange, enabled: false }))
  expect(onChange).not.toHaveBeenCalled()

  view.rerender(tree({ paid: true, draft: { rerolls: base - 2, rerollsTotal: base }, onChange, enabled: true }))
  expect(onChange).toHaveBeenCalledTimes(1)
  expect(onChange).toHaveBeenCalledWith({ rerolls: base - 1, rerollsTotal: base + 1 })
})

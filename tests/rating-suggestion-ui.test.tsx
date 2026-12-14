// @vitest-environment jsdom
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { RatingSuggestionDialog } from '../src/components/RatingSuggestionDialog'
import { StickerCard } from '../src/components/StickerCard'
import type { Player, Squad } from '../src/data/types'
import type { DraftState } from '../src/engine/draft'
import { setLang } from '../src/i18n'
import { Draft } from '../src/screens/Draft'
import { cascade } from './css-cascade'
import { parseRules } from './css-rules'

const suggestionMocks = vi.hoisted(() => ({
  insert: vi.fn(),
  from: vi.fn(),
}))

vi.mock('../src/lib/supabase', () => ({
  getSupabase: vi.fn(async () => ({ from: suggestionMocks.from })),
}))

const player: Player = {
  name: 'Test Striker',
  pos: ['CA'],
  overall: 94,
  facts: {
    role: 'titular',
    legado: { pt: 'Pista histórica', en: 'Historical clue', es: 'Pista histórica' },
  },
}

const squad: Squad = {
  id: 'test-club-1999',
  year: 1999,
  club: 'Test Club',
  shortName: 'Test',
  title: { pt: 'Campeao de teste', en: 'Test champion', es: 'Campeon de prueba' },
  titleType: 'guest',
  colors: { primary: '#111111', secondary: '#eeeeee' },
  curiosity: { pt: 'Curiosidade', en: 'Trivia', es: 'Curiosidad' },
  players: [player],
}

const draft: DraftState = {
  formation: {
    id: 'test',
    name: 'Test',
    slots: [{ pos: 'GOL', label: 'GOL' }, { pos: 'CA', label: 'CA' }],
  },
  pots: [[squad], [], [], []],
  potPos: [0, -1, -1, -1],
  potSchedule: [0, 0],
  pot: 0,
  stars: false,
  current: squad,
  rerolls: 1,
  rerollsTotal: 1,
  adGated: 0,
  picks: [{
    name: 'Picked Keeper',
    overall: 82,
    squadId: squad.id,
    club: squad.club,
    year: squad.year,
    title: squad.title,
    colors: squad.colors,
  }, null],
  skipped: [],
}

beforeEach(() => {
  setLang('en')
  suggestionMocks.insert.mockReset().mockResolvedValue({ error: null })
  suggestionMocks.from.mockReset().mockImplementation(() => ({ insert: suggestionMocks.insert }))
})

describe('multiplayer rating suggestion UI', () => {
  it('hides player clues and the OVR menu in Encyclopedia mode', () => {
    const view = render(
      <StickerCard player={player} hidden disabled={false} onClick={() => {}} onSuggestOverall={() => {}} />,
    )

    expect(screen.queryByText('Historical clue')).toBeNull()
    expect(screen.queryByRole('button', { name: /Options for Test Striker/i })).toBeNull()
    expect(view.container.querySelector('.sticker-cta')).toBeNull()
    expect(view.container.querySelector('.sticker')?.getAttribute('title')).toBeNull()
  })

  it('opens the localized classic-mode menu and closes it outside or after choosing the action', () => {
    const onSuggestOverall = vi.fn()
    render(
      <StickerCard player={player} hidden={false} disabled={false} onClick={() => {}} onSuggestOverall={onSuggestOverall} />,
    )

    const options = screen.getByRole('button', { name: /Options for Test Striker/i })
    fireEvent.click(options)
    expect(screen.getByRole('menuitem', { name: 'Suggest an OVR change' })).toBeTruthy()

    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('menuitem', { name: 'Suggest an OVR change' })).toBeNull()

    fireEvent.click(options)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Suggest an OVR change' }))
    expect(onSuggestOverall).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menuitem', { name: 'Suggest an OVR change' })).toBeNull()
  })

  it('applies the room Encyclopedia visibility to every participant while Classic keeps its details', () => {
    const onSuggestPlayerOverall = vi.fn()
    render(
      <>
        {['host', 'guest'].map((participant) => (
          <section key={participant} data-testid={`${participant}-draft`}>
            <Draft
              draft={draft}
              teamName={participant}
              encyclopedia
              onChange={() => {}}
              onDone={() => {}}
              onSuggestPlayerOverall={onSuggestPlayerOverall}
            />
          </section>
        ))}
        <section data-testid="classic-draft">
          <Draft
            draft={draft}
            teamName="classic"
            encyclopedia={false}
            onChange={() => {}}
            onDone={() => {}}
            onSuggestPlayerOverall={onSuggestPlayerOverall}
          />
        </section>
      </>,
    )

    for (const participant of ['host', 'guest']) {
      const participantDraft = within(screen.getByTestId(`${participant}-draft`))
      expect(participantDraft.getByText('?')).toBeTruthy()
      expect(participantDraft.queryByText('94')).toBeNull()
      expect(participantDraft.queryByText('82')).toBeNull()
      expect(participantDraft.queryByText('Historical clue')).toBeNull()
      expect(participantDraft.queryByRole('button', { name: /Options for Test Striker/i })).toBeNull()
      const participantRoot = screen.getByTestId(`${participant}-draft`)
      expect(participantRoot.querySelector('.sticker-rating.legend')).toBeNull()
      expect(participantRoot.querySelector('.sticker-legacy')).toBeNull()
      expect(participantRoot.querySelector('.slot-rating')).toBeNull()
      expect(participantRoot.querySelector('.avg')).toBeNull()
    }

    const classicDraft = within(screen.getByTestId('classic-draft'))
    expect(classicDraft.getByText('94')).toBeTruthy()
    expect(classicDraft.getByText('82')).toBeTruthy()
    expect(classicDraft.getByText('Historical clue')).toBeTruthy()
    expect(classicDraft.getByRole('button', { name: /Options for Test Striker/i })).toBeTruthy()
    const classicRoot = screen.getByTestId('classic-draft')
    expect(classicRoot.querySelector('.sticker-rating.legend')).toBeTruthy()
    expect(classicRoot.querySelector('.sticker-legacy')).toBeTruthy()
    expect(classicRoot.querySelector('.slot-rating')).toBeTruthy()
    expect(classicRoot.querySelector('.avg')).toBeTruthy()
  })

  it('submits through the existing rating_suggestions contract and closes after success', async () => {
    function Harness() {
      const [open, setOpen] = useState(true)
      return open ? (
        <RatingSuggestionDialog
          userId="user-1"
          pool="copa-do-brasil"
          team="Test Club 1999"
          player={player}
          onClose={() => setOpen(false)}
        />
      ) : null
    }

    render(<Harness />)
    fireEvent.change(screen.getByLabelText('Suggested new OVR'), { target: { value: '87' } })
    fireEvent.change(screen.getByLabelText('Short reason'), { target: { value: 'Improved this season' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send suggestion' }))

    await waitFor(() => expect(suggestionMocks.from).toHaveBeenCalledWith('rating_suggestions'))
    expect(suggestionMocks.insert).toHaveBeenCalledWith({
      user_id: 'user-1',
      pool: 'copa-do-brasil',
      team: 'Test Club 1999',
      player: 'Test Striker',
      suggested_overall: 87,
      reason: 'Improved this season',
    })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  // iOS Safari and the Capacitor shell zoom into a focused field whose font is under 16px, and the
  // dialog then opens magnified on its left half. The fields must win a font of at least 16px, with
  // no screen-size rule lowering it (cascade() fails on one), and the viewport must stay zoomable.
  it('keeps every field of the dialog at 16px or more so iOS does not zoom on focus', () => {
    const rules = parseRules(readFileSync(resolve(__dirname, '../src/index.css'), 'utf8'))
    render(
      <RatingSuggestionDialog userId="user-1" pool="copa-do-brasil" team="Test Club 1999" player={player} onClose={() => {}} />,
    )
    const fields = [...screen.getByRole('dialog').querySelectorAll('input, textarea, select')]
    expect(fields.map((field) => field.tagName)).toEqual(['INPUT', 'TEXTAREA'])
    for (const field of fields) {
      const winner = cascade(rules, field, ['font', 'font-size'])
      expect(winner, field.tagName).not.toBeNull()
      const size = /(\d+(?:\.\d+)?)px/.exec(winner!.value)
      expect(size, `${winner!.selector} { ${winner!.property}: ${winner!.value} }`).not.toBeNull()
      expect(Number(size![1]), winner!.selector).toBeGreaterThanOrEqual(16)
    }
    const viewport = /<meta name="viewport" content="([^"]*)"/.exec(readFileSync(resolve(__dirname, '../index.html'), 'utf8'))?.[1]
    expect(viewport).toContain('width=device-width')
    expect(viewport).not.toMatch(/maximum-scale|user-scalable/)
  })
})

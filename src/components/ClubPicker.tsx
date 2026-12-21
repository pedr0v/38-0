import { useEffect, useId, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent, type Ref } from 'react'
import { clubById, searchClubs, type Club } from '../data/clubs'
import { L } from '../i18n'

// A text input with autocomplete over the Brazilian club list (src/data/clubs.ts).
// The parent owns the selected club id. Typing text that is not the selected club name clears it.

const MAX_SUGGESTIONS = 8

interface ClubPickerProps {
  value: string | null
  onChange: (clubId: string | null) => void
  label: string
  autoFocus?: boolean
  disabled?: boolean
  onSubmit?: () => void // Enter with a selected club and a closed list
  inputRef?: Ref<HTMLInputElement>
}

export function ClubPicker({ value, onChange, label, autoFocus, disabled, onSubmit, inputRef }: ClubPickerProps) {
  const baseId = useId()
  const inputId = `${baseId}-input`
  const listId = `${baseId}-list`
  const selected = clubById(value)
  const [query, setQuery] = useState(selected?.name ?? '')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const results = useMemo(() => searchClubs(query, MAX_SUGGESTIONS), [query])
  const showList = open && !!query.trim() && !(selected && selected.name === query)
  const rootRef = useRef<HTMLDivElement>(null)

  // A dialog can hold a press on its text so the field keeps or takes the focus: the list then
  // closes on the press itself, not on a blur, and leaves the controls under it free.
  const pressedOutside = useRef(false)
  useEffect(() => {
    let pressEnded = 0
    const onPress = (event: MouseEvent) => {
      if (event.target instanceof Node && rootRef.current?.contains(event.target)) return
      pressedOutside.current = true
      setOpen(false)
      window.clearTimeout(pressEnded)
      pressEnded = window.setTimeout(() => { pressedOutside.current = false })
    }
    document.addEventListener('mousedown', onPress, true)
    return () => {
      window.clearTimeout(pressEnded)
      document.removeEventListener('mousedown', onPress, true)
    }
  }, [])

  // Nor does the list open when the panel that holds the field hands the focus back to it.
  const onFocus = (event: FocusEvent<HTMLInputElement>) => {
    const from = event.relatedTarget
    if (pressedOutside.current || (from instanceof Node && from.contains(event.currentTarget))) return
    setOpen(true)
  }

  const pick = (club: Club) => {
    setQuery(club.name)
    setOpen(false)
    setActive(0)
    onChange(club.id)
  }

  const onType = (text: string) => {
    setQuery(text)
    setOpen(true)
    setActive(0)
    if (value) onChange(null)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!results.length) return
      e.preventDefault()
      setOpen(true)
      const step = e.key === 'ArrowDown' ? 1 : -1
      setActive((current) => (current + step + results.length) % results.length)
      return
    }
    if (e.key === 'Enter') {
      if (showList && results[active]) {
        e.preventDefault()
        pick(results[active])
      } else if (selected && onSubmit) {
        e.preventDefault()
        onSubmit()
      }
      return
    }
    // An Escape a dialog layer above already handled closes that layer, not this list.
    if (e.key === 'Escape' && showList && !e.defaultPrevented) {
      // Close only the list. The parent dialog must not see this key.
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
    }
  }

  return (
    <div className="club-picker" ref={rootRef}>
      <label className="account-field club-picker-field" htmlFor={inputId}>
        <span>{label}</span>
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          role="combobox"
          autoComplete="off"
          autoCapitalize="words"
          spellCheck={false}
          autoFocus={autoFocus}
          disabled={disabled}
          value={query}
          maxLength={40}
          placeholder={L('Digite o nome do time', 'Type the club name', 'Escribe el nombre del equipo')}
          aria-autocomplete="list"
          aria-expanded={showList}
          aria-controls={listId}
          aria-activedescendant={showList && results[active] ? `${listId}-${results[active].id}` : undefined}
          onChange={(e) => onType(e.target.value)}
          onFocus={onFocus}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
        />
      </label>
      {showList && (
        <ul className="club-picker-list" id={listId} role="listbox" aria-label={label}>
          {results.length === 0 && (
            <li className="club-picker-empty" role="presentation">
              {L('Nenhum time encontrado.', 'No club found.', 'Ningún equipo encontrado.')}
            </li>
          )}
          {results.map((club, index) => (
            <li
              key={club.id}
              id={`${listId}-${club.id}`}
              role="option"
              aria-selected={index === active}
              className={`club-picker-option${index === active ? ' is-active' : ''}`}
              // mousedown keeps focus in the input, so blur does not close the list before the click.
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(index)}
              onClick={() => pick(club)}
            >
              <span className="club-picker-name">{club.name}</span>
              <span className="club-picker-uf">{club.state}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

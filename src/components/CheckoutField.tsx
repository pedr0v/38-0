import { useId } from 'react'
import './WooviPixCheckout.css'

/** One labelled text field of an inline checkout form (PIX Automático customer, card payer). */
export function CheckoutField({
  label,
  value,
  onChange,
  onBlur,
  invalid = false,
  error,
  compact = false,
  inputMode,
  autoComplete,
  name,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  onBlur?: () => void
  invalid?: boolean
  /** What is wrong with this field, shown under it. A field with an error is invalid. */
  error?: string
  compact?: boolean
  inputMode?: 'numeric' | 'tel'
  autoComplete: string
  /** Lets a form find this input (to focus the first field with an error). */
  name?: string
}) {
  const errorId = useId()
  return (
    // The error sits outside the label: inside, it would become part of the field's name.
    <div className="woovi-pix-field-wrap">
      <label className={`woovi-pix-field${compact ? ' woovi-pix-field-compact' : ''}`}>
        <span>{label}</span>
        <input
          name={name}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onBlur}
          aria-invalid={invalid || Boolean(error) || undefined}
          aria-describedby={error ? errorId : undefined}
          inputMode={inputMode}
          autoComplete={autoComplete}
        />
      </label>
      {error && <small id={errorId} className="woovi-pix-field-error">{error}</small>}
    </div>
  )
}

import { L } from '../i18n'
import { GIFT_MESSAGE_LIMIT } from '../membershipGifts'
import type { GiftRecipientForm } from '../useGiftRecipientForm'

/** The recipient field, the optional note and the error line of a gift form. */
export function GiftRecipientFields({ form, disabled = false }: { form: GiftRecipientForm; disabled?: boolean }) {
  return (
    <>
      <label className="gift-form-field">
        <span>{L('Link ou apelido do amigo', 'Friend’s link or nickname', 'Enlace o apodo del amigo')}</span>
        <input
          value={form.recipient}
          placeholder="38zero.com.br/u/craque-10"
          autoComplete="off"
          disabled={disabled}
          onChange={(event) => form.setRecipient(event.target.value)}
        />
      </label>
      <label className="gift-form-field">
        <span>{L('Recado (opcional)', 'Note (optional)', 'Nota (opcional)')}</span>
        <textarea
          value={form.message}
          maxLength={GIFT_MESSAGE_LIMIT}
          rows={2}
          disabled={disabled}
          onChange={(event) => form.setMessage(event.target.value)}
        />
        <small>{form.message.length}/{GIFT_MESSAGE_LIMIT}</small>
      </label>
      {form.error && <p className="gift-form-error" role="alert">{form.error}</p>}
    </>
  )
}

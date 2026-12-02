import { useAppShell } from '../appShell'
import { L } from '../i18n'

export type BackButtonVariant = 'link' | 'ghost'

interface BackButtonProps {
  onClick: () => void
  className?: string
  variant?: BackButtonVariant
}

export function BackButton({ onClick, className, variant = 'link' }: BackButtonProps) {
  // In the app shell Back is in the header, with the name of the screen it goes to.
  const appShell = useAppShell()
  if (appShell) return null
  const baseClassName = variant === 'ghost' ? 'btn mini ghost' : 'link-btn'
  const classes = className ? `${baseClassName} ${className}` : baseClassName

  return (
    <button type="button" className={classes} onClick={onClick}>
      {L('← voltar', '← back', '← volver')}
    </button>
  )
}

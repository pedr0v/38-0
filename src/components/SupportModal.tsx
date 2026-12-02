import { useState } from 'react'
import { DONATIONS } from '../donations'
import { L } from '../i18n'

interface Props {
  open: boolean
  onClose: () => void
}

// A copyable crypto address row with "copied!" feedback.
function CryptoRow({ label, chains, address }: { label: string; chains: string; address: string }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address)
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    } catch {
      /* clipboard blocked — the address is still visible to copy by hand */
    }
  }
  return (
    <div className="crypto-row">
      <div className="crypto-head">
        <span className="crypto-label">{label}</span>
        <span className="crypto-chains">{chains}</span>
      </div>
      <button className="crypto-addr" onClick={copy} title={L('copiar', 'copy', 'copiar')}>
        <span className="crypto-mono">{address}</span>
        <span className="crypto-copy">{copied ? L('✓ copiado', '✓ copied', '✓ copiado') : L('copiar', 'copy', 'copiar')}</span>
      </button>
    </div>
  )
}

export function SupportModal({ open, onClose }: Props) {
  if (!open) return null
  return (
    <div className="support-overlay" onClick={onClose}>
      <div className="support-modal" onClick={(e) => e.stopPropagation()}>
        <div className="mini-header">
          <span>{L('38-0 · apoie o projeto', '38-0 · support the project', '38-0 · apoya el proyecto')}</span>
          <button className="modal-close" onClick={onClose} aria-label={L('fechar', 'close', 'cerrar')}>✕</button>
        </div>

        <h2 className="display support-title">{L('Apoie o 38-0', 'Support 38-0', 'Apoya 38-0')}</h2>
        <p className="support-intro">
          {L('O 38-0 é grátis e sem cadastro. Se curte o jogo, qualquer ajuda mantém ele de pé — e sem anúncios. 🙏',
             '38-0 is free and needs no sign-up. If you enjoy it, any help keeps it alive — and ad-free. 🙏',
             '38-0 es gratis y sin registro. Si te gusta el juego, cualquier ayuda lo mantiene vivo — y sin anuncios. 🙏')}
        </p>

        <a className="btn green support-kofi" href={DONATIONS.kofiUrl} target="_blank" rel="noopener">
          ☕ {L('Apoiar no Ko-fi', 'Support on Ko-fi', 'Apoyar en Ko-fi')}
        </a>

        <div className="support-or">{L('ou em cripto', 'or in crypto', 'o en cripto')}</div>

        <CryptoRow
          label="EVM"
          chains={L('Ethereum · Polygon · BSC · Arbitrum · Base…', 'Ethereum · Polygon · BSC · Arbitrum · Base…', 'Ethereum · Polygon · BSC · Arbitrum · Base…')}
          address={DONATIONS.evm}
        />
        <CryptoRow label="Solana" chains="SOL · SPL" address={DONATIONS.solana} />

        <p className="support-foot">
          {L('Toda doação vai pro desenvolvimento e pra manter os domínios no ar. Valeu de verdade! ⚽',
             'Every donation goes to development and keeping the domains online. Thank you! ⚽',
             'Cada donación va al desarrollo y a mantener los dominios en línea. ¡Muchas gracias! ⚽')}
        </p>
      </div>
    </div>
  )
}

import { PIX_INSTABILITY_NOTICE } from '../billing'
import { L } from '../i18n'

export function pixNoticeText() {
  return L(
    '⚠️ PIX instável agora: falha nacional no provedor de QR Codes. Se o pagamento não passar, tente de novo mais tarde ou use o cartão.',
    '⚠️ PIX is unstable right now: our QR Code provider has a nationwide outage. If the payment fails, try again later or pay by card.',
    '⚠️ PIX inestable ahora: falla nacional en el proveedor de QR Codes. Si el pago no pasa, inténtalo más tarde o usa la tarjeta.',
  )
}

export function PixNoticeBar() {
  if (!PIX_INSTABILITY_NOTICE) return null

  return (
    <div className="pix-notice-bar" role="status">
      {pixNoticeText()}
    </div>
  )
}

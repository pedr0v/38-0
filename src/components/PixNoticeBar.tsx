import { PIX_INSTABILITY_NOTICE } from '../billing'
import { pixNoticeText } from './pixNoticeText'

export function PixNoticeBar() {
  if (!PIX_INSTABILITY_NOTICE) return null

  return (
    <div className="pix-notice-bar" role="status">
      {pixNoticeText()}
    </div>
  )
}

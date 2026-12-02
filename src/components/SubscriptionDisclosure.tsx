import { useState, type MouseEvent } from 'react'
import { isNativeApp, nativeStoreProvider } from '../native'
import { L } from '../i18n'
import type { BillingCycle } from '../billing'
import './SubscriptionDisclosure.css'

export const APPLE_EULA_URL = 'https://www.apple.com/legal/internet-services/itunes/dev/stdeula/'

export function SubscriptionLegalLinks() {
  const [linkError, setLinkError] = useState(false)
  const apple = nativeStoreProvider() === 'apple'
  const terms = apple ? APPLE_EULA_URL : L('https://38zero.com.br/termos', 'https://38nil.fun/terms', 'https://38nil.fun/terms')
  const privacy = L('https://38zero.com.br/privacidade', 'https://38nil.fun/privacy-policy', 'https://38nil.fun/privacy-policy')
  const open = (event: MouseEvent<HTMLAnchorElement>, url: string) => {
    if (!isNativeApp()) return
    event.preventDefault()
    setLinkError(false)
    void import('@capacitor/browser').then(({ Browser }) => Browser.open({ url })).catch(() => setLinkError(true))
  }
  return <div className="subscription-disclosure">
    <nav aria-label={L('Informações legais da assinatura', 'Subscription legal information', 'Información legal de la suscripción')}>
      <a href={terms} target="_blank" rel="noopener noreferrer" onClick={event => open(event, terms)}>{L('Termos de Uso (EULA)', 'Terms of Use (EULA)', 'Términos de Uso (EULA)')}</a>
      <a href={privacy} target="_blank" rel="noopener noreferrer" onClick={event => open(event, privacy)}>{L('Política de Privacidade', 'Privacy Policy', 'Política de Privacidad')}</a>
    </nav>
    {linkError && <p role="alert">{L('Não foi possível abrir o documento. Verifique a conexão e toque no link novamente.', 'Could not open the document. Check your connection and tap the link again.', 'No se pudo abrir el documento. Comprueba la conexión y toca el enlace de nuevo.')}</p>}
  </div>
}

export function SubscriptionDisclosure({ cycle, tier = 'member', showLinks = true }: { cycle: BillingCycle; tier?: 'member' | 'patron'; showLinks?: boolean }) {
  return <div className="subscription-disclosure">
    <p><strong>{tier === 'patron' ? L('Patrono 38-0', '38-0 Patron', 'Patrono 38-0') : L('Membro 38-0', '38-0 membership', 'Miembro 38-0')}</strong> · {cycle === 'annual' ? L('1 ano', '1 year', '1 año') : L('1 mês', '1 month', '1 mes')}</p>
    <p>{L('Assinatura com renovação automática pelo preço indicado acima. Cancele a renovação nos ajustes da sua conta na loja. O acesso continua até o fim do período pago.', 'Subscription renews automatically at the price shown above. Cancel renewal in your store account settings. Access continues until the paid period ends.', 'La suscripción se renueva automáticamente al precio indicado arriba. Cancela la renovación en los ajustes de tu cuenta de la tienda. El acceso continúa hasta terminar el período pagado.')}</p>
    {showLinks && <SubscriptionLegalLinks />}
  </div>
}

export function StorePriceStatus({ loading, retry }: { loading: boolean; retry: () => void }) {
  return <div className="subscription-disclosure" role="status">
    <p>{loading ? L('Carregando preços da loja…', 'Loading store prices…', 'Cargando precios de la tienda…') : L('Não foi possível carregar o preço deste plano. Tente novamente para continuar.', 'Could not load this plan’s price. Try again to continue.', 'No se pudo cargar el precio de este plan. Inténtalo de nuevo para continuar.')}</p>
    {!loading && <button type="button" className="link-btn" onClick={retry}>{L('Tentar carregar preços novamente', 'Retry loading prices', 'Volver a cargar precios')}</button>}
  </div>
}

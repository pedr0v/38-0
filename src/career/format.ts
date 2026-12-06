import { getLang, L } from '../i18n'
import type { BoardObjective, CareerNewsItem } from './types'

export const formatCareerMoney = (value: number): string => new Intl.NumberFormat(
  getLang() === 'pt' ? 'pt-BR' : getLang() === 'es' ? 'es-ES' : 'en-US',
  { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 },
).format(value)

export const boardObjectiveLabel = (objective: BoardObjective): string => {
  switch (objective) {
    case 'title': return L('Disputar o título (Top 2)', 'Challenge for the title (Top 2)', 'Pelear el título (Top 2)')
    case 'top4': return L('Terminar no G4', 'Finish in the Top 4', 'Terminar en el Top 4')
    case 'midtable': return L('Meio de tabela (Top 12)', 'Mid-table finish (Top 12)', 'Mitad de tabla (Top 12)')
    case 'avoid-relegation': return L('Escapar do rebaixamento', 'Avoid relegation', 'Evitar el descenso')
    case 'promotion': return L('Subir para a Série A (G4)', 'Win promotion to Division A', 'Ascender a División A')
  }
}

export const formatCareerNewsItem = (item: CareerNewsItem): string => {
  if (item.kind === 'transfer-in') {
    const fee = Number(item.detail ?? 0)
    return L(
      `${item.subject} contratado (${fee === 0 ? 'passe livre' : formatCareerMoney(fee)}).`,
      `${item.subject} signed (${fee === 0 ? 'free agent' : formatCareerMoney(fee)}).`,
      `${item.subject} fichado (${fee === 0 ? 'agente libre' : formatCareerMoney(fee)}).`,
    )
  }
  if (item.kind === 'transfer-out') {
    return L(
      `${item.subject} vendido por ${formatCareerMoney(Number(item.detail ?? 0))}.`,
      `${item.subject} sold for ${formatCareerMoney(Number(item.detail ?? 0))}.`,
      `${item.subject} vendido por ${formatCareerMoney(Number(item.detail ?? 0))}.`,
    )
  }
  if (item.kind === 'youth') {
    const [ovr, pot] = (item.detail ?? '').split(':')
    return L(
      `Base Sub-20: ${item.subject} promovido ao profissional (OVR ${ovr} / Pot. ${pot}).`,
      `Youth Academy: ${item.subject} promoted to senior squad (OVR ${ovr} / Pot. ${pot}).`,
      `Cantera Sub-20: ${item.subject} promovido al primer equipo (OVR ${ovr} / Pot. ${pot}).`,
    )
  }
  if (item.kind === 'training') {
    return L(
      `Evolução: ${item.subject} subiu de nível (${item.detail})!`,
      `Development: ${item.subject} leveled up (${item.detail})!`,
      `Progreso: ¡${item.subject} subió de nivel (${item.detail})!`,
    )
  }
  if (item.kind === 'scout') {
    const [grade, ovr, pot] = (item.detail ?? '').split(':')
    return L(
      `Olheiro: relatório entregue sobre ${item.subject} (Nota ${grade}, OVR ${ovr}, Pot. ${pot}).`,
      `Scout report delivered on ${item.subject} (Grade ${grade}, OVR ${ovr}, Pot. ${pot}).`,
      `Informe de ojeador sobre ${item.subject} (Nota ${grade}, OVR ${ovr}, Pot. ${pot}).`,
    )
  }
  if (item.kind === 'press') {
    const [trigger, tone] = (item.detail ?? '').split(':')
    const topicLabel = trigger === 'big-win'
      ? L('goleada', 'big win', 'goleada')
      : trigger === 'slump'
        ? L('pressão', 'pressure', 'presión')
        : trigger === 'knockout'
          ? L('mata-mata', 'knockout', 'copa')
          : trigger === 'star-contract'
            ? L('renovação', 'contracts', 'contratos')
            : trigger === 'title-race'
              ? L('briga no topo', 'title race', 'pelea arriba')
              : trigger === 'tactical-check'
                ? L('esquema tático', 'tactics', 'táctica')
                : L('estreia', 'debut', 'debut')
    const toneLabel = tone === 'protect'
      ? L('blindou o grupo e reduziu o desgaste externo', 'shielded the squad and eased outside pressure', 'protegió al grupo y bajó la tensión')
      : tone === 'demand'
        ? L('subiu o sarrafo e cobrou intensidade máxima', 'raised standards and demanded full intensity', 'subió la exigencia y pidió máxima intensidad')
        : L('bancou a ideia de jogo e deu confiança aos protagonistas', 'backed the game plan and boosted key stars', 'respaldó la idea de juego y dio confianza al grupo')
    return L(
      `Coletiva (${topicLabel}): comando ${toneLabel} (${item.subject}).`,
      `Press conference (${topicLabel}): manager ${toneLabel} (${item.subject}).`,
      `Rueda de prensa (${topicLabel}): el técnico ${toneLabel} (${item.subject}).`,
    )
  }
  if (item.kind === 'finance') {
    const [netRaw] = (item.detail ?? '0').split(':')
    const net = Number(netRaw)
    const sign = net >= 0 ? '+' : ''
    return L(
      `Fechamento mensal (TV + patrocínio - folha): ${sign}${formatCareerMoney(net)}.`,
      `Monthly balance (TV + sponsor - wages): ${sign}${formatCareerMoney(net)}.`,
      `Cierre mensual (TV + patrocinio - salarios): ${sign}${formatCareerMoney(net)}.`,
    )
  }
  if (item.kind === 'board') {
    const [met, conf] = (item.detail ?? '').split(':')
    return met === 'met'
      ? L(`Diretoria satisfeita com o objetivo (confiança ${conf}%).`, `Board pleased with objective (confidence ${conf}%).`, `Directiva satisfecha con el objetivo (confianza ${conf}%).`)
      : L(`Diretoria cobra reação após meta perdida (confiança ${conf}%).`, `Board demands response after missed goal (confidence ${conf}%).`, `La directiva exige reacción tras fallar el objetivo (confianza ${conf}%).`)
  }
  const [pos] = (item.detail ?? '').split(':')
  return L(
    `${item.subject} encerrou a temporada ${item.seasonNumber} em ${pos}º lugar.`,
    `${item.subject} finished season ${item.seasonNumber} in ${pos}th place.`,
    `${item.subject} terminó la temporada ${item.seasonNumber} en ${pos}º lugar.`,
  )
}

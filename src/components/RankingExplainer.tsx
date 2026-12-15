import { useRef, type MouseEvent, type PointerEvent } from 'react'
import { L } from '../i18n'
import { passBonusStepsText } from '../multiplayerPass'
import { passSeasonLive } from '../multiplayerPassLive'
import { passportBonusCompetitionCount, passportBonusExcludedNote } from '../multiplayerPassport'
import { weekendArenaBonusNote } from '../weekendEditionLabels'
import { useWeekendLeague } from '../weekendLeague'

type RankingExplainerVariant = 'daily' | 'multiplayer-competition' | 'multiplayer-season' | 'multiplayer-arena' | 'multiplayer-classic'

interface Props {
  variant?: RankingExplainerVariant
}

/** The bonus of a season before the miles: the 36 stamps give ×1.10. */
function seasonStampsBonusCopy(): string {
  const bonusCompetitions = passportBonusCompetitionCount()
  // Names the pages outside the bonus that this client shows (the Weekend League and, from season
  // 7, the Copa Sudamericana and the six league rooms).
  const outside = passportBonusExcludedNote()
  const outsideBonus = outside ? `${outside} ` : ''
  return L(
    `Carimbe os 3 estilos nas ${bonusCompetitions} competições e o total recebe ×1,10. ${outsideBonus}Cair cedo ainda rende poucos pontos.`,
    `Stamp all 3 styles in all ${bonusCompetitions} competitions and the total gets ×1.10. ${outsideBonus}An early exit still earns a few points.`,
    `Sella los 3 estilos en las ${bonusCompetitions} competiciones y el total recibe ×1,10. ${outsideBonus}Caer temprano aún da pocos puntos.`,
  )
}

/**
 * The bonus from the first season of the miles on: the level multiplies the total in three steps.
 * The help has no server answer to read, so the date of the season calendar decides which text it
 * shows (passSeasonLive).
 */
function seasonMilesBonusCopy(): string {
  const steps = passBonusStepsText()
  return L(
    `O Passaporte multiplica o total pelo nível das milhas: ${steps}. Cada sala rende milhas, e jogar competições diferentes sobe mais rápido. Cair cedo ainda rende poucos pontos.`,
    `The Passport multiplies the total by your miles level: ${steps}. Every room earns miles, and playing different competitions levels you up faster. An early exit still earns a few points.`,
    `El Pasaporte multiplica el total por el nivel de las millas: ${steps}. Cada sala da millas, y jugar competiciones distintas sube más rápido. Caer temprano aún da pocos puntos.`,
  )
}

function explainerCopy(variant: RankingExplainerVariant): { summary: string; body: string } {
  if (variant === 'multiplayer-competition') {
    return {
      summary: L('como funciona a competição?', 'how does the competition work?', '¿cómo funciona la competición?'),
      body: L(
        'Cada um sorteia e escala o próprio time, e os XIs se enfrentam em partidas simuladas de verdade — mesmo seed pra sala inteira, ninguém tem vantagem. Brasileirão/Premier League: pontos corridos, melhor campanha leva. Copa/Champions/Libertadores: grupos (ou fase de liga) e depois mata-mata com prorrogação e pênaltis — campeão é quem sobrevive. Vaga vazia vira CPU e joga igual.',
        'Everyone drafts and fields their own team, and the XIs face each other in real simulated matches — the same seed for the entire room, so no one has an advantage. Brasileirão/Premier League: league format, best campaign wins. World Cup/Champions/Libertadores: groups (or league phase), then knockouts with extra time and penalties — the champion is whoever survives. An empty seat becomes a CPU and plays the same way.',
        'Cada uno sortea y arma su propio equipo, y los XI se enfrentan en partidos simulados de verdad — la misma seed para toda la sala, nadie tiene ventaja. Brasileirão/Premier League: liga de todos contra todos, gana la mejor campaña. Copa/Champions/Libertadores: grupos (o fase de liga) y después eliminatorias con prórroga y penales — campeón es quien sobrevive. Un cupo vacío se vuelve CPU y juega igual.',
      ),
    }
  }

  if (variant === 'multiplayer-season') {
    // The same sentences open the help of a season of the stamps and of a season of the miles.
    const season = L(
      'A temporada dura 21 dias. Só contam salas concluídas com pelo menos 4 humanos. Cada campanha válida soma pontos. Em cada competição e estilo, a melhor campanha vale inteira e as seguintes valem progressivamente menos. Uma sala Enciclopédia + Estrelas conta em um estilo só, sempre o de maior total.',
      'The season lasts 21 days. Only completed rooms with at least 4 humans count. Every valid campaign adds points. Within each competition and style, the best campaign counts in full and the following ones count progressively less. An Encyclopedia + Stars room counts in one style only, always the one with the highest total.',
      'La temporada dura 21 días. Solo cuentan salas terminadas con al menos 4 humanos. Cada campaña válida suma puntos. En cada competición y estilo, la mejor campaña vale completa y las siguientes valen progresivamente menos. Una sala Enciclopedia + Estrellas cuenta en un solo estilo, siempre el de mayor total.',
    )
    return {
      summary: L('como funciona a temporada?', 'how does the season work?', '¿cómo funciona la temporada?'),
      body: `${season} ${passSeasonLive() ? seasonMilesBonusCopy() : seasonStampsBonusCopy()}`,
    }
  }

  return {
    summary: L('como funciona?', 'how does scoring work?', '¿cómo funciona?'),
    body: L(
      'Pontos da campanha (3 por vitória, 1 por empate) mandam. Empatou, decide nesta ordem: saldo de gols, vitórias, título, campanha perfeita, melhor posição final, menos derrotas e menos empates; todo mundo joga o mesmo sorteio.',
      'Campaign points (3 per win, 1 per draw) come first. Ties are broken, in order, by goal difference, wins, title, perfect campaign, better final position, fewer losses, then fewer draws; everyone plays the same draw.',
      'Primero mandan los puntos de la campaña (3 por victoria, 1 por empate). Los empates se resuelven, en orden, por diferencia de goles, victorias, título, campaña perfecta, mejor posición final, menos derrotas y menos empates; todos juegan el mismo sorteo.',
    ),
  }
}

function arenaScoringParagraphs(): string[] {
  return [
    L(
      'Pontos = fator de humanos × (base da colocação × desempenho × bônus de campanha + extras). A base é 150 para o 1º humano, 90 para o 2º e 30 para o 3º/4º. Do 5º em diante, a base é zero; ainda pode haver extras. CPUs não entram na colocação entre humanos.',
      'Points = human factor × (placement base × performance × campaign bonus + extras). The base is 150 for the 1st human, 90 for 2nd and 30 for 3rd/4th. From 5th onward the base is zero; extras can still apply. CPUs do not count toward the human placement.',
      'Puntos = factor de humanos × (base por posición × rendimiento × bono de campaña + extras). La base es 150 para el 1.º humano, 90 para el 2.º y 30 para el 3.º/4.º. Desde el 5.º la base es cero; aún puede haber extras. Las CPU no cuentan para la posición entre humanos.',
    ),
    L(
      'Na mesma sala, quem cai nas oitavas pode ganhar mais pontos que quem chega às quartas. Chegar às quartas melhora a colocação humana, mas o 3º e o 4º usam a mesma base de 30; do 5º em diante, todos usam base zero. Uma campanha eliminada antes pode superar a outra se tiver melhor desempenho e extras de artilharia, assistências ou elenco. A fase define a ordem, mas não dá um bônus fixo.',
      'In the same room, a round-of-16 exit can earn more points than a quarterfinalist. Reaching the quarterfinals improves the human placement, but 3rd and 4th share the same base of 30; everyone from 5th onward has a zero base. An earlier exit can outscore a later one through better performance and extras for goals, assists or squad strength. The round sets the order but gives no fixed bonus.',
      'En la misma sala, quien cae en octavos puede ganar más puntos que quien llega a cuartos. Llegar a cuartos mejora la posición humana, pero el 3.º y el 4.º comparten la misma base de 30; desde el 5.º todos tienen base cero. Una campaña eliminada antes puede superar a otra con mejor rendimiento y extras por goles, asistencias o plantilla. La fase define el orden, pero no da un bono fijo.',
    ),
    L(
      'Mais humanos, mais pontos: 10 humanos → ×0,474; 20 → ×1; 32 → ×1,214; 48 → ×1,5. CPUs não aumentam esse fator. Desempenho = 0,85 + 0,25 × aproveitamento + 0,02 × saldo de gols por jogo (limitado entre −1,5 e +1,5). Aproveitamento é (3 × vitórias + empates) ÷ (3 × jogos).',
      'More humans, more points: 10 humans → ×0.474; 20 → ×1; 32 → ×1.214; 48 → ×1.5. CPUs do not increase this factor. Performance = 0.85 + 0.25 × points percentage + 0.02 × goal difference per game (capped between −1.5 and +1.5). Points percentage is (3 × wins + draws) ÷ (3 × games).',
      'Más humanos, más puntos: 10 humanos → ×0,474; 20 → ×1; 32 → ×1,214; 48 → ×1,5. Las CPU no aumentan ese factor. Rendimiento = 0,85 + 0,25 × aprovechamiento + 0,02 × diferencia de goles por partido (limitada entre −1,5 y +1,5). Aprovechamiento es (3 × victorias + empates) ÷ (3 × partidos).',
    ),
    L(
      'Campeão geral com 100% de aproveitamento: ×1,20. Demais campanhas invictas: ×1,05. Os dois não se acumulam. Extras: artilheiro +4, líder de assistências +3 e melhor média de elenco entre humanos +2, também ajustados pelo fator de humanos. Empatados na liderança recebem o extra.',
      'Overall champion with a perfect record: ×1.20. Other unbeaten campaigns: ×1.05. These do not stack. Extras: top scorer +4, top assister +3 and highest squad average among humans +2, also scaled by the human factor. Tied leaders receive the extra.',
      'Campeón general con campaña perfecta: ×1,20. Otras campañas invictas: ×1,05. No se acumulan. Extras: goleador +4, líder de asistencias +3 y mejor promedio de plantilla entre humanos +2, también ajustados por el factor de humanos. Los líderes empatados reciben el extra.',
    ),
    L(
      'Na Arena, só contam salas concluídas com pelo menos 4 humanos. Apenas a melhor tentativa de cada dia entra no acumulado: fez 100 e depois 120, acrescenta 20; uma tentativa pior não reduz o total. As casas decimais são mantidas até o arredondamento para baixo do acumulado.',
      'Arena counts completed rooms with at least 4 humans. Only the best daily attempt enters the total: scoring 100 and then 120 adds 20; a worse attempt does not lower the total. Fractions are retained until the cumulative total is rounded down.',
      'La Arena cuenta salas terminadas con al menos 4 humanos. Solo el mejor intento diario entra en el acumulado: hacer 100 y luego 120 añade 20; un intento peor no reduce el total. Los decimales se conservan hasta redondear hacia abajo el acumulado.',
    ),
  ]
}

// The last Arena paragraph names the Weekend League multiplier of the open edition as
// weekend_status reports it (2× from Friday in the FdS edição Black, 1,5× from Saturday in a regular
// edition), so only the Arena help reads the League.
function ArenaSeasonBalanceNote() {
  const { event } = useWeekendLeague()
  const weekend = weekendArenaBonusNote(event)
  return <p>{L(
    `O “Saldo da temporada” mostrado ao fim da sala pertence ao Passaporte. Ele usa outro acúmulo e pode ser diferente do acréscimo da Arena. ${weekend}`,
    `The “Season balance” shown after the room belongs to Passport. It uses a different accumulation rule and can differ from the Arena increase. ${weekend}`,
    `El “Saldo de la temporada” que aparece al final de la sala pertenece al Pasaporte. Usa otra regla de acumulación y puede diferir del aumento de la Arena. ${weekend}`,
  )}</p>
}

function classicEraParagraphs(): string[] {
  return [
    L(
      'A Era Clássica é um ranking histórico encerrado. Ela preserva os pontos e as posições calculados pelas regras que valiam antes do Passaporte.',
      'Classic Era is a closed historical ranking. It preserves the points and positions calculated under the rules used before Passport.',
      'La Era Clásica es un ranking histórico cerrado. Conserva los puntos y las posiciones calculados con las reglas anteriores al Pasaporte.',
    ),
    L(
      'Novas salas não alteram esse ranking. As regras atuais da Arena e do Passaporte também não recalculam os resultados arquivados.',
      'New rooms do not change this ranking. Current Arena and Passport rules also do not recalculate its archived results.',
      'Las salas nuevas no cambian este ranking. Las reglas actuales de la Arena y del Pasaporte tampoco recalculan sus resultados archivados.',
    ),
  ]
}

export function RankingExplainer({ variant = 'daily' }: Props) {
  const copy = explainerCopy(variant)
  const paragraphs = variant === 'multiplayer-arena'
    ? arenaScoringParagraphs()
    : variant === 'multiplayer-classic'
      ? classicEraParagraphs()
      : [copy.body]
  const summary = variant === 'multiplayer-arena'
    ? L('como são calculados os pontos?', 'how are points calculated?', '¿cómo se calculan los puntos?')
    : variant === 'multiplayer-classic'
      ? L('como funciona a Era Clássica?', 'how does Classic Era work?', '¿cómo funciona la Era Clásica?')
      : copy.summary

  const touchOnParagraph = useRef(false)
  // A finger on the top of the first paragraph of an open help: Chromium's touch adjustment moves the
  // tap to the summary just above it (both the pointerdown and the click target the summary), and the
  // click closes the help. The pointerdown keeps the finger's real coordinates, so a touch whose
  // centre is at or below the top of the paragraph is not a toggle of an open help. Only in the room
  // sheet (`.mpl-sheet`), on touch: a mouse, the keyboard (Enter and Space click with no press), a tap
  // on the summary itself and the closed help's 44px tap area toggle as before. A press that turns
  // into a scroll ends in a pointercancel with no click: the mark is dropped there, and a keyboard
  // click (detail 0) never counts as the adjusted tap.
  const notePress = (event: PointerEvent<HTMLDetailsElement>) => {
    const first = event.currentTarget.querySelector('summary')?.nextElementSibling
    touchOnParagraph.current = event.pointerType === 'touch' && first != null && event.clientY >= first.getBoundingClientRect().top
  }
  const keepOpenOnAdjustedTap = (event: MouseEvent<HTMLElement>) => {
    const details = event.currentTarget.parentElement
    if (touchOnParagraph.current && event.detail > 0 && details instanceof HTMLDetailsElement && details.open && details.closest('.mpl-sheet')) {
      event.preventDefault()
    }
  }

  return (
    <details className="daily-ranking-help" onPointerDown={notePress} onPointerCancel={() => { touchOnParagraph.current = false }} onClick={() => { touchOnParagraph.current = false }}>
      <summary onClick={keepOpenOnAdjustedTap}>{summary}</summary>
      {paragraphs.map((paragraph, index) => <p key={index}>{paragraph}</p>)}
      {variant === 'multiplayer-arena' && <ArenaSeasonBalanceNote />}
    </details>
  )
}

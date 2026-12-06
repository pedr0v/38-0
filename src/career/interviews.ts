import type { PlayStyle } from '../engine/sim'
import { L } from '../i18n'
import { careerDivisionName, careerRegionLabel } from './calendar'
import { adjustMorale, appendCareerNews, boardStatusFor } from './clubLife'
import type { BoardObjective, CareerPressChoiceId, CareerPressEvent, CareerState, TacticalPressing, TacticalTempo } from './types'

export interface CareerPressPresentation {
  kicker: string
  outlet: string
  headline: string
  question: string
  choices: {
    id: CareerPressChoiceId
    stance: string
    label: string
    hint: string
  }[]
}

function objectiveText(obj: BoardObjective): string {
  switch (obj) {
    case 'title':
      return L('o título', 'the title', 'el título')
    case 'top4':
      return L('o G-4', 'the top four', 'el top 4')
    case 'promotion':
      return L('o acesso', 'promotion', 'el ascenso')
    case 'avoid-relegation':
      return L('a permanência na divisão', 'survival in the division', 'la permanencia')
    default:
      return L('uma campanha segura na tabela', 'a solid top-half finish', 'una campaña sólida en la tabla')
  }
}

function styleText(style: PlayStyle): string {
  switch (style) {
    case 'offensive':
      return L('vertical e agressivo', 'front-foot attacking', 'vertical y valiente')
    case 'defensive':
      return L('fechado e letal nos contra-ataques', 'compact and lethal on the break', 'compacto y letal al contragolpe')
    default:
      return L('equilibrado entre posse e marcação', 'balanced in possession and out of it', 'equilibrado en ambas fases')
  }
}

function pressingText(pressing: TacticalPressing): string {
  switch (pressing) {
    case 'high':
      return L('pressão alta no campo rival', 'high pressing up the pitch', 'presión alta en campo rival')
    case 'low':
      return L('bloco baixo compacto', 'a compact low block', 'bloque bajo compacto')
    default:
      return L('marcação intermediária ajustada', 'balanced mid-block pressing', 'presión intermedia ajustada')
  }
}

function tempoText(tempo: TacticalTempo): string {
  switch (tempo) {
    case 'direct':
      return L('ritmo vertical e direto', 'quick direct tempo', 'ritmo directo y vertical')
    case 'patient':
      return L('toque paciente', 'patient buildup', 'posesión paciente')
    default:
      return L('cadência medida', 'measured tempo', 'cadencia medida')
  }
}

function pickVariant<T>(items: readonly T[], career: CareerState, round: number): T {
  const idx = Math.abs((career.seed + career.seasonNumber * 17 + round) % items.length)
  return items[idx]!
}

export function describePressEvent(career: CareerState, event: CareerPressEvent): CareerPressPresentation {
  const club = career.clubName
  const manager = career.managerName
  const star = event.subjectPlayer ?? club
  const kid = career.squad
    .filter((p) => p.age <= 22 && p.name !== star)
    .sort((a, b) => b.potential - a.potential || b.overall - a.overall)[0]?.name ?? star
  const objective = objectiveText(career.board.objective)
  const styleLabel = styleText(career.tactics.style)
  const pressingLabel = pressingText(career.tactics.pressing)
  const tempoLabel = tempoText(career.tactics.tempo)
  const formation = career.tactics.formationId
  const divisionName = careerDivisionName(career.division, career.region)
  const countryName = careerRegionLabel(career.region)

  switch (event.trigger) {
    case 'debut': {
      const variants: CareerPressPresentation[] = [
        {
          kicker: L(`ESTREIA · ${divisionName.toUpperCase()}`, `DEBUT BRIEFING · ${divisionName.toUpperCase()}`, `DEBUT · ${divisionName.toUpperCase()}`),
          outlet: L(`Sala de Imprensa · ${countryName}`, `Press Room · ${countryName}`, `Sala de Prensa · ${countryName}`),
          headline: L(`${manager} abre ciclo no ${club} com ${formation} ${styleLabel}`, `${manager} opens ${club} reign with ${styleLabel} ${formation}`, `${manager} estrena ciclo en ${club} con ${formation} ${styleLabel}`),
          question: L(
            `O ${club} estreou no ${formation} com proposta ${styleLabel}. Quando pegar pedreiras fora de casa na ${divisionName}, você mantém essa coragem ou fecha a casinha?`,
            `${club} stepped out in a ${styleLabel} ${formation}. When tough away trips hit in ${divisionName}, do you keep that nerve or lock it down?`,
            `${club} salió con un ${formation} ${styleLabel}. Cuando toque visitar estadios bravos en ${divisionName}, ¿sostienes el plan o ajustas el cerrojo?`,
          ),
          choices: [
            {
              id: 'protect',
              stance: L('Vestiário Protegido · Processo', 'Protect Dressing Room · Process', 'Escudo · Proceso'),
              label: L(`"Recém chegamos da pré-temporada. Antes de prometer espetáculo, meu dever é dar calma e respaldo ao grupo para assimilar o ${formation}."`, `"We've only just unpacked pre-season. Before chasing headlines, my job is giving this group calm so the ${formation} clicks naturally."`, `"Acabamos de arrancar. Antes de vender humo, mi deber es dar calma al grupo para asimilar el ${formation}."`),
              hint: L('+6 Moral do elenco · -2 Confiança inicial da diretoria', '+6 Squad morale · -2 Initial board trust', '+6 Moral del plantel · -2 Confianza directiva'),
            },
            {
              id: 'demand',
              stance: L('Mentalidade de Topo · Recado Claro', 'Set the Bar High · Ambition', 'Exigencia Alta · Ambición'),
              label: L(`"Não vim ao ${club} para fazer figuração na ${divisionName}. Quem entra com essa camisa joga por ${objective} em qualquer estádio."`, `"I didn't take the ${club} job to make up the numbers in ${divisionName}. Wearing this badge means chasing ${objective} at every ground."`, `"No vine a ${club} a pasear por ${divisionName}. Quien defiende esta camiseta compite por ${objective} en cualquier cancha."`),
              hint: L('+6 Confiança da diretoria · +2 Entrosamento tático · -1 Moral', '+6 Board confidence · +2 Familiarity · -1 Morale', '+6 Confianza directiva · +2 Cohesión · -1 Moral'),
            },
            {
              id: 'praise',
              stance: L('Fé nos Líderes · Futebol Vivo', 'Back Your Stars · Bold Identity', 'Confianza · Referentes'),
              label: L(`"Com jogadores como ${star} pedindo bola e garotos como ${kid} sem medo, não vamos nos esconder atrás de desculpas."`, `"With leaders like ${star} demanding the ball and young blood like ${kid} fearless, we won't hide behind excuses."`, `"Con referentes como ${star} pidiendo el balón y jóvenes como ${kid} sin miedo, no nos esconderemos."`),
              hint: L(`+4 Moral · +2 Diretoria · +2 Entrosamento · +Fase 🔥 para ${star}`, `+4 Morale · +2 Board · +2 Familiarity · +Form 🔥 for ${star}`, `+4 Moral · +2 Directiva · +2 Cohesión · +Racha 🔥 para ${star}`),
            },
          ],
        },
        {
          kicker: L(`TEMPORADA ${career.seasonNumber} · PRIMEIRA IMPRESSÃO`, `SEASON ${career.seasonNumber} · OPENING WORD`, `TEMPORADA ${career.seasonNumber} · ARRANQUE`),
          outlet: L('Rádio Esportiva · Ao Vivo', 'Matchday Radio Network', 'Radio Deportiva en Vivo'),
          headline: L(`Diretoria cobra ${objective}; torcida observa plano de ${manager}`, `Board targets ${objective}; fans study ${manager}'s blueprint`, `La directiva pide ${objective} bajo la lupa sobre ${manager}`),
          question: L(
            `A diretoria cravou ${objective} como meta oficial logo de cara. Essa pressão pública atrapalha o trabalho no dia a dia ou combina com o tamanho do ${club}?`,
            `The board publicly pinned ${objective} on your badge from matchday one. Does that target weigh on the dressing room or fit a club like ${club}?`,
            `La directiva fijó ${objective} desde el día uno. ¿Esa exigencia pesa en el día a día o va con la historia de ${club}?`,
          ),
          choices: [
            {
              id: 'protect',
              stance: L('Pé no Chão · Blindagem', 'Grounded · Shield Players', 'Pies en Tierra · Blindaje'),
              label: L('"Cobrança de tabela fica na minha sala e na mesa dos dirigentes. No campo, quero os atletas soltos para jogar bola."', '"Table talk stays in my office and the boardroom. On the grass, I want free minds playing football."', '"La presión de la tabla queda en mi despacho. En el campo quiero cabezas libres jugando al fútbol."'),
              hint: L('+6 Moral do elenco · -2 Confiança da diretoria', '+6 Squad morale · -2 Board confidence', '+6 Moral del grupo · -2 Confianza directiva'),
            },
            {
              id: 'demand',
              stance: L('Fome de Vitória · Padrão Alto', 'Relentless Standards · Bite', 'Hambre · Rigor'),
              label: L(`"Pressão boa é o combustível de clube grande. Se não soubermos conviver com ${objective}, não servimos para vestir essa camisa."`, `"Good pressure is fuel. If we can't handle chasing ${objective}, we aren't built for this crest."`, `"La buena presión es combustible. Si no soportamos pelear ${objective}, no estamos para este escudo."`),
              hint: L('+6 Confiança da diretoria · +2 Entrosamento · -1 Moral', '+6 Board confidence · +2 Familiarity · -1 Morale', '+6 Confianza directiva · +2 Cohesión · -1 Moral'),
            },
            {
              id: 'praise',
              stance: L('Grupo Fechado · Arquibancada Junto', 'United Room · Bring Fans With Us', 'Unión · Hinchada'),
              label: L(`"Vi nos treinos um grupo com muita fome e ${star} puxando a fila. A arquibancada vai sentir esse compromisso desde já."`, `"I've seen real hunger in training with ${star} setting the pace. Supporters will feel that energy straight away."`, `"Vi hambre real entrenando con ${star} marcando el paso. La grada sentirá esa entrega."`),
              hint: L(`+4 Moral · +2 Diretoria · +Fase 🔥 para ${star}`, `+4 Morale · +2 Board trust · +Form 🔥 for ${star}`, `+4 Moral · +2 Directiva · +Racha 🔥 para ${star}`),
            },
          ],
        },
        {
          kicker: L(`ABERTURA · OLHAR DA IMPRENSA`, `KICK-OFF · PRESS VERDICT`, `INICIO · PULSO MEDIÁTICO`),
          outlet: L('Crônica da Rodada', 'Opening Weekend Digest', 'Crónica de Estreno'),
          headline: L(`Como ${manager} pretende equilibrar juventude e experiência`, `How ${manager} plans to blend youth with veterans`, `Cómo ${manager} mezcla jerarquía y juventud`),
          question: L(
            `Os torcedores notaram espaço para nomes jovens como ${kid} ao lado de referências como ${star}. É aposta por convicção tática ou necessidade de elenco?`,
            `Supporters noticed minutes opening up for ${kid} alongside proven leaders like ${star}. Tactical conviction or squad necessity?`,
            `La afición vio protagonismo de ${kid} junto a referentes como ${star}. ¿Apuesta táctica o necesidad de plantilla?`,
          ),
          choices: [
            {
              id: 'praise',
              stance: L('Meritocracia · Base e Estrelas', 'Meritocracy · Bridge Generations', 'Mérito · Presente y Futuro'),
              label: L(`"Idade nunca escala ninguém no meu time — quem entrega no treino joga. ${kid} cresce aprendendo todo dia com ${star}."`, `"Age never picks my XI — training level does. ${kid} sharpens fast learning next to ${star}."`, `"La edad no alinea a nadie: juega quien vuela entrenando. ${kid} crece mirando a ${star}."`),
              hint: L(`+4 Moral · +2 Diretoria · +2 Entrosamento · +Fase 🔥 para ${star}`, `+4 Morale · +2 Board · +2 Familiarity · +Form 🔥 for ${star}`, `+4 Moral · +2 Directiva · +2 Cohesión · +Racha 🔥`),
            },
            {
              id: 'demand',
              stance: L('Cobrança Igual · Sem Privilégio', 'Equal Standards · Earn Minutes', 'Exigencia Pareja'),
              label: L('"Aqui garoto não tem desculpa de inexperiência e medalhão não joga no nome. Todos respondem ao mesmo sarrafo."', '"Kids get no free pass for age and veterans don\'t coast on reputation. Everyone answers to one standard."', '"Ni el joven tiene excusas ni el veterano vive del nombre. Misma exigencia para todos."'),
              hint: L('+6 Diretoria · +2 Entrosamento · -1 Moral', '+6 Board trust · +2 Familiarity · -1 Morale', '+6 Directiva · +2 Cohesión · -1 Moral'),
            },
            {
              id: 'protect',
              stance: L('Cuidado com os Jovens · Sem Queimar Etapa', 'Shield Youth · No Burnout', 'Cuidar la Cantera'),
              label: L(`"Não vou jogar responsabilidade de campeonato inteiro nas costas de ${kid} na primeira semana. Vamos blindar os mais novos."`, `"I won't dump a whole campaign's weight onto ${kid} in week one. We protect our young talent."`, `"No cargaré todo el torneo sobre ${kid} en la primera fecha. Toca cuidar a los chicos."`),
              hint: L('+6 Moral do elenco · -2 Confiança da diretoria', '+6 Squad morale · -2 Board confidence', '+6 Moral del grupo · -2 Confianza directiva'),
            },
          ],
        },
        {
          kicker: L(`PONTO DE PARTIDA · PROJETO ${club.toUpperCase()}`, `STARTING LINE · TEAM IDENTITY`, `PUNTO DE PARTIDA`),
          outlet: L(`Caderno de Esportes · ${countryName}`, `Football Weekly · ${countryName}`, `Deportes Hoy · ${countryName}`),
          headline: L(`${club} adota ${pressingLabel} sob comando de ${manager}`, `${club} unveil ${pressingLabel} under ${manager}`, `${club} apuesta por ${pressingLabel} con ${manager}`),
          question: L(
            `Você já implementou ${pressingLabel} e ${tempoLabel} desde o apito inicial. O elenco atual tem pernas para sustentar isso em 38 rodadas e copas?`,
            `You already rolled out ${pressingLabel} with ${tempoLabel} from the whistle. Does this squad have the legs to keep that pace across league and cup?`,
            `Ya impusiste ${pressingLabel} y ${tempoLabel} desde el arranque. ¿Alcanza el físico para aguantar liga y copa?`,
          ),
          choices: [
            {
              id: 'protect',
              stance: L('Gestão de Minutos · Inteligência', 'Smart Pacing · Deep Squad', 'Dosificación · Plantel'),
              label: L('"Para correr certo é preciso pensar antes. Vamos usar todo o elenco com inteligência para ninguém rebentar em outubro."', '"Running smart beats running blind. We will rotate cleanly across the whole squad so nobody burns out."', '"Correr con cabeza vale más que correr sin freno. Rotaremos con criterio para llegar enteros."'),
              hint: L('+6 Moral do elenco · -2 Confiança da diretoria', '+6 Squad morale · -2 Board trust', '+6 Moral del plantel · -2 Confianza directiva'),
            },
            {
              id: 'demand',
              stance: L('Ritmo Inegociável · DNA Forte', 'Non-Negotiable Tempo · Grit', 'Ritmo Innegociável'),
              label: L(`"Quem quer conquistar ${objective} dita o ritmo do jogo, não espera o adversário mandar. É isso que cobro todo dia."`, `"Sides chasing ${objective} dictate the tempo instead of waiting around. That edge is non-negotiable."`, `"Los equipos que buscan ${objective} mandan en el ritmo. Esa intensidad no se negocia."`),
              hint: L('+6 Diretoria · +2 Entrosamento tático · -1 Moral', '+6 Board trust · +2 Familiarity · -1 Morale', '+6 Directiva · +2 Cohesión · -1 Moral'),
            },
            {
              id: 'praise',
              stance: L('Grupo Comprado · Sintonia Alta', 'Squad Bought In · Unity', 'Grupo Convencido'),
              label: L(`"A resposta física e tática de ${star} e companhia me animou muito. Quando o vestiário acredita, o cansaço pesa metade."`, `"Seeing ${star} and the boys embrace these demands fired me up. When players believe, miles feel lighter."`, `"Ver a ${star} y al resto abrazar esta idea ilusiona. Cuando el grupo cree, corre con alas."`),
              hint: L(`+4 Moral · +2 Diretoria · +Fase 🔥 para ${star}`, `+4 Morale · +2 Board trust · +Form 🔥 for ${star}`, `+4 Moral · +2 Directiva · +Racha 🔥 para ${star}`),
            },
          ],
        },
      ]
      return pickVariant(variants, career, event.round)
    }

    case 'big-win':
      return pickVariant([
        {
          kicker: L('ZONA MISTA · GOLEADA HISTÓRICA', 'POST-MATCH · STATEMENT WIN', 'ZONA MIXTA · GOLEADA'),
          outlet: L('Mesa Redonda Pós-Jogo', 'Matchday Live Desk', 'Mesa Deportiva TV'),
          headline: L(`Atuação de gala do ${club} coloca ${star} nos holofotes`, `Commanding ${club} display puts ${star} in spotlight`, `Exhibición de ${club} coloca a ${star} en portada`),
          question: L(
            `Depois de uma vitória tão elástica, já tratam ${star} como craque da ${divisionName}. Como segurar a empolgação para o time não tropeçar no próximo jogo "fácil"?`,
            `After a scoreline like that, pundits already hail ${star} as the league's standout. How do you stop complacency before next week's banana skin?`,
            `Tras semejante paliza ya ponen a ${star} como figura de ${divisionName}. ¿Cómo evitas el exceso de confianza?`,
          ),
          choices: [
            {
              id: 'praise',
              stance: L('Reconhecimento · Moral no Teto', 'Credit · Ride the Wave', 'Elogio · Gran Momento'),
              label: L(`"Quando ${star} e o coletivo jogam com essa leveza, têm direito de sorrir hoje. Isso nasceu de semana muito bem treinada."`, `"When ${star} and the team click with that freedom, they earned tonight's applause. That performance started on Monday."`, `"Cuando ${star} y el equipo brillan así, merecen disfrutarlo hoy. Se construyó desde el lunes entrenando."`),
              hint: L(`+Fase 🔥 para ${star} · +4 Moral · +2 Diretoria · +2 Entrosamento`, `+Form 🔥 for ${star} · +4 Morale · +2 Board · +2 Familiarity`, `+Racha 🔥 para ${star} · +4 Moral · +2 Directiva · +2 Cohesión`),
            },
            {
              id: 'demand',
              stance: L('Pé no Chão · Análise Fria', 'Zero Complacency · Tape Review', 'Autocrítica · Exigencia'),
              label: L('"Goleada hoje ainda soma exatamente três pontos na tabela. Amanhã no vídeo vamos cobrar os dois contra-ataques que cedemos."', '"A rout still counts for three points, not six. Tomorrow we dissect the two transitions we gave away."', '"Golear hoy sigue dando tres puntos. Mañana corregimos en vídeo las dos contras que concedimos."'),
              hint: L('+6 Confiança da diretoria · +2 Entrosamento tático', '+6 Board confidence · +2 Tactical familiarity', '+6 Confianza directiva · +2 Cohesión táctica'),
            },
            {
              id: 'protect',
              stance: L('Gestão Física · Recuperação Leve', 'Recovery · Fresh Legs', 'Descanso · Cuidado Físico'),
              label: L('"Para construir um placar desses o elenco deixou a alma no gramado. Folga de recuperação agora vale mais que discurso."', '"Putting up a scoreline like that took immense running. Recovery work tomorrow protects us next week."', '"Lograr este resultado exigió un despliegue enorme. Recuperar piernas vale más que discursos."'),
              hint: L('+6 Moral · recupera -6 de fadiga no elenco ⚡', '+6 Morale · clears -6 squad fatigue ⚡', '+6 Moral · reduce -6 fatiga del plantel ⚡'),
            },
          ],
        },
        {
          kicker: L('PÓS-JOGO · DOMÍNIO TÁTICO', 'POST-MATCH · TOTAL CONTROL', 'POSPARTIDO · DOMINIO'),
          outlet: L('Caderno Tático · Imprensa', 'Tactical Digest', 'Análisis Táctico'),
          headline: L(`${formation} ${styleLabel} do ${club} desmonta rival`, `${club}'s ${styleLabel} ${formation} dismantles opponent`, `El ${formation} ${styleLabel} de ${club} desarma al rival`),
          question: L(
            `O rival praticamente não respirou com a bola hoje. Essa vitória convincente consolida esse ${formation} como intocável rumo a ${objective}?`,
            `Your opponents barely touched the ball cleanly tonight. Does this rout lock in your ${formation} as untouchable on the road to ${objective}?`,
            `El rival apenas pudo salir jugando hoy. ¿Blinda esta goleada el ${formation} como intocable rumbo a ${objective}?`,
          ),
          choices: [
            {
              id: 'praise',
              stance: L('Confiança no Sistema · Execução', 'Back the System · Brave Play', 'Identidad · Respaldo'),
              label: L(`"Quando o jogador entende o porquê de cada movimento, o futebol flui. ${star} foi o maestro de um plano executado à perfeição."`, `"When players grasp every movement's purpose, the ball sings. ${star} conducted an almost spotless night."`, `"Cuando el grupo entiende cada movimiento, el juego fluye. ${star} dirigió un partido redondo."`),
              hint: L(`+Fase 🔥 para ${star} · +4 Moral · +2 Entrosamento`, `+Form 🔥 for ${star} · +4 Morale · +2 Familiarity`, `+Racha 🔥 para ${star} · +4 Moral · +2 Cohesión`),
            },
            {
              id: 'demand',
              stance: L('Nada Intocável · Evolução Contínua', 'Nothing Sacred · Keep Evolving', 'Nada Intocable · Rigor'),
              label: L('"No futebol não existe esquema intocável. Cada adversário pede leitura nova — comemorar demais hoje é abrir guarda amanhã."', '"Nothing in football is untouchable. Next week brings different traps, and basking in today\'s praise opens the back door."', '"Nada es intocable en el fútbol. El próximo rival traerá otro examen y confiarse sería un error."'),
              hint: L('+6 Diretoria · +2 Entrosamento tático', '+6 Board confidence · +2 Familiarity', '+6 Directiva · +2 Cohesión'),
            },
            {
              id: 'protect',
              stance: L('Vestiário Tranquilo · Poupar Energia', 'Calm Heads · Save Energy', 'Calma · Energía'),
              label: L('"Prefiro celebrar em silêncio no vestiário e tirar a sobrecarga muscular de quem correu dobrado os 90 minutos."', '"I\'d rather celebrate behind closed doors and take the load off the legs of everyone who sprinted for ninety minutes."', '"Prefiero celebrar puertas adentro y cuidar la musculatura de quienes corrieron los noventa minutos."'),
              hint: L('+6 Moral · recupera -6 de fadiga no elenco ⚡', '+6 Morale · clears -6 squad fatigue ⚡', '+6 Moral · reduce -6 fatiga ⚡'),
            },
          ],
        },
        {
          kicker: L('REPERCUSSÃO · RECADO À TABELA', 'HEADLINES · LEAGUE NOTICE', 'ECOS · AVISO AL TORNEO'),
          outlet: L('Show do Intervalo TV', 'Sunday Football Panel', 'Estudio Estadio'),
          headline: L(`Rivais da ${divisionName} acendem alerta após triunfo do ${club}`, `${divisionName} rivals take note after ${club} statement`, `Rivales de ${divisionName} toman nota de ${club}`),
          question: L(
            `Os comentaristas já dizem que poucos times na ${divisionName} conseguem igualar essa intensidade ofensiva. Vocês acabam de mandar um recado aos concorrentes?`,
            `Pundits argue few teams in ${divisionName} can live with your attacking wave. Was tonight a deliberate message to title rivals?`,
            `En las tertulias dicen que nadie iguala este vendaval ofensivo en ${divisionName}. ¿Mandaron un aviso a los rivales?`,
          ),
          choices: [
            {
              id: 'demand',
              stance: L('Postura Firme · Foco em Nós', 'Stone Cold · Focus Inside', 'Mentalidad Fría'),
              label: L('"Não jogo para mandar recado em TV. Jogo para somar pontos suficientes para cumprir nossa meta em maio ou dezembro."', '"We don\'t play to impress TV studios. We play to stack points until our target is mathematically sealed."', '"No jugamos para mandar recados en televisión. Sumamos puntos para cumplir el objetivo en cancha."'),
              hint: L('+6 Diretoria · +2 Entrosamento tático', '+6 Board confidence · +2 Familiarity', '+6 Directiva · +2 Cohesión'),
            },
            {
              id: 'praise',
              stance: L('Orgulho · Futebol que Empolga', 'Pride · Joy in the Attack', 'Orgullo · Alegría'),
              label: L(`"O torcedor paga ingresso para ver time corajoso assim. ${star} e o ataque estão com fome e jogando bonito."`, `"Fans buy tickets to see brave football like this. ${star} and the front line are hungry and entertaining."`, `"El hincha paga entrada para ver fútbol valiente. ${star} y el ataque tienen hambre y calidad."`),
              hint: L(`+Fase 🔥 para ${star} · +4 Moral · +2 Diretoria`, `+Form 🔥 for ${star} · +4 Morale · +2 Board`, `+Racha 🔥 para ${star} · +4 Moral · +2 Directiva`),
            },
            {
              id: 'protect',
              stance: L('Recuperação · Próximo Obstáculo', 'Reset Fast · Cool Down', 'Bajar Pulso · Descanso'),
              label: L('"Recado real só existe se estivermos inteiros no próximo domingo. Hoje o foco já virou recuperação e gelo."', '"Statements mean nothing if our legs are heavy next Sunday. Tonight is already about recovery and ice baths."', '"Los avisos no valen si llegamos fundidos el domingo. Hoy ya pensamos en recuperar piernas."'),
              hint: L('+6 Moral · alivia -6 de fadiga do elenco ⚡', '+6 Morale · clears -6 squad fatigue ⚡', '+6 Moral · reduce -6 fatiga ⚡'),
            },
          ],
        },
        {
          kicker: L('ZONA MISTA · COLETIVO AFINADO', 'MIXED ZONE · DEPTH SHINES', 'ZONA MIXTA · BANCA CLAVE'),
          outlet: L('Jornal da Arquibancada', 'Terrace Tribune', 'El Vestuario'),
          headline: L(`Goleada destaca sintonia do elenco e poder de decisão de ${star}`, `Big win highlights squad harmony and ${star}'s cutting edge`, `Goleada subraya sintonía del grupo y peso de ${star}`),
          question: L(
            `Mesmo com a vantagem larga, o time não tirou o pé e até quem entrou do banco manteve o nível alto. Qual é o segredo para manter reserva com essa fome?`,
            `Even up by three, your side never eased off and substitutes kept the surge alive. How do you keep squad players that hungry?`,
            `Incluso con ventaja amplia no bajaron el pie y los suplentes sostuvieron el nivel. ¿Cuál es el secreto?`,
          ),
          choices: [
            {
              id: 'praise',
              stance: L('Grupo Inteiro · Sem Panelinha', 'Whole Squad · Shared Glory', 'Vestuario Unido'),
              label: L(`"Aqui ninguém é reserva eterno — o grupo sabe que decisão se ganha com 16, 18 jogadores ligados ao lado de ${star}."`, `"Nobody here feels written off — they know campaigns are won by 16 or 18 tuned-in players alongside ${star}."`, `"Aquí nadie sobra: todos saben que los torneos se ganan con todo el grupo enchufado junto a ${star}."`),
              hint: L(`+Fase 🔥 para ${star} · +4 Moral · +2 Diretoria`, `+Form 🔥 for ${star} · +4 Morale · +2 Board`, `+Racha 🔥 para ${star} · +4 Moral · +2 Directiva`),
            },
            {
              id: 'protect',
              stance: L('Cuidar de Quem Correu · Rodízio', 'Reward Effort · Save Energy', 'Premiar Esfuerzo · Descanso'),
              label: L('"Quando o banco entra bem, consigo descansar titulares na hora certa e manter todo mundo inteiro no vestiário."', '"When subs fire like that, I can rest starters early and keep the entire squad sharp and fresh."', `"Cuando la banca responde así puedo dosificar titulares y mantener a todos frescos."`),
              hint: L('+6 Moral · alivia -6 de fadiga ⚡', '+6 Morale · clears -6 squad fatigue ⚡', '+6 Moral · reduce -6 fatiga ⚡'),
            },
            {
              id: 'demand',
              stance: L('Disputa por Vaga · Ninguém Dorme', 'Competition · Raise Standards', 'Competencia Interna'),
              label: L('"É simples: quem entra querendo morder minuto ganha vaga no domingo seguinte; quem relaxa perde espaço."', '"Simple: come on hungry and you challenge for Sunday\'s XI; switch off for five minutes and you sit."', '"Simple: quien entra a morder minutos pelea el puesto el domingo; el que se duerme sale."'),
              hint: L('+6 Diretoria · +2 Entrosamento tático', '+6 Board confidence · +2 Familiarity', '+6 Directiva · +2 Cohesión'),
            },
          ],
        },
      ], career, event.round)

    case 'slump':
      return pickVariant([
        {
          kicker: L('PRESSÃO NO CARGO · SEQUÊNCIA SEM VENCER', 'UNDER SCRUTINY · WINLESS RUN', 'PRESIÓN · SIN GANAR'),
          outlet: L('Microfone Aberto · Rádio', 'Open Mic Radio', 'Micrófono Abierto'),
          headline: L(`Jejum de vitórias aumenta cobrança sobre ${manager} no ${club}`, `Winless streak sharpens pressure on ${manager} at ${club}`, `La sequía de triunfos eleva la presión sobre ${manager}`),
          question: L(
            `Três tropeços seguidos já acendem o sinal amarelo na ${divisionName} e a arquibancada vaiou no apito final. Falta confiança para decidir ou esse ${formation} ficou previsível?`,
            `Three matches without a win have triggered boos at full time in ${divisionName}. Is this a crisis of nerve or has your ${formation} grown predictable?`,
            `Tres tropiezos seguidos desataron silbidos en ${divisionName}. ¿Falta confianza o este ${formation} ya quedó previsible?`,
          ),
          choices: [
            {
              id: 'protect',
              stance: L('Chamar Responsabilidade · Blindagem', 'Take the Bullet · Shield Squad', 'Asumir Culpa · Escudo'),
              label: L('"A responsabilidade das escolhas é 100% minha. Quem tiver que cobrar hoje que aponte a caneta para mim, não para quem correu lá dentro."', '"The team selection and game plan are 100% on me. Aim every question at my desk, not at players leaving everything out there."', '"Las decisiones son 100% mías. Apunten sus críticas hacia mí, nunca contra jugadores que se vaciaron."'),
              hint: L('+7 Moral do vestiário · -4 Confiança da diretoria', '+7 Squad morale · -4 Board confidence', '+7 Moral del grupo · -4 Confianza directiva'),
            },
            {
              id: 'demand',
              stance: L('Choque de Realidade · Reação Já', 'Wake-up Call · Demand Bite', 'Toque de Atención · Reacción'),
              label: L('"Faltou sangue frio nos duelos decisivos e tomada de decisão melhor na área. Quem quiser seguir titular vai provar no treino de terça."', '"We were soft in key duels and sloppy in the final third. Anyone wanting to keep his shirt earns it in Tuesday training."', '"Faltó carácter en los duelos clave y claridad en el área. El puesto se gana entrenando."'),
              hint: L('+6 Diretoria · +3 Entrosamento · -1 Moral · +Fase de reação 🔥', '+6 Board trust · +3 Familiarity · -1 Morale · +Spark 🔥', '+6 Directiva · +3 Cohesión · -1 Moral · +Reacción 🔥'),
            },
            {
              id: 'praise',
              stance: L('Convicção Tática · Ajuste Fino', 'Fix Details · Stay Calm', 'Ajuste Fino · Unidad'),
              label: L(`"O time cria volume, mas pecou no último passe. Ajustando a aproximação em torno de ${star}, a bola volta a entrar já na próxima rodada."`, `"We are building clean chances but rushing the final ball. Sharpen support around ${star} and results turn immediately."`, `"Generamos llegadas pero fallamos el último pase. Ajustando apoyos cerca de ${star} volverán los goles."`),
              hint: L('+4 Moral · +5 Entrosamento tático · +2 Diretoria · +Fase 🔥', '+4 Morale · +5 Familiarity · +2 Board · +Form 🔥', '+4 Moral · +5 Cohesión · +2 Directiva · +Racha 🔥'),
            },
          ],
        },
        {
          kicker: L('CRISE PONTUAL · COBRANÇA INTERNA', 'DRESSING ROOM · HARD QUESTIONS', 'ALERTA · VESTUARIO'),
          outlet: L('Coluna da Manhã', 'Morning Chronicle', 'Crónica Matinal'),
          headline: L(`Momento pede resposta rápida de ${manager} e protagonismo de ${star}`, `Slump demands quick turnaround from ${manager} and ${star}`, `El bache exige respuesta rápida de ${manager} y ${star}`),
          question: L(
            `Nos últimos jogos ${star} quase não recebeu bola limpa para finalizar. Há desgaste entre o setor ofensivo e suas instruções de ${tempoLabel}?`,
            `${star} has barely had a clean look at goal across three games. Is friction creeping in between your attackers and this ${tempoLabel} plan?`,
            `${star} apenas recibió balones claros en tres partidos. ¿Hay desgaste entre los delanteros y tu plan de ${tempoLabel}?`,
          ),
          choices: [
            {
              id: 'protect',
              stance: L('Fechar o Grupo · Apoio Total', 'Close Ranks · Back Key Man', 'Cerrar Filas · Respaldo'),
              label: L(`"Não existe racha nenhum — ${star} se sacrifica sem bola para o time. Quando a maré vira, ele é o primeiro a decidir para nós."`, `"Zero dressing-room rift — ${star} runs himself into the ground off the ball. When luck flips, he will bail us out first."`, `"Cero grietas internas: ${star} se sacrifica por el equipo. Cuando cambie la suerte volverá a definir."`),
              hint: L('+7 Moral do vestiário · -4 Confiança da diretoria', '+7 Squad morale · -4 Board trust', '+7 Moral del grupo · -4 Confianza directiva'),
            },
            {
              id: 'demand',
              stance: L('Mudar Postura · Urgência de Vitória', 'No Excuses · Urgent Reset', 'Urgencia · Sin Excusas'),
              label: L(`"Ninguém no ${club} dorme tranquilo depois de três jogos sem ganhar. Já cobrei movimentação mais agressiva e zero passividade."`, `"Nobody at ${club} sleeps easy after three without a win. I demanded sharper runs off the ball and zero passivity."`, `"Nadie en ${club} duerme tranquilo tras tres juegos sin ganar. Exigí más rupturas y cero pasividad."`),
              hint: L('+6 Diretoria · +3 Entrosamento · -1 Moral · +Fase 🔥', '+6 Board · +3 Familiarity · -1 Morale · +Form 🔥', '+6 Directiva · +3 Cohesión · -1 Moral · +Racha 🔥'),
            },
            {
              id: 'praise',
              stance: L('Ajustar Ligação · Fé no Elenco', 'Fix Supply Line · Believe', 'Conectar Líneas · Fe'),
              label: L(`"Reconhecemos que o meio ficou distante de ${star}. Vamos corrigir essa distância e devolver confiança para quem decide lá na frente."`, `"We noticed midfield sat too far from ${star}. Fix that ten-yard gap and our front line will punish teams again."`, `"Notamos que el medio quedó lejos de ${star}. Acortando diez metros volverá la pegada."`),
              hint: L('+4 Moral · +5 Entrosamento tático · +2 Diretoria · +Fase 🔥', '+4 Morale · +5 Familiarity · +2 Board · +Form 🔥', '+4 Moral · +5 Cohesión · +2 Directiva · +Racha 🔥'),
            },
          ],
        },
        {
          kicker: L('SALA DE IMPRENSA · RUÍDO EXTERNO', 'PRESS ROOM · OUTSIDE NOISE', 'SALA DE PRENSA · RUMORES'),
          outlet: L(`Jornal Metropolitano · ${countryName}`, `City Sports Desk · ${countryName}`, `Diario Metropolitano · ${countryName}`),
          headline: L(`Resultados abaixo do esperado testam paciência da diretoria`, `Results dip tests board patience at ${club}`, `Baja de resultados pone a prueba a la directiva`),
          question: L(
            `Rumores de bastidor já falam que a confiança da diretoria balançou caso não vença no fim de semana. Você se sente respaldado ou joga pressionado pelo cargo?`,
            `Whispers claim board confidence could wobble if you drop points again this weekend. Do you feel backed or are you coaching under threat?`,
            `Rumores señalan que la directiva duda si no ganan este fin de semana. ¿Te sientes respaldado o en la cuerda floja?`,
          ),
          choices: [
            {
              id: 'demand',
              stance: L('Bater na Mesa · Compromisso', 'Stand Tall · Own the Challenge', 'Firmeza · Carácter'),
              label: L('"Treinador que teme demissão não serve para o cargo. Trabalho todo dia olhando para frente — no domingo vamos responder em campo."', '"Any manager coaching in fear shouldn\'t hold the badge. We work front-foot every day and Sunday will show our steel."', '"El técnico que dirige con miedo no sirve para esto. Trabajamos de frente y el domingo hablaremos en cancha."'),
              hint: L('+6 Diretoria · +3 Entrosamento · -1 Moral · +Fase 🔥', '+6 Board · +3 Familiarity · -1 Morale · +Form 🔥', '+6 Directiva · +3 Cohesión · -1 Moral · +Racha 🔥'),
            },
            {
              id: 'protect',
              stance: L('Escudo no Elenco · Ignorar Crise Criada', 'Dismiss Noise · Protect Players', 'Ignorar Ruido · Escudo'),
              label: L('"Metade dessa crise é manchete de terça-feira. Meu foco é proteger o grupo desse barulho e recuperar a confiança leve dos atletas."', '"Half this crisis lives purely in Tuesday headlines. My only concern is shielding my dressing room from static."', '"La mitad de esta crisis es ruido mediático. Mi foco es aislar al vestuario y devolverle confianza."'),
              hint: L('+7 Moral do vestiário · -4 Confiança da diretoria', '+7 Squad morale · -4 Board confidence', '+7 Moral del grupo · -4 Confianza directiva'),
            },
            {
              id: 'praise',
              stance: L('União Interna · Virar a Chave', 'Unity Inside · Trust Work', 'Unidad Interna · Trabajo'),
              label: L(`"O diálogo com a diretoria é honesto e o vestiário está fechado comigo e com ${star}. Resultados vêm quando não se perde o rumo."`, `"Talks with the board stay honest and the squad stands solidly behind me and ${star}. Stick to the work and results follow."`, `"Con la directiva hay claridad y el vestuario está unido junto a ${star}. No perderemos el rumbo."`),
              hint: L('+4 Moral · +5 Entrosamento tático · +2 Diretoria · +Fase 🔥', '+4 Morale · +5 Familiarity · +2 Board · +Form 🔥', '+4 Moral · +5 Cohesión · +2 Directiva · +Racha 🔥'),
            },
          ],
        },
        {
          kicker: L('REAÇÃO URGENTE · DEFESA VAZADA', 'DIAGNOSIS · TIGHTENING UP', 'AUTOCRÍTICA · SOLIDEZ'),
          outlet: L('Debate da Bola', 'Matchweek Review', 'Debate Futbolero'),
          headline: L(`Gols sofridos preocupam comissão técnica antes da próxima rodada`, `Conceded goals alarm staff before weekend clash`, `Preocupa la fragilidad defensiva en el ${club}`),
          question: L(
            `O time tem tomado gols bobos em transição e bola parada durante essa má fase. A solução agora é baixar as linhas ou cobrar mais concentração individual?`,
            `Soft goals on transitions and set pieces have hurt you during this dip. Do you drop deeper or demand sharper individual focus?`,
            `Encajaron goles evitables en transición y balón parado. ¿Bajas el bloque o exiges más concentración individual?`,
          ),
          choices: [
            {
              id: 'praise',
              stance: L('Corrigir em Conjunto · Coesão', 'Drill Together · Tight Cohesion', 'Corregir Juntos'),
              label: L('"Defesa não é só zagueiro — começa na primeira pressão do ataque. Trabalhamos compacto e a solidez volta agora."', '"Defending never rests on four backs alone — it begins with the front press. Tighten distances and clean sheets return."', '"Defender no es cosa de cuatro atrás: empieza arriba. Ajustando distancias vuelve el arco en cero."'),
              hint: L('+4 Moral · +5 Entrosamento · +2 Diretoria · +Fase 🔥', '+4 Morale · +5 Familiarity · +2 Board · +Form 🔥', '+4 Moral · +5 Cohesión · +2 Directiva · +Racha 🔥'),
            },
            {
              id: 'demand',
              stance: L('Erro Zero · Dureza na Marcação', 'Cut Mistakes · Tough Tackling', 'Cero Concesiones'),
              label: L('"Futebol pune cochilo de dois segundos. Fomos macios na área e isso acaba amanhã mesmo no treino."', '"Football punishes a two-second nap. We were soft inside our box and that ends on the training pitch tomorrow."', '"Un segundo de duda cuesta puntos. Fuimos blandos en el área y eso se corta mañana mismo."'),
              hint: L('+6 Diretoria · +3 Entrosamento · -1 Moral · +Fase 🔥', '+6 Board · +3 Familiarity · -1 Morale · +Form 🔥', '+6 Directiva · +3 Cohesión · -1 Moral · +Racha 🔥'),
            },
            {
              id: 'protect',
              stance: L('Apoio aos Defensores · Sem Bode Expiatório', 'Back Defenders · Collective Trust', 'Respaldo Defensivo'),
              label: L('"Não vou crucificar zagueiro ou goleiro por uma sequência ruim. Errou um, erramos todos — saímos juntos dessa."', '"I won\'t hang defenders or keepers out to dry after a rough patch. We concede as eleven and climb out together."', '"No señalaré a defensas ni porteros por una racha dura. Fallamos todos y salimos todos juntos."'),
              hint: L('+7 Moral do vestiário · -4 Confiança da diretoria', '+7 Squad morale · -4 Board confidence', '+7 Moral del grupo · -4 Confianza directiva'),
            },
          ],
        },
      ], career, event.round)

    case 'knockout':
      return pickVariant([
        {
          kicker: L('NOITE DE COPA · TUDO OU NADA', 'CUP NIGHT · KNOCKOUT CLASH', 'NOCHE DE COPA · ELIMINATORIA'),
          outlet: L('Transmissão Oficial da Copa', 'Cup Broadcast Desk', 'Transmisión de Copa'),
          headline: L(`${club} encara decisão eliminatória com clima de final`, `${club} braces for high-wire knockout showdown`, `${club} afronta un cruce eliminatorio decisivo`),
          question: L(
            `Mata-mata não admite distração e um gol muda toda a estratégia do confronto. Você solta o ${club} para agredir desde o minuto 1 ou prioriza equilíbrio para decidir no fim?`,
            `Knockout football punishes a single lapse and one goal flips the tie. Do you unleash ${club} from minute one or play tight for control?`,
            `Una eliminatoria no perdona despistes y un gol cambia la serie. ¿Sales a morder desde el minuto uno o mandas control?`,
          ),
          choices: [
            {
              id: 'praise',
              stance: L('Coragem · Mentalidade de Decisão', 'Fearless · Express Quality', 'Coraje · Sin Miedo'),
              label: L(`"Noite grande pede jogador que peça a bola e encare o rival sem medo. Confio demais no talento de ${star} para resolver."`, `"Big nights belong to players demanding the ball without fear. I back ${star} and this attack to shine when stakes rise."`, `"Las noches grandes son de quienes piden el balón sin miedo. Confío en ${star} y el talento del grupo."`),
              hint: L(`+Fase 🔥 para ${star} · +4 Moral · +2 Diretoria · +2 Entrosamento`, `+Form 🔥 for ${star} · +4 Morale · +2 Board · +2 Familiarity`, `+Racha 🔥 para ${star} · +4 Moral · +2 Directiva · +2 Cohesión`),
            },
            {
              id: 'demand',
              stance: L('Erro Zero · Rigor Tático', 'Clinical Discipline · Zero Slips', 'Disciplina · Cero Errores'),
              label: L('"Concentração absoluta nos 90 minutos, nos acréscimos e em toda bola parada. Copa se ganha no detalhe defensivo."', '"Total lock-in through 90 minutes, stoppage time, and every set piece. Ties are decided in small defensive boxes."', '"Concentración total los 90 minutos y en cada balón parado. Las copas se definen en detalles."'),
              hint: L('+6 Confiança da diretoria · +4 Entrosamento tático', '+6 Board confidence · +4 Tactical familiarity', '+6 Confianza directiva · +4 Cohesión táctica'),
            },
            {
              id: 'protect',
              stance: L('Cabeça Fria · Proteger Jovens', 'Composure · Take Weight Off', 'Serenidad · Sin Presión'),
              label: L(`"Tirei o peso das costas de ${kid} e dos mais jovens. Se jogarem leves como no treino, nossa qualidade aparece."`, `"I took the heavy tension off ${kid} and the younger lads. Play as freely as we train and our quality tells."`, `"Le quité presión a ${kid} y a los chicos. Si juegan sueltos como entrenan, saldrá la calidad."`),
              hint: L('+6 Moral do elenco · preserva equilíbrio mental', '+6 Squad morale · calms nerves', '+6 Moral del grupo · calma el vestuario'),
            },
          ],
        },
        {
          kicker: L('MATA-MATA · TESTE DE NERVOS', 'KNOCKOUT · FINE MARGINS', 'COPA · NERVIOS DE ACERO'),
          outlet: L('Plantão dos Estádios', 'Stadium Dispatch', 'Crónica de Copa'),
          headline: L(`Tensão de copa testa frieza do ${club} de ${manager}`, `Cup pressure tests ${manager}'s ${club} steel`, `La tensión copera mide el temple de ${club}`),
          question: L(
            `Com risco real de prorrogação ou disputa de pênaltis, qual peso tem a preparação emocional de ${star} e dos batedores antes de a bola rolar?`,
            `With extra time and penalties hanging in the balance, how did you ready ${star} and your takers mentally before kick-off?`,
            `Con alargue y penales en el horizonte, ¿cómo preparaste la mente de ${star} y los pateadores antes del pitazo?`,
          ),
          choices: [
            {
              id: 'praise',
              stance: L('Fé nos Decisivos · Protagonismo', 'Trust Big-Game Players', 'Fe en los Líderes'),
              label: L(`"Treinamos pênaltis com calma, mas acima de tudo temos personalidade. ${star} cresce justamente quando o estádio ferve."`, `"We drilled penalties calmly, but above all we carry belief. ${star} thrives when the stadium shakes."`, `"Practicamos penales con calma, pero sobre todo tenemos carácter. ${star} crece cuando arde la grada."`),
              hint: L(`+Fase 🔥 para ${star} · +4 Moral · +2 Diretoria`, `+Form 🔥 for ${star} · +4 Morale · +2 Board`, `+Racha 🔥 para ${star} · +4 Moral · +2 Directiva`),
            },
            {
              id: 'demand',
              stance: L('Plano Cirúrgico · Até o Apito', 'Stick to Plan · Clinical Edge', 'Rigor Táctico · Clínico'),
              label: L('"Não podemos deixar a emoção bagunçar o posicionamento. Cada função do plano tático vale até o último segundo."', '"We cannot let emotion scramble our shape. Every single tactical assignment holds until the final whistle."', '"No podemos dejar que la emoción rompa el orden. Cada rol táctico se respeta hasta el final."'),
              hint: L('+6 Diretoria · +4 Entrosamento tático', '+6 Board trust · +4 Tactical familiarity', '+6 Directiva · +4 Cohesión táctica'),
            },
            {
              id: 'protect',
              stance: L('Puxar Pressão · Deixar Time Leve', 'Absorb Pressure · Clear Minds', 'Asumir Presión · Serenidad'),
              label: L('"Se tiver que ter frio na barriga que fique comigo na beira do campo. Quero os jogadores lúcidos com a bola no pé."', '"If anyone feels butterflies tonight, let them sit on my touchline. I want cool decision-makers on the grass."', '"Los nervios me los quedo yo en la banda. Quiero jugadores lúcidos para decidir con el balón."'),
              hint: L('+6 Moral · alivia tensão pré-jogo', '+6 Morale · lowers pre-match tension', '+6 Moral · quita presión previa'),
            },
          ],
        },
        {
          kicker: L('RETA ELIMINATÓRIA · CALENDÁRIO DUPLO', 'KNOCKOUT WEEK · SQUAD DEPTH', 'DOBLE COMPETICIÓN · COPA'),
          outlet: L('Observador da Copa', 'Cup Observer', 'Observador Copero'),
          headline: L(`${club} divide atenções entre ${divisionName} e mata-mata`, `${club} juggles ${divisionName} grind with cup dreams`, `${club} reparte fuerzas entre ${divisionName} y la copa`),
          question: L(
            `Com jogos pesados na ${divisionName} e viagem no meio de semana, você sacrifica força na copa para rodar ou vai com força máxima porque taça é taça?`,
            `With tough ${divisionName} fixtures stacking up alongside midweek travel, do you rotate for the league or go full-strength for silverware?`,
            `Con calendario duro en ${divisionName}, ¿rotas en la copa o pones toda la carne en el asador porque un título manda?`,
          ),
          choices: [
            {
              id: 'demand',
              stance: L('Força Máxima · Obsessão por Taça', 'Full Throttle · Trophy Hunt', 'A por Todas · Copa'),
              label: L(`"Camisa do ${club} não escolhe jogo para perder. Entramos para competir por tudo que estiver na mesa."`, `"${club} doesn't pick and choose nights to coast. We step out to fight for every trophy on the table."`, `"Esta camiseta no escoge qué partido regalar. Salimos a pelear cada copa en juego."`),
              hint: L('+6 Diretoria · +4 Entrosamento tático', '+6 Board trust · +4 Familiarity', '+6 Directiva · +4 Cohesión'),
            },
            {
              id: 'protect',
              stance: L('Elenco Completo · Gestão Inteligente', 'Trust Squad Depth · Fresh Legs', 'Confianza en Todo el Grupo'),
              label: L('"Eu confio nos 22 jogadores que montei, não só em onze. Quem estiver mais inteiro fisicamente vai dar resposta à altura."', '"I trust all 22 players we built, not just eleven. Fresh legs win knockout ties in the final twenty minutes."', '"Confío en todo el plantel, no solo en once. Piernas frescas ganan series en los últimos veinte minutos."'),
              hint: L('+6 Moral do elenco · confiança preservada', '+6 Squad morale · preserves calm', '+6 Moral del grupo · calma interna'),
            },
            {
              id: 'praise',
              stance: L('Ambição + Liderança · Momento Especial', 'Hunger · Leaders Ready', 'Ilusión · Líderes Listos'),
              label: L(`"O elenco adora semana de decisão. ${star} me pediu ontem para ir para cima — quando o vestiário quer jogar, fica fácil escalar."`, `"This group lives for knockout weeks. ${star} told me yesterday they're desperate to play — easy choice for a manager."`, `"El plantel ama estas semanas coperas. ${star} me pidió jugar sí o sí — así da gusto elegir."`),
              hint: L(`+Fase 🔥 para ${star} · +4 Moral · +2 Diretoria`, `+Form 🔥 for ${star} · +4 Morale · +2 Board`, `+Racha 🔥 para ${star} · +4 Moral · +2 Directiva`),
            },
          ],
        },
        {
          kicker: L('ELIMINATÓRIA · AMBIENTE HOSTIL', 'AWAY TIE · HOSTILE CROWD', 'ELIMINATORIA · VISITA BRAVA'),
          outlet: L(`Panorama Internacional · ${countryName}`, `Matchday Wire · ${countryName}`, `Actualidad · ${countryName}`),
          headline: L(`Força mental do ${club} posta à prova longe de casa`, `${club}'s nerve tested in hostile knockout cauldron`, `Temple de ${club} a prueba en estadio difícil`),
          question: L(
            `Estádio lotado contra e arbitragem caseira sempre inflamam jogos eliminatórios. Qual orientação você passou para evitar cartões bobos e expulsões?`,
            `Packed hostile stands always turn up the heat in cup ties. What did you drill into the squad to avoid reckless bookings or a red card?`,
            `Un estadio encendido siempre calienta las eliminatorias. ¿Qué pediste para evitar expulsiones o amarillas tontas?`,
          ),
          choices: [
            {
              id: 'demand',
              stance: L('Cabeça de Gelo · Disciplina Férrea', 'Ice Cold · Total Control', 'Cabeza Fría · Disciplina'),
              label: L('"Quem cai em provocação joga contra o próprio time. Quero dividida forte na bola, zero reclamação com árbitro."', '"Taking the bait hurts your own teammates. Tackle cleanly, ignore the bench noise, stay eleven against eleven."', '"Caer en provocaciones es jugar para el rival. Fuerte al balón y cero protestas al árbitro."'),
              hint: L('+6 Diretoria · +4 Entrosamento tático', '+6 Board trust · +4 Familiarity', '+6 Directiva · +4 Cohesión'),
            },
            {
              id: 'protect',
              stance: L('Energia Canalizada · Serenidade', 'Stay Composed · Play Your Game', 'Serenidad · Nuestro Juego'),
              label: L('"Barulho de arquibancada não faz gol. Falei para olharem só para o companheiro do lado e jogarem em paz."', '"Crowd noise doesn\'t score goals. Look only at the teammate beside you and play our game cleanly."', '"El ruido de la grada no mete goles. Miren solo al compañero de al lado y jueguen tranquilos."'),
              hint: L('+6 Moral do elenco · serenidade coletiva', '+6 Squad morale · group composure', '+6 Moral del grupo · serenidad'),
            },
            {
              id: 'praise',
              stance: L('Personalidade · Experiência em Campo', 'Personality · Thrive on Heat', 'Personalidad · Jerarquía'),
              label: L(`"Ambiente assim é o que jogador grande gosta. ${star} sabe esfriar o estádio prendendo a bola na hora exata."`, `"Atmospheres like this are what big players crave. ${star} knows how to quiet a crowd by keeping the ball."`, `"Estos ambientes son los que disfrutan los cracks. ${star} sabe enfriar un estadio con el balón."`),
              hint: L(`+Fase 🔥 para ${star} · +4 Moral · +2 Diretoria`, `+Form 🔥 for ${star} · +4 Morale · +2 Board`, `+Racha 🔥 para ${star} · +4 Moral · +2 Directiva`),
            },
          ],
        },
      ], career, event.round)

    case 'star-contract':
      return pickVariant([
        {
          kicker: L('BASTIDORES · CONTRATO NO ÚLTIMO ANO', 'BACKSTAGE · FINAL CONTRACT YEAR', 'DESPACHOS · ÚLTIMO AÑO'),
          outlet: L('Bastidores da Bola', 'Inside Transfer Wire', 'Mercado al Día'),
          headline: L(`Assédio por ${star} agita janela e corredores do ${club}`, `Rival interest in ${star} stirs talk around ${club}`, `El futuro de ${star} agita los pasillos de ${club}`),
          question: L(
            `Com ${star} entrando no último ano de contrato, rivais já consultaram o empresário. Você pressiona a diretoria para renovar logo ou admite vendê-lo para não sair de graça?`,
            `With ${star} entering his final contract year, rivals are circling his agent. Do you urge the board to renew now or cash in before a free transfer?`,
            `Con ${star} en su último año de contrato, ya hay clubes sondeando. ¿Pides renovarle ya o venderlo para no perderlo libre?`,
          ),
          choices: [
            {
              id: 'praise',
              stance: L('Insubstituível · Pilar Técnico', 'Keystone · Must Keep', 'Pilar del Proyecto'),
              label: L(`"${star} é peça central do que estamos construindo. Já passei à diretoria que vale o esforço para segurá-lo aqui."`, `"${star} sits right at the heart of what we're building. I made it clear upstairs he's worth fighting to keep."`, `"${star} es pieza central de este proyecto. Ya pedí arriba hacer el esfuerzo para renovarle."`),
              hint: L(`+Fase 🔥 para ${star} · +4 Moral · +2 Diretoria`, `+Form 🔥 for ${star} · +4 Morale · +2 Board trust`, `+Racha 🔥 para ${star} · +4 Moral · +2 Directiva`),
            },
            {
              id: 'demand',
              stance: L('Clube Acima de Nomes · Campo Fala', 'Badge First · Business Upstairs', 'El Escudo Primero'),
              label: L(`"Treino e escalo quem está inteiro aqui dentro. O clube sempre é maior que qualquer contrato individual, inclusive o meu."`, `"I pick whoever delivers on the grass. ${club} outlasts every contract here, including mine."`, `"Alineo a quien se deja el alma. ${club} está por encima de cualquier contrato, incluso el mío."`),
              hint: L('+6 Confiança da diretoria · -3 Moral do vestiário', '+6 Board confidence · -3 Squad morale', '+6 Confianza directiva · -3 Moral'),
            },
            {
              id: 'protect',
              stance: L('Sem Novela · Blindar Vestiário', 'Zero Drama · Keep Peace', 'Sin Novelas · Paz Interna'),
              label: L(`"Renovação boa não se resolve dando recado em entrevista. ${star} trabalha feliz conosco e a sala de reuniões resolve sem alarde."`, `"Good deals aren't settled through press quotes. ${star} is happy in training and the front office will handle it quietly."`, `"Las renovaciones no se negocian en micrófonos. ${star} trabaja feliz y el club lo resolverá en calma."`),
              hint: L('+6 Moral · preserva harmonia sem atrito com a diretoria', '+6 Morale · keeps dressing-room calm', '+6 Moral · armonía interna'),
            },
          ],
        },
        {
          kicker: L('ORÇAMENTO · NEGOCIAÇÃO SALARIAL', 'FINANCE WATCH · WAGE CEILING', 'ECONOMÍA · TOPE SALARIAL'),
          outlet: L('Diário de Negócios Esportivos', 'Club Finance Weekly', 'Diario del Fútbol'),
          headline: L(`Teto salarial desafia tentativa do ${club} de manter ${star}`, `Wage cap tightens as ${club} weighs ${star} renewal`, `El tope salarial condiciona la continuidad de ${star}`),
          question: L(
            `O estafe de ${star} pediu aumento pesado para estender o vínculo com o ${club}. Vale esticar o teto salarial ou proteger a saúde financeira?`,
            `${star}'s camp asked for a steep raise to extend at ${club}. Do you stretch the wage cap or guard long-term budget sanity?`,
            `El entorno de ${star} exige una subida salarial fuerte. ¿Estiras el tope o priorizas la salud financiera de ${club}?`,
          ),
          choices: [
            {
              id: 'praise',
              stance: L('Craque se Paga em Campo', 'Match-Winners Pay Back', 'El Crack Responde'),
              label: L(`"Jogador do nível de ${star} traz prêmio, torcida e vitória. Quando entrega em campo, merece reconhecimento justo."`, `"Players of ${star}'s caliber bring gates, points, and trophies. Perform on grass and the club wins too."`, `"Un jugador como ${star} devuelve cada centavo en puntos y taquilla. Merece ser valorado."`),
              hint: L(`+Fase 🔥 para ${star} · +4 Moral · +2 Diretoria`, `+Form 🔥 for ${star} · +4 Morale · +2 Board`, `+Racha 🔥 para ${star} · +4 Moral · +2 Directiva`),
            },
            {
              id: 'demand',
              stance: L('Responsabilidade · Folha em Dia', 'Wage Discipline · Fair Balance', 'Disciplina Salarial'),
              label: L('"Não adianta explodir o teto por um atleta e atrasar o resto do vestiário em novembro. Respeitamos a folha."', '"Blowing the wage cap for one signature only hurts the other 21 teammates later. Financial order protects everyone."', '"Romper el tope por un nombre desordena al vestuario entero. Cuidamos las cuentas para cumplir con todos."'),
              hint: L('+6 Confiança da diretoria · -3 Moral do grupo', '+6 Board confidence · -3 Squad morale', '+6 Confianza directiva · -3 Moral'),
            },
            {
              id: 'protect',
              stance: L('Pacto de Trabalho · Zero Distração', 'Focus on Pitch · Let Talks Run', 'Foco en el Juego'),
              label: L(`"Aqui dentro ninguém joga olhando contracheque. ${star} segue comprometido com os colegas até o último dia de contrato."`, `"Nobody steps onto our grass checking payslips. ${star} stays 100% locked in with his teammates every matchday."`, `"Aquí nadie juega mirando la nómina. ${star} sigue entregado al grupo cada jornada."`),
              hint: L('+6 Moral · mantém vestiário blindado sem atrito', '+6 Morale · shields locker room cleanly', '+6 Moral · vestuario blindado'),
            },
          ],
        },
        {
          kicker: L('VESTIÁRIO · REFERÊNCIA DISPUTADA', 'RUMOR MILL · BIG-CLUB INTEREST', 'MERCADO · SONDEOS EXTERNOS'),
          outlet: L('Rádio Mercado', 'Transfer Radar Live', 'Mercado en Vivo'),
          headline: L(`Propostas externas rondam ${star} no meio da campanha`, `Outside suitors eye ${star} mid-campaign`, `Clubes de afuera vigilan a ${star}`),
          question: L(
            `Notícias dão conta de olheiros estrangeiros observando ${star} todo fim de semana. Esse assédio desconcentra ou valoriza o trabalho do ${club}?`,
            `Reports say foreign scouts are tracking ${star} every matchday. Does that spotlight distract him or prove your system works?`,
            `Aseguran que ojeadores siguen a ${star} cada fecha. ¿Esa vidriera lo distrae o confirma el buen trabajo de ${club}?`,
          ),
          choices: [
            {
              id: 'praise',
              stance: L('Vitrine Merecida · Orgulho', 'Well-Earned Spotlight', 'Vitrina Merecida'),
              label: L(`"Só observam jogador que está voando em time organizado. Se olham ${star}, é mérito dele e de quem cria jogo para ele."`, `"Scouts only follow players thriving inside strong teams. Attention on ${star} rewards both him and his teammates."`, `"Solo vigilan al que vuela en un buen equipo. El foco en ${star} premia su nivel y el del colectivo."`),
              hint: L(`+Fase 🔥 para ${star} · +4 Moral · +2 Diretoria`, `+Form 🔥 for ${star} · +4 Morale · +2 Board`, `+Racha 🔥 para ${star} · +4 Moral · +2 Directiva`),
            },
            {
              id: 'protect',
              stance: L('Proteger o Atleta · Ambiente Seguro', 'Keep Noise Out · Grounded', 'Cuidar al Jugador'),
              label: L(`"${star} tem cabeça boa e sabe que aqui tem carinho, minutos e protagonismo. Rumor de janela não entra no nosso CT."`, `"${star} has a cool head and knows he has trust and a leading role right here. Rumors stay outside the gates."`, `"${star} tiene cabeza fría y sabe que aquí es protagonista. Los rumores no cruzan el portón."`),
              hint: L('+6 Moral · preserva foco sem atrito com a diretoria', '+6 Morale · keeps serene camp', '+6 Moral · calma interna'),
            },
            {
              id: 'demand',
              stance: L('Fome até o Fim · Sem Tira-Pé', 'No Coasting · Full Commitment', 'Compromiso Total'),
              label: L('"Quem tiver a cabeça fora do clube nem sobe no ônibus. Mas enquanto estiver aqui, exijo intensidade máxima todo jogo."', '"Anyone whose head drifts elsewhere stays off the team coach. While you wear this shirt, you give everything."', '"El que piense en otro club no viaja. Mientras defiendan este escudo exijo entrega absoluta."'),
              hint: L('+6 Diretoria · -3 Moral do grupo', '+6 Board trust · -3 Squad morale', '+6 Directiva · -3 Moral'),
            },
          ],
        },
        {
          kicker: L('RECONSTRUÇÃO · SUCESSÃO E RENOVAÇÃO', 'PLANNING · NEXT CYCLE', 'PLANIFICACIÓN · FUTURO'),
          outlet: L(`Gazeta Esportiva · ${countryName}`, `Football Business · ${countryName}`, `Gaceta Deportiva · ${countryName}`),
          headline: L(`Possível saída futura de ${star} abre debate sobre plano da base`, `Uncertain future for ${star} spotlights academy path`, `El futuro de ${star} abre debate sobre la cantera`),
          question: L(
            `Caso a renovação de ${star} trave no fim da temporada, o ${club} já tem reposição caseira pronta como ${kid} ou vai precisar ir pesado ao mercado?`,
            `If ${star}'s talks stall before summer, does ${club} already trust academy talent like ${kid} or must you spend big in the window?`,
            `Si no cierra la renovación de ${star}, ¿confías en la cantera como ${kid} o tocará salir fuerte al mercado?`,
          ),
          choices: [
            {
              id: 'praise',
              stance: L('Renovar Primeiro · Base Pronto', 'Extend First · Youth Ready', 'Renovar y Potenciar'),
              label: L(`"Quero renovar com ${star} justamente porque ele também ajuda a lapidar joias como ${kid} no vestiário."`, `"I want ${star} renewed first because veterans of his level help shape gems like ${kid} right beside them."`, `"Quiero renovar a ${star} porque su ejemplo también hace crecer a joyas como ${kid}."`),
              hint: L(`+Fase 🔥 para ${star} · +4 Moral · +2 Diretoria`, `+Form 🔥 for ${star} · +4 Morale · +2 Board`, `+Racha 🔥 para ${star} · +4 Moral · +2 Directiva`),
            },
            {
              id: 'protect',
              stance: L('Sem Pressão na Base · Calma', 'No Burden on Kids · Steady', 'Sin Apurar Jóvenes'),
              label: L('"Nem vamos antecipar despedida nem jogar peso injusto sobre os garotos. Nossa missão hoje é vencer o próximo jogo."', '"No rushing goodbyes and no unfair weight on teenagers\' shoulders. Today\'s only task is winning Sunday."', '"Ni despedidas anticipadas ni cargas injustas a los chicos. Hoy solo importa ganar el domingo."'),
              hint: L('+6 Moral · protege o vestiário sem atrito', '+6 Morale · keeps room steady', '+6 Moral · calma interna'),
            },
            {
              id: 'demand',
              stance: L('Planejamento Frio · Clube Sempre Pronto', 'Always Prepared · High Bar', 'Club Preparado'),
              label: L('"Clube organizado nunca fica refém de um nome só. Temos elenco, base e lista de mercado prontas para qualquer cenário."', '"Smart clubs never hold themselves hostage to one negotiation. Squad, academy, and scouts stay ready for anything."', '"Un club serio nunca queda rehén de un solo nombre. Plantilla, cantera y scouting están listos."'),
              hint: L('+6 Diretoria · -3 Moral do grupo', '+6 Board trust · -3 Squad morale', '+6 Directiva · -3 Moral'),
            },
          ],
        },
      ], career, event.round)

    case 'title-race':
      return pickVariant([
        {
          kicker: L('RETA DECISIVA · BRIGA NO TOPO', 'RUN-IN · TABLE PRESSURE', 'TRAMO CLAVE · PELEA ARRIBA'),
          outlet: L('Panorama da Liga', 'League Spotlight', 'Panorama de Liga'),
          headline: L(`${club} entra de vez na briga por ${objective}`, `${club} firmly in the hunt for ${objective}`, `${club} entra de lleno en la pugna por ${objective}`),
          question: L(
            `Após ${career.matchesPlayedInSeason} jogos, cada ponto virou ouro na luta por ${objective}. Nesta reta quente, pesa mais rodar peças cansadas ou manter o time-base entrosado?`,
            `Through ${career.matchesPlayedInSeason} matches, every point counts toward ${objective}. Down the stretch, do you rotate tired legs or stick with your settled XI?`,
            `Tras ${career.matchesPlayedInSeason} partidos cada punto vale oro por ${objective}. ¿Pesa más rotar piernas o sostener el once base?`,
          ),
          choices: [
            {
              id: 'protect',
              stance: L('Rotação Inteligente · Pernas Frescas', 'Smart Rotation · Fresh Legs', 'Rotación · Oxígeno'),
              label: L('"Campeonato longo se decide quando os outros pregam em maio. Quem sai do nosso banco garante fôlego para fechar jogos."', '"Long seasons turn in the final fifth when rivals run out of gas. Our bench keeps legs fresh for 90 minutes."', '"Los torneos largos se ganan cuando otros se funden. Nuestra banca mantiene piernas frescas hasta el final."'),
              hint: L('+5 Moral · alivia -4 de fadiga no grupo ⚡', '+5 Morale · clears -4 squad fatigue ⚡', '+5 Moral · reduce -4 fatiga ⚡'),
            },
            {
              id: 'demand',
              stance: L('Mentalidade de Final · Ponto a Ponto', 'Every Game a Final · Focus', 'Cada Partido una Final'),
              label: L(`"Zero conta de tabela ou olhar para rival. Cada rodada até o fim é uma final direta valendo ${objective}."`, `"Zero point-watching or checking rival fixtures. Every match left is a straight final for ${objective}."`, `"Prohibido especular mirando rivales. Cada jornada restante se juega como una final por ${objective}."`),
              hint: L('+6 Diretoria · +3 Entrosamento tático', '+6 Board confidence · +3 Tactical familiarity', '+6 Directiva · +3 Cohesión táctica'),
            },
            {
              id: 'praise',
              stance: L('Liderança em Campo · Vestiário Grande', 'Big-Game Nerve · Belief', 'Liderazgo · Convicción'),
              label: L(`"Olho para ${star} e para o olhar desse grupo nos últimos jogos e vejo um time que gosta de decisão grande."`, `"Look at ${star} and the eyes around this dressing room right now — this squad comes alive when pressure climbs."`, `"Miro a ${star} y al grupo y veo un plantel que disfruta cuando la tabla quema."`),
              hint: L(`+Fase 🔥 para ${star} · +4 Moral · +2 Diretoria`, `+Form 🔥 for ${star} · +4 Morale · +2 Board`, `+Racha 🔥 para ${star} · +4 Moral · +2 Directiva`),
            },
          ],
        },
        {
          kicker: L(`${divisionName.toUpperCase()} · PRESSÃO DE FAVORITO`, `${divisionName.toUpperCase()} · CONTENDER WATCH`, `${divisionName.toUpperCase()} · FAVORITO`),
          outlet: L('Resenha Tática Semanal', 'Weekly Football Hour', 'Tertulia Semanal'),
          headline: L(`Rivais recuam linhas para tentar travar o ${club}`, `Opponents sit deep to contain ${club}`, `Los rivales se cierran atrás para frenar a ${club}`),
          question: L(
            `Os adversários passaram a estacionar dez jogadores atrás da bola para marcar ${star}. O ${formation} tem variação quando o jogo fica trancado?`,
            `Rivals have started parking ten behind the ball to stifle ${star}. Does your ${formation} carry enough craft to unlock stubborn low blocks?`,
            `Los rivales se cierran con diez atrás para tapar a ${star}. ¿Tiene tu ${formation} variantes cuando el partido se traba?`,
          ),
          choices: [
            {
              id: 'praise',
              stance: L('Criatividade · Confiança nos Pontas', 'Trust Creativity · Unlock Locks', 'Talento · Desequilibrio'),
              label: L(`"Temos bola parada forte, chute de média distância e jogadores como ${star} que tiram coelho da cartola no 1 contra 1."`, `"We carry set-piece threat, edge-of-box shooting, and artists like ${star} who break locks in one touch."`, `"Tenemos balón parado, media distancia y talento como ${star} para romper bloques en una baldosa."`),
              hint: L(`+Fase 🔥 para ${star} · +4 Moral · +2 Entrosamento`, `+Form 🔥 for ${star} · +4 Morale · +2 Familiarity`, `+Racha 🔥 para ${star} · +4 Moral · +2 Cohesión`),
            },
            {
              id: 'demand',
              stance: L('Velocidade na Bola · Infiltração', 'Move Ball Faster · Tempo', 'Ritmo Alto · Ruptura'),
              label: L('"Retranca não cai com passe lento para o lado. Já cobrei circulação mais veloz e infiltração constante nas costas dos zagueiros."', '"Low blocks never crack to slow sideways passing. I demanded zippier switches and third-man runs behind the line."', '"Las defensas cerradas se abren circulando rápido y atacando espacios a la espalda."'),
              hint: L('+6 Diretoria · +3 Entrosamento tático', '+6 Board confidence · +3 Tactical familiarity', '+6 Directiva · +3 Cohesión táctica'),
            },
            {
              id: 'protect',
              stance: L('Paciência · Zero Ansiedade', 'Patience · Cool Heads', 'Serenidad · Paciencia'),
              label: L('"Quando o adversário só se defende, o único jeito de perder é se afobar e ceder contra-ataque. Mantenho o time sereno."', '"Against ten men behind the ball, panic is their best weapon. Keeping cool legs and smart shape breaks them cleanly."', '"Contra diez colgados del travesaño, la prisa es su mejor arma. Serenidad y frescura 90 minutos."'),
              hint: L('+5 Moral · alivia -4 de fadiga ⚡', '+5 Morale · clears -4 squad fatigue ⚡', '+5 Moral · reduce -4 fatiga ⚡'),
            },
          ],
        },
        {
          kicker: L('DISPUTA DIRETA · CONFRONTO DE 6 PONTOS', 'SIX-POINTER · TOP CLASH', 'DUELO DIRECTO · 6 PUNTOS'),
          outlet: L('Cobertura ao Vivo', 'Matchday Central', 'Directo Liga'),
          headline: L(`${manager} minimiza clima de guerra antes de duelo direto`, `${manager} cools talk before decisive top-of-table clash`, `${manager} enfoca un duelo directo clave en la tabla`),
          question: L(
            `Confrontos diretos valem praticamente seis pontos na busca por ${objective}. Você prepara surpresa tática para surpreender o rival ou confia no feijão com arroz que trouxe vocês até aqui?`,
            `Six-pointers can swing the race for ${objective}. Do you spring a tactical twist on your rival or trust the exact identity that got you here?`,
            `Estos cruces directos valen seis puntos rumbo a ${objective}. ¿Inventas sorpresa táctica o mueres con tu idea habitual?`,
          ),
          choices: [
            {
              id: 'demand',
              stance: L('Identidade Forte · Sem Invenção', 'Trust Our Work · Sharp Edge', 'Fidelidad · Exigencia'),
              label: L('"Mudar tudo às vésperas passa insegurança. Vamos fazer o que treinamos a temporada toda, só que 20% mais rápido e duro."', '"Over-tinkering right before kick-off screams doubt. We play our blueprint — just 20% sharper in every duel."', '"Cambiar todo a última hora muestra dudas. Haremos lo de siempre, pero 20% más intenso y preciso."'),
              hint: L('+6 Diretoria · +3 Entrosamento tático', '+6 Board trust · +3 Tactical familiarity', '+6 Directiva · +3 Cohesión táctica'),
            },
            {
              id: 'praise',
              stance: L('Confiança nos Protagonistas · Jogo Grande', 'Big Players Deliver', 'Estrellas al Frente'),
              label: L(`"Jogo desse tamanho existe para jogadores grandes. ${star} adora quando a bola queima e o estádio cobra resposta."`, `"Nights this size exist for big-game players. ${star} relishes every match when the table tightens."`, `"Partidos así están hechos para figuras. ${star} crece cuando la tabla aprieta de verdad."`),
              hint: L(`+Fase 🔥 para ${star} · +4 Moral · +2 Diretoria`, `+Form 🔥 for ${star} · +4 Morale · +2 Board`, `+Racha 🔥 para ${star} · +4 Moral · +2 Directiva`),
            },
            {
              id: 'protect',
              stance: L('Equilíbrio Emocional · Sem Exageros', 'Cool Temperament · Save Legs', 'Equilibrio · Frescura'),
              label: L('"Três pontos contra o líder valem o mesmo que três contra o lanterna. Tiro o drama desnecessário e poupo energia do grupo."', '"Three points at the top weigh the exact same as any Sunday. Cut the theater and keep the squad fresh."', '"Valen los mismos tres puntos. Quito dramatismo innecesario y cuido la energía del grupo."'),
              hint: L('+5 Moral · alivia -4 de fadiga ⚡', '+5 Morale · clears -4 fatigue ⚡', '+5 Moral · reduce -4 fatiga ⚡'),
            },
          ],
        },
        {
          kicker: L(`OLHAR DA IMPRENSA · SURPRESA DA ${divisionName.toUpperCase()}`, `MEDIA BUZZ · ${divisionName.toUpperCase()} SPOTLIGHT`, `PRENSA · REVELACIÓN`),
          outlet: L(`Mesa Nacional · ${countryName}`, `National Football Desk`, `Mesa Nacional`),
          headline: L(`Regularidade do ${club} surpreende analistas nesta altura do ano`, `${club}'s consistency turns heads across the league`, `La regularidad de ${club} sorprende a los analistas`),
          question: L(
            `No começo do ano poucos apostavam no ${club} tão firme por ${objective}. Essa campanha já superou o teto ou dá para sonhar ainda mais alto?`,
            `Few tipped ${club} to push this strongly for ${objective} early on. Have you already punched above your ceiling or is there another gear left?`,
            `Pocos apostaban por ver a ${club} tan firme por ${objective}. ¿Tocaron techo o queda margen para soñar más alto?`,
          ),
          choices: [
            {
              id: 'praise',
              stance: L('Sonho Grande · Elenco Ambicioso', 'Dream Bigger · Proud Group', 'Ambición · Grupo Unido'),
              label: L(`"Quem limita esse time é quem nunca viu ${star} e esse grupo treinando numa quarta de chuva. Não colocamos teto nos nossos sonhos."`, `"Anyone putting a ceiling on us never watched ${star} and these lads train in pouring rain. We aren't slowing down."`, `"Quien nos ponga techo no vio entrenar a ${star} y este grupo bajo lluvia. Seguimos soñando en grande."`),
              hint: L(`+Fase 🔥 para ${star} · +4 Moral · +2 Diretoria`, `+Form 🔥 for ${star} · +4 Morale · +2 Board`, `+Racha 🔥 para ${star} · +4 Moral · +2 Directiva`),
            },
            {
              id: 'demand',
              stance: L('Fome Inacabada · Cobrança', 'Not Done Yet · Push Harder', 'Sin Conformismo'),
              label: L('"Elogio em meio de campeonato não dá medalha. Só comemoramos quando não houver mais ninguém na nossa frente."', '"Mid-season praise doesn\'t hand out medals. We hold our breath until the work is mathematically finished."', '"Los elogios a mitad de camino no dan trofeos. Solo celebramos cuando todo esté cerrado."'),
              hint: L('+6 Diretoria · +3 Entrosamento tático', '+6 Board trust · +3 Tactical familiarity', '+6 Directiva · +3 Cohesión táctica'),
            },
            {
              id: 'protect',
              stance: L('Um Passo por Vez · Recuperação', 'One Step at a Time · Care', 'Paso a Paso · Descanso'),
              label: L('"O que trouxe o clube até aqui foi humildade e pernas descansadas. Vamos manter o pé no chão e cuidar do elenco."', '"Humility and fresh legs carried us here. We stay grounded and protect our squad energy."', '"La humildad y cuidar las piernas nos trajeron aquí. Seguimos con calma y perfil bajo."'),
              hint: L('+5 Moral · alivia -4 de fadiga ⚡', '+5 Morale · clears -4 fatigue ⚡', '+5 Moral · reduce -4 fatiga ⚡'),
            },
          ],
        },
      ], career, event.round)

    case 'tactical-check':
      return pickVariant([
        {
          kicker: L('DEBATE TÁTICO · DESGASTE E IDENTIDADE', 'TACTICAL BRIEFING · SHAPE & LEGS', 'ANÁLISIS TÁCTICO · DESGASTE'),
          outlet: L('Prancheta em Dia', 'Touchline Analytics', 'Pizarra al Día'),
          headline: L(`${pressingLabel} de ${manager} vira tema após rodada ${event.round}`, `${manager}'s ${pressingLabel} sparks debate after round ${event.round}`, `El plan de ${pressingLabel} abre debate tras la fecha ${event.round}`),
          question: L(
            `Apostando em ${pressingLabel} dentro do ${formation}, dados físicos apontam risco de cansaço acumulado na sequência longa. Vai aliviar a marcação ou bancar a pegada?`,
            `Deploying ${pressingLabel} inside a ${formation}, fitness data hints at wear over congested weeks. Will you ease the press or keep pushing hard?`,
            `Jugando con ${pressingLabel} en el ${formation}, preguntan si el desgaste obliga a bajar un cambio.`,
          ),
          choices: [
            {
              id: 'protect',
              stance: L('Poupar Pernas · Rodízio Inteligente', 'Smart Rotation · Save Legs', 'Rotación · Cuidar Piernas'),
              label: L('"Intensidade sem pernas vira buraco na defesa. Vamos dosar minutos e tirar peso físico dos titulares na medida certa."', '"Pressing with heavy legs opens gaps behind. We\'ll smartly rotate and clear fatigue without losing shape."', '"Presionar sin piernas abre huecos atrás. Dosificaremos minutos para recuperar frescura sin perder idea."'),
              hint: L('+5 Moral · alivia -6 de fadiga do elenco ⚡ · +2 Entrosamento', '+5 Morale · clears -6 squad fatigue ⚡ · +2 Familiarity', '+5 Moral · reduce -6 fatiga ⚡ · +2 Cohesión'),
            },
            {
              id: 'demand',
              stance: L('Pegada Total · Padrão Moderno', 'Full Throttle · Match Rhythm', 'Intensidad · Hábito'),
              label: L(`"Time que quer competir na ${divisionName} não pode andar em campo. Treinamos justamente para sufocar o adversário até o fim."`, `"Any side competing in ${divisionName} cannot stroll through matches. We drill hard specifically to suffocate opponents."`, `"Un equipo serio en ${divisionName} no camina en la cancha. Trabajamos para asfixiar al rival."`),
              hint: L('+5 Confiança da diretoria · +4 Entrosamento tático', '+5 Board confidence · +4 Tactical familiarity', '+5 Directiva · +4 Cohesión táctica'),
            },
            {
              id: 'praise',
              stance: L('Leitura Inteligente · Líderes em Campo', 'Game IQ · Smart Pressing', 'Lectura · Inteligencia'),
              label: L(`"${star} e o meio-campo já sabem a hora certa de morder alto e a hora de esfriar o jogo com a bola. Confio na inteligência deles."`, `"${star} and our midfield know exactly when to press high and when to breathe with possession. I trust their football IQ."`, `"${star} y el mediocampo ya leen cuándo apretar arriba y cuándo pausar con balón. Confío en su criterio."`),
              hint: L(`+Fase 🔥 para ${star} · +4 Moral · +2 Diretoria · +4 Entrosamento`, `+Form 🔥 for ${star} · +4 Morale · +2 Board · +4 Familiarity`, `+Racha 🔥 para ${star} · +4 Moral · +2 Directiva · +4 Cohesión`),
            },
          ],
        },
        {
          kicker: L('BASTIDORES · DISPUTA NO TREINO', 'TRAINING GROUND · SELECTION CALLS', 'ENTRENAMIENTO · COMPETENCIA'),
          outlet: L('Boletim do CT', 'Training Ground Report', 'Boletín de Entrenamiento'),
          headline: L(`Disputa por vagas aquece treinos do ${club} com ${career.tactics.familiarity}% de coesão`, `Training battles heat up at ${club} with cohesion at ${career.tactics.familiarity}%`, `Sube la competencia interna en ${club} (${career.tactics.familiarity}% cohesión)`),
          question: L(
            `O entrosamento está em ${career.tactics.familiarity}%, mas nomes como ${kid} vêm voando nos coletivos. Vale premiar o momento do treino ou manter a base que já sabe os atalhos?`,
            `Tactical familiarity stands at ${career.tactics.familiarity}%, while fringe players like ${kid} are flying in training. Reward training form or protect settled chemistry?`,
            `La cohesión está al ${career.tactics.familiarity}%, pero chicos como ${kid} vuelan entrenando. ¿Premias la semana o sostienes el once base?`,
          ),
          choices: [
            {
              id: 'praise',
              stance: L('Mérito Vivo · Grupo Todo Ligado', 'Meritocracy · Hungry Bench', 'Mérito · Banco Vivo'),
              label: L(`"Quando ${kid} voa no treino, o titular sente o calor saudável e sobe de nível também. Todo mundo sai ganhando."`, `"When ${kid} flies in training, starters feel healthy pressure and raise their level too. Everybody sharpens."`, `"Cuando ${kid} vuela en la semana, el titular siente presión sana y mejora también."`),
              hint: L(`+Fase 🔥 para ${star} · +4 Moral · +4 Entrosamento tático`, `+Form 🔥 for ${star} · +4 Morale · +4 Tactical familiarity`, `+Racha 🔥 para ${star} · +4 Moral · +4 Cohesión`),
            },
            {
              id: 'demand',
              stance: L('Automatismo · Rumo aos 100%', 'Drilled Core · Chase 100%', 'Automatismos · Once Base'),
              label: L('"Sincronia de jogo grande nasce repetindo os mesmos movimentos de olhos fechados. Quero a base cada vez mais afinada."', '"Big-game synchronization comes from repeating patterns blindfolded. I want core chemistry sharpened closer to 100%."', '"Los automatismos nacen repitiendo juntos. Quiero el once base rozando el 100%."'),
              hint: L('+5 Confiança da diretoria · +4 Entrosamento tático', '+5 Board confidence · +4 Tactical familiarity', '+5 Directiva · +4 Cohesión táctica'),
            },
            {
              id: 'protect',
              stance: L('Saúde do Grupo · Alívio Físico', 'Squad Wellness · Clear Fatigue', 'Bienestar · Descanso'),
              label: L('"Semana cheia cobra conta nas pernas. Hoje vale mais recuperar os atletas do que forçar rachão pesado."', '"Dense matchweeks bite into muscles. Clearing fatigue today pays back double on matchday."', '"Las semanas cargadas pesan. Hoy vale más recuperar piernas que forzar cargas."'),
              hint: L('+5 Moral · alivia -6 de fadiga do elenco ⚡ · +2 Entrosamento', '+5 Morale · clears -6 squad fatigue ⚡ · +2 Familiarity', '+5 Moral · reduce -6 fatiga ⚡ · +2 Cohesión'),
            },
          ],
        },
        {
          kicker: L('ANÁLISE · SAÍDA DE BOLA E TRANSIÇÃO', 'TACTICAL NOTE · TEMPO CHECK', 'PIZARRA · TRANSICIÓN'),
          outlet: L('Mesa de Análise', 'Match Lab Weekly', 'Laboratorio Táctico'),
          headline: L(`${tempoLabel} divide opiniões sobre o controle de jogo do ${club}`, `Analysts split over ${club}'s ${tempoLabel} approach`, `El ${tempoLabel} de ${club} divide opiniones`),
          question: L(
            `Alguns críticos pedem mais verticalidade direta em vez de ${tempoLabel} quando o ${club} recupera a bola. Você pretende acelerar mais o passe nas próximas rodadas?`,
            `Some pundits call for quicker direct transitions instead of ${tempoLabel} when ${club} wins possession. Any plans to speed up the ball?`,
            `Algunos piden más juego directo en vez de ${tempoLabel} tras recuperar. ¿Acelerarán más el pase en adelante?`,
          ),
          choices: [
            {
              id: 'demand',
              stance: L('Verticalidade · Punir Espaços', 'Sharper Edge · Punish Gaps', 'Pegada Vertical'),
              label: L('"Já trabalhamos para agredir mais rápido quando o rival desmonta a linha. Se abrir um corredor, quero bola na frente na hora."', '"We\'re drilling quicker vertical punches whenever opponents lose shape. Open lane? Hit it immediately."', '"Trabajamos para castigar rápido cuando el rival se desordena. Si hay hueco, balón arriba ya."'),
              hint: L('+5 Diretoria · +4 Entrosamento tático', '+5 Board confidence · +4 Tactical familiarity', '+5 Directiva · +4 Cohesión táctica'),
            },
            {
              id: 'praise',
              stance: L('Liberdade Criativa · Qualidade Técnica', 'Trust Ball-Players · Flow', 'Calidad · Confianza'),
              label: L(`"Prefiro que ${star} escolha a melhor jogada dentro de campo em vez de engessar tudo. Talento bem organizado sempre encontra solução."`, `"I want ${star} reading triggers naturally rather than playing like robots. Organized talent solves any press."`, `"Prefiero que ${star} decida leyendo el partido en vez de jugar con libreto rígido."`),
              hint: L(`+Fase 🔥 para ${star} · +4 Moral · +2 Diretoria · +4 Entrosamento`, `+Form 🔥 for ${star} · +4 Morale · +2 Board · +4 Familiarity`, `+Racha 🔥 para ${star} · +4 Moral · +2 Directiva · +4 Cohesión`),
            },
            {
              id: 'protect',
              stance: L('Controle para Poupar Pernas', 'Control Saves Legs', 'Controlar con Balón'),
              label: L('"Quem corre atrás da bola cansa o dobro. Controlar o ritmo mantém o elenco inteiro por mais tempo na temporada."', '"Chasing the ball wears you out twice as fast. Managing tempo preserves our legs for the long haul."', '"Correr tras el balón desgasta el doble. Dosificar el ritmo cuida las piernas todo el año."'),
              hint: L('+5 Moral · alivia -6 de fadiga ⚡ · +2 Entrosamento', '+5 Morale · clears -6 fatigue ⚡ · +2 Familiarity', '+5 Moral · reduce -6 fatiga ⚡ · +2 Cohesión'),
            },
          ],
        },
        {
          kicker: L('AJUSTE INTERNO · BOLA PARADA E DETALHES', 'SET PIECES · FINE DETAILS', 'BALÓN PARADO · DETALLES'),
          outlet: L(`Observatório Tático · ${countryName}`, `Touchline Report · ${countryName}`, `Observatorio · ${countryName}`),
          headline: L(`Bola parada e encaixes defensivos entram no radar de ${manager}`, `Set pieces and defensive triggers top ${manager}'s agenda`, `Balón parado y marcas centran la semana de ${manager}`),
          question: L(
            `Com jogos tão equilibrados na ${divisionName}, muitos duelos têm sido decididos em escanteio ou falta lateral. Quanto tempo da semana está indo para essas jogadas?`,
            `With margins razor-thin in ${divisionName}, corners and wide free kicks are swinging matches. How hard have you drilled set pieces this week?`,
            `Con partidos tan parejos en ${divisionName}, los córners y faltas definen puntos. ¿Cuánto entrenan la pelota parada?`,
          ),
          choices: [
            {
              id: 'demand',
              stance: L('Obsessão nos Detalhes · Foco Máximo', 'Drill Details · Win Margins', 'Rigor en Pelota Parada'),
              label: L('"Um escanteio bem batido destrava 0 a 0 duro. Repetimos posicionamento ofensivo e defensivo até ninguém piscar."', '"One sharp corner unlocks any cagey 0-0. We drill attacking and defending routines until nobody switches off."', '"Un córner bien trabajado abre cualquier 0-0 cerrado. Lo repetimos hasta el mínimo detalle."'),
              hint: L('+5 Diretoria · +4 Entrosamento tático', '+5 Board trust · +4 Tactical familiarity', '+5 Directiva · +4 Cohesión táctica'),
            },
            {
              id: 'protect',
              stance: L('Treino Curto · Preservar Energia', 'Light Drills · Protect Freshness', 'Práctica Ligera · Frescura'),
              label: L('"Bola parada não exige correr dez quilômetros no CT — trabalhamos posicionamento leve para recuperar o físico dos atletas."', '"Set-piece shape needs concentration, not ten miles of sprinting — light drills keep our legs fresh for Sunday."', '"La pelota parada exige concentración sin desgastar piernas; repasamos en corto y recuperamos físico."'),
              hint: L('+5 Moral · alivia -6 de fadiga ⚡ · +2 Entrosamento', '+5 Morale · clears -6 fatigue ⚡ · +2 Familiarity', '+5 Moral · reduce -6 fatiga ⚡ · +2 Cohesión'),
            },
            {
              id: 'praise',
              stance: L('Especialistas · Confiança nos Batedores', 'Trust Specialists · Precision', 'Especialistas · Calidad'),
              label: L(`"Quando temos batedores precisos e ${star} atacando a primeira trave com confiança, cada falta perto da área vira meio gol."`, `"When our delivery stays crisp and ${star} attacks the near post with belief, every wide free kick feels dangerous."`, `"Con buenos lanzadores y ${star} atacando el área con fe, cada falta lateral es medio gol."`),
              hint: L(`+Fase 🔥 para ${star} · +4 Moral · +2 Diretoria · +4 Entrosamento`, `+Form 🔥 for ${star} · +4 Morale · +2 Board · +4 Familiarity`, `+Racha 🔥 para ${star} · +4 Moral · +2 Directiva · +4 Cohesión`),
            },
          ],
        },
      ], career, event.round)
  }
}

export function resolveCareerPressChoice(
  career: CareerState,
  choice: CareerPressChoiceId,
): { career: CareerState; formTargetName?: string; formDelta: -1 | 0 | 1 } {
  const event = career.pendingPress
  if (!event) return { career, formDelta: 0 }

  let moraleDelta: number
  let boardDelta: number
  let familiarityDelta = 0
  let fatigueRelief = 0
  let formDelta: -1 | 0 | 1 = 0

  if (choice === 'protect') {
    moraleDelta = event.trigger === 'slump' ? 7 : event.trigger === 'title-race' || event.trigger === 'tactical-check' ? 5 : 6
    boardDelta = event.trigger === 'slump' ? -4 : event.trigger === 'star-contract' || event.trigger === 'tactical-check' || event.trigger === 'title-race' ? 0 : -2
    if (event.trigger === 'big-win' || event.trigger === 'tactical-check') fatigueRelief = 6
    else if (event.trigger === 'title-race') fatigueRelief = 4
    if (event.trigger === 'tactical-check') familiarityDelta = 2
  } else if (choice === 'demand') {
    moraleDelta = event.trigger === 'star-contract' ? -3 : event.trigger === 'debut' || event.trigger === 'slump' ? -1 : 0
    boardDelta = event.trigger === 'tactical-check' ? 5 : 6
    familiarityDelta = event.trigger === 'knockout' || event.trigger === 'tactical-check' ? 4 : event.trigger === 'slump' || event.trigger === 'title-race' ? 3 : 2
    if (event.trigger === 'slump') formDelta = 1
  } else {
    moraleDelta = 4
    boardDelta = 2
    familiarityDelta = event.trigger === 'slump' ? 5 : event.trigger === 'tactical-check' ? 4 : 2
    formDelta = 1
  }

  const nextConfidence = Math.max(0, Math.min(100, career.board.confidence + boardDelta))
  const nextSquad = fatigueRelief > 0
    ? career.squad.map((p) => ({ ...p, fatigue: Math.max(0, p.fatigue - fatigueRelief) }))
    : career.squad

  const updated: CareerState = {
    ...career,
    squad: nextSquad,
    morale: adjustMorale(career.morale, moraleDelta),
    board: {
      ...career.board,
      confidence: nextConfidence,
      status: boardStatusFor(nextConfidence),
    },
    tactics: {
      ...career.tactics,
      familiarity: Math.min(100, career.tactics.familiarity + familiarityDelta),
    },
    pendingPress: null,
    news: appendCareerNews(career.news, {
      id: `news:${career.seasonNumber}:press:${event.round}:${choice}`,
      seasonNumber: career.seasonNumber,
      kind: 'press',
      subject: event.subjectPlayer ?? career.managerName,
      detail: `${event.trigger}:${choice}`,
    }),
  }

  return {
    career: updated,
    formTargetName: event.subjectPlayer,
    formDelta,
  }
}

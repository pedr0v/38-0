// The Patrono perk list (src/membershipPerks.ts) feeds the Patrono card of the plans page and the
// account drawer of a Patrono. It names the eighteen things the tier adds, with the ones a player
// wears first: crest, club kit, stadium and room entrance, then the private league only a Patrono
// creates (its seats come from src/multiplayerLeagues.ts), the career statistics screen, the archive
// of past Daily Challenges, the rematch with a friend, the free draft and the Daily streak shield.
// After the six animated frames come the season frames, counted from the newest set of
// src/data/patronSeasonFrames.json. The Weekend League Pix is a website line only: the
// store apps show no Pix and no R$ (src/weekendLeague.ts, weekendChampionPix). The line names no
// amount: the Pix changes with the edition and with the tier of the champion. The monthly gift line
// (migration 0219) sits right after the titles and is a website line too: the store apps show no gift
// (the one switch of src/patronGift.ts, read here as it is).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeSeason7, SEASON_7_EVE, setCreateLockClock } from './season7'

const state = vi.hoisted(() => ({ native: false }))
vi.mock('../src/native', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/native')>(),
  isNativeExperience: () => state.native,
}))

import { CLUB_ENTRANCES } from '../src/clubIdentity'
import { entranceLabels, entranceSectionLabel } from '../src/clubEntrance'
import { clubTitle } from '../src/clubTitle'
import { getLang, setLang, type Lang } from '../src/i18n'
import { membershipCostCopy, patronFrameNames, patronPerks } from '../src/membershipPerks'
import { multiplayerCompetitionLabel } from '../src/multiplayer'
import { MULTIPLAYER_LEAGUE_MEMBERS_PER_LEAGUE } from '../src/multiplayerLeagues'
import { weekendChampionPix } from '../src/weekendLeague'
import { weekendLeagueName } from '../src/weekendLeagueName'

const LANGS: Lang[] = ['pt', 'en', 'es']
const WEARABLE = ['crest', 'kits', 'stadium', 'entrance']
const BENEFITS = [...WEARABLE, 'leagues', 'career-stats', 'daily-archive', 'daily-rematch', 'free-draft', 'streak-shield', 'patron-frames', 'season-frames', 'free-loadout', 'badge', 'titles', 'monthly-gift', 'hd-card', 'weekend-pix']
// The two lines of the website only: the apps show no gift and no Pix (App Store 3.1.1 and 5.3).
const WEBSITE_ONLY = ['monthly-gift', 'weekend-pix']

function perkText(id: string): string | undefined {
  return patronPerks().find((perk) => perk.id === id)?.text
}

let original: Lang
beforeEach(async () => {
  original = getLang()
  state.native = false
  setLang('pt')
  // The eve of season 7: no launch lock on a room that exists, so the list has no room line. In
  // season 7 it gains one (tests/libertadores-member-cup.test.tsx).
  await closeSeason7()
  await setCreateLockClock(SEASON_7_EVE)
})
afterEach(async () => {
  setLang(original)
  await setCreateLockClock(null)
})

describe('Patrono perks', () => {
  it('lists eighteen benefits after "everything the Member gets", crest, kit, stadium and entrance first', () => {
    const ids = patronPerks().map((perk) => perk.id)
    expect(ids).toEqual(['all-member', ...BENEFITS])
    expect(ids.slice(1, 5)).toEqual(WEARABLE)
    // The career statistics screen comes right after the private league, then the archive of past
    // Daily Challenges, the rematch with a friend and the free draft.
    expect(ids.slice(5, 12)).toEqual(['leagues', 'career-stats', 'daily-archive', 'daily-rematch', 'free-draft', 'streak-shield', 'patron-frames'])
    expect(new Set(ids).size).toBe(19)
  })

  it('reads the seats of the private league from the league limits', () => {
    for (const lang of LANGS) {
      setLang(lang)
      expect(perkText('leagues'), lang).toContain(String(MULTIPLAYER_LEAGUE_MEMBERS_PER_LEAGUE))
    }
  })

  it.each([
    ['pt', [
      'Tudo que o Membro tem',
      'Escudo e cores do seu clube na sala, no placar e no perfil',
      'Uniforme do clube: modelo da camisa e cores à sua escolha',
      'Estádio próprio: nome e gramado na transmissão quando você é o mandante',
      'Entrada na sala, 8 à escolha: apito, sinalizador, bandeirão, fogos, papel picado, mosaico, bateria ou refletores',
      'Liga privada de 100 vagas: você cria, os amigos entram grátis',
      'Estatísticas de carreira: aproveitamento por competição, melhores drafts, títulos e confrontos',
      'Arquivo de Desafios: jogue qualquer Desafio do Dia antigo, sem ranking',
      'Revanche com um amigo: desafie um amigo no draft do seu Desafio do Dia, com o resultado só entre vocês',
      'Draft livre (treino): monte qualquer time, sem sorteio, e simule',
      'Proteção da sequência: 1 dia por semana sem perder a sequência do Desafio do Dia',
      '6 molduras animadas exclusivas: Aurora Real, Maré Profunda, Prisma Neon, Brasa Viva, Relva Dourada, Eclipse de Prata',
      'Molduras exclusivas de cada temporada, pra colecionar: 3 novas na temporada 7',
      'Moldura livre + medalha livre no perfil',
      'Selo PATRONO ao lado do seu nick',
      'Títulos Lenda e Fundador no seu card',
      'Todo mês, 1 mês de Membro pra presentear um amigo',
      'Card da campanha em alta qualidade e sem marca d\'água, pra compartilhar',
      'Prêmio em Pix na Liga do Fim de Semana',
    ]],
    ['en', [
      'Everything the Member gets',
      'Your club crest and colors in rooms, on scoreboards and on your profile',
      'Club kit: pick the shirt design and its colors',
      'Your own stadium: its name and pitch in the broadcast when you play at home',
      'Room entrance, 8 to choose from: whistle, flare, banner, fireworks, confetti, tifo, drums or floodlights',
      'A private league with 100 spots: you create it, friends join free',
      'Career stats: points won per competition, best drafts, titles and head-to-heads',
      'Challenge archive: play any past Daily Challenge, no ranking',
      'Rematch with a friend: challenge a friend on your Daily Challenge draft, with the result between the two of you',
      'Free draft (practice): build any team, no draw, and simulate',
      'Streak shield: miss 1 day a week and keep your Daily Challenge streak',
      '6 exclusive animated frames: <frames>',
      'Exclusive frames every season, to collect: 3 new in season 7',
      'Free frame + free medal on your profile',
      'PATRON badge next to your nickname',
      'Legend and Founder titles on your card',
      'Every month, 1 month of Member to gift a friend',
      'Campaign card in high quality with no watermark, ready to share',
      'Pix prize in the Weekend League',
    ]],
    ['es', [
      'Todo lo que tiene el Miembro',
      'Escudo y colores de tu club en la sala, el marcador y el perfil',
      'Uniforme del club: elige el modelo de la camiseta y sus colores',
      'Estadio propio: nombre y césped en la transmisión cuando juegas de local',
      'Entrada a la sala, 8 para elegir: silbato, bengala, bandera, fuegos, papelitos, mosaico, bombos o reflectores',
      'Liga privada de 100 lugares: tú la creas, los amigos entran gratis',
      'Estadísticas de carrera: rendimiento por competición, mejores drafts, títulos y enfrentamientos',
      'Archivo de Desafíos: juega cualquier Desafío del Día anterior, sin ranking',
      'Revancha con un amigo: reta a un amigo en el draft de tu Desafío del Día, con el resultado solo entre ustedes',
      'Draft libre (práctica): arma cualquier equipo, sin sorteo, y simula',
      'Protección de racha: 1 día por semana sin perder tu racha del Desafío del Día',
      '6 marcos animados exclusivos: <frames>',
      'Marcos exclusivos de cada temporada, para coleccionar: 3 nuevos en la temporada 7',
      'Marco libre + medalla libre en el perfil',
      'Sello PATRONO junto a tu nick',
      'Títulos Leyenda y Fundador en tu tarjeta',
      'Cada mes, 1 mes de Miembro para regalar a un amigo',
      'Tarjeta de la campaña en alta calidad y sin marca de agua, para compartir',
      'Premio por Pix en la Liga del Fin de Semana',
    ]],
  ] as const)('prints its own text in %s', (lang, expected) => {
    setLang(lang)
    // <frames>: the six frame names of the player page in that language.
    expect(patronPerks().map((perk) => perk.text)).toEqual(expected.map((text) => text.replace('<frames>', patronFrameNames())))
  })

  it('keeps the Weekend League Pix, the monthly gift and any price out of the store apps', () => {
    state.native = true
    expect(weekendChampionPix(null)).toBeNull()
    for (const lang of LANGS) {
      setLang(lang)
      const perks = patronPerks()
      expect(perks.map((perk) => perk.id)).toEqual(['all-member', ...BENEFITS.filter((id) => !WEBSITE_ONLY.includes(id))])
      expect(perks.map((perk) => perk.text).join('\n')).not.toMatch(/R\$|pix|presente|gift|regal/i)
      expect(membershipCostCopy()).not.toMatch(/R\$|pix/i)
    }
  })

  it('promises a Pix in the Weekend League without an amount, which changes with the edition and the tier', () => {
    for (const lang of LANGS) {
      setLang(lang)
      const text = perkText('weekend-pix') ?? ''
      expect(text).toMatch(/Pix/)
      expect(text.endsWith(weekendLeagueName())).toBe(true)
      expect(text).not.toMatch(/R\$|\d/)
    }
  })

  it('calls the Weekend League by the name the multiplayer screens give it', () => {
    for (const lang of LANGS) {
      setLang(lang)
      expect(weekendLeagueName()).toBe(multiplayerCompetitionLabel('weekend'))
    }
  })

  it('names every entrance as the profile customizer does', () => {
    const or = { pt: 'ou', en: 'or', es: 'o' }
    const choose = { pt: 'à escolha', en: 'to choose from', es: 'para elegir' }
    for (const lang of LANGS) {
      setLang(lang)
      // The customizer prints `entranceLabels()` in the order of CLUB_ENTRANCES; "none" is no entrance.
      const labels = entranceLabels()
      expect(labels).toHaveLength(CLUB_ENTRANCES.length)
      expect(CLUB_ENTRANCES[0]).toBe('none')
      const names = labels.slice(1).map((name) => name.toLowerCase())
      expect(names).toHaveLength(8)
      expect(perkText('entrance')).toBe(`${entranceSectionLabel()}, ${names.length} ${choose[lang]}: ${names.slice(0, -1).join(', ')} ${or[lang]} ${names[names.length - 1]}`)
    }
    setLang('pt')
    expect(entranceLabels()).toEqual(['Nenhuma', 'Apito', 'Sinalizador', 'Bandeirão', 'Fogos', 'Papel picado', 'Mosaico', 'Bateria', 'Refletores'])
  })

  it('puts the monthly gift right after the titles on the website, and leaves it out of the store apps', () => {
    const ids = patronPerks().map((perk) => perk.id)
    expect(ids[ids.indexOf('titles') + 1]).toBe('monthly-gift')
    // Gifts are a website thing (App Store 3.1.1): the apps list the tier without this line.
    state.native = true
    for (const lang of LANGS) {
      setLang(lang)
      const native = patronPerks().map((perk) => perk.id)
      expect(native).not.toContain('monthly-gift')
      // The headline card line follows the gift on the website, so in the apps it follows the titles.
      expect(native[native.indexOf('titles') + 1]).toBe('hd-card')
    }
  })

  it('names the two Patrono titles as the player card does', () => {
    for (const lang of LANGS) {
      setLang(lang)
      expect(perkText('titles')).toContain(clubTitle('legend'))
      expect(perkText('titles')).toContain(clubTitle('founder'))
    }
    setLang('es')
    expect([clubTitle('legend'), clubTitle('founder')]).toEqual(['Leyenda', 'Fundador'])
  })
})

describe('the cost paragraph of the plans page', () => {
  it.each([
    ['pt', 'identidade, não vantagem: escudo e estádio do seu clube, entrada na sala, molduras animadas e o selo PATRONO.'],
    ['en', 'identity, not advantage: your club crest and stadium, a room entrance, animated frames and the PATRON badge.'],
    ['es', 'identidad, no ventaja: escudo y estadio de tu club, entrada a la sala, marcos animados y el sello PATRONO.'],
  ] as const)('ends with what the Patrono wears, in %s', (lang, ending) => {
    setLang(lang)
    expect(membershipCostCopy().endsWith(ending)).toBe(true)
  })
})

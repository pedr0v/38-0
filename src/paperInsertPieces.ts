import type { Lang } from './i18n'

// What a paper insert of the website shows with `paper_insert_estalo` on: the member call or
// Estalo, half and half, and then one of the pieces of that side. Each piece exists in every format
// and language, in public/paper-insert/.

// The word of each format in the file names. Blocklists match an address with a size in it.
const FORMAT_FILES = {
  '970x250': 'painel',
  '970x90': 'longa',
  '728x90': 'faixa',
  '320x100': 'mini',
  '300x250': 'quadro',
  '300x600': 'coluna',
} as const

export type InsertFormat = keyof typeof FORMAT_FILES
export const INSERT_FORMATS = Object.keys(FORMAT_FILES) as InsertFormat[]

export interface InsertPiece {
  id: string
  side: 'member' | 'estalo'
  /** An animated piece also has a still of its last frame, for a visitor who asked for less motion. */
  animated: boolean
  /** What the image says: the name of its link or button. */
  name: Readonly<Record<Lang, string>>
}

const estalo = (id: string, animated: boolean, pt: string, en: string, es: string): InsertPiece => ({
  id: `estalo-${id}`,
  side: 'estalo',
  animated,
  name: {
    pt: `Estalo: ${pt} Grátis para começar`,
    en: `Estalo: ${en} Free to start`,
    es: `Estalo: ${es} Gratis para empezar`,
  },
})
const trick = (id: string, sum: string) => estalo(`truque-${id}`, true, `${sum}.`, `${sum}.`, `${sum}.`)
const member = (id: string, pt: string, en: string, es: string): InsertPiece => ({
  id: `membro-${id}`,
  side: 'member',
  animated: false,
  name: { pt: `Vire membro do 38-0. ${pt}`, en: `Become a 38-0 member. ${en}`, es: `Hazte miembro de 38-0. ${es}` },
})

export const INSERT_PIECES: readonly InsertPiece[] = [
  member('placar',
    'Zero anúncios, do sorteio ao apito final.',
    'Zero ads, from the draft to the final whistle.',
    'Cero anuncios, del sorteo al pitazo final.'),
  member('sorteio',
    '+1 sorteio em todo draft e 2 chances no Desafio do Dia.',
    '+1 re-roll in every draft and 2 Daily Challenge attempts.',
    '+1 sorteo en cada draft y 2 intentos en el Desafío del Día.'),
  estalo('desafio', false, '35 × 35. Dá para fazer de cabeça.', '35 × 35. You can do it in your head.', '35 × 35. Se puede hacer de cabeza.'),
  estalo('lagartixa', false, 'conta de cabeça num estalo.', 'mental math in a snap.', 'cálculo mental en un chasquido.'),
  estalo('relogio', false, '47 + 8. Jogue contra o relógio.', '47 + 8. Play against the clock.', '47 + 8. Juega contra el reloj.'),
  trick('26', '26 × 5 = 130'),
  trick('35', '35 × 35 = 1225'),
  trick('43', '43 × 47 = 2021'),
]

/** Draws the side, then a piece of it. One draw per mount decides what the insert shows. */
export function drawPiece(random: () => number = Math.random): InsertPiece {
  const side = random() < 0.5 ? 'member' : 'estalo'
  const pieces = INSERT_PIECES.filter((piece) => piece.side === side)
  return pieces[Math.floor(random() * pieces.length)]
}

export function pieceImage(piece: InsertPiece, format: InsertFormat, lang: Lang, still = false): string {
  return `/paper-insert/${lang}/${piece.id}-${lang}-${FORMAT_FILES[format]}${still ? '-parado' : ''}.webp`
}

export function insertFormatSize(format: InsertFormat): { width: number; height: number } {
  const [width, height] = format.split('x').map(Number)
  return { width, height }
}

/** The format of a slot that has no fixed size, by the width of the slot. `tall`: 250px high where it fits. */
export function insertFormatForWidth(width: number, tall = false): InsertFormat {
  if (width >= 970) return tall ? '970x250' : '970x90'
  return width >= 728 ? '728x90' : '320x100'
}

export function insertFormatOfSize(size: { width: number; height: number }): InsertFormat {
  const name = `${size.width}x${size.height}`
  return INSERT_FORMATS.find((format) => format === name) ?? insertFormatForWidth(size.width)
}

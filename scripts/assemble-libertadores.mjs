// Assemble Libertadores squad JSON files from the sourcing-workflow output format.
//
// Input (a JSON file passed as argv[2]) is an array of squads shaped like the
// research workflow returns them:
//   { club, year, shortName, colorPrimary, colorSecondary,
//     titlePt/En/Es, curiosityPt/En/Es, titleType?, artilheiro?, players: [{name, pos, star?}] }
// `pos` is a single Brazilian-convention code (GOL/LD/ZAG/LE/VOL/MEI/PD/PE/CA);
// `star` flags a marquee player; `artilheiro` is the top-scorer's NAME.
//
// Output: one src/data/squads/libertadores/<year>-<club-slug>-lib.json per squad,
// matching the existing hand-built files exactly:
//   stars get descending overalls max(81, 86-i); non-stars max(67, 75-i);
//   the artilheiro is bumped to >=81; the 11 highest overalls are `titular`, the rest `reserva`.
//
// Usage: node scripts/assemble-libertadores.mjs path/to/squads.json
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'data', 'squads', 'libertadores')

// Strip accents + lowercase + hyphenate, matching the existing file names (e.g. "Estudiantes de La Plata"
// -> "estudiantes-de-la-plata", "Atlético Nacional" -> "atletico-nacional").
const slug = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

const norm = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()

// Strength curve per club-stature tier (S=giant … C=zebra), so giants and minnows separate in the
// draft pots instead of all sitting at one rating. XI averages land ~86 (S) down to ~74 (C), the same
// scale as the Brasileirão pool the Libertadores draw merges in. `src.tier` defaults to 'B'.
const CURVE = {
  S: { star: (i) => Math.max(84, 90 - i), non: (i) => Math.max(72, 80 - i), art: 85 },
  A: { star: (i) => Math.max(81, 87 - i), non: (i) => Math.max(69, 77 - i), art: 82 },
  B: { star: (i) => Math.max(78, 84 - i), non: (i) => Math.max(66, 74 - i), art: 80 },
  C: { star: (i) => Math.max(75, 81 - i), non: (i) => Math.max(63, 71 - i), art: 77 },
}

function assemble(src) {
  const isArt = (name) => src.artilheiro && norm(name) === norm(src.artilheiro)
  const c = CURVE[src.tier] ?? CURVE.B
  let si = 0 // star index
  let ni = 0 // non-star index
  const players = src.players.map((p) => {
    const star = !!p.star
    let overall = star ? c.star(si++) : c.non(ni++)
    if (isArt(p.name)) overall = Math.max(overall, c.art)
    return { name: p.name, pos: [p.pos], overall, _art: isArt(p.name) }
  })
  // Top 11 overalls play; everyone else is a reserve. Ties keep source order (stable sort).
  const ranked = [...players].sort((a, b) => b.overall - a.overall)
  const starters = new Set(ranked.slice(0, 11).map((p) => p))
  const out = players.map((p) => ({
    name: p.name,
    pos: p.pos,
    overall: p.overall,
    facts: {
      role: starters.has(p) ? 'titular' : 'reserva',
      bolaDeOuro: false,
      bolaDePrata: false,
      artilheiro: p._art,
      selecao: 'nenhum',
      legado: '',
    },
  }))
  return {
    id: `${src.year}-${slug(src.club)}-lib`,
    year: src.year,
    club: src.club,
    shortName: src.shortName,
    title: { pt: src.titlePt, en: src.titleEn, es: src.titleEs },
    titleType: src.titleType ?? 'libertadores',
    league: 'libertadores',
    colors: { primary: src.colorPrimary, secondary: src.colorSecondary },
    curiosity: { pt: src.curiosityPt, en: src.curiosityEn, es: src.curiosityEs },
    players: out,
  }
}

const input = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const list = Array.isArray(input) ? input : (input.result?.all ?? input.all ?? [])
if (!list.length) { console.error('No squads found in input'); process.exit(1) }
for (const src of list) {
  const squad = assemble(src)
  const file = join(OUT_DIR, `${squad.id}.json`)
  writeFileSync(file, JSON.stringify(squad, null, 2) + '\n')
  console.log(`wrote ${squad.id}.json  (${squad.players.length} players)`)
}
console.log(`\n${list.length} squad(s) assembled into ${OUT_DIR}`)

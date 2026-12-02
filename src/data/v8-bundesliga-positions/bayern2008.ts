import type { Pos } from '../types'

// Bayern 2007/08, not 2008/09. See docs/bundesliga-effective-positions.md for the
// dated match sheets, why the nominal positions of B aren't enough, and the natural XI.
export const BAYERN_2008_POSITIONS: Readonly<Partial<Record<string, Pos[]>>> = {
  'Philipp Lahm': ['LE', 'LD'],
  'Zé Roberto': ['VOL'],
  'Mark van Bommel': ['VOL'],
  'Bastian Schweinsteiger': ['PE', 'PD'],
  'Franck Ribéry': ['PE', 'MEI'],
  'Lukas Podolski': ['CA', 'PE'],
}

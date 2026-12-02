import type { PluginOption } from 'vite'

import { parseGeneratedChampionsPool } from './vite.squad-language-pools'

const CHAMPIONS_MODULE = '/src/data/squadsData.champions.ts'

// Test runs only. src/data/squadsData.champions.ts is one array literal of 69,000 lines, and Vite
// builds the syntax tree of a module to serve it to a test worker. For that file the tree cost the
// Vitest main process about 330 MB and 0.7 s in every run that reads the Champions pool, which is
// every file that imports tests/harness.ts or src/data/squads.ts. Served as one JSON string, the same
// squads cost a string literal. The array is read by the parser the build uses for this file.
export function championsPoolAsJson(): PluginOption {
  return {
    name: 'champions-pool-as-json',
    enforce: 'pre',
    transform(code, id) {
      const modulePath = id.split('?', 1)[0]
      if (!modulePath.endsWith(CHAMPIONS_MODULE)) return null
      const json = JSON.stringify(parseGeneratedChampionsPool(code, modulePath))
      return { code: `export const SQUADS = JSON.parse(${JSON.stringify(json)})\n`, map: { mappings: '' } }
    },
  }
}

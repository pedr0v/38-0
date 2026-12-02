// Stands in for postgres.js when the real entry point of scripts/mp-refactor/standings-compare.ts
// runs under Deno in tests/mp-standings-compare-diagnostic.test.ts: the import map
// tests/deno/standings-compare-import-map.json points the postgres.js URL here. It never opens a
// connection: the "database" is the JSON scenario of FAKE_PG_SCENARIO (tests/mpStandingsCompareFixture.ts),
// and every statement that writes is appended, one JSON line each, to FAKE_PG_WRITES.
import { fakeSql, type FakeScenario } from '../mpStandingsCompareFixture.ts'

/** Called as postgres(url, options); neither is read. */
export default function postgres() {
  const scenario = JSON.parse(Deno.readTextFileSync(Deno.env.get('FAKE_PG_SCENARIO') ?? '')) as FakeScenario
  const writesFile = Deno.env.get('FAKE_PG_WRITES') ?? ''
  return fakeSql(scenario, [], (write) => Deno.writeTextFileSync(writesFile, `${JSON.stringify(write)}\n`, { append: true }))
}

# Fixtures of tests/staged-squads.test.ts

`root/` is a small fake repository root: its own `data-staging/`, `data-sources/`, live chunks under
`src/data/squads/` and a stand-in for `src/data/squadsData.champions.ts`. The test copies it to a temp
directory, breaks one thing and checks that the validator names it.

Every club and player here is fake on purpose ("Fixture Player 01"). This is test data, never game data:
nothing under this directory may be copied into `data-staging/` or `src/data/squads/`.

- `data-staging/fixtureliga/`: a pool of a new chunk (league not in the `League` union yet), one squad with a
  Wikipedia source and one with another source, display names that differ from the source and one name override.
- `data-staging/english/`: a pool of a live chunk. `1970-fixture-albion` replaces the live squad and keeps
  "Fixture Player 14", who is not in the new source; `1975-fixture-dynamo` is new.
- `src/data/homonyms.json`, `src/data/playerAliases.json`: stand-ins for the draft identity maps. They name the
  replaced `1970-fixture-albion` three times (a group of "fixture player 14", an alias of "fixture player 13", an
  alias that points to "Fixture Player 03"), all players the staged squad keeps.
- `src/data/squads/english/`: the rating reference. The means of the 11 highest overalls are 72, 70 and 80.

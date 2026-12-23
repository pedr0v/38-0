// Temporary rollout bridge for multiplayer engine content that is additive for legacy modes.
//
// Keep this list deliberately narrow. It lets the production client/function cross the deploy
// window without treating the immediately previous bundle as content drift. Remove an entry once
// the corresponding client build is no longer active in the wild.
export const MULTIPLAYER_ROLLOUT_ENGINE_FINGERPRINTS = [
  '4b540e7aca360a0adfd549b6ff59c32ba83424c073504afc81457d65665536ce',
  '79eaaf184c7b3614cec20b74f3e0f61578338ecdb262fc5efa55d68dd4234699',
  'a7e4d6afb9d592c2167092f0a82c5a0c1437f3c3a9df4edaab4ccac867acd4a2',
  // Native competition naming changes presentation only; installed clients remain compatible.
  '689cafa007d8a738eda66dd0878833dbf445388a7e7a286cfc5d114c91975ee5',
  '313c29bac89d42b09fe3d082d0d91945e38b68a7e29245001ace9bb23449bbf6',
  // 16-seat Weekend group rooms are additive: other rooms play as before. enter_weekend gates
  // the new rooms with weekendGroups, so the previous client cannot join one.
  'eddb3eaa831e9e9d14483a5d897108731f9c8a68c3cf0ef3160f88b0b940f4ba',
  // Weekend rotation rooms (drawn draft/pool and format) are additive: rooms without the draw play
  // as before. enter_weekend gates them with weekendRotation, so the previous client cannot join one.
  '769f763a664d99ef37636c518af89a45f97fd06f15ffa288c9814cbac59e8b05',
  // Squad curiosity text fixes change presentation only: replay pools drop `curiosity`, so
  // installed clients simulate exactly as before.
  'cab6f8a28803da5e626373a01d26a9fb996e823359c3ba189462399e26cffee4',
  // A player's `facts.legado` text fix is presentation only too: the replay pools and drafted
  // rosters carry it for display, but no draw, rating or simulation step reads it.
  'c91092c90140a4f2f5fba48c272145b3a0d80c621398fcc4b317a0eda97f7735',
  // Another squad curiosity text fix (2022 Cruzeiro, Série B): presentation only, as above.
  '25853c442243de91e28e5796fe27a5ee969053f7b7d5f3e9f2f8e32067b44fc8',
  // The league table (src/engine/leagues.ts) moves the per-league branches into one table with the
  // same values: every replay pool and every seeded campaign plays exactly as before.
  '4de0a79979027f4676c8bbc7991285042767c8580af616850b936034c8acdbe0',
  // The engine v7 build. Engine v8 ships ahead of its start and plays v7 until then with v7's own
  // squads, identity map and live draft stars (src/data/squadEditions.ts; its v7 replay pools are byte
  // for byte the v7 build's), so a v7 tab keeps playing rooms until v8 starts. From then on the
  // server stamps engineVersion 8 and that client is behind before the fingerprint is looked at.
  'eda4860a8db4953c8b1ac4e8ec8c06d7e4b1c56d550d6a6486038ba4668d2889',
  // The build of 20/11 (website and OTA until 25/11, and the store binary 1.0.3 (8), built from that
  // live tree). Two additive changes came after it: a squad text reference with no squad behind it
  // shows a neutral text instead of throwing (presentation only: no draw, rating, replay pool or
  // simulation step reads squad text), and the draft trace learned the move of a signed player
  // (`['s', from, to]`, src/engine/draftSwap.ts), which that client never writes; a trace without
  // it replays as before, to the same XI and the same matches.
  '37559ceaac5d2de813642b071b6f0c3546446bd9a2834946c2c954fce1f1c9c3',
  // The build of 25/11 (website and the OTA of the apps): the same squad text fallback, still
  // without the move op. Its trace never carries `s`, so it replays as before and its tabs and
  // apps keep playing rooms until they update.
  'ec7bf5dba25d29743472b8ecff2e575e19cd72c4455e04e20f8dce69e2c540cb',
  // The #355 build still reads A; private B rooms require the current fingerprint separately.
  '1ea98622d4de8d521d6cc6f198763a4609dbab1c8037330c73eb958ff3aec4a3',
  // The #357 build (site and OTA of 30/11) reads A and B. Revision C is additive for both: that
  // build replays A and B rooms as before, and a C room refuses it by capability (catalogRevisionCapabilities).
  'fb31fed7b3f1e28152ba67d45f12d532516ac8d3d5897dc0bd32710ab0fcf597',
  // The #359 build (C readers, site and OTA of 01/12) reads A, B and C. Revision D is additive for
  // all three: that build replays A, B and C rooms as before, and a D room refuses it by capability.
  'ac97336dd2d7c26d3725f537a84966e9dd477d35ba908511b81cd2e1d1cf96d5',
  // D readers keep the same A–D pools and rules. This bridge does not grant E capability.
  '339b33ab03b624f6437b37e7cb394a7ccb4f3d98a1f7434f8d9a7376da3b7c20',
  // The build of main at c73472f. The lint cleanup after it only adds type arguments, drops an
  // unused parameter, adds an empty default and turns two never-reassigned `let` into `const` in the
  // engine graph's sources: the code it runs is the same, so that client replays and plays every
  // room as before.
  '357ff84a65b0bf6f944f65410134ae7a83d2f3178a26727a710944e0e8811077',
  // The build of main at db15858. After it only the Daily verifier counts re-rolls another way
  // (src/engine/dailyReplay.ts), which no room runs: that client plays every room as before.
  '6d244caeb8d2d35d807c21b825b45a20d2fc84f1a4e53536145ecce43dfc8abd',
  // The build of main at 256ba2f. After it only a Daily campaign changes: the seed of its matches and
  // the order of its XI read the final line-up (src/engine/dailyReplay.ts), which no room uses: that
  // client plays every room as before.
  '841decc0a2138936265dff25c6c500d4adabe643c06c5b874de7cb8e251ac7a9',
  // The build of main at 9841dea. After it only the displayed name of the Champions league phase
  // changes (src/engine/season.ts), which no room reads: that client plays every room as before.
  '913e1feca8b227e73be730c21ab57ce2af47505e619e1c9e0333ba9846c0aaf9',
  // The build of main at 1950d16. After it only the displayed names of ten national teams change
  // (src/i18n.ts), which no draw, rating or simulation step reads: that client plays every room as before.
  '095bcaa1626b49973558e94375ba593c78c9fb1c528ccc57c49e64fb8928615b',
] as const

export function multiplayerRolloutFingerprintCompatible(fingerprint: unknown): fingerprint is string {
  return typeof fingerprint === 'string'
    && MULTIPLAYER_ROLLOUT_ENGINE_FINGERPRINTS.some((candidate) => candidate === fingerprint)
}

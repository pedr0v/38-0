// One award key per medal frame look, for the checks that walk every frame: the glyph contrast of
// the medal discs (scripts/check-medal-glyph-contrast.mjs, tests/medal-glyph-contrast.test.tsx).
// Seasons 1-4 of the division frames share the same classes, so Season 4 stands for them; Seasons 5
// and 6 have their own art. Arena and passport frames repeat their palette every four seasons, and Season 3
// has its own stripes. The Passport miles frames (pass_s<N>_<metal>, from Season 7 on) wear the
// passport palettes with their own metals: Seasons 7 and 8 are palettes 3 and 4. A new frame family
// needs its keys here. The Patrono season frames come from their data
// (src/data/patronSeasonFrames.json), so a new season joins by itself.
import { frames as patronSeasonFrames, readData as readPatronSeasonFrames } from './patron-season-frames.mjs'

const seriesKeys = (season) => ['a', 'b', 'c', 'd'].flatMap((letter) => ['champion', 'runner_up', { a: 'g4', b: 'g4', c: 'g6', d: 'g8' }[letter], 'participant', 'relegated']
  .filter((tier) => !(letter === 'd' && tier === 'relegated'))
  .map((tier) => `series_s${season}_${letter}_${tier}`))

export const MEDAL_FRAME_KEYS = [
  ...['champion', 'runner_up', 'third_place', 'fourth_place', 'fifth_place', 'top_10', 'top_100', 'participant'].map((tier) => `v3_${tier}`),
  ...[1, 2, 3, 4].flatMap((season) => ['champion', 'runner_up', 'third_place'].map((tier) => `arena_${tier}_s${season}_a1`)),
  ...[1, 2, 3, 4].flatMap((season) => ['champion', 'runner_up', 'third_place', 'fourth_place', 'fifth_place', 'top_10'].map((tier) => `arena_season_s${season}_${tier}`)),
  ...[1, 2, 3, 4].flatMap((season) => ['champion', 'runner_up', 'third_place', 'fourth_place', 'fifth_place', 'top_10', 'top_25', 'top_50', 'top_100', 'participant'].map((tier) => `passport_s${season}_${tier}`)),
  'preseason_champion',
  'weekend_champion',
  // FDS #1 to #8 have their own palette; 010 stands for every edition without one (the default palette).
  ...['001', '002', '003', '004', '005', '006', '007', '008', '010'].flatMap((edition) => ['champion', 'participant'].map((tier) => `weekend_${edition}_${tier}`)),
  ...seriesKeys(4),
  ...seriesKeys(5),
  ...seriesKeys(6),
  ...patronSeasonFrames(readPatronSeasonFrames()).map((frame) => frame.key),
  ...[7, 8].flatMap((season) => ['bronze', 'silver', 'gold'].map((metal) => `pass_s${season}_${metal}`)),
]

// Emoji glyphs (🏆, ⚽, 5️⃣...) paint in their own colours, so the contrast checks skip them.
export const isEmojiGlyph = (glyph) => /\p{Emoji_Presentation}|\uFE0F/u.test(glyph)

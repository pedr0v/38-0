import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const goalMinutes = [16, 18, 25, 28, 48]
export const scoreChanges = [0, ...goalMinutes].map((minute, goals) => ({
  score: `0 × ${goals}`,
  clock: `${minute}′`,
}))

export function publicEvidence(fixture) {
  const digest = createHash('sha256').update(fixture).digest('hex')
  assert.equal(digest, '729a128c5e02d1e34cfeefd78310d6028d1ca21da375c8370a7e780839f9f7d9', 'Fixture changed')
  return {
    fixtureDigest: digest,
    mode: 'solo manager',
    seed: 21,
    home: 'TEST XI',
    away: 'Manchester City',
    formation: '4-3-3',
    tactic: 'balanced',
    camera: 'default',
    speed: 'normal',
    finalScore: [0, 5],
    goalMinutes,
  }
}

function boundedFile(directory, name, maxBytes) {
  const path = join(directory, name)
  const stat = lstatSync(path)
  assert.ok(stat.isFile() && stat.size > 0 && stat.size <= maxBytes, `Invalid ${name}`)
  return path
}

function validateEvidence(directory, fixturePath) {
  const metadata = boundedFile(directory, 'evidence.json', 2048)
  const expected = JSON.stringify(publicEvidence(readFileSync(fixturePath)), null, 2) + '\n'
  assert.ok(readFileSync(metadata, 'utf8') === expected, 'Metadata differs from the approved fixture fields')

  const video = boundedFile(directory, 'manager-solo.webm', 100 * 1024 * 1024)
  const { streams, format, chapters } = JSON.parse(execFileSync('ffprobe', [
    '-v', 'error', '-protocol_whitelist', 'file', '-f', 'matroska',
    '-show_chapters', '-show_entries',
    'stream=codec_type,codec_name,width,height:stream_tags:format=duration:format_tags',
    '-of', 'json', video,
  ], { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'ignore'] }))
  assert.equal(streams.length, 1, 'Expected one video stream')
  assert.deepEqual(chapters, [], 'Unexpected video chapters')
  const { tags, ...stream } = streams[0]
  assert.deepEqual(stream, { codec_name: 'vp8', codec_type: 'video', width: 1440, height: 1080 })
  assert.deepEqual(Object.keys(tags).sort(), ['DURATION', 'ENCODER'])
  assert.match(tags.DURATION, /^00:[0-5][0-9]:[0-5][0-9]\.[0-9]{9}$/)
  assert.match(tags.ENCODER, /^Lavc[0-9.]+ libvpx$/)
  assert.deepEqual(Object.keys(format.tags), ['ENCODER'])
  assert.match(format.tags.ENCODER, /^Lavf[0-9.]+$/)
  const duration = Number(format.duration)
  assert.ok(Number.isFinite(duration) && duration >= 30 && duration <= 240, 'Unexpected recording duration')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  validateEvidence(...process.argv.slice(2))
}

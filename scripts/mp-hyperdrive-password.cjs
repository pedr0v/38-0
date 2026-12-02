// Preloaded (`node --require`) into the wrangler process that `npm run mp:hyperdrive` starts.
// It reads the database password from the file named in MP_HYPERDRIVE_PASSWORD_FILE and hands it
// to wrangler as `--origin-password` inside the process only, so the password never sits in the
// command line of any process (`ps` shows it to every user of the machine), in the shell history,
// in the environment or in a log. Wrangler reads `process.argv` after this file runs.
'use strict'

const { readFileSync } = require('node:fs')

const path = process.env.MP_HYPERDRIVE_PASSWORD_FILE
delete process.env.MP_HYPERDRIVE_PASSWORD_FILE
if (!path) {
  console.error('MP_HYPERDRIVE_PASSWORD_FILE is not set. Run this through npm run mp:hyperdrive.')
  process.exit(1)
}
const password = readFileSync(path, 'utf8').replace(/\r?\n$/, '')
if (password === '') {
  // Only a line break: say so here, before wrangler, and print nothing of the file.
  console.error('The password file is empty (it holds only a line break).')
  process.exit(1)
}
process.argv.push(`--origin-password=${password}`)

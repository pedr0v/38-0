#!/usr/bin/env node
// Writes the SQL side of the name filter into a migration, between the two marker lines:
//
//   node scripts/name-filter-sql.mjs                      print the block
//   node scripts/name-filter-sql.mjs --write <migration>  replace the block of that file
//
// A change to the lists of supabase/functions/_shared/nameFilter.ts needs a new migration with a
// new block (the functions are `create or replace`): copy the two marker lines into it and run
// --write. tests/name-filter.test.ts fails until the latest block matches the module.
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { NAME_FILTER_SQL_BEGIN, NAME_FILTER_SQL_END, nameFilterSql, nameFilterSqlBlock } from './nameFilterSql.mjs'

const filter = await import('../supabase/functions/_shared/nameFilter.ts')
const block = nameFilterSql(filter)
const writeIndex = process.argv.indexOf('--write')

if (writeIndex < 0) {
  console.log(block)
} else {
  const target = process.argv[writeIndex + 1]
  if (!target) throw new Error('--write needs the path of a migration')
  const path = resolve(process.cwd(), target)
  const text = readFileSync(path, 'utf8')
  const current = nameFilterSqlBlock(text)
  if (current == null) {
    throw new Error(`${target} has no "${NAME_FILTER_SQL_BEGIN}" ... "${NAME_FILTER_SQL_END}" lines`)
  }
  if (current === block) {
    console.log(`${target} is up to date.`)
  } else {
    writeFileSync(path, text.replace(current, () => block))
    console.log(`Wrote the name filter block of ${target}.`)
  }
}

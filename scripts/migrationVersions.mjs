// The version of a migration, as the Supabase CLI reads it from the file name.
//
// `supabase db push` takes the digits before the first "_" of `<version>_<name>.sql` as the version
// and records it in supabase_migrations.schema_migrations, where it is the primary key. Two files
// with one version (two pull requests that each took the next number) merge without a git conflict,
// and db:verify applies both, because it goes by file name. The push then runs the statements of the
// second file and fails on the duplicate key when it records the version: that file stays applied
// and unrecorded, and nothing after it runs. `db push --dry-run` lists both as pending and says
// nothing.
//
// A file the pattern does not match has no version: the CLI skips it, while db:verify, going by file
// name, would apply it. db:verify refuses both before it touches the database.

const VERSIONED = /^(\d+)_.*\.sql$/

// The version of a migration file name, or null when the CLI would skip the file.
export function migrationVersion(name) {
  return VERSIONED.exec(name)?.[1] ?? null
}

// names: the .sql file names of supabase/migrations.
// duplicates: one entry for each version more than one file has, lowest version first.
// unversioned: the files without a version.
export function migrationVersionProblems(names) {
  const byVersion = new Map()
  const unversioned = []
  for (const name of [...names].sort()) {
    const version = migrationVersion(name)
    if (version === null) unversioned.push(name)
    else byVersion.set(version, [...(byVersion.get(version) ?? []), name])
  }
  const duplicates = [...byVersion]
    .filter(([, files]) => files.length > 1)
    .map(([version, files]) => ({ version, files }))
    .sort((left, right) => left.version.localeCompare(right.version))
  return { duplicates, unversioned }
}

// Why db:verify must refuse these migration file names, or null when every file has a version of
// its own. One line per kind of problem.
export function migrationVersionError(names) {
  const { duplicates, unversioned } = migrationVersionProblems(names)
  const lines = []
  if (duplicates.length > 0) {
    lines.push(`Migrations share a version, which supabase db push refuses: ${duplicates
      .map(({ version, files }) => `${version} (${files.join(', ')})`)
      .join('; ')}. Renumber the ones that are not applied yet.`)
  }
  if (unversioned.length > 0) {
    lines.push(`Migrations without a version, which supabase db push skips and db:verify would apply: ${unversioned
      .join(', ')}. Name every migration <version>_<name>.sql, the version in digits right before the first "_".`)
  }
  return lines.length > 0 ? lines.join('\n') : null
}

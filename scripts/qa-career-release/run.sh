#!/usr/bin/env bash
set -euo pipefail
test "$RUNNER_ENVIRONMENT" = github-hosted

head=e6374914406331539bf4ff23f39e4e6a0de599dd
parent=a4593e53fdb9e673c98dafba38b2e66278a64fe1
main=d920cbeb799347c9801596e6e9d83a77c0153107
image=mcr.microsoft.com/playwright@sha256:83192064c7510f7ee73dd63dc5f22a5e01a92c81a2e6a9c715d9e3fe55471fd9

git init --bare --quiet --template= source.git
git --git-dir=source.git -c credential.helper= fetch --no-tags --no-recurse-submodules --depth=1 \
  https://github.com/pedr0v/38-0.git "$head:refs/heads/candidate" "$main:refs/heads/main"
test "$(git --git-dir=source.git rev-parse "$head^{tree}")" = dac9ae15a108acd1c502a881d9f3ea5f298e8f33
test "$(git --git-dir=source.git cat-file commit "$head" | sed -n '2p')" = "parent $parent"
test "$(git --git-dir=source.git rev-parse "$main^{tree}")" = 13b74f2e031ac5987cb1826e7d4ff293c34ae95f
for ref in "$head" "$main"; do git --git-dir=source.git ls-tree -r "$ref"; done | awk '$1 == "120000" || $1 == "160000" { invalid=1 } END { exit invalid }'
for input in \
  "$head:package.json:560fe522f6881d4f379b1663e0bdab57380baeb6" \
  "$head:package-lock.json:0e3ef618ca7bc92442da805e5ed9d59bf9bff41e" \
  "$main:package.json:4628123b4788fd782e0b5d1e3a0da2911e2f9d1f" \
  "$main:package-lock.json:495f615f1b3decd272aacf3bba23db2b86ff60b4"; do
  test "$(git --git-dir=source.git rev-parse "${input%:*}")" = "${input##*:}"
done

for pair in "main:$main" "candidate:$head"; do
  name=${pair%:*}
  ref=${pair#*:}
  mkdir -p "deps/$name" "app/$name"
  for file in package.json package-lock.json; do
    git --git-dir=source.git show "$ref:$file" > "deps/$name/$file"
  done
  git --git-dir=source.git archive "$ref" | tar -xf - -C "app/$name"
done
cat > deps/Dockerfile <<DOCKER
FROM $image
COPY main/package*.json /inputs/main/
COPY candidate/package*.json /inputs/candidate/
RUN cd /inputs/main && npm ci --ignore-scripts --no-audit --no-fund
RUN cd /inputs/candidate && npm ci --ignore-scripts --no-audit --no-fund
DOCKER
docker build -q -t qa-career-release-deps deps

cat > app/Dockerfile <<'DOCKER'
FROM qa-career-release-deps
COPY candidate/ /source/candidate/
COPY main/ /source/main/
COPY verify.sh /verify.sh
DOCKER
cat > app/verify.sh <<'SH'
set -euo pipefail
node -e 'const a=require("node:assert/strict");a.deepEqual(Object.keys(require("node:os").networkInterfaces()),["lo"]);a.equal(require("node:fs").existsSync("/var/run/docker.sock"),false)'
export CF_PAGES_COMMIT_SHA=e637491
export VITE_POSTHOG_KEY=phc_synthetic_career_fixture
export PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

mkdir /tmp/main /tmp/candidate
cp -a /source/main/. /inputs/main/node_modules /tmp/main
cp -a /source/candidate/. /inputs/candidate/node_modules /tmp/candidate
cd /tmp/main
npm run build > /tmp/main-build.log 2>&1 || { tail -40 /tmp/main-build.log; exit 1; }
cd /tmp/candidate
npm run build:graph > /tmp/candidate-build.log 2>&1 || { tail -40 /tmp/candidate-build.log; exit 1; }
node --input-type=module - "$1" <<'JS'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { composeCareerDist, verifyCareerDist } from './scripts/career-dist.mjs'
const main = '/tmp/main/dist'
const dist = '/tmp/candidate/dist'
composeCareerDist(dist, main, process.argv[2])
const graphs = verifyCareerDist(dist)
const fromMain = readFileSync(main + graphs.baseline.entry)
assert.deepEqual(readFileSync(dist + graphs.baseline.entry), fromMain)
console.log('Play SHA-256', createHash('sha256').update(fromMain).digest('hex'))
JS
# Use the Chromium binary in the pinned image instead of a separately installed Chrome.
browser=$(find /ms-playwright -type f -path '*/chrome-linux64/chrome' -print -quit)
test -x "$browser"
sed "s|channel: 'chrome'|executablePath: process.env.QA_CHROMIUM|" \
  scripts/probe-career-document.mjs > scripts/qa-release-probe.mjs
QA_CHROMIUM="$browser" node scripts/qa-release-probe.mjs dist web
SH
docker build -q --network none --pull=false -t qa-career-release-app app
docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
  --user 10001:10001 --pids-limit 512 --memory 5g --shm-size 512m \
  --tmpfs /tmp:rw,exec,nosuid,nodev,mode=1777,size=4608m \
  --entrypoint /usr/bin/env qa-career-release-app -i HOME=/tmp PATH=/usr/bin:/usr/local/bin:/bin \
  /bin/bash /verify.sh "$main" > release.log 2>&1 && result=0 || result=$?
marker=$(cat /proc/sys/kernel/random/uuid)
printf '::stop-commands::%s\n' "$marker"
cat release.log
printf '\n::%s::\n' "$marker"
exit "$result"

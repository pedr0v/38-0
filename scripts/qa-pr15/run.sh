#!/usr/bin/env bash
set -euo pipefail

baseline=724a2dadf07248e6cab34411b94b0626851a74b0
verified_tree=a3e9bda9a12092c38f598f7a928d04c04a2338f6
expected_tree=72b606bd10f1c32366ccbefe76bf70fb42b45ce2
source_sha=a4593e53fdb9e673c98dafba38b2e66278a64fe1
source_repo=pedr0v/38-0
image=mcr.microsoft.com/playwright@sha256:83192064c7510f7ee73dd63dc5f22a5e01a92c81a2e6a9c715d9e3fe55471fd9
test "$RUNNER_ENVIRONMENT" = github-hosted
case "${QA_SURFACE:-}" in chromium|webkit) ;; *) exit 2 ;; esac
case "${QA_WIDTH:-}" in 360|390|768|1440) ;; *) exit 2 ;; esac
case "${QA_3D:-}" in 0|1) ;; *) exit 2 ;; esac
test "$(sha256sum scripts/qa-pr15/fixture.json | cut -d' ' -f1)" = 729a128c5e02d1e34cfeefd78310d6028d1ca21da375c8370a7e780839f9f7d9

work=$(mktemp -d)
evidence="$RUNNER_TEMP/qa-pr15-evidence/3d-$QA_3D"
app="qa15-app-$GITHUB_RUN_ID"
recorder="qa15-recorder-$GITHUB_RUN_ID"
trap 'docker rm -f "$recorder" "$app" >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
mkdir -p "$work"/{deps,app/source,capture} "$evidence"
cp scripts/qa-pr15/{capture.mjs,fixture.json} "$work/capture/"

# Networked staging handles public Git objects as data. It runs no fork scripts.
git init --bare --quiet --template= "$work/source"
git -C "$work/source" -c credential.helper= fetch --quiet --no-tags --no-recurse-submodules --depth=1 \
  "https://github.com/$source_repo.git" "$source_sha:refs/heads/candidate" "$baseline:refs/heads/verified"
test "$(git -C "$work/source" rev-parse refs/heads/candidate)" = "$source_sha"
test "$(git -C "$work/source" rev-parse refs/heads/verified)" = "$baseline"
test "$(git -C "$work/source" rev-parse "$source_sha^{tree}")" = "$expected_tree"
test "$(git -C "$work/source" rev-parse "$baseline^{tree}")" = "$verified_tree"
git -C "$work/source" ls-tree -r "$source_sha" | awk '$1 == "120000" || $1 == "160000" { invalid=1 } END { exit invalid }'
locks=$(jq -n '{}')
for file in package.json package-lock.json deno.lock; do
  blob=$(git -C "$work/source" rev-parse "$source_sha:$file")
  case "$file:$blob" in
    package.json:560fe522f6881d4f379b1663e0bdab57380baeb6|package-lock.json:0e3ef618ca7bc92442da805e5ed9d59bf9bff41e|deno.lock:6ab85486ce47e2189e52df0429bda3b1f4d4edc7) ;;
    *) echo "Dependency input changed: $file"; exit 1 ;;
  esac
  if [[ "$file" != package.json ]]; then
    test "$blob" = "$(git -C "$work/source" rev-parse "$baseline:$file")"
  fi
  locks=$(jq --arg file "$file" --arg blob "$blob" '. + {($file): $blob}' <<< "$locks")
done
patch=scripts/qa-pr15/manager-width.patch
patch_sha=b9984a0cd659af5c90473ff9c318e617c42909a781184d859b066a7fce7316f7
printf '%s  %s\n' "$patch_sha" "$patch" | sha256sum --strict -c -
git -C "$work/source" read-tree "$source_sha"
test "$(git -C "$work/source" rev-parse :src/index.css)" = ce835635b0a8348afc101225b372c7dfc122012c
git -C "$work/source" apply --cached --check "$PWD/$patch"
git -C "$work/source" apply --cached "$PWD/$patch"
git -C "$work/source" diff --cached --check "$source_sha"
test "$(git -C "$work/source" diff --cached --name-only "$source_sha")" = src/index.css
tree=$(git -C "$work/source" write-tree)
candidate=$(GIT_AUTHOR_NAME=pedr0v GIT_AUTHOR_EMAIL=34296734+pedr0v@users.noreply.github.com \
  GIT_COMMITTER_NAME=pedr0v GIT_COMMITTER_EMAIL=34296734+pedr0v@users.noreply.github.com \
  GIT_AUTHOR_DATE='2026-12-07T15:49:00Z' GIT_COMMITTER_DATE='2026-12-07T15:49:00Z' \
  git -C "$work/source" -c commit.gpgSign=false commit-tree "$tree" -p "$source_sha" -m 'Keep the mobile Manager broadcast within the viewport')
test "$candidate" = e6374914406331539bf4ff23f39e4e6a0de599dd
test "$tree" = dac9ae15a108acd1c502a881d9f3ea5f298e8f33
test "$(git -C "$work/source" show -s --format=%P "$candidate")" = "$source_sha"
test "$(git -C "$work/source" rev-parse "$candidate:src/index.css")" = 1d80bb68dedf77296a4d2ec6379d718d29ffcc94
for file in package.json package-lock.json deno.lock; do
  test "$(git -C "$work/source" rev-parse "$candidate:$file")" = "$(git -C "$work/source" rev-parse "$source_sha:$file")"
done
echo "Candidate $candidate (tree $tree); parent $source_sha."
git -C "$work/source" archive "$candidate" | tar -xf - -C "$work/app/source"
for file in package.json package-lock.json; do
  git -C "$work/source" show "$baseline:$file" > "$work/deps/$file"
  if [[ "$file" == package-lock.json ]]; then
    cmp "$work/deps/$file" "$work/app/source/$file"
  fi
done

cat > "$work/deps/Dockerfile" <<DOCKER
FROM $image
WORKDIR /app
COPY package*.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
DOCKER
cat > "$work/app/Dockerfile" <<'DOCKER'
FROM qa15-deps
COPY source/ /app/
DOCKER
cat > "$work/capture/Dockerfile" <<DOCKER
FROM $image
WORKDIR /capture
RUN npm install --save-exact --ignore-scripts --no-audit --no-fund playwright@1.60.0
COPY capture.mjs fixture.json ./
RUN mkdir /output && chown 10001:10001 /output
DOCKER
docker build -q -t qa15-deps "$work/deps"
docker build -q --network none --pull=false -t qa15-app "$work/app"
docker build -q -t qa15-capture "$work/capture"

limits=(--cap-drop ALL --security-opt no-new-privileges --user 10001:10001 --pids-limit 512 --memory 3g)
probe='const a = require("node:assert/strict"); const os = require("node:os"); a.deepEqual(Object.keys(os.networkInterfaces()), ["lo"]); a.deepEqual(Object.keys(process.env).sort(), ["HOME", "PATH"]); a.equal(require("node:fs").existsSync("/var/run/docker.sock"), false);'
# Prove the policy on the actual app container before starting Vite. Keep app
# logs off the workflow command stream. Only the recorder writes evidence.
docker create --name "$app" "${limits[@]}" --network none --read-only \
  --tmpfs /tmp:rw,exec,nosuid,nodev,mode=1777,size=512m \
  --tmpfs /app/node_modules/.vite:rw,nosuid,nodev,mode=1777,size=512m \
  --tmpfs /app/node_modules/.vite-temp:rw,nosuid,nodev,mode=1777,size=64m \
  --entrypoint /usr/bin/env qa15-app -i HOME=/tmp PATH=/usr/bin:/usr/local/bin:/bin \
  /bin/sh -ec 'env -i HOME=/tmp PATH="$PATH" node -e "$1"; echo isolation-probe-passed; exec env -i HOME=/tmp PATH="$PATH" VITE_MATCH_3D="$2" node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 55421 --strictPort' sh "$probe" "$QA_3D" >/dev/null

docker inspect "$app" | jq -e '.[0] | (.HostConfig.NetworkMode == "none" and .HostConfig.ReadonlyRootfs and (.HostConfig.Privileged | not) and (.HostConfig.CapDrop == ["ALL"]) and ([.Mounts[] | select(.Type == "bind")] | length == 0))' >/dev/null
docker start "$app" >/dev/null
for _ in {1..40}; do
  if [[ "$(docker logs "$app" 2>/dev/null | sed -n '1p')" == isolation-probe-passed ]]; then break; fi
  sleep 1
done
if [[ "$(docker logs "$app" 2>/dev/null | sed -n '1p')" != isolation-probe-passed ]]; then
  echo 'Container failed its isolation probe.'
  exit 1
fi
echo "Isolation verified before Vite: loopback only, clean environment, read-only root and no host binds."
jq -n --arg source "$source_sha" --arg source_tree "$expected_tree" --arg candidate "$candidate" --arg patch "$patch_sha" --arg repo "$source_repo" --arg runner "$RUNNER_ENVIRONMENT" \
  --arg trusted_lock "$baseline" --arg workflow "$GITHUB_SHA" --arg run "$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID" \
  --arg image "$image" --arg tree "$tree" --arg flag "$QA_3D" --argjson lock_blobs "$locks" '{source:$source, source_tree:$source_tree, candidate:$candidate, tree:$tree, patch_sha256:$patch, vite_match_3d:$flag, lock_blobs:$lock_blobs, source_repo:$repo, workflow_sha:$workflow, dependency_lock_sha:$trusted_lock, image:$image, runner:$runner, run:$run, app_network:"none", interfaces:["lo"], environment_at_probe:["HOME","PATH"], app_capabilities:"dropped", app_rootfs:"read-only", host_bind_mounts:0}' > "$evidence/isolation.json"

docker create --name "$recorder" "${limits[@]}" --network "container:$app" --shm-size 512m \
  --entrypoint /usr/bin/env qa15-capture -i HOME=/tmp PATH=/usr/bin:/usr/local/bin:/bin \
  PLAYWRIGHT_BROWSERS_PATH=/ms-playwright QA_SURFACE="$QA_SURFACE" QA_WIDTH="$QA_WIDTH" QA_3D="$QA_3D" node capture.mjs >/dev/null
record_status=0
docker start -a "$recorder" > "$work/capture.log" 2>&1 || record_status=$?
# Extract only expected evidence names from the recorder, never from the app.
docker cp "$recorder:/output/results.json" "$evidence/results.json" 2>/dev/null || true
for lang in pt en es; do
  for shot in hub draft kickoff halftime final radio manager-radio manager-radio-pause manager-kickoff manager-tactical-pause career-off failure-career failure-career-off failure-manager; do
    file="$lang-$shot.png"
    docker cp "$recorder:/output/$file" "$evidence/$file" 2>/dev/null || true
  done
done
if [[ -f "$evidence/results.json" ]]; then
  jq -r '.scenarios[] | [.name,.status,(.error // "" | split("\n")[0])] | @tsv' "$evidence/results.json"
else
  sed -n '1,25p' "$work/capture.log"
  exit 1
fi
test "$record_status" -eq 0
if [[ "$QA_3D" == 1 ]]; then
  required=(hub draft kickoff halftime final career-off manager-kickoff manager-tactical-pause)
else
  required=(hub draft radio manager-radio manager-radio-pause)
fi
for lang in pt en es; do
  for shot in "${required[@]}"; do
    file="$evidence/$lang-$shot.png"
    test -s "$file" || { echo "Missing required capture: $lang-$shot"; exit 1; }
    test "$(od -An -N8 -tx1 "$file" | tr -d ' \n')" = 89504e470d0a1a0a
    test "$(tail -c12 "$file" | od -An -tx1 | tr -d ' \n')" = 0000000049454e44ae426082
  done
done

if [[ "$QA_SURFACE:$QA_WIDTH:$QA_3D" == chromium:360:1 ]]; then
  preview="$RUNNER_TEMP/qa-pr15-preview"
  mkdir -p "$preview"
  candidate_ref=refs/heads/qa-pr15-manager-width
  git -C "$work/source" update-ref "$candidate_ref" "$candidate"
  git -C "$work/source" bundle create "$preview/manager-width.bundle" "$candidate_ref" "^$source_sha"
  git -C "$work/source" bundle verify "$preview/manager-width.bundle"
  test "$(git bundle list-heads "$preview/manager-width.bundle" "$candidate_ref")" = "$candidate $candidate_ref"
  cp "$patch" scripts/qa-pr15/fixture.json "$preview/"
  bundle_sha=$(sha256sum "$preview/manager-width.bundle" | cut -d' ' -f1)
  fixture_sha=$(sha256sum "$preview/fixture.json" | cut -d' ' -f1)
  jq --arg bundle "$bundle_sha" --arg fixture "$fixture_sha" --arg ref "$candidate_ref" \
    '. + {bundle_sha256:$bundle, fixture_sha256:$fixture, candidate_ref:$ref, preview_surface:"chromium", preview_width:360}' \
    "$evidence/isolation.json" > "$preview/manifest.json"
fi

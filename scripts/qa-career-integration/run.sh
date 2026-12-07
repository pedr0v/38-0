#!/usr/bin/env bash
set -euo pipefail

baseline=0749285aa546f0f1ffdb60b3c7078b3559ff4d4d
source_sha=b420d81b7a191d613b68a209ff9d697750f51c06
source_repo=pedr0v/38-0
image=mcr.microsoft.com/playwright@sha256:83192064c7510f7ee73dd63dc5f22a5e01a92c81a2e6a9c715d9e3fe55471fd9
case "${QA_SURFACE:-}" in desktop|iphone-web) ;; *) exit 2 ;; esac

work=$(mktemp -d)
evidence="$RUNNER_TEMP/qa-career-evidence"
app="qa221-app-$GITHUB_RUN_ID"
recorder="qa221-recorder-$GITHUB_RUN_ID"
trap 'docker rm -f "$recorder" "$app" >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
mkdir -p "$work"/{deps,app/source,capture} "$evidence"
cp scripts/qa-career-integration/{capture.mjs,fixture.json} "$work/capture/"

# Networked staging handles public Git objects as data. It runs no fork scripts.
git init --quiet "$work/source"
git -C "$work/source" -c credential.helper= fetch --quiet --no-tags --depth=1 "https://github.com/$source_repo.git" "$source_sha"
test "$(git -C "$work/source" rev-parse FETCH_HEAD)" = "$source_sha"
git -C "$work/source" ls-tree -r "$source_sha" | awk '$1 == "120000" || $1 == "160000" { invalid=1 } END { exit invalid }'
git -C "$work/source" archive "$source_sha" | tar -xf - -C "$work/app/source"
for file in package.json package-lock.json; do
  curl --fail --silent --show-error --location "https://raw.githubusercontent.com/pedr0v/38-0/$baseline/$file" -o "$work/deps/$file"
done
# The original introduced Three.js. Require its artifact to match the trusted lock.
for package in three vite; do
  key="node_modules/$package"
  left=$(jq -ec --arg key "$key" '.packages[$key] | select(.integrity) | [.version,.integrity]' "$work/app/source/package-lock.json")
  right=$(jq -ec --arg key "$key" '.packages[$key] | select(.integrity) | [.version,.integrity]' "$work/deps/package-lock.json")
  test "$left" = "$right" || { echo "Pinned dependency differs: $package"; exit 1; }
done

cat > "$work/deps/Dockerfile" <<DOCKER
FROM $image
WORKDIR /app
COPY package*.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
DOCKER
cat > "$work/app/Dockerfile" <<'DOCKER'
FROM qa221-deps
COPY source/ /app/
DOCKER
cat > "$work/capture/Dockerfile" <<DOCKER
FROM $image
WORKDIR /capture
RUN npm install --save-exact --ignore-scripts --no-audit --no-fund playwright@1.60.0
COPY capture.mjs fixture.json ./
RUN mkdir /output && chown 10001:10001 /output
DOCKER
docker build -q -t qa221-deps "$work/deps"
docker build -q --network none --pull=false -t qa221-app "$work/app"
docker build -q -t qa221-capture "$work/capture"

limits=(--cap-drop ALL --security-opt no-new-privileges --user 10001:10001 --pids-limit 512 --memory 3g)
probe='const a = require("node:assert/strict"); const os = require("node:os"); a.deepEqual(Object.keys(os.networkInterfaces()), ["lo"]); a.deepEqual(Object.keys(process.env).sort(), ["HOME", "PATH"]); a.equal(require("node:fs").existsSync("/var/run/docker.sock"), false);'
# Prove the policy on the actual app container before starting Vite. Keep app
# logs off the workflow command stream. Only the recorder writes evidence.
docker create --name "$app" "${limits[@]}" --network none --read-only \
  --tmpfs /tmp:rw,exec,nosuid,nodev,mode=1777,size=512m \
  --tmpfs /app/node_modules/.vite:rw,nosuid,nodev,mode=1777,size=512m \
  --tmpfs /app/node_modules/.vite-temp:rw,nosuid,nodev,mode=1777,size=64m \
  --entrypoint /usr/bin/env qa221-app -i HOME=/tmp PATH=/usr/bin:/usr/local/bin:/bin \
  /bin/sh -ec 'env -i HOME=/tmp PATH="$PATH" node -e "$1"; echo isolation-probe-passed; exec env -i HOME=/tmp PATH="$PATH" VITE_MATCH_3D=1 node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 55421 --strictPort' sh "$probe" >/dev/null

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
jq -n --arg source "$source_sha" --arg repo "$source_repo" --arg runner "$RUNNER_ENVIRONMENT" \
  --arg trusted_lock "$baseline" --arg workflow "$GITHUB_SHA" --arg run "$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID" \
  --arg image "$image" '{source:$source, source_repo:$repo, workflow_sha:$workflow, dependency_lock_sha:$trusted_lock, image:$image, runner:$runner, run:$run, app_network:"none", interfaces:["lo"], environment_at_probe:["HOME","PATH"], app_capabilities:"dropped", app_rootfs:"read-only", host_bind_mounts:0}' > "$evidence/isolation.json"

docker create --name "$recorder" "${limits[@]}" --network "container:$app" --shm-size 512m \
  --entrypoint /usr/bin/env qa221-capture -i HOME=/tmp PATH=/usr/bin:/usr/local/bin:/bin \
  PLAYWRIGHT_BROWSERS_PATH=/ms-playwright QA_SURFACE="$QA_SURFACE" node capture.mjs >/dev/null
record_status=0
docker start -a "$recorder" > "$work/capture.log" 2>&1 || record_status=$?
for file in results.json manager-solo.json manager-solo-restored.webm menu-carreira.png hub-carreira.png carreira-desligada.png clube-retomado.png carreira-draft.png carreira-partida-3d.png bonequinhos-campo.png intervalo.png placar-final.png fallback-radio.png; do
  docker cp "$recorder:/output/$file" "$evidence/$file" 2>/dev/null || true
done
for scenario in create-and-resume career-draft-and-match manager-seed-21 manager-radio-fallback career-disabled; do
  file="failure-$scenario.png"
  docker cp "$recorder:/output/$file" "$evidence/$file" 2>/dev/null || true
done
if [[ -f "$evidence/results.json" ]]; then
  jq -r '.scenarios[] | [.name,.status,(.error // "" | split("\n")[0])] | @tsv' "$evidence/results.json"
else
  sed -n '1,25p' "$work/capture.log"
  exit 1
fi
test "$record_status" -eq 0

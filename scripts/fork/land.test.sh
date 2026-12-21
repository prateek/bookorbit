#!/usr/bin/env bash
# Exercises land.sh against local bare remotes and a stub gh.
set -euo pipefail
land="$(cd "$(dirname "$0")" && pwd)/land.sh"
root="$(mktemp -d)"
trap 'rm -rf "$root"' EXIT
export GIT_CONFIG_GLOBAL=/dev/null GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.com GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.com

mkdir "$root/bin"
cat >"$root/bin/gh" <<'G'
#!/usr/bin/env bash
if [ "$2" = list ]; then echo "$RUN"; else echo "$JOBS"; fi
G
chmod +x "$root/bin/gh"
export PATH="$root/bin:$PATH" RUN="1 completed success" JOBS=$'Image\nChecks (server)\nChecks (client)\ne2e (app-smoke, App Smoke, 30) / E2E - App Smoke'

cd "$root"
git init -q --bare upstream.git
git init -q --bare origin.git
git init -q -b main work
cd work
git remote add origin ../origin.git
git remote add upstream ../upstream.git
commit() { echo "$1" >"$1"; git add "$1"; git commit -qm "$1"; }
remote() { git -C ../origin.git rev-parse "$1"; }
state() { git -C ../origin.git for-each-ref; }

fails() { # <expected message> <land.sh arguments>...
  local want="$1" before out
  shift
  before="$(state)"
  if out="$("$land" "$@" 2>&1)"; then echo "not refused: $*" >&2; exit 1; fi
  [[ "$out" == *"$want"* ]] || { echo "expected '$want', got: $out" >&2; exit 1; }
  [[ "$(state)" == "$before" ]] || { echo "a refused run changed origin: $*" >&2; exit 1; }
}
expect() { [[ "$1" == "$2" ]] || { echo "expected $2, got $1" >&2; exit 1; }; }

commit upstream-1; git tag v1.0.0; git push -q upstream main v1.0.0; git push -q origin main
git switch -qc downstream; commit ours-1; git push -q origin downstream; old="$(git rev-parse HEAD)"
git switch -q main; commit upstream-2; git tag v1.1.0; commit upstream-3; git push -q upstream main v1.1.0
sync=prateek/sync-v1.1.0
git switch -qc "$sync" v1.1.0; git cherry-pick "$old" >/dev/null; git push -q origin "$sync"
new="$(git rev-parse HEAD)"

RUN="" fails "has not passed" sync "$sync" "$old" --push
RUN="1 completed failure" fails "has not passed" sync "$sync" "$old" --push
RUN="1 in_progress " fails "has not passed" sync "$sync" "$old" --push
JOBS="Checks (server)" fails "did not run a job named: Image" sync "$sync" "$old" --push
JOBS=$'Image\nChecks (server)\nChecks (client)' fails "did not run a job named: / E2E" sync "$sync" "$old" --push
fails "downstream moved" sync "$sync" v1.0.0 --push
git switch -qc prateek/sync-merge "$old"; git merge -q --no-edit v1.1.0; git push -q origin prateek/sync-merge
fails "merge commits" sync prateek/sync-merge "$old" --push

before="$(state)"
"$land" sync "$sync" "$old" >/dev/null
expect "$(state)" "$before"
"$land" sync "$sync" "$old" --push >/dev/null 2>&1
expect "$(remote downstream)" "$new"
expect "$(remote main)" "$(git rev-parse main)"

before="$(state)"
"$land" release >/dev/null
expect "$(state)" "$before"
"$land" release --push >/dev/null 2>&1
expect "$(remote v1.1.0-prateek.1)" "$new"
fails "already released" release --push
git switch -q "$sync"; commit ours-2; git push -q origin HEAD:downstream
RUN="1 completed failure" fails "has not passed" release --push
"$land" release --push >/dev/null 2>&1
expect "$(remote v1.1.0-prateek.2)" "$(git rev-parse HEAD)"
echo "land.sh: ok"

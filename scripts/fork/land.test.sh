#!/usr/bin/env bash
# Exercises land.sh against local bare remotes and a stub gh.
set -euo pipefail
land="$(cd "$(dirname "$0")" && pwd)/land.sh"
root="$(mktemp -d)"
trap 'rm -rf "$root"' EXIT
export GIT_CONFIG_GLOBAL=/dev/null GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.com GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.com GIT_COMMITTER_DATE=2026-01-02T03:04:05Z

# The stub serves runs.json, newest run first, through the filters land.sh passes to gh.
mkdir "$root/bin"
cat >"$root/bin/gh" <<'G'
#!/usr/bin/env bash
set -euo pipefail
verb="$2" id="$3" commit="" limit=20 query=.
while [ $# -gt 0 ]; do
  case "$1" in
    --commit) commit="$2"; shift ;;
    --limit) limit="$2"; shift ;;
    -q) query="$2"; shift ;;
  esac
  shift
done
if [ "$verb" = list ]; then
  jq --arg commit "$commit" --argjson limit "$limit" '[.[] | select(.headSha == $commit)][:$limit]' "$RUNS" | jq -r "$query"
else
  jq --argjson id "$id" '.[] | select(.databaseId == $id)' "$RUNS" | jq -r "$query"
fi
G
chmod +x "$root/bin/gh"
export PATH="$root/bin:$PATH" RUNS="$root/runs.json"
checks='Checks (server),Checks (client)'
full="Image,$checks,e2e (app-smoke, App Smoke / 30) / E2E - App Smoke"
runs=0
no_runs() { echo '[]' >"$RUNS"; }
ran() { # <sha> <branch> <event> <status> <conclusion> <comma-separated jobs>
  runs=$((runs + 1))
  jq --argjson id "$runs" --arg sha "$1" --arg branch "$2" --arg event "$3" --arg status "$4" --arg conclusion "$5" --arg jobs "$6" \
    '[{databaseId: $id, headSha: $sha, headBranch: $branch, event: $event, status: $status, conclusion: $conclusion,
       jobs: ($jobs | split(",") | map({name: ., conclusion: "success"}))}] + .' "$RUNS" >"$RUNS.next"
  mv "$RUNS.next" "$RUNS"
}
no_runs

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

fails "has not passed (no run)" sync "$sync" "$old" --push
ran "$new" "$sync" push completed failure "$full"
fails "has not passed" sync "$sync" "$old" --push
ran "$new" "$sync" push in_progress "" "$full"
fails "has not passed" sync "$sync" "$old" --push
ran "$new" "$sync" push completed success "Checks (server)"
fails "did not run a job named: Image" sync "$sync" "$old" --push
ran "$new" "$sync" push completed success "Image,$checks"
fails "did not run a job named: / E2E" sync "$sync" "$old" --push
no_runs
ran "$new" "$sync" pull_request completed success "$full"
fails "has not passed (no run)" sync "$sync" "$old" --push
ran "$new" "$sync" push completed success "$full"
ran "$new" "$sync" pull_request completed success "$checks"
fails "downstream moved" sync "$sync" v1.0.0 --push
git switch -qc prateek/sync-merge "$old"; git merge -q --no-edit v1.1.0; git push -q origin prateek/sync-merge
fails "merge commits" sync prateek/sync-merge "$old" --push

before="$(state)"
"$land" sync "$sync" "$old" >/dev/null
expect "$(state)" "$before"
archive="archive/downstream-2026-01-02-${old:0:9}"
git push -q origin "$new:refs/tags/$archive"
fails "rejected" sync "$sync" "$old" --push
git push -q origin ":refs/tags/$archive"
"$land" sync "$sync" "$old" --push >/dev/null 2>&1
expect "$(remote "$archive")" "$old"
expect "$(remote downstream)" "$new"
expect "$(remote main)" "$(git rev-parse main)"

fails "on downstream has not passed (no run)" release --push
ran "$new" downstream push completed success "$checks"
before="$(state)"
"$land" release >/dev/null
expect "$(state)" "$before"
"$land" release --push >/dev/null 2>&1
expect "$(remote v1.1.0-prateek.1)" "$new"
fails "already released" release --push

# A squash merge keeps the content and changes the SHA, so the branch's run does not count.
git switch -q "$sync"; commit ours-2; git push -q origin "$sync"
ran "$(git rev-parse HEAD)" "$sync" push completed success "$full"
git commit -q --amend -m squashed; git push -q origin HEAD:downstream
squashed="$(git rev-parse HEAD)"
ran "$squashed" downstream push completed failure "$checks"
fails "on downstream has not passed" release --push
ran "$squashed" downstream push completed success "$checks"
fails "on prateek/sync-* has not passed (no run)" release --push
ran "$squashed" prateek/topic workflow_dispatch completed success "$full"
fails "on prateek/sync-* has not passed (no run)" release --push
ran "$squashed" prateek/sync-release-1 pull_request completed success "$full"
fails "on prateek/sync-* has not passed (no run)" release --push
ran "$squashed" prateek/sync-release-1 push completed success "Image,$checks"
fails "did not run a job named: / E2E" release --push
ran "$squashed" prateek/sync-release-1 push completed success "$full"
ran "$squashed" prateek/sync-release-1 push in_progress "" "$full"
fails "on prateek/sync-* has not passed" release --push
ran "$squashed" prateek/sync-release-1 push completed success "$full"
"$land" release --push >/dev/null 2>&1
expect "$(remote v1.1.0-prateek.2)" "$squashed"

git switch -q main; commit upstream-4; git push -q upstream main
old="$squashed"; main_before="$(remote main)"
cleanup=prateek/sync-cleanup
git switch -qc "$cleanup" v1.1.0; git checkout -q "$old" -- .; commit ours-3; git push -q origin "$cleanup"
ran "$(git rev-parse HEAD)" "$cleanup" push completed success "$full"
fails "changes files" cleanup "$cleanup" "$old" --push
git reset -q --hard v1.1.0; git checkout -q "$old" -- .; git commit -qm ours; git push -qf origin "$cleanup"
folded="$(git rev-parse HEAD)"
fails "has not passed (no run)" cleanup "$cleanup" "$old" --push
ran "$folded" "$cleanup" push completed success "Image,$checks"
fails "did not run a job named: / E2E" cleanup "$cleanup" "$old" --push
ran "$folded" "$cleanup" push completed success "$full"
fails "land it with cleanup" sync "$cleanup" "$old" --push
fails "downstream moved" cleanup "$cleanup" "$new" --push
git switch -qc prateek/sync-cleanup-merge "$old"; git merge -q --no-ff --no-edit -s ours "$folded"; git push -q origin prateek/sync-cleanup-merge
fails "merge commits" cleanup prateek/sync-cleanup-merge "$old" --push

before="$(state)"
"$land" cleanup "$cleanup" "$old" >/dev/null
expect "$(state)" "$before"
"$land" cleanup "$cleanup" "$old" --push >/dev/null 2>&1
expect "$(remote downstream)" "$folded"
expect "$(remote main)" "$main_before"
expect "$(remote "archive/downstream-2026-01-02-${old:0:9}")" "$old"
ran "$folded" downstream push completed success "$checks"
"$land" release --push >/dev/null 2>&1
expect "$(remote v1.1.0-prateek.3)" "$folded"

# A sync can also use upstream/main as its base, which keeps the release and still moves main.
fixes=prateek/sync-main
git switch -qc "$fixes" main; git cherry-pick "$folded" >/dev/null; git push -q origin "$fixes"
ran "$(git rev-parse HEAD)" "$fixes" push completed success "$full"
fails "land it with sync" cleanup "$fixes" "$folded" --push
"$land" sync "$fixes" "$folded" --push >/dev/null 2>&1
expect "$(remote downstream)" "$(git rev-parse HEAD)"
expect "$(remote main)" "$(git rev-parse main)"
echo "land.sh: ok"

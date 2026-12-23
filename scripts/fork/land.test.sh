#!/usr/bin/env bash
# Exercises land.sh against local bare remotes and a stub gh.
set -euo pipefail
land="$(cd "$(dirname "$0")" && pwd)/land.sh"
root="$(mktemp -d)"
trap 'rm -rf "$root"' EXIT
export GIT_CONFIG_GLOBAL=/dev/null GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.com GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.com GIT_COMMITTER_DATE=2026-01-02T03:04:05Z

# The stub serves runs.json, newest run first, through the filters land.sh passes to gh. Like gh, it
# applies the filter to each page of a paginated response separately.
mkdir "$root/bin"
cat >"$root/bin/gh" <<'G'
#!/usr/bin/env bash
set -euo pipefail
verb="$1 $2" commit="" limit=20 query=.
while [ $# -gt 0 ]; do
  case "$1" in
    --commit) commit="$2"; shift ;;
    --limit) limit="$2"; shift ;;
    -q) query="$2"; shift ;;
  esac
  shift
done
if [ -n "${GH_HOOK:-}" ]; then eval "$GH_HOOK"; fi
if [ "$verb" = "run list" ]; then
  [ -z "${GH_ANY_COMMIT:-}" ] || commit=""
  jq --arg commit "$commit" --argjson limit "$limit" '[.[] | select($commit == "" or .headSha == $commit)][:$limit]' "$RUNS" | jq -r "$query"
else
  id="${verb#*/runs/}"
  jq -c --argjson id "${id%%/*}" '.[] | select(.databaseId == $id) | .jobs | range(0; length; 2) as $i | {jobs: .[$i:$i + 2]}' "$RUNS" | jq -r "$query"
fi
G
cat >"$root/bin/land" <<L
#!/usr/bin/env bash
GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=push.followTags GIT_CONFIG_VALUE_0=true exec "$land" "\$@"
L
chmod +x "$root/bin/gh" "$root/bin/land"
land="$root/bin/land"
export PATH="$root/bin:$PATH" RUNS="$root/runs.json"

# Stands in front of every command land.sh runs. The one whose command line is $FAULT does its work and
# prints its output, and then reports failure. Commands that one starts itself run as usual.
mkdir "$root/faults"
cat >"$root/faults/fault" <<'F'
#!/usr/bin/env bash
tool="${0##*/}"
PATH="${PATH#*:}"
line="$tool $*"
line="${line//$'\n'/ }"
if [[ "$line" =~ /tmp\.[A-Za-z0-9]+($|[[:space:]/]) && "$tool" != git ]]; then line="${line//${BASH_REMATCH[0]}/ TMP }"; fi
printf '%s\n' "$line" >>"$CALLS"
"$tool" "$@"
status=$?
[[ "$line" != "$FAULT" ]] || exit 3
exit "$status"
F
chmod +x "$root/faults/fault"
for tool in awk comm cut gh git jq mktemp node sed sort tail tar wc; do ln -s fault "$root/faults/$tool"; done
export CALLS="$root/calls"

# Whatever single command fails, the run has to be refused, even when the command printed something usable.
refuses_every_fault() { # <land.sh arguments>...
  local before call out
  before="$(state)"
  : >"$CALLS"
  FAULT="" PATH="$root/faults:$PATH" "$land" "$@" >/dev/null
  sort -u "$CALLS" >"$root/plan"
  while IFS= read -r call <&3; do
    if out="$(FAULT="$call" PATH="$root/faults:$PATH" "$land" "$@" 2>&1)"; then
      echo "accepted although this failed: $call" >&2; echo "$out" >&2; exit 1
    fi
  done 3<"$root/plan"
  expect "$(state)" "$before"
}

checks='Checks (server),Checks (client)'
app='e2e (app; App; 30) / E2E - App'
sync_suite='e2e (sync; Sync; 45) / E2E - Sync'
full="Image,$checks,$app,$sync_suite"
runs=0
no_runs() { echo '[]' >"$RUNS"; }
# A job is <name>[=<conclusion>[@<attempt>]], by default a success in the first attempt. Its name has ";" for ",".
ran() { # <sha> <branch> <event> <status> <conclusion> <comma-separated jobs>
  runs=$((runs + 1))
  jq --argjson id "$runs" --arg sha "$1" --arg branch "$2" --arg event "$3" --arg status "$4" --arg conclusion "$5" --arg jobs "$6" \
    '[{databaseId: $id, headSha: $sha, headBranch: $branch, event: $event, status: $status, conclusion: $conclusion,
       jobs: ($jobs | split(",") | map(capture("^(?<name>[^=]+)(=(?<conclusion>[a-z]+))?(@(?<attempt>[0-9]+))?$")
         | {name: (.name | gsub(";"; ",")), conclusion: (.conclusion // "success"), run_attempt: (.attempt // "1" | tonumber)}))}] + .' "$RUNS" >"$RUNS.next"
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
tags() { git -C ../origin.git tag | tr '\n' ' ' | sed 's/ $//'; }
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

mkdir -p scripts/e2e
cat >scripts/e2e/list-matrix.mjs <<'M'
process.stdout.write(JSON.stringify([{ id: "app", name: "App", timeout: 30 }, { id: "sync", name: "Sync", timeout: 45 }]));
M
git add scripts
commit upstream-1; git tag v1.0.0; git push -q upstream main v1.0.0; git push -q origin main
git switch -qc downstream; commit ours-1; git push -q origin downstream; old="$(git rev-parse HEAD)"
git tag -a -m 'never released' v1.0.0-prateek.42
git switch -q main; commit upstream-2; git tag v1.1.0; commit upstream-3; git push -q upstream main v1.1.0
sync=prateek/sync-v1.1.0
git switch -qc "$sync" v1.1.0; git cherry-pick "$old" >/dev/null; git push -q origin "$sync"
new="$(git rev-parse HEAD)"

fails "has not passed (no run)" sync "$sync" "$old" --push
ran "$new" "$sync" push completed failure "$full"
fails "has not passed" sync "$sync" "$old" --push
ran "$new" "$sync" push in_progress "" "$full"
fails "has not passed" sync "$sync" "$old" --push
# Local branches and tags that share a name with a remote-tracking branch are not what gets landed.
for name in origin/downstream origin/main "origin/$sync" upstream/main; do
  git branch -q "$name" v1.0.0
  git tag "$name" v1.0.0
done

# Every job of a full run has to be there and have passed, whatever the run as a whole says.
for job in Image 'Checks (server)' 'Checks (client)' "$app" "$sync_suite"; do
  rest=",$full,"; rest="${rest/",$job,"/,}"; rest="${rest#,}"; rest="${rest%,}"
  ran "$new" "$sync" push completed success "$rest"
  fails "no passing job for:"$'\n'"${job//;/,}" sync "$sync" "$old" --push
  ran "$new" "$sync" push completed success "$rest,$job=skipped"
  fails "no passing job for:"$'\n'"${job//;/,}" sync "$sync" "$old" --push
done
ran "$new" "$sync" push completed success "$checks,$app,$sync_suite,e2e (cover; Image; 30) / E2E - Image"
fails "no passing job for:"$'\n'"Image" sync "$sync" "$old" --push
ran "$new" "$sync" push completed success "$full,$app=failure@2"
fails "no passing job for:" sync "$sync" "$old" --push
no_runs
ran "$new" "$sync" pull_request completed success "$full"
fails "has not passed (no run)" sync "$sync" "$old" --push
ran "$old" "$sync" push completed success "$full"
GH_ANY_COMMIT=1 fails "has not passed (no run)" sync "$sync" "$old" --push
# A rerun of the failed suite passes the run and leaves the other suites with their first attempt.
ran "$new" "$sync" push completed success "Image,$checks,$app=failure,$sync_suite,$app=success@2"
ran "$new" "$sync" pull_request completed success "$checks"
fails "downstream moved" sync "$sync" v1.0.0 --push
git switch -qc prateek/sync-merge "$old"; git merge -q --no-edit v1.1.0; git push -q origin prateek/sync-merge
fails "merge commits" sync prateek/sync-merge "$old" --push
git push -q origin "$(git commit-tree -m unrelated "$old^{tree}"):refs/heads/prateek/sync-unrelated"
fails "does not contain an upstream release" sync prateek/sync-unrelated "$old" --push

# A push and a background fetch while the checks are read must not renew the leases.
other="$(git commit-tree -p "$old" -m other "$old^{tree}")"
for name in downstream main; do
  tip="$(remote "$name")"
  if GH_HOOK="git push -qf --no-follow-tags origin $other:refs/heads/$name; git fetch -q origin" "$land" sync "$sync" "$old" --push >out 2>&1; then
    echo "landed over a push to $name" >&2; exit 1
  fi
  grep -q "stale info" out || { cat out >&2; exit 1; }
  expect "$(remote "$name")" "$other"
  git push -qf --no-follow-tags origin "$tip:refs/heads/$name"
done

# The commit's list of suites counts only when the script that prints it succeeds and lists some.
one='[{ id: "app", name: "App", timeout: 30 }]'
for list in "process.stdout.write(JSON.stringify($one)); process.exitCode = 1" 'process.stdout.write("[]")' \
  'process.stdout.write("{}")' 'console.log(JSON.stringify([{ id: "app" }]))' \
  "import { readFileSync } from 'node:fs'; readFileSync('$RUNS'); process.stdout.write(JSON.stringify($one))"; do
  git switch -qC prateek/sync-list "$new"; echo "$list" >scripts/e2e/list-matrix.mjs; git commit -qam list; git push -qf origin prateek/sync-list
  ran "$(git rev-parse HEAD)" prateek/sync-list push completed success "Image,$checks,$app"
  fails "cannot list the end-to-end suites" sync prateek/sync-list "$old" --push
done

refuses_every_fault sync "$sync" "$old"
before="$(state)"
"$land" sync "$sync" "$old" >/dev/null
expect "$(state)" "$before"
archive="archive/downstream-2026-01-02-${old:0:9}"
git push -q origin "$new:refs/tags/$archive"
fails "rejected" sync "$sync" "$old" --push
git push -q origin ":refs/tags/$archive"
"$land" sync "$sync" "$old" --push >/dev/null 2>&1
expect "$(remote "$archive")" "$old"
expect "$(tags)" "$archive"
expect "$(remote downstream)" "$new"
expect "$(remote main)" "$(git rev-parse main)"

# The version comes from upstream's tags, whatever the local ones say.
git tag -d v1.1.0 >/dev/null; git tag v9.9.9 v1.0.0
fails "on downstream has not passed (no run)" release --push
ran "$new" downstream push completed success "$checks"
before="$(state)"
if GH_HOOK="git push -qf --no-follow-tags origin $old:refs/heads/downstream" "$land" release --push >out 2>&1; then
  echo "released a commit that downstream had left" >&2; exit 1
fi
grep -q "during the checks" out || { cat out >&2; exit 1; }
git push -qf --no-follow-tags origin "$new:refs/heads/downstream"
expect "$(state)" "$before"
"$land" release >/dev/null
refuses_every_fault release
expect "$(state)" "$before"
"$land" release --push >/dev/null 2>&1
expect "$(remote v1.1.0-prateek.1)" "$new"
expect "$(tags)" "$archive v1.1.0-prateek.1"
fails "already released" release --push

git tag v1.1.0 "$new~1"

# A squash merge keeps the content and changes the SHA, so the branch's run does not count.
git switch -q "$sync"; commit ours-2; git push -q origin "$sync"
ran "$(git rev-parse HEAD)" "$sync" push completed success "$full"
git commit -q --amend -m squashed; git push -q origin HEAD:downstream
squashed="$(git rev-parse HEAD)"
ran "$squashed" downstream push completed failure "$checks"
fails "on downstream has not passed" release --push
for job in 'Checks (server)' 'Checks (client)'; do
  ran "$squashed" downstream push completed success "$checks,$job=skipped@2"
  fails "on downstream has no passing job for:"$'\n'"$job" release --push
done
ran "$squashed" downstream push completed success "$checks"
fails "on prateek/sync-* has not passed (no run)" release --push
ran "$squashed" prateek/topic workflow_dispatch completed success "$full"
fails "on prateek/sync-* has not passed (no run)" release --push
ran "$squashed" prateek/sync-release-1 pull_request completed success "$full"
fails "on prateek/sync-* has not passed (no run)" release --push
ran "$squashed" prateek/sync-release-1 push completed success "Image,$checks"
fails "no passing job for:" release --push
ran "$squashed" prateek/sync-release-1 push completed success "Image,$checks,$app,$sync_suite=skipped"
fails "no passing job for:"$'\n'"${sync_suite//;/,}" release --push
ran "$squashed" prateek/sync-release-1 push completed success "$full"
ran "$squashed" prateek/sync-release-1 push in_progress "" "$full"
fails "on prateek/sync-* has not passed" release --push
ran "$squashed" prateek/sync-release-1 push completed success "$full"
# Runs on other branches do not push the one that counts out of reach.
jq '[range(150) as $i | .[0] | .databaseId = 1000 + $i | .headBranch = "prateek/topic"] + .' "$RUNS" >"$RUNS.next"; mv "$RUNS.next" "$RUNS"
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
fails "no passing job for:" cleanup "$cleanup" "$old" --push
ran "$folded" "$cleanup" push completed success "$full"
fails "land it with cleanup" sync "$cleanup" "$old" --push
fails "downstream moved" cleanup "$cleanup" "$new" --push
git switch -qc prateek/sync-cleanup-merge "$old"; git merge -q --no-ff --no-edit -s ours "$folded"; git push -q origin prateek/sync-cleanup-merge
fails "merge commits" cleanup prateek/sync-cleanup-merge "$old" --push

refuses_every_fault cleanup "$cleanup" "$old"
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

back=prateek/sync-back
git switch -qc "$back" "$folded"; git push -q origin "$back"
ran "$folded" "$back" push completed success "$full"
fails "older upstream base" sync "$back" "$(remote downstream)" --push
echo "land.sh: ok"

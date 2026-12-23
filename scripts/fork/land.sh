#!/usr/bin/env bash
# Lands a sync or cleanup branch and tags a release, after checking that the Fork workflow passed on the exact commit.
set -euo pipefail

usage() {
  cat <<'U'
Usage: scripts/fork/land.sh sync <branch> <old-downstream-sha> [--push]
       scripts/fork/land.sh cleanup <branch> <old-downstream-sha> [--push]
       scripts/fork/land.sh release [--push]

sync     points downstream at <branch> and main at upstream/main, and tags the old downstream as
         archive/downstream-<commit date>-<sha>, in one atomic push.
         <old-downstream-sha> is the downstream commit the branch was rebased from; the push is
         refused if downstream has moved since, or if the branch is on an older upstream base.
cleanup  does the same for a branch that only folds or reorders our commits, and leaves main alone.
         Refused unless the branch has the same files and the same upstream base as downstream.
release  tags downstream as the next v<upstream-version>-prateek.<n>. Pushing the tag publishes the
         image, and production deploys it. Refused unless the image and every end-to-end suite
         passed on that exact commit, in a run on a prateek/sync-* branch.

All print what they would do and change nothing without --push.
U
}
die() { echo "land: $1" >&2; exit 1; }

push=false
args=()
for arg in "$@"; do
  case "$arg" in
    --push) push=true ;;
    -h | --help) usage; exit 0 ;;
    -*) usage >&2; exit 64 ;;
    *) args+=("$arg") ;;
  esac
done
# A failure inside $(...) stops the script only when that is all an assignment does. Inside a test, an
# argument or a process substitution it goes unnoticed, and set -e does not reach into functions called there.
top="$(git rev-parse --show-toplevel)"
cd "$top"
repo="${FORK_REPO:-prateek/bookorbit}"

# A short name such as origin/downstream would find a local branch or tag of that name first.
tip() { git rev-parse --verify "refs/remotes/$1^{commit}"; }

# Upstream's releases get their own refs, so a local tag that is missing, moved or made up cannot set the version.
releases=refs/fork/upstream-releases
fetch_releases() { git fetch --quiet --no-tags --prune upstream "+refs/tags/v*:$releases/v*"; }
newest_release() { # <sha>
  git for-each-ref --merged "$1" --format='%(refname:lstrip=3)' "$releases" | sed -nE '/^v[0-9]+\.[0-9]+\.[0-9]+$/p' | sort -V | tail -n 1
}

# The jobs fork.yml runs on a sync branch, named as GitHub names them. The suites come from the commit itself.
full_run_jobs() { # <sha>
  local dir suites status=0
  dir="$(mktemp -d)" || return
  # The commit has not been checked yet, so its code gets to read its own files and nothing else.
  suites="$(git archive "$1" scripts/e2e | tar -x -C "$dir" && cd -P "$dir" &&
    node --permission --allow-fs-read="$PWD" scripts/e2e/list-matrix.mjs)" || status=$?
  rm -rf "$dir"
  [[ $status -eq 0 ]] || return "$status"
  printf '%s\n' Image "Checks (server)" "Checks (client)"
  jq -er 'if type == "array" and length > 0 and all(.[]; (.id | type) == "string" and (.name | type) == "string" and (.timeout | type) == "number")
    then .[] | "e2e (\(.id), \(.name), \(.timeout)) / E2E - \(.name)" else error("not a list of suites") end' <<<"$suites"
}

# Pull request runs are ignored: they test GitHub's merge commit and skip the image and end-to-end jobs.
# The newest run decides, even when an older one is rerun after it. A rerun of failed jobs keeps the
# results of the others, so each job counts with its latest attempt.
require_passed() { # <sha> <branch, or prefix ending in *> <job names, one per line>
  local sha="$1" branch="$2" match run results required passed missing count
  match=".headBranch == \"$branch\""
  [[ "$branch" != *'*' ]] || match="(.headBranch | startswith(\"${branch%'*'}\"))"
  run="$(gh run list -R "$repo" --workflow fork.yml --commit "$sha" --limit 1000 --json databaseId,status,conclusion,headBranch,headSha,event \
    -q "[.[] | select(.headSha == \"$sha\" and .event != \"pull_request\" and $match)][0] | select(.) | \"\(.databaseId) \(.status) \(.conclusion)\"")"
  [[ "$run" == *" completed success" ]] || die "the newest Fork run of ${sha:0:9} on $branch has not passed (${run:-no run})"
  # GitHub answers 502 when asked for 100 of these jobs at once.
  results="$(gh api "repos/$repo/actions/runs/${run%% *}/jobs?filter=all&per_page=30" --paginate -q '.jobs[] | "\(.run_attempt)\t\(.conclusion)\t\(.name)"')"
  required="$(LC_ALL=C sort -u <<<"$3")"
  passed="$(awk -F '\t' '
    $1 > attempt[$3] || ($1 == attempt[$3] && $2 != "success") { attempt[$3] = $1; result[$3] = $2 }
    END { for (name in result) if (result[name] == "success") print name }' <<<"$results" | LC_ALL=C sort)"
  missing="$(LC_ALL=C comm -23 <(echo "$required") <(echo "$passed"))"
  [[ -z "$missing" ]] || die "Fork run ${run%% *} of ${sha:0:9} on $branch has no passing job for:"$'\n'"$missing"
  count="$(wc -l <<<"$required")"
  echo "Fork run ${run%% *} passed on ${sha:0:9} ($branch), ${count//[[:space:]]/} required jobs"
}

# The name must not start with "v": fork.yml publishes and production deploys from tags that do.
archive_tag() { # <sha>
  local date
  date="$(TZ=UTC git log -1 --date=short-local --format=%cd "$1")" || return
  echo "archive/downstream-$date-${1:0:9}"
}

# The commit of upstream's that ours are stacked on: a release, or a commit of upstream/main.
upstream_base() { # <sha> <newest release it contains>
  git merge-base "$1" "$releases/$2" "$upstream_main"
}

# Without --no-follow-tags, push.followTags adds local annotated tags, and a release tag among them deploys.
run_push() {
  if [[ "$push" == true ]]; then
    git push --no-follow-tags "$@"
  else
    echo "Dry run. With --push this runs:"
    echo "  git push --no-follow-tags $*"
  fi
}

case "${args[0]:-}" in
  sync | cleanup)
    [[ ${#args[@]} -eq 3 ]] || { usage >&2; exit 64; }
    branch="${args[1]}"
    old="$(git rev-parse --verify "${args[2]}^{commit}")"
    git fetch --quiet --no-tags origin '+refs/heads/downstream:refs/remotes/origin/downstream' '+refs/heads/main:refs/remotes/origin/main' "+refs/heads/$branch:refs/remotes/origin/$branch"
    git fetch --quiet --no-tags upstream '+refs/heads/main:refs/remotes/upstream/main'
    fetch_releases
    new="$(tip "origin/$branch")"
    downstream="$(tip origin/downstream)"
    main="$(tip origin/main)"
    upstream_main="$(tip upstream/main)"
    [[ "$downstream" == "$old" ]] || die "downstream moved to ${downstream:0:9}; rebase the new commits onto $branch first"
    base="$(newest_release "$new")"
    [[ -n "$base" ]] || die "$branch does not contain an upstream release"
    merges="$(git rev-list --merges "$new" "^$releases/$base" "^$upstream_main")"
    [[ -z "$merges" ]] || die "$branch has merge commits of its own"
    old_release="$(newest_release "$old")"
    old_base="$(upstream_base "$old" "$old_release")"
    new_base="$(upstream_base "$new" "$base")"
    if [[ "${args[0]}" == cleanup ]]; then
      [[ "$new_base" == "$old_base" ]] || die "$branch is on a different upstream base (${new_base:0:9}, not ${old_base:0:9}); land it with sync"
      new_tree="$(git rev-parse --verify "$new^{tree}")"
      old_tree="$(git rev-parse --verify "$old^{tree}")"
      [[ "$new_tree" == "$old_tree" ]] || die "$branch changes files; git diff ${old:0:9} origin/$branch must be empty"
    else
      [[ "$new_base" != "$old_base" ]] || die "$branch is on the same upstream base as downstream; land it with cleanup"
      shared_base="$(git merge-base "$new_base" "$old_base")"
      [[ "$shared_base" != "$new_base" ]] || die "$branch is on an older upstream base than downstream; to go back, see Recovery in FORK.md"
    fi
    jobs="$(full_run_jobs "$new")" || die "cannot list the end-to-end suites of ${new:0:9}"
    require_passed "$new" "$branch" "$jobs"
    count="$(git rev-list --count "$new" "^$releases/$base" "^$upstream_main")"
    echo "downstream: ${old:0:9} -> ${new:0:9}, $count commits of ours on $base"
    archive="$(archive_tag "$old")"
    echo "old downstream: $archive"
    refs=("--force-with-lease=refs/heads/downstream:$old")
    [[ "${args[0]}" == cleanup ]] || refs+=("--force-with-lease=refs/heads/main:$main")
    refs+=(origin "$new:refs/heads/downstream" "$old:refs/tags/$archive")
    [[ "${args[0]}" == cleanup ]] || refs+=("$upstream_main:refs/heads/main")
    run_push --atomic "${refs[@]}"
    ;;
  release)
    [[ ${#args[@]} -eq 1 ]] || { usage >&2; exit 64; }
    git fetch --quiet --no-tags origin '+refs/heads/downstream:refs/remotes/origin/downstream'
    fetch_releases
    sha="$(tip origin/downstream)"
    base="$(newest_release "$sha")"
    [[ -n "$base" ]] || die "downstream does not contain an upstream release"
    tags="$(git ls-remote --tags origin "refs/tags/$base-prateek.*")"
    [[ $'\n'"$tags" != *$'\n'"$sha"* ]] || die "downstream is already released"
    last="$(sed -nE 's/.*-prateek\.([0-9]+)$/\1/p' <<<"$tags" | sort -n | tail -n 1)"
    tag="$base-prateek.$((${last:-0} + 1))"
    jobs="$(full_run_jobs "$sha")" || die "cannot list the end-to-end suites of ${sha:0:9}"
    require_passed "$sha" downstream $'Checks (server)\nChecks (client)'
    require_passed "$sha" 'prateek/sync-*' "$jobs"
    subject="$(git log -1 --format=%s "$sha")"
    echo "$tag -> ${sha:0:9} $subject"
    remote="$(git ls-remote origin refs/heads/downstream | cut -f 1)"
    [[ "$remote" == "$sha" ]] || die "downstream moved to ${remote:0:9} during the checks; run this again"
    run_push origin "$sha:refs/tags/$tag"
    ;;
  *) usage >&2; exit 64 ;;
esac

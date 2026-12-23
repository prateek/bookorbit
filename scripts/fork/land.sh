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
cd "$(git rev-parse --show-toplevel)"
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
  local dir suites
  dir="$(mktemp -d)"
  git archive "$1" scripts/e2e | tar -x -C "$dir"
  suites="$(node "$dir/scripts/e2e/list-matrix.mjs")"
  rm -rf "$dir"
  printf '%s\n' Image "Checks (server)" "Checks (client)"
  jq -er '.[] | "e2e (\(.id), \(.name), \(.timeout)) / E2E - \(.name)"' <<<"$suites"
}

# Pull request runs are ignored: they test GitHub's merge commit and skip the image and end-to-end jobs.
# The newest run decides, even when an older one is rerun after it. A rerun of failed jobs keeps the
# results of the others, so each job counts with its latest attempt.
require_passed() { # <sha> <branch, or prefix ending in *> <job names, one per line>
  local sha="$1" branch="$2" match run results missing
  match=".headBranch == \"$branch\""
  [[ "$branch" != *'*' ]] || match="(.headBranch | startswith(\"${branch%'*'}\"))"
  run="$(gh run list -R "$repo" --workflow fork.yml --commit "$sha" --limit 1000 --json databaseId,status,conclusion,headBranch,headSha,event \
    -q "[.[] | select(.headSha == \"$sha\" and .event != \"pull_request\" and $match)][0] | select(.) | \"\(.databaseId) \(.status) \(.conclusion)\"")"
  [[ "$run" == *" completed success" ]] || die "the newest Fork run of ${sha:0:9} on $branch has not passed (${run:-no run})"
  # GitHub answers 502 when asked for 100 of these jobs at once.
  results="$(gh api "repos/$repo/actions/runs/${run%% *}/jobs?filter=all&per_page=30" --paginate -q '.jobs[] | "\(.run_attempt)\t\(.conclusion)\t\(.name)"')"
  missing="$(LC_ALL=C comm -23 <(LC_ALL=C sort -u <<<"$3") <(awk -F '\t' '
    $1 > attempt[$3] || ($1 == attempt[$3] && $2 != "success") { attempt[$3] = $1; result[$3] = $2 }
    END { for (name in result) if (result[name] == "success") print name }' <<<"$results" | LC_ALL=C sort))"
  [[ -z "$missing" ]] || die "Fork run ${run%% *} of ${sha:0:9} on $branch has no passing job for:"$'\n'"$missing"
  echo "Fork run ${run%% *} passed on ${sha:0:9} ($branch), $(wc -l <<<"$3" | tr -d ' ') required jobs"
}

# The name must not start with "v": fork.yml publishes and production deploys from tags that do.
archive_tag() { # <sha>
  echo "archive/downstream-$(TZ=UTC git log -1 --date=short-local --format=%cd "$1")-${1:0:9}"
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
    [[ -z "$(git rev-list --merges "$new" "^$releases/$base" "^$upstream_main")" ]] || die "$branch has merge commits of its own"
    old_base="$(upstream_base "$old" "$(newest_release "$old")")"
    new_base="$(upstream_base "$new" "$base")"
    if [[ "${args[0]}" == cleanup ]]; then
      [[ "$new_base" == "$old_base" ]] || die "$branch is on a different upstream base (${new_base:0:9}, not ${old_base:0:9}); land it with sync"
      [[ "$(git rev-parse "$new^{tree}")" == "$(git rev-parse "$old^{tree}")" ]] || die "$branch changes files; git diff ${old:0:9} origin/$branch must be empty"
    else
      [[ "$new_base" != "$old_base" ]] || die "$branch is on the same upstream base as downstream; land it with cleanup"
      ! git merge-base --is-ancestor "$new_base" "$old_base" || die "$branch is on an older upstream base than downstream; to go back, see Recovery in FORK.md"
    fi
    jobs="$(full_run_jobs "$new")"
    require_passed "$new" "$branch" "$jobs"
    echo "downstream: ${old:0:9} -> ${new:0:9}, $(git rev-list --count "$new" "^$releases/$base" "^$upstream_main") commits of ours on $base"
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
    if grep -q "^$sha" <<<"$tags"; then die "downstream is already released"; fi
    last="$(sed -nE 's/.*-prateek\.([0-9]+)$/\1/p' <<<"$tags" | sort -n | tail -n 1)"
    tag="$base-prateek.$((${last:-0} + 1))"
    jobs="$(full_run_jobs "$sha")"
    require_passed "$sha" downstream $'Checks (server)\nChecks (client)'
    require_passed "$sha" 'prateek/sync-*' "$jobs"
    echo "$tag -> ${sha:0:9} $(git log -1 --format=%s "$sha")"
    remote="$(git ls-remote origin refs/heads/downstream | cut -f 1)"
    [[ "$remote" == "$sha" ]] || die "downstream moved to ${remote:0:9} during the checks; run this again"
    run_push origin "$sha:refs/tags/$tag"
    ;;
  *) usage >&2; exit 64 ;;
esac

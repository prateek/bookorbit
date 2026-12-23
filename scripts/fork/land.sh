#!/usr/bin/env bash
# Lands a sync branch and tags a release, after checking that the Fork workflow passed on the exact commit.
set -euo pipefail

usage() {
  cat <<'U'
Usage: scripts/fork/land.sh sync <branch> <old-downstream-sha> [--push]
       scripts/fork/land.sh release [--push]

sync     points downstream at <branch> and main at upstream/main, and tags the old downstream as
         archive/downstream-<commit date>-<sha>, in one atomic push.
         <old-downstream-sha> is the downstream commit the branch was rebased from; the push is
         refused if downstream has moved since.
release  tags downstream as the next v<upstream-version>-prateek.<n>. Pushing the tag publishes the
         image, and production deploys it. Refused unless the image and end-to-end jobs passed on
         that exact commit, in a run on a prateek/sync-* branch.

Both print what they would do and change nothing without --push.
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

release_tags() { grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -n 1; }

# Pull request runs are ignored: they test GitHub's merge commit and skip the image and end-to-end jobs.
# Job names are matched as substrings, because each end-to-end job's name includes its matrix values.
require_passed() { # <sha> <branch, or prefix ending in *> <job>...
  local sha="$1" branch="$2" match run job jobs
  shift 2
  match=".headBranch == \"$branch\""
  [[ "$branch" != *'*' ]] || match="(.headBranch | startswith(\"${branch%'*'}\"))"
  run="$(gh run list -R "$repo" --workflow fork.yml --commit "$sha" --limit 100 --json databaseId,status,conclusion,headBranch,headSha,event \
    -q "[.[] | select(.headSha == \"$sha\" and .event != \"pull_request\" and $match)][0] | select(.) | \"\(.databaseId) \(.status) \(.conclusion)\"")"
  [[ "$run" == *" completed success" ]] || die "the newest Fork run of ${sha:0:9} on $branch has not passed (${run:-no run})"
  jobs="$(gh run view "${run%% *}" -R "$repo" --json jobs -q '.jobs[] | select(.conclusion == "success") | .name')"
  for job in "$@"; do
    grep -qF "$job" <<<"$jobs" || die "Fork run ${run%% *} of ${sha:0:9} did not run a job named: $job"
  done
  echo "Fork run ${run%% *} passed on ${sha:0:9} ($branch)"
}

full_run=(Image "Checks (server)" "Checks (client)" "/ E2E - ")

# The name must not start with "v": fork.yml publishes and production deploys from tags that do.
archive_tag() { # <sha>
  echo "archive/downstream-$(TZ=UTC git log -1 --date=short-local --format=%cd "$1")-${1:0:9}"
}

run_push() {
  if [[ "$push" == true ]]; then
    git push "$@"
  else
    echo "Dry run. With --push this runs:"
    echo "  git push $*"
  fi
}

case "${args[0]:-}" in
  sync)
    [[ ${#args[@]} -eq 3 ]] || { usage >&2; exit 64; }
    branch="${args[1]}"
    old="$(git rev-parse --verify "${args[2]}^{commit}")"
    git fetch --quiet --no-tags origin '+refs/heads/downstream:refs/remotes/origin/downstream' '+refs/heads/main:refs/remotes/origin/main' "+refs/heads/$branch:refs/remotes/origin/$branch"
    git fetch --quiet --no-tags upstream '+refs/heads/main:refs/remotes/upstream/main' '+refs/tags/v*:refs/tags/v*'
    new="$(git rev-parse "origin/$branch")"
    [[ "$(git rev-parse origin/downstream)" == "$old" ]] || die "downstream moved to $(git rev-parse --short origin/downstream); rebase the new commits onto $branch first"
    base="$(git tag --merged "$new" | release_tags)"
    [[ -n "$base" ]] || die "$branch does not contain an upstream release"
    [[ -z "$(git rev-list --merges "$new" "^$base" ^upstream/main)" ]] || die "$branch has merge commits of its own"
    require_passed "$new" "$branch" "${full_run[@]}"
    echo "downstream: ${old:0:9} -> ${new:0:9}, $(git rev-list --count "$new" "^$base" ^upstream/main) commits of ours on $base"
    archive="$(archive_tag "$old")"
    echo "old downstream: $archive"
    run_push --atomic \
      "--force-with-lease=refs/heads/downstream:$old" \
      "--force-with-lease=refs/heads/main:$(git rev-parse origin/main)" \
      origin "$new:refs/heads/downstream" "$(git rev-parse upstream/main):refs/heads/main" "$old:refs/tags/$archive"
    ;;
  release)
    [[ ${#args[@]} -eq 1 ]] || { usage >&2; exit 64; }
    git fetch --quiet --no-tags origin '+refs/heads/downstream:refs/remotes/origin/downstream'
    sha="$(git rev-parse origin/downstream)"
    base="$(git tag --merged "$sha" | release_tags)"
    [[ -n "$base" ]] || die "downstream does not contain an upstream release"
    tags="$(git ls-remote --tags origin "refs/tags/$base-prateek.*")"
    if grep -q "^$sha" <<<"$tags"; then die "downstream is already released"; fi
    last="$(sed -nE 's/.*-prateek\.([0-9]+)$/\1/p' <<<"$tags" | sort -n | tail -n 1)"
    tag="$base-prateek.$((${last:-0} + 1))"
    require_passed "$sha" downstream "Checks (server)" "Checks (client)"
    require_passed "$sha" 'prateek/sync-*' "${full_run[@]}"
    echo "$tag -> ${sha:0:9} $(git log -1 --format=%s "$sha")"
    run_push origin "$sha:refs/tags/$tag"
    ;;
  *) usage >&2; exit 64 ;;
esac

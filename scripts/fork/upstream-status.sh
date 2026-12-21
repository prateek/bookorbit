#!/usr/bin/env bash
# Reports how far downstream is behind upstream's newest release.
# Exits 0 when current, 3 when a release is waiting, anything else on error.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

git fetch --quiet --no-tags origin downstream
git fetch --quiet --no-tags upstream '+refs/heads/main:refs/remotes/upstream/main' '+refs/tags/v*:refs/tags/v*'

newest_release() { grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -n 1; }
fork=origin/downstream
base="$(git tag --merged "$fork" | newest_release)"
latest="$(git ls-remote --tags --refs upstream | sed 's|.*refs/tags/||' | newest_release)"
[[ -n "$base" && -n "$latest" ]] || { echo "Could not find the upstream release tags." >&2; exit 1; }

if [[ "$base" == "$latest" ]]; then
  echo "downstream is on $base, upstream's newest release."
  exit 0
fi

releases="$(git tag --merged "$latest" --no-merged "$base" | grep -cE '^v[0-9]+\.[0-9]+\.[0-9]+$' || true)"
migrations="$(git diff --name-only --no-renames --diff-filter=A "$base" "$latest" -- 'server/src/db/migrations/*.sql' | wc -l | tr -d ' ')"
merge_status=0
merged="$(git merge-tree --write-tree --name-only --no-messages "$fork" "$latest")" || merge_status=$?
(( merge_status <= 1 )) || { echo "git merge-tree failed." >&2; exit 1; }
conflicts="$(sed 1d <<<"$merged" | grep -c . || true)"

echo "downstream is on $base; upstream released $latest on $(git log -1 --format=%cs "$latest")."
echo "- releases waiting: $releases"
echo "- upstream commits: $(git rev-list --count "$base..$latest")"
echo "- upstream migrations: $migrations"
echo "- files a merge would conflict in: $conflicts"
exit 3

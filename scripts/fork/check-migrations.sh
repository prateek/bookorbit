#!/usr/bin/env bash
# Upgrades a copy of a production backup with this checkout's migrations and checks the result.
# Everything runs in a throwaway PostgreSQL container; the dump is mounted read-only.
set -euo pipefail

usage() {
  cat <<'U'
Usage: scripts/fork/check-migrations.sh <pg_dump custom-format file> [<deployed release tag>]

First brings the backup to the deployed release (default: the newest v*-prateek.* tag) with that
release's own migrator, then upgrades it with this checkout. Fails when a journal migration is
missing, a second run changes the ledger, a table loses or gains rows, a dropped table held rows,
or the schema differs from a database migrated from empty. Prints table names and counts, no data.

SEED_SQL names a SQL file to run once the backup is on the deployed release, for tables the backup
leaves empty. PG_IMAGE overrides the PostgreSQL image (default pgvector/pgvector:pg18).
U
}
case "${1:-}" in -h | --help) usage; exit 0 ;; "") usage >&2; exit 64 ;; esac
absolute() {
  [[ -f "$1" ]] || { echo "No such file: $1" >&2; exit 64; }
  echo "$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
}
dump="$(absolute "$1")"
seed=""
[[ -z "${SEED_SQL:-}" ]] || seed="$(absolute "$SEED_SQL")"
cd "$(git rev-parse --show-toplevel)"
root="$PWD"
release="${2:-$(git tag --list 'v*-prateek.*' | sort -V | tail -n 1)}"
git rev-parse --quiet --verify "$release^{commit}" >/dev/null || { echo "Unknown release: $release" >&2; exit 64; }

work="$(mktemp -d)"
container="bookorbit-migration-check-$$"
# shellcheck disable=SC2329 # run by the trap
cleanup() { docker rm -f -v "$container" >/dev/null 2>&1 || true; rm -rf "$work"; }
trap cleanup EXIT

docker run -d --name "$container" -p 127.0.0.1::5432 -v "$dump:/backup.dump:ro" \
  -e POSTGRES_USER=bookorbit -e POSTGRES_PASSWORD=bookorbit "${PG_IMAGE:-pgvector/pgvector:pg18}" >/dev/null
# The image's setup phase listens on the socket only, so wait on TCP.
for _ in $(seq 1 60); do docker exec "$container" pg_isready -q -h 127.0.0.1 -U bookorbit && break; sleep 1; done
port="$(docker port "$container" 5432/tcp | sed 's/.*://')"

db() { docker exec -i "$container" psql -X -U bookorbit -v ON_ERROR_STOP=1 -At -d "$@"; }
migrate() { # <server directory> <database>
  if ! (cd "$1" && DATABASE_URL="postgres://bookorbit:bookorbit@127.0.0.1:$port/$2" ./node_modules/.bin/tsx src/scripts/migrate.ts) >"$work/migrate.log" 2>&1; then
    cat "$work/migrate.log" >&2
    exit 1
  fi
  grep -E '\[(end|fail)\]' "$work/migrate.log" | cut -c1-240 || true
}
counts() {
  db "$1" <<'S' | sort
select format('select %L, count(*) from public.%I', relname, relname)
from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' \gexec
S
}
ledger() { db "$1" -c 'select hash, created_at from drizzle.__drizzle_migrations order by hash'; }
# PostgreSQL rewrites some constraints when a dump is restored, so reload both schemas before comparing.
# Compare the lines as a set, because an upgraded table keeps its columns in the order they were added.
schema() {
  docker exec "$container" sh -ec "
    createdb -U bookorbit $1_reloaded
    pg_dump -U bookorbit --schema-only --no-owner --no-acl -Fc -d $1 | pg_restore --exit-on-error -U bookorbit -d $1_reloaded
    pg_dump -U bookorbit --schema-only --no-owner --no-acl -d $1_reloaded" |
    grep -vE '^(--|\\|SET |SELECT pg_catalog|$)' | sed 's/,$//' | sort
}

failed=0
problem() { echo "FAIL: $1"; failed=1; }

db postgres -c 'create database upgraded' >/dev/null
docker exec "$container" pg_restore --exit-on-error --no-owner --no-acl -U bookorbit -d upgraded /backup.dump

echo "== backup to $release"
mkdir "$work/release"
git archive "$release" server/src server/tsconfig.json server/package.json | tar -x -C "$work/release"
ln -s "$root/server/node_modules" "$work/release/server/node_modules"
migrate "$work/release/server" upgraded
[[ -z "$seed" ]] || db upgraded <"$seed" >/dev/null
counts upgraded >"$work/before"

echo "== $release to $(git describe --always --dirty)"
SECONDS=0
migrate "$root/server" upgraded
echo "upgrade took ${SECONDS}s"
counts upgraded >"$work/after"
ledger upgraded >"$work/ledger"
migrate "$root/server" upgraded
ledger upgraded | cmp -s - "$work/ledger" || problem "a second run changed the ledger"

node -e '
  const { createHash } = require("node:crypto"); const { readFileSync } = require("node:fs");
  const dir = "server/src/db/migrations/";
  for (const { tag } of JSON.parse(readFileSync(dir + "meta/_journal.json", "utf8")).entries)
    console.log(createHash("sha256").update(readFileSync(dir + tag + ".sql")).digest("hex"));
' | sort >"$work/journal"
cut -d'|' -f1 "$work/ledger" | sort >"$work/applied"
echo "ledger rows: $(wc -l <"$work/applied" | tr -d ' '), journal entries: $(wc -l <"$work/journal" | tr -d ' ')"
cmp -s "$work/journal" "$work/applied" || problem "the ledger and the journal hold different migrations"

cut -d'|' -f1 "$work/before" >"$work/before.names"
cut -d'|' -f1 "$work/after" >"$work/after.names"
while read -r table; do
  rows="$(grep "^$table|" "$work/before" | cut -d'|' -f2)"
  echo "dropped table: $table ($rows rows)"
  [[ "$rows" == 0 ]] || problem "$table held $rows rows"
done < <(comm -23 "$work/before.names" "$work/after.names")
changed="$(join -t'|' "$work/before" "$work/after" | awk -F'|' '$2 != $3 { print $1 ": " $2 " -> " $3 }')"
[[ -z "$changed" ]] || problem "row counts changed: $changed"

db postgres -c 'create database fresh' >/dev/null
migrate "$root/server" fresh
schema upgraded >"$work/schema.upgraded"
schema fresh >"$work/schema.fresh"
diff "$work/schema.upgraded" "$work/schema.fresh" || problem "the upgraded schema differs from a fresh one (< upgraded, > fresh)"

(( failed == 0 )) && echo "OK: $(wc -l <"$work/after" | tr -d ' ') tables checked"
exit "$failed"

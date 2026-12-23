# Downstream fork

`prateek/bookorbit` is a downstream fork of [bookorbit/bookorbit](https://github.com/bookorbit/bookorbit) that carries Prateek's changes on top of upstream releases and deploys them to his own instance. Keep the divergence small: when upstream ships an equivalent of a change we carry, take theirs and drop ours. [FORK-CHANGES.md](FORK-CHANGES.md) lists what we carry and when each part can go.

## Model

- `downstream`, the default branch, is an upstream release tag plus our commits. It is rebased onto each new release, never merged, and every deploy comes from it.
- `main` is a mirror of upstream `main` with nothing of ours on it. It moves only when a sync lands.
- Each of our commits is either upstreamable or fork-only:
  - An upstreamable commit is one logical change with its tests and nothing fork-specific, so it cherry-picks onto upstream as it stands.
  - A fork-only commit, such as this file or the fork workflow, uses the `fork` scope (`docs(fork):`, `ci(fork):`) and stays here.
- Fold a fix into the commit it fixes with `git commit --fixup=<sha>` and `git rebase --autosquash <base>`, then push the rewritten topic branch with `git push --force-with-lease`. `downstream` itself is rewritten only through `land.sh`.
- A schema change and its generated migration share one commit; see [Migrations](#migrations).
- Work happens on topic branches off `downstream` (`prateek/<short-description>`), and PRs open against `downstream` on this fork. Nothing goes to `bookorbit/bookorbit` unless Prateek asks for that change to be sent; see [Send a change upstream](#send-a-change-upstream).
- Land a PR with `gh pr merge <number> --rebase --match-head-commit <sha>` once the Fork workflow passes on that commit. A merge commit would break the linear stack that a sync rebases, and `land.sh` refuses one. Landing on `downstream` deploys nothing; only a [release](#cut-a-release) does.

## Write changes that rebase

Every line we change in an upstream file is a conflict at the next release, and every conflict is resolved by hand or by rerere replaying an old resolution that may no longer fit. The fork grows features anyway, so the aim is to add rather than alter:

- Prefer new files over edits. A feature lives in its own directory (`client/src/features/<name>/`, `server/src/modules/<name>/`) and reaches upstream code through the smallest seam that works, usually one import and one call. When a seam grows past a few lines, move the logic into the feature and leave the call behind.
- Reuse upstream's endpoints, services and types before adding any. A client-only change rebases for free; a new endpoint is a server file we own forever; a schema change is permanent once production has run it (see [Migrations](#migrations)) and needs Prateek's go-ahead first.
- Match upstream's style exactly and never reformat, reorder or tidy an upstream file in passing. Cleanup outside the task is a conflict with no payoff.
- Extend upstream types with optional fields, so upstream's own callers keep compiling. Put new tests in new files next to the feature; when an upstream test must change, change only the assertion the feature invalidated.
- Before starting, check that upstream is not already shipping the same thing (`git fetch upstream`, then search `upstream/main`). If it lands later, take theirs and drop ours.
- One commit is one logical change with its tests, buildable on its own, in an order where each commit stands on the ones before it: libraries first, then wiring, then the surface that uses them. When several commits touch one file, stage each commit's hunks separately (`git add -p`) so a shared file such as `client/src/main.ts` carries only that commit's seam. Write the body as the paragraph an upstream PR could reuse: what changed, why, and what stays out.
- A change that only makes sense here (CI, this file, agent guidance, deploy config) uses the `fork` scope; everything else is written as if upstream will review it.
- When a change adds, reshapes or removes something we carry, update its entry in [FORK-CHANGES.md](FORK-CHANGES.md) in the same PR.

## Sync with upstream

A sync rebases `downstream` onto upstream's newest release tag, on a branch, with a PR that carries the review. Sync each release as it ships: the longer the wait, the more upstream has rebuilt under our commits, and the more ships to production at once. `scripts/fork/upstream-status.sh` reports whether a release is waiting and how many files would conflict.

A clone needs the `upstream` remote and rerere, which records each conflict resolution and replays it in later rebases:

```sh
git remote add upstream https://github.com/bookorbit/bookorbit.git
git config rerere.enabled true
git config gc.rerereResolved 730
git config gc.rerereUnresolved 90
git config push.followTags false
```

By default Git drops a resolution that has gone unused for 60 days and an unfinished one after 15, which can fall between two syncs. The cache is `rr-cache` in the clone's Git directory and no push carries it, so back it up, and copy it into a new clone. `push.followTags` stays off because pushing a branch would otherwise take local release tags along, and those deploy.

The examples below use `v3.14.0`.

1. Run `scripts/fork/upstream-status.sh`; it also fetches upstream's tags. To ship upstream fixes that no release carries yet, use `upstream/main` as the base and keep the newest release's version in the tag.
2. Branch from `downstream` and note its commit, which landing needs: `git switch --no-track -c prateek/sync-v3.14.0 origin/downstream && git rev-parse HEAD`. CI recognizes a sync by the `prateek/sync-` prefix. Copy the scripts out with `cp -R scripts/fork/. /tmp/bookorbit-fork`: the rebase takes them out of the working tree until it replays the commit that adds them.
3. [Fold follow-up commits](#fold-follow-up-commits) while still on the old base, so each conflict comes up once and in the commit that owns the code. Then push the result where a reviewer can fetch it, `git push --no-follow-tags origin HEAD:refs/heads/prateek/folded-v3.14.0`, which starts no CI. Delete that branch after landing.
4. Run `git -c merge.conflictStyle=zdiff3 rebase v3.14.0` and, once it stops for the first time, `pnpm install`. At each stop:
   - Review every resolution rerere replays against upstream's current code.
   - Keep our behavior, rebuilt on what upstream has now. Drop a commit only when upstream ships the same thing, and record it for the PR.
   - When the commit adds a migration, follow [Migrations](#migrations).
   - When `route-inventory/manifest.json` conflicts, resolve the `routes-*.json` chunks, take either side of the manifest, and run `node /tmp/bookorbit-fork/recount-routes.mjs`.
   - Check the packages the commit touches (type check, lint, and the nearby tests), so a mistake is fixed in the commit that owns it.

   Done when `git log --oneline v3.14.0..HEAD` lists exactly our commits and [FORK-CHANGES.md](FORK-CHANGES.md) matches them: remove what was dropped, and check each "Drop when" against what the new release ships.

5. If either side changed the schema or added a migration, run the [upgrade check](#check-the-upgrade) against a recent production backup.
6. Push the branch. The Fork workflow runs the checks, builds the image and starts it, and runs upstream's end-to-end suites. A suite that fails on a [deliberate difference](FORK-CHANGES.md#deliberate-differences) needs its assertion updated in the commit that owns the behavior; any other failure is a bug in the rebase until shown otherwise. Three upstream tests are known to fail now and then: `scanner-file-operations`, when the file watcher misses a rename under load; `metadata-cache`, in "clears one provider and then everything", when the background sweep that the test before it started deletes its rows; and the server unit test `cover-slot-reconciler`, which runs real ffmpeg. For those, confirm from the log that it is the same failure, then rerun it on the same commit with `gh run rerun <run-id> --failed`.
7. Open a PR against `downstream` that lists the dropped commits, the commits whose behavior changed, the upgrade check's result, and the commit from step 2. GitHub reports conflicts and offers a merge button because the branch rewrites `downstream`; never use the button. Review our changes with `git range-diff <old-base>..origin/prateek/folded-v3.14.0 v3.14.0..<branch>`; comparing with the unfolded `downstream` would report every fold as a change.
8. Have someone who did not do the rebase review the range-diff for our behavior lost in the merge. Then run the built image against the upgraded backup copy, with the container restrictions production uses, and at phone and desktop widths sign in, open the dashboard and statistics, check that the reader opens a book at its saved place and saves a new one, and open the screens with the most conflicts. Tests written for either side alone can all pass while the combination is wrong.

Land other PRs before a sync starts or after it lands. The same goes for a cleanup. If `downstream` moves in between, rebase the new commits onto the branch.

### Fold follow-up commits

Fold a commit that only fixes or extends an earlier one of ours into it, before the rebase onto a new release and never during it. Start from `origin/downstream` and stay on its upstream base:

1. Run `git rebase -i <old-base>`, move each follow-up below the commit it belongs to and mark it `fixup`. Reword the commit when the follow-up's message holds a reason or a `Fixes` line worth keeping.
2. Check that each rewritten commit still builds, with the checks the rebase uses (type check, lint and the nearby tests).
3. Require an empty `git diff <old-downstream-commit> HEAD`. Anything it prints was lost or changed in the fold; fix that before going on.

Keep apart:

- Migrations that production has run. Never merge two, split one or edit the SQL, even when a single migration would read better: production knows each file by its hash. Each stays in the commit with its schema change, one migration per commit, which `renumber-migration.mjs` requires.
- An upstreamable commit and a `fork` one.
- Two features that could go upstream or be dropped separately.

A cleanup can also land without a new release. Do it on a branch named `prateek/sync-cleanup-<date>`, push it, and once the Fork workflow has passed run `scripts/fork/land.sh cleanup <branch> <old-downstream-commit>`, then again with `--push`. It refuses a branch that changes any file or the upstream base, and leaves `main` alone. It needs no PR, since there is no change to review; GitHub would offer to merge one, which must not happen.

### Land a sync

`scripts/fork/land.sh sync <branch> <old-downstream-commit>` checks that `downstream` is still at that commit, that the branch is a linear stack on a different upstream base from the old one, and that the Fork workflow passed on its exact head, end-to-end suites included. It then prints one atomic push that points `downstream` at the branch and `main` at `upstream/main`, and tags the old `downstream` as `archive/downstream-<commit date>-<sha>`, so commits that no release tag holds stay reachable. Repeat it with `--push` to land. Done when the Fork workflow passes on `downstream` and `gh workflow list -R prateek/bookorbit` shows only Fork, since the new `main` can bring workflow files that start out active. GitHub marks the PR merged by itself.

After a sync or a cleanup lands, branches cut from the old `downstream` need `git rebase --onto origin/downstream <old-downstream-commit>`.

## Cut a release

A release tags `downstream` as `v<upstream-version>-prateek.<n>`, where `<n>` starts at 1 for each upstream version and increments for each later release on the same one.

1. Fetch with `git fetch origin`, then get a full CI run on the exact commit. A push to `downstream` runs only the checks, and a squash or rebase merge gives the commit a new SHA that the PR's runs do not cover. Unless a sync or cleanup just landed this commit, push it to a throwaway sync branch and wait for the run to pass:

   ```sh
   git push --no-follow-tags origin "$(git rev-parse origin/downstream):refs/heads/prateek/sync-release-<version>"
   ```

   Delete the branch after the release.

2. Run `scripts/fork/land.sh release`, which checks that the Fork workflow passed on `downstream` and that a run on a `prateek/sync-*` branch passed on the same commit, with every end-to-end suite the commit lists. The newest such run decides, so a later one replaces an earlier pass. It then prints the next tag. Repeat it with `--push`. **Pushing the tag deploys to production.** Done when the Fork workflow's run summary shows the published `ghcr.io/prateek/bookorbit:<version>@sha256:...` reference, which `ghcr.io/prateek/bookorbit:release` now also points to.
3. Watch the deploy as the infra runbook's Deploys section describes (`hosts/prateek-books/README.md` in `prateek/infra`): prateek-books' reconcile timer picks up the newest release once `release` points at it, pins it by digest behind a database dump, and reverts it if it fails its health checks. Done when the reconcile journal shows `deployed reader <version>`. The app refuses to start with a migration missing, so a healthy deploy has applied them all. To show that reading progress survived, compare `reading_progress` with the dump reconcile took, not with a snapshot from before the tag: people keep reading until the app stops, so an earlier snapshot can differ for a harmless reason.

   Watch with single light commands: `systemctl --user show prateek-books-reconcile.service -p ActiveState,Result`, `docker ps` and the health URL. Do not poll `journalctl` on the VM. It maps the journal files into memory, and on 2026-12-22 the journal was 3.3 GB on a VM with 4 GB of RAM and no swap. A loop that ran `journalctl` every 5 seconds to wait for the 3.13.0-prateek.2 deploy ran the VM out of memory from 05:25 to 05:51 UTC. The kernel killed the reader about 20 times and, at 05:26, the systemd user manager, which stopped reconcile, the hourly sync and the run-control bridge until it was started again at 05:53 with `sudo systemctl start user@1000.service`. PostgreSQL stayed up and the saved reading progress was intact. Stopping the local `ssh` did not stop the loop on the VM, so after interrupting a remote loop, confirm there that it is gone.

4. Publish the release notes with `gh release create <tag> -R prateek/bookorbit --verify-tag --latest --title 'BookOrbit <version>' --notes-file <file>`: what upstream's version brings, what changed in our commits, and which migrations cannot be undone by going back to the old image. Comment on the sync PR with a link to the release.

Before starting a library scan on production, check the files that have reading progress. A scan rehashes a file whose size or modification time differs from its `book_files` row, which is also what a copy or restore that changes modification times leads to. When the new hash differs from `file_hash`, the scan treats the file as replaced and clears its exact reading position, keeping the percentage and the last-read time. So compare size, `mtime` and hash for those files first; `file_hash` is KOReader's partial MD5 (`server/src/common/utils/file-hash.utils.ts`), which `md5sum` never matches. A release does not start a scan by itself.

Landing and tagging run from a clone with Prateek's credentials. The Actions token cannot push upstream's changes to workflow files, and a tag it pushes starts no workflow.

## Migrations

drizzle's own migrator applies a journal entry only when its `when` is newer than the newest `created_at` in `drizzle.__drizzle_migrations`, so an upstream migration stamped earlier than one of ours that production already ran would be skipped. `server/src/scripts/migrate.ts` closes that gap before drizzle runs:

- `reconcileMigrationLedgerTimestamps` resets each applied row's `created_at` to the journal `when` of the migration with the same hash.
- `applyOutOfOrderMigrations` applies, in journal order and in one transaction, every journal entry missing from the ledger whose `when` is not newer than the newest applied one. It logs `[db.migrate_out_of_order]`.
- After drizzle runs, `findSkippedMigrations` exits 1 if any journal entry is still missing, and the app does not start.

Once production has run one of our migrations, it is append-only: fix it with a new migration. Our migrations share a commit with their schema change.

When a rebase stops on a commit that adds a migration, resolve `server/src/db/schema`, build the shared types (`pnpm --filter @bookorbit/types build`), and run the copy of `scripts/fork` made before the rebase:

```sh
node /tmp/bookorbit-fork/renumber-migration.mjs
```

It puts our migration after the last one on the new base, with the next number, a `when` that keeps the journal increasing, and a snapshot that Drizzle Kit generates from the resolved schema. The SQL stays byte-identical, so its hash does too and production only re-stamps the row. If the resolved schema would generate different SQL, the script prints the difference and stops: production already ran the original, so fix the schema. Pass `--custom` for a migration that changes only data.

After the rebase, `pnpm db:generate verify` in `server/` must report no schema changes, and `server/src/db/migration-journal.test.ts` must pass.

When upstream moves to a drizzle version that applies migrations by name, drop `applyOutOfOrderMigrations` and the `when` adjustment in `renumber-migration.mjs`.

### Check the upgrade

CI only migrates an empty database. To prove the upgrade production will run, restore a recent backup into a throwaway container (Docker must be running) and migrate it from the deployed release:

```sh
scripts/fork/check-migrations.sh <backup>/bookorbit.dump
```

It fails when a migration is missing, a second run changes the ledger, a table's row count changes, a dropped table held rows, or the schema differs from a fresh database. An upstream migration that moves data can change a row count legitimately; confirm it from the SQL and say so in the PR. Empty tables prove nothing, so give the ones our migrations created a few rows with `SEED_SQL=<file.sql>`. Backups are private: keep them and anything read from them out of the repo and the PR.

### Skipped-migration check

The startup guard runs this check on every start. To run it by hand after a deploy, compare hashes, which `created_at` rewrites cannot hide:

```sh
docker exec bookorbit-app sh -c 'cd /app/migrations && node -e "for (const e of require(\"./meta/_journal.json\").entries) console.log(e.tag)" | while read t; do sha256sum "$t.sql" | cut -d" " -f1; done' | sort > /tmp/journal
docker exec bookorbit-db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "select hash from drizzle.__drizzle_migrations"' | sort > /tmp/applied
comm -23 /tmp/journal /tmp/applied
```

Each printed line is a migration production never applied.

## Send a change upstream

Upstream closes a PR whose approach a maintainer has not approved in an issue first, and asks for a description and a demo video made by a person (`.github/pull_request_template.md`), so Prateek has to do that part.

Cherry-pick the upstreamable commit onto upstream `main` in a branch named `BO-<issue>-<short-description>` (upstream CI enforces the name and checks that the issue exists), then open the PR against `bookorbit/bookorbit`. Once upstream merges it, the next rebase drops our copy or stops on a conflict that upstream's version settles.

## GitHub Actions

`.github/workflows/fork.yml` is the fork's only active workflow. It checks pushes and PRs to `downstream`, publishes images from `v*-prateek.*` tags, and builds an unpublished image on a manual run. A push to a `prateek/sync-*` branch runs the checks, the unpublished image and upstream's end-to-end suites, because GitHub skips the PR run while the PR conflicts. Before any push, the image job starts the built image against an empty PostgreSQL and fails unless every migration applies and `/api/v1/health` answers. Every image carries `org.opencontainers.image.revision` set to the commit it was built from, the tagged commit for a release, so a host can check that `release` came from the tag it expects. Each push to `downstream` also disables every other workflow, since upstream's fail without upstream's secrets or publish upstream builds under this fork. Fork CI changes go in `fork.yml`.

### Run the end-to-end suites locally

Start a PostgreSQL container on a spare port, then run a suite from `pnpm run e2e:list`. `CI=true` stops the runner from starting its own database through Compose:

```sh
CI=true NODE_ENV=test JWT_SECRET=local-e2e-secret-1234 JWT_EXPIRES_IN=15m JWT_REFRESH_EXPIRES_IN=7d \
BOOKS_PATH=../local/data APP_DATA_PATH="$(mktemp -d)" APP_URL=http://localhost:6263 \
E2E_DATABASE_URL=postgres://bookorbit:bookorbit@localhost:<port>/bookorbit_e2e \
pnpm run e2e:run -- series-next-book
```

The migration suites run much faster on a PostgreSQL started with `-c fsync=off`. `djvu-reader` needs `ddjvu` and `djvused` from DjVuLibre on the `PATH`.

## Recovery

Release tags pin every shipped state, and `git ls-remote --tags origin 'archive/*'` lists the tip of `downstream` before each landing that rewrote it. Rewrite `downstream` only through `land.sh`, which makes that tag. An archive tag's name must never start with `v`, because pushing a release tag deploys. To undo a landing, take the previous SHA from its archive tag, or from the [Activity page](https://github.com/prateek/bookorbit/activity) after a push made by hand. Push the bad tip as an `archive/` tag too if anything on it is worth keeping, then point the branch back:

```sh
gh api -X PATCH repos/prateek/bookorbit/git/refs/heads/downstream -f sha=<previous-sha> -F force=true
```

Bring upstream in only through a sync. GitHub's Sync fork button on `downstream` merges upstream in or discards our commits.

#!/usr/bin/env node
// Renumbers a fork migration after upstream's, in the middle of a rebase. See FORK.md, "Migrations".

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const usage = `Usage: node scripts/fork/renumber-migration.mjs [--custom] [<commit>]

Run it while a rebase is stopped on a commit that adds a migration, after resolving server/src/db/schema.
<commit> is the original commit and defaults to REBASE_HEAD. HEAD must be the new parent.

  --custom   the migration changes data only, so Drizzle Kit has no schema change to generate from`;

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log(usage);
  process.exit(0);
}
const custom = args.includes("--custom");
const positional = args.filter((arg) => arg !== "--custom");
if (positional.length > 1 || positional.some((arg) => arg.startsWith("-"))) fail(usage);

const git = (...gitArgs) => execFileSync("git", gitArgs, { encoding: "utf8", maxBuffer: 1 << 28 });
process.chdir(git("rev-parse", "--show-toplevel").trim());

const dir = "server/src/db/migrations";
const journalPath = `${dir}/meta/_journal.json`;
const commit = resolveCommit(positional[0] ?? "REBASE_HEAD");

const added = git("diff-tree", "--no-commit-id", "--no-renames", "--name-only", "--diff-filter=A", "-r", commit, "--", dir)
  .split("\n")
  .filter((path) => path.endsWith(".sql"));
if (added.length !== 1) fail(`${commit.slice(0, 9)} adds ${added.length} migrations; expected one.`);

const oldTag = basename(added[0], ".sql");
const originalSql = git("show", `${commit}:${added[0]}`);
const originalWhen = JSON.parse(git("show", `${commit}:${journalPath}`)).entries.find((entry) => entry.tag === oldTag).when;

const atHead = new Set(git("ls-tree", "-r", "--name-only", "HEAD", "--", dir).split("\n"));
git("checkout", "HEAD", "--", dir);
const extra = git("ls-files", "--", dir)
  .split("\n")
  .filter((path) => path && !atHead.has(path));
if (extra.length > 0) git("rm", "-q", "-f", "--", ...extra);

const previous = JSON.parse(readFileSync(journalPath, "utf8")).entries.at(-1);
const name = oldTag.replace(/^\d+_/, "");
const before = new Set(readdirSync(dir));
const generated = spawnSync("node_modules/.bin/drizzle-kit", ["generate", ...(custom ? ["--custom"] : []), "--name", name], {
  cwd: "server",
  stdio: ["ignore", "pipe", "pipe"],
  encoding: "utf8",
});
const created = readdirSync(dir).filter((file) => file.endsWith(".sql") && !before.has(file));
if (generated.status !== 0 || created.length !== 1) {
  console.error(`${generated.stdout ?? ""}${generated.stderr ?? ""}`.trim().split("\n").slice(-15).join("\n"));
  fail(
    `Drizzle Kit wrote no migration for ${oldTag}. Check that server/src/db/schema is resolved and @bookorbit/types is built, or pass --custom if it changes only data.`,
  );
}

const newTag = basename(created[0], ".sql");
const sqlPath = `${dir}/${created[0]}`;
const generatedSql = readFileSync(sqlPath, "utf8");
writeFileSync(sqlPath, originalSql);

const journal = JSON.parse(readFileSync(journalPath, "utf8"));
const entry = journal.entries.at(-1);
entry.when = originalWhen > previous.when ? originalWhen : previous.when + 1;
const headJournal = git("show", `HEAD:${journalPath}`);
writeFileSync(journalPath, JSON.stringify(journal, null, 2) + (headJournal.endsWith("\n") ? "\n" : ""));

console.log(`${oldTag} -> ${newTag} (when ${entry.when}); SQL unchanged, snapshot regenerated`);

git("add", "--", dir);

if (!custom && generatedSql.trim() !== originalSql.trim()) {
  const scratch = mkdtempSync(join(tmpdir(), "renumber-migration-"));
  writeFileSync(join(scratch, "generated.sql"), generatedSql);
  spawnSync("diff", ["-u", join(scratch, "generated.sql"), sqlPath], { stdio: "inherit" });
  rmSync(scratch, { recursive: true });
  fail(
    "The resolved schema generates different SQL from the migration production ran (diff above). Fix the schema and rerun, or continue the rebase if the SQL was edited by hand on purpose.",
  );
}

function resolveCommit(name) {
  const result = spawnSync("git", ["rev-parse", "--verify", "--quiet", `${name}^{commit}`], { encoding: "utf8" });
  if (result.status !== 0) fail(`${name} is not a commit. Run this while a rebase is stopped, or name the original commit.`);
  return result.stdout.trim();
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

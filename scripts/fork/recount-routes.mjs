#!/usr/bin/env node
// Recomputes the authorization matrix manifest's totals from its route chunks, so a rebase conflict
// in the totals can be settled by taking either side and running this.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const dir = join(root, "server/test/e2e/authorization-matrix/route-inventory");
const manifestPath = join(dir, "manifest.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const routes = manifest.routeChunks.flatMap((chunk) => JSON.parse(readFileSync(join(dir, chunk), "utf8")));

function tally(existing, keysOf) {
  const counts = Object.fromEntries(Object.keys(existing).map((key) => [key, 0]));
  for (const key of routes.flatMap(keysOf)) counts[key] = (counts[key] ?? 0) + 1;
  return Object.fromEntries(Object.entries(counts).filter(([, count]) => count > 0));
}

manifest.totalRoutes = routes.length;
manifest.byPermission = tally(manifest.byPermission, (route) => (route.permissions.length > 0 ? route.permissions : ["(none)"]));
manifest.byLibraryAccess = tally(manifest.byLibraryAccess, (route) => route.libraryAccess);
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`${routes.length} routes counted in ${manifestPath}`);

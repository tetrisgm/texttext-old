/**
 * Finishes account deletions whose purge did not complete.
 *
 * A deletion is CLOSE then PURGE. CLOSE is atomic, so an account is always
 * fully closed or not closed at all. PURGE is a resumable sequence, and a
 * function timeout partway through leaves the tombstone open with rows still
 * owed. Signing in with the same identity resumes it automatically; this
 * command is for the accounts that never come back.
 *
 * A HUMAN RUNS THIS. It must never be wrapped in a launchd job, cron entry, CI
 * schedule, watcher or git hook, and no such trigger may be installed. Deleting
 * data on a timer is exactly the class of thing the project contract forbids.
 *
 *   npx tsx scripts/finish-pending-account-deletions.ts
 *   npx tsx scripts/finish-pending-account-deletions.ts --list
 */

import { loadEnvConfig } from "@next/env";

loadEnvConfig(process.cwd(), true, { info() {}, error() {} });

const listOnly = process.argv.includes("--list");

async function main(): Promise<void> {
  if (!process.env.DATABASE_URL) {
    console.log("DATABASE_URL is not configured; nothing to do.");
    return;
  }
  const { listPendingAccountTombstones } = await import("@/lib/store");
  const pending = await listPendingAccountTombstones();
  if (pending.length === 0) {
    console.log("No account deletions are pending.");
    return;
  }

  console.log(`${pending.length} account deletion(s) pending:`);
  for (const tombstone of pending) {
    console.log(
      `  handle=${tombstone.handle ?? "-"} username=${tombstone.username ?? "-"} subHash=${tombstone.subHash.slice(0, 12)}...`,
    );
  }
  if (listOnly) return;

  const { purgeAccount } = await import("@/lib/account-deletion");
  let finished = 0;
  for (const tombstone of pending) {
    const label = tombstone.handle ?? tombstone.subHash.slice(0, 12);
    try {
      if (await purgeAccount(tombstone)) {
        finished += 1;
        console.log(`  finished ${label}`);
      } else {
        console.log(`  in progress ${label}`);
      }
    } catch (error) {
      console.error(`  FAILED ${label}`, error instanceof Error ? error.name : "Unknown error");
    }
  }
  if (finished !== pending.length) process.exitCode = 1;
  console.log(`Finished ${finished} of ${pending.length}.`);
}

// Not `await main()`: tsx transforms this file as CJS, where a top-level
// await is a transform error, so the documented command above died before it
// read a single row. tsc did not see it, because tsc checks this as ESM.
main().catch((error) => {
  console.error(error);
  process.exit(1);
});

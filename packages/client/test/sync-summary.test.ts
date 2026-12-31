/** What the Account sync window says after a sync. */
import { syncSummary } from "../src/lib/syncSummary";

let fail = 0;
const check = (name: string, actual: string, expected: string) => {
  const ok = actual === expected;
  if (!ok) fail++;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `\n         expected ${expected}\n         actual   ${actual}`}`);
};
check("nothing to do", syncSummary({ imported: 0, removed: 0, exported: 0 }), "Everything is up to date.");
check("one title", syncSummary({ imported: 1, removed: 0, exported: 0 }), "Updated 1 title from Plex.");
check("everything", syncSummary({ imported: 12, removed: 3, exported: 2 }),
  "Updated 12 titles from Plex. Removed 3 titles no longer watched in Plex. Sent 2 titles to Plex.");
check("a server from before removals", syncSummary({ imported: 0, exported: 1 }), "Sent 1 title to Plex.");
process.exit(fail ? 1 : 0);

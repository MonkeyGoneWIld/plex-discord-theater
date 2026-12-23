/** Being kept out on purpose, said as that and not as a connection that failed (lib/refusals.ts). */
import fs from "node:fs";
import { ApiError } from "../src/lib/api";
import { canTryAgain, endedBy, endedHeading, refusalHeading } from "../src/lib/refusals";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n       expected ${e}\n       got      ${a}`); }
}

check("each has a heading of its own", ["guild-not-permitted", "user-not-permitted", "dm-not-permitted", "session-timed-out", "session-ended", "access-ended", "not-set-up"].map(refusalHeading),
  ["Server not authorized", "Access required", "Not available in personal chats", "Session timed out", "Session ended", "Access ended", "Setup required"]);
{
  // Every one the server can give, so that none of them is said to be a connection that failed.
  const read = (file: string) => fs.readFileSync(new URL(`../../server/src/${file}`, import.meta.url), "utf8");
  const source = read("services/guild-access.ts");
  const codes = [/interface Refusal \{\s*code: ([^;]+);/.exec(source)![1]!, ...["index.ts", "middleware/proxy-auth.ts"].flatMap((file) => read(file).match(/code: "[a-z-]+"/g) ?? [])]
    .flatMap((text) => [...text.matchAll(/"([^"]+)"/g)].map((m) => m[1]!));
  check(`  and so has every code of the server's (${codes.length})`, [codes.length > 5, codes.filter((c) => !refusalHeading(c))], [true, []]);
}
check("trying again is offered where it can go another way, not where the place is ruled out", ["user-not-permitted", "session-ended", "dm-not-permitted", "not-through-discord"].map(canTryAgain), [true, true, false, false]);
check("ended while they were in it: that it ended, and of a time-out that it was that",
  ["access-ended", "user-not-permitted", "guild-not-permitted", "dm-not-permitted", "session-timed-out", "membership-unverified", "something new"].map(endedHeading),
  ["Access ended", "Access ended", "Access ended", "Access ended", "Session timed out", "Membership not confirmed", "Session ended"]);
check("anything else is a connection that failed", [refusalHeading("constructor"), refusalHeading(null), refusalHeading("rate-limited")], [null, null, null]);
check("a page that was away learns why from the server's answer",
  endedBy(new ApiError("This session has timed out after 72 hours.", 403, "session-timed-out")), { code: "session-timed-out", message: "This session has timed out after 72 hours." });
check("  the server being down, or a session it has lost, isn't that",
  [endedBy(new ApiError("x", 503, "session-timed-out")), endedBy(new ApiError("x", 401, null)), endedBy(new TypeError("Failed to fetch")), endedBy(null)], [null, null, null, null]);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

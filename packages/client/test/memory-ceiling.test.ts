/**
 * Where the page gives memory back (lib/memoryCeiling): never past where a
 * Discord window dies, about 3 GB, whatever Chrome says the page may use.
 */
import { MEMORY_CEILING_MIB, memoryShortAtBytes } from "../src/lib/memoryCeiling";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n       expected ${e}\n       got      ${a}`); }
}
const MiB = 1024 * 1024;

console.log("\n— Discord's window, which Chrome lets have 4.4 GB —");
check("at the ceiling, not at three quarters of 4.4 GB (3.3 GB)", memoryShortAtBytes(4395.63 * 1e6, 0.75) / MiB, MEMORY_CEILING_MIB);
check("the ceiling leaves 400 MB or more under 3 GB", MEMORY_CEILING_MIB * MiB <= 3e9 - 400e6, true);
check("above the most two 4K pages held on 12 December (2.16 GB)", MEMORY_CEILING_MIB * MiB > 2.16e9 + 200e6, true);

console.log("\n— a page allowed less —");
check("three quarters of a 2 GB limit", memoryShortAtBytes(2048 * MiB, 0.75) / MiB, 1536);
check("three quarters of a 3 GB limit", memoryShortAtBytes(3072 * MiB, 0.75) / MiB, 2304);

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);

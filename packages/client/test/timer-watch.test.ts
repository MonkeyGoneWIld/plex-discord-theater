/**
 * Knowing a slow timer of the page's own (lib/timerWatch): where it was set,
 * from the stack, and the words in its code.
 */
import { setAt, watchTimers, wordsIn } from "../src/lib/timerWatch";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n       expected ${e}\n       got      ${a}`); }
}

console.log("\n— where it was set —");
check("the frame past the wrapper, file:line:column",
  setAt("Error\n    at window.setInterval (https://x.discordsays.com/assets/index-Ab12.js:40:1200)\n    at https://x.discordsays.com/assets/Player-Cd34.js:1:56789\n    at commitHookEffectListMount (https://x.discordsays.com/assets/index-Ab12.js:9:100)"),
  "Player-Cd34.js:1:56789");
check("a query on the file left out",
  setAt("Error\n    at a (https://x/assets/index.js?v=2:1:5)\n    at b (https://x/assets/Player.js?v=2:3:44)"),
  "Player.js:3:44");
check("a stack of one frame: that one", setAt("Error\n    at https://x/assets/main.js:2:9"), "main.js:2:9");

console.log("\n— the words in it —");
const code = '()=>{const v=r.current;if(!v)return;l("Sync","catching up with the room, going past it to wait there",{a:1});u("Stall","held picture lost its place with the buffer ahead, stepping it");x("ok")}';
check("its log messages, not short strings", wordsIn(code), "catching up with the room, going past it to wait there | held picture lost its place with the buffer ahead, stepping it");
check("at most as many as asked", wordsIn(code, 1), "catching up with the room, going past it to wait there");
check("none in it: nothing", wordsIn("()=>{a(1,2)}"), "");

console.log("\n— timed, once wrapped —");
{
  const warned: unknown[][] = [];
  const realWarn = console.warn;
  console.warn = (...a: unknown[]) => { warned.push(a); };
  (globalThis as unknown as { window: typeof globalThis }).window = globalThis;
  watchTimers();
  watchTimers();
  const busy = (ms: number) => { const end = performance.now() + ms; while (performance.now() < end) { /* the page held */ } };
  let ran = 0;
  await new Promise<void>((done) => setTimeout(() => { busy(450); ran++; done(); }, 5));
  await new Promise<void>((done) => setTimeout(() => { busy(20); ran++; done(); }, 5));
  let ticks = 0;
  await new Promise<void>((done) => { const id = setInterval(() => { busy(420); if (++ticks === 2) { clearInterval(id); done(); } }, 10); });
  const id2 = setTimeout(() => { ran += 100; }, 5);
  clearTimeout(id2);
  await new Promise<void>((done) => setTimeout(done, 30));
  console.warn = realWarn;
  check("the callbacks ran, and a cleared one didn't", ran, 2);
  check("a slow timeout and two slow ticks said, the quick one not", warned.length, 3);
  const first = warned[0]?.[1] as { ms: number; setAt: string; everyMs: number } | undefined;
  check("said as the page's own, with how long", [String(warned[0]?.[0]), (first?.ms ?? 0) >= 400, first?.everyMs], ["[Page] a timeout of the page's own ran long", true, 5]);
  check("an interval said as one", String(warned[1]?.[0]), "[Page] an interval of the page's own ran long");
}

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);

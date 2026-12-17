// The thumbnail cache's own total stays the images' bytes through writes,
// replaces, deletes and a reopen.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "thumbs-"));
process.env.THUMB_CACHE_DIR = dir;
process.env.THUMB_CACHE_MAX_SIZE = "1K";

const t = await import("../src/services/thumb-cache.js");
let fail = 0;
const check = (n: string, a: unknown, e: unknown) => { const ok = JSON.stringify(a) === JSON.stringify(e); if (!ok) fail++; console.log(`${ok ? "ok  " : "FAIL"} ${n} ${ok ? "" : `expected ${JSON.stringify(e)} actual ${JSON.stringify(a)}`}`); };
check("empty", t.usage().bytes, 0);
t.set("/a", "image/jpeg", Buffer.alloc(200)); t.set("/b", "image/jpeg", Buffer.alloc(300));
check("two in", t.usage().bytes, 500);
t.set("/a", "image/jpeg", Buffer.alloc(100));
check("one replaced", t.usage().bytes, 400);
t.set("/c", "image/jpeg", Buffer.alloc(700));
check("over the limit: oldest pushed out", t.usage().bytes <= 1024, true);
const inMemory = t.usage().bytes;
t.close();
const Database = (await import("better-sqlite3")).default;
const db = new Database(path.join(dir, "thumb-cache.sqlite"));
const kept = (db.prepare("SELECT bytes FROM thumbs_size").get() as { bytes: number }).bytes;
const real = (db.prepare("SELECT COALESCE(SUM(LENGTH(data)),0) AS n FROM thumbs").get() as { n: number }).n;
check("the database's total is the images'", kept, real);
check("and what the server counted", kept, inMemory);
db.close();
console.log(fail ? `${fail} failed` : "all passed");
process.exit(fail ? 1 : 0);

/**
 * When the admin last cleared every device's codec marks — what each player
 * found it couldn't play and was kept off (the client's lib/codecMarks): a
 * device marked before then is tried again. Told to each player on joining
 * (the "state" message) and to everyone at the press (sync.ts
 * clearEveryDevicesCodecMarks). Kept in the data folder, so a device that was
 * away when it was pressed hears of it when it comes back.
 */
import fs from "node:fs";
import path from "node:path";

function dataDir(): string {
  return process.env.THUMB_CACHE_DIR
    ? path.resolve(process.env.THUMB_CACHE_DIR)
    : path.resolve(import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname), "../../data");
}

const fileOf = () => path.join(dataDir(), "codec-marks-reset.json");

let resetAt: number | null = null;

/** When every device's marks were last cleared, ms since 1970; 0 if never. */
export function codecMarksResetAt(): number {
  if (resetAt !== null) return resetAt;
  try {
    const parsed = JSON.parse(fs.readFileSync(fileOf(), "utf8")) as { at?: unknown };
    resetAt = typeof parsed.at === "number" && Number.isFinite(parsed.at) ? parsed.at : 0;
  } catch {
    resetAt = 0;
  }
  return resetAt;
}

/** Clear every device's marks from now: the time it is kept as. */
export function resetCodecMarks(now = Date.now()): number {
  resetAt = now;
  try {
    fs.mkdirSync(dataDir(), { recursive: true });
    fs.writeFileSync(fileOf(), JSON.stringify({ at: now }));
  } catch (err) {
    console.warn(`[Codecs] couldn't keep the time every device's codec marks were cleared: ${err instanceof Error ? err.message : String(err)}`);
  }
  return now;
}

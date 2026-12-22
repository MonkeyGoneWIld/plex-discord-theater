/**
 * The dashboard's password: set the first time the dashboard is opened, kept
 * as a scrypt hash in the data folder, and replaced with a code when it is
 * forgotten.
 *
 * Until 21 December it was ADMIN_PASSWORD, in the compose file for anyone who
 * could read that, with a restart to change it and nothing to do for one who
 * forgot it but look there.
 *
 * Whoever opens a new dashboard first shouldn't own it for being first, so
 * setting the first password takes a code that only the server's own log has;
 * a forgotten one the same, with a code written to a file in the data folder
 * too, for whoever can't reach the log. Being able to read either is being
 * the server's owner already.
 *
 * ADMIN_PASSWORD still works, once: one given in compose is taken in and
 * kept here, and the line can then be removed. Given again with another
 * password, it is a way back in, and is taken in again.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const MIN_PASSWORD = 12;
const MAX_PASSWORD = 256;
/** A code to replace a forgotten password is good this long; the first one until it is used. */
export const RECOVERY_CODE_MS = 15 * 60_000;
/** Wrong codes taken before another has to be asked for. */
const CODE_TRIES = 10;
/** No 0, O, 1, I or L: it is read off one screen and typed into another. */
const CODE_LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

interface Hash {
  salt: string;
  hash: string;
}
interface Saved {
  version: 1;
  password: Hash | null;
  /** What sessions are signed with: at random, and another with every new password. */
  sessionKey: string;
  setAt: number;
  /** The ADMIN_PASSWORD last taken in, so the same one isn't taken in over a newer password. */
  fromCompose: Hash | null;
}

const N = 1 << 15;
const hashOf = (password: string, salt: string): string =>
  crypto.scryptSync(password.normalize("NFKC"), Buffer.from(salt, "hex"), 32, { N, r: 8, p: 1, maxmem: 128 * 1024 * 1024 }).toString("hex");
const newHash = (password: string): Hash => {
  const salt = crypto.randomBytes(16).toString("hex");
  return { salt, hash: hashOf(password, salt) };
};
const matches = (password: string, h: Hash | null): boolean =>
  !!h && crypto.timingSafeEqual(Buffer.from(hashOf(password, h.salt), "hex"), Buffer.from(h.hash, "hex"));

const newCode = (): string => {
  const letters = Array.from({ length: 12 }, () => CODE_LETTERS[crypto.randomInt(CODE_LETTERS.length)]).join("");
  return `${letters.slice(0, 4)}-${letters.slice(4, 8)}-${letters.slice(8)}`;
};
const plainCode = (given: string): string => given.toUpperCase().replace(/[^A-Z0-9]/g, "");

export type PasswordResult = { ok: true } | { ok: false; error: string };

/** What is wrong with a new password, or null. */
export function passwordProblem(given: unknown): string | null {
  if (typeof given !== "string" || !given.trim()) return "Enter a password";
  if (given.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters`;
  if (given.length > MAX_PASSWORD) return `Use at most ${MAX_PASSWORD} characters`;
  return null;
}

export class AdminPassword {
  private saved: Saved;
  private code: { plain: string; for: "setup" | "recovery"; until: number; tries: number } | null = null;
  private readonly file: string;
  private readonly codeFile: string;
  private codeFileTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * @param dir the data folder
   * @param say puts a line in the server's log
   */
  constructor(dir: string, private readonly say: (text: string) => void, fromCompose: string | undefined, private readonly now: () => number = Date.now) {
    this.file = path.join(dir, "admin-auth.json");
    this.codeFile = path.join(dir, "dashboard-recovery-code.txt");
    this.saved = this.read();
    // One left by a server that stopped: its code went with it.
    this.dropCodeFile();
    const given = fromCompose?.trim() ? fromCompose : "";
    if (given && !matches(given, this.saved.fromCompose)) {
      this.keep(given, newHash(given));
      this.say("the dashboard's password was taken from ADMIN_PASSWORD and saved. ADMIN_PASSWORD can now be removed from the compose file, and the password changed in the dashboard");
    }
  }

  private read(): Saved {
    try {
      const s = JSON.parse(fs.readFileSync(this.file, "utf8")) as Saved;
      if (typeof s.sessionKey === "string" && s.sessionKey.length >= 64) return s;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") this.say("the dashboard's saved password couldn't be read, and has to be set again");
    }
    return { version: 1, password: null, sessionKey: crypto.randomBytes(32).toString("hex"), setAt: 0, fromCompose: null };
  }

  private keep(password: string, fromCompose = this.saved.fromCompose): boolean {
    const next: Saved = {
      version: 1, password: newHash(password), sessionKey: crypto.randomBytes(32).toString("hex"), setAt: this.now(), fromCompose,
    };
    const tmp = `${this.file}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } catch (err) {
      try { fs.rmSync(tmp, { force: true }); } catch { /* nothing was written */ }
      this.say(`the dashboard's password couldn't be saved: ${err instanceof Error ? err.message : String(err)}`);
      // One from compose still lets its owner in, for as long as this runs.
      if (fromCompose !== this.saved.fromCompose) this.saved = next;
      return false;
    }
    this.saved = next;
    return true;
  }

  isSet(): boolean {
    return this.saved.password !== null;
  }

  sessionKey(): string {
    return this.saved.sessionKey;
  }

  setAt(): number | null {
    return this.saved.setAt || null;
  }

  right(given: unknown): boolean {
    return typeof given === "string" && given.length <= MAX_PASSWORD && matches(given, this.saved.password);
  }

  /** The code for the first password, said in the log: at the start, and again when somebody asks for it. */
  offerSetup(url: string): void {
    if (this.isSet()) return;
    this.code ??= { plain: newCode(), for: "setup", until: Infinity, tries: 0 };
    this.say(`the dashboard has no password yet. Open ${url} and enter this setup code: ${this.code.plain}`);
  }

  /** Somebody forgot the password: a code in the log, and in a file in the data folder. Never told to who asked. */
  offerRecovery(): void {
    if (!this.isSet()) return;
    const now = this.now();
    // Asked again: the same code while it is good, rather than one more to get wrong.
    if (!this.code || this.code.for !== "recovery" || this.code.until <= now || this.code.tries >= CODE_TRIES) {
      this.code = { plain: newCode(), for: "recovery", until: now + RECOVERY_CODE_MS, tries: 0 };
    }
    const { plain, until } = this.code;
    const minutes = Math.max(1, Math.round((until - now) / 60_000));
    this.say(`a new dashboard password was asked for. The recovery code is ${plain}, valid for ${minutes} minutes. If nobody you know asked for it, nothing needs to be done`);
    try {
      fs.writeFileSync(this.codeFile, `Dashboard recovery code: ${plain}\nValid until ${new Date(until).toISOString()}\n`, { mode: 0o600 });
    } catch {
      // The log has it.
    }
    if (this.codeFileTimer) clearTimeout(this.codeFileTimer);
    this.codeFileTimer = setTimeout(() => this.dropCodeFile(), until - now);
    this.codeFileTimer.unref?.();
  }

  private dropCodeFile(): void {
    if (this.codeFileTimer) clearTimeout(this.codeFileTimer);
    this.codeFileTimer = null;
    try { fs.rmSync(this.codeFile, { force: true }); } catch { /* gone, or not ours to remove */ }
  }

  /** The first password, or one in place of a forgotten one, with the code from the log. */
  setWithCode(given: { code?: unknown; password?: unknown }): PasswordResult {
    const c = this.code;
    if (!c || c.until <= this.now() || c.tries >= CODE_TRIES) {
      return { ok: false, error: this.isSet() ? "The code has expired. Request a new one" : "Restart the server to receive a new setup code" };
    }
    const code = typeof given.code === "string" ? Buffer.from(plainCode(given.code)) : Buffer.alloc(0);
    const right = Buffer.from(plainCode(c.plain));
    if (code.length !== right.length || !crypto.timingSafeEqual(code, right)) {
      // The first password's code has no other to ask for: the sign-in limit is its guard.
      if (c.for === "recovery") c.tries++;
      return { ok: false, error: "The code is incorrect" };
    }
    const problem = passwordProblem(given.password);
    if (problem) return { ok: false, error: problem };
    if (!this.keep(given.password as string)) return { ok: false, error: "The password could not be saved. Check that the data folder can be written to" };
    this.code = null;
    this.dropCodeFile();
    this.say(c.for === "setup" ? "the dashboard's password was set" : "the dashboard's password was replaced with a recovery code; everyone was signed out");
    return { ok: true };
  }

  change(given: { current?: unknown; password?: unknown }): PasswordResult {
    if (!this.right(given.current)) return { ok: false, error: "The current password is incorrect" };
    const problem = passwordProblem(given.password);
    if (problem) return { ok: false, error: problem };
    if (!this.keep(given.password as string)) return { ok: false, error: "The password could not be saved. Check that the data folder can be written to" };
    this.say("the dashboard's password was changed; every other browser was signed out");
    return { ok: true };
  }
}

/**
 * The film itself, a stretch at a time: ffmpeg reads it from the mount, or
 * from Plex where there is none, and hands over two pictures of every second.
 * Plex's previews are a small picture every couple of seconds; in these, a
 * face across the room is a face, and nobody who is only there for the length
 * of a sentence is missed.
 *
 * Only ever run by the scan's own process (worker.ts), at the lowest priority.
 */
import { spawn } from "node:child_process";
import os from "node:os";
import type { Readable } from "node:stream";
import type { Pixels } from "./faces.js";

/** What ffmpeg is to be run with, made by the server (scanner.ts filmOf). */
export interface Film { ffmpeg: string; input: string[]; hdr: boolean; threads: number; /** A subtitle track that may say who is speaking (subs.ts), by its number in the file; read along with the pictures. */ subtitles?: number }

export const PER_S = 2;
const WIDTH = 1280;
/** Without another picture for this long it is stuck: a mount that is gone, a Plex that doesn't answer. */
const STALL_MS = 30_000;

const SDR = `scale=${WIDTH}:-2:out_range=pc,format=rgb24`;
/** An HDR film as it looks on an ordinary screen: Jellyfin's tonemapx, else zscale's, else as it is. */
const HDR = [
  `scale=${WIDTH}:-2,format=yuv420p10le,tonemapx=tonemap=hable:desat=0:peak=100:t=bt709:m=bt709:p=bt709:format=yuv420p,scale=out_range=pc,format=rgb24`,
  `scale=${WIDTH}:-2,zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=full,format=rgb24`,
  SDR,
];
/** The first of them this ffmpeg can do. */
let mapping = 0;

export function filmArgs(film: Film, fromS: number, lengthS: number, chain: string): string[] {
  // Not the frames that no other needs: a third less to decode, and a picture two a second either way.
  return ["-hide_banner", "-nostdin", "-v", "error", "-threads", String(film.threads), "-skip_frame", "noref", "-ss", fromS.toFixed(3), ...film.input, "-t", lengthS.toFixed(3),
    "-map", "0:V:0", "-an", "-sn", "-dn", "-vf", `fps=${PER_S}:start_time=0,${chain}`, "-f", "image2pipe", "-c:v", "ppm", "pipe:1",
    ...(film.subtitles === undefined ? [] : ["-t", lengthS.toFixed(3), "-map", `0:${film.subtitles}`, "-c:s", "ass", "-f", "ass", "pipe:3"])];
}

/** Pictures out of ffmpeg's PPMs as their bytes come in: "P6", the width and height, 255, and rows of RGB. */
export class PpmReader {
  #parts: Buffer[] = [];
  #have = 0;
  #head: { length: number; width: number; height: number } | null = null;

  push(bytes: Buffer): Pixels[] {
    this.#parts.push(bytes);
    this.#have += bytes.length;
    const out: Pixels[] = [];
    for (;;) {
      if (!this.#head) {
        if (this.#have < 20) return out;
        const start = this.#take(this.#have);
        const m = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(start.toString("latin1", 0, 40));
        if (!m) throw new Error("ffmpeg sent something that is no picture");
        this.#head = { length: m[0].length, width: Number(m[1]), height: Number(m[2]) };
        this.#parts = [start];
        this.#have = start.length;
      }
      const { length, width, height } = this.#head;
      const size = length + width * height * 3;
      if (this.#have < size) return out;
      const one = this.#take(size);
      out.push({ data: new Uint8Array(one.buffer, one.byteOffset + length, size - length), width, height });
      this.#head = null;
    }
  }

  #take(n: number): Buffer {
    const all = this.#parts.length === 1 ? this.#parts[0]! : Buffer.concat(this.#parts, this.#have);
    this.#parts = n < all.length ? [all.subarray(n)] : [];
    this.#have = all.length - n;
    return all.subarray(0, n);
  }
}

/** Every picture of a stretch, in order; how many there were, and its subtitles. Throws when there is none and there should be. */
export async function readFilm(film: Film, fromS: number, lengthS: number, each: (picture: Pixels, n: number) => Promise<void>): Promise<{ count: number; subtitles: string }> {
  for (;;) {
    const chain = film.hdr ? HDR[mapping]! : SDR;
    const { count, why, subtitles } = await run(film, filmArgs(film, fromS, lengthS, chain), each);
    if (count || !why) return { count, subtitles };
    // Subtitles it can't make text of: the pictures are what matters.
    if (film.subtitles !== undefined && !/filter/i.test(why)) { film = { ...film, subtitles: undefined }; continue; }
    // No such filter in this build: the next way of doing it.
    if (!film.hdr || mapping >= HDR.length - 1 || !/filter/i.test(why)) throw new Error(why);
    mapping += 1;
  }
}

async function run(film: Film, args: string[], each: (picture: Pixels, n: number) => Promise<void>): Promise<{ count: number; why: string | null; subtitles: string }> {
  const child = spawn(film.ffmpeg, args, { stdio: ["ignore", "pipe", "pipe", "pipe"] });
  try { if (child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_LOW); } catch { /* as it is */ }
  let said = "";
  const subtitles: Buffer[] = [];
  (child.stdio[3] as Readable).on("data", (d: Buffer) => { subtitles.push(d); }).on("error", () => {});
  child.stderr!.on("data", (d: Buffer) => { said = (said + d.toString()).slice(-800); });
  const ended = new Promise<number | null>((resolve) => {
    child.once("error", (err) => { said += err.message; resolve(-1); });
    child.once("close", resolve);
  });
  let stalled: NodeJS.Timeout | undefined;
  const watch = () => { clearTimeout(stalled); stalled = setTimeout(() => child.kill("SIGKILL"), STALL_MS); };
  watch();
  let count = 0;
  try {
    const reader = new PpmReader();
    for await (const bytes of child.stdout as unknown as AsyncIterable<Buffer>) {
      for (const picture of reader.push(bytes)) {
        watch();
        await each(picture, count);
        count += 1;
      }
    }
    const code = await ended;
    return { count, why: code === 0 ? null : said.trim().split("\n").pop() || `ffmpeg stopped (${code})`, subtitles: Buffer.concat(subtitles).toString("utf8") };
  } finally {
    clearTimeout(stalled);
    if (child.exitCode === null) child.kill("SIGKILL");
  }
}

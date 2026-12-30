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

/** Where a picture's bytes are put, and get back to once it was looked at (lane.ts Room). */
export interface Storage { take(length: number): Uint8Array }

/** Pictures out of ffmpeg's PPMs as their bytes come in: "P6", the width and height, 255, and rows of RGB. */
export class PpmReader {
  /** What there is of the next one's first line. */
  #start: Buffer = Buffer.alloc(0);
  #picture: Pixels | null = null;
  #have = 0;
  readonly #room: Storage;

  constructor(room: Storage) { this.#room = room; }

  push(bytes: Buffer): Pixels[] {
    const out: Pixels[] = [];
    let at = 0;
    while (at < bytes.length) {
      if (!this.#picture) {
        const had = this.#start.length;
        this.#start = Buffer.concat([this.#start, bytes.subarray(at, at + HEAD_MOST)]);
        if (this.#start.length < HEAD_LEAST) return out;
        const m = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(this.#start.toString("latin1", 0, HEAD_MOST));
        if (!m) throw new Error("ffmpeg sent something that is no picture");
        const [width, height] = [Number(m[1]), Number(m[2])];
        at += m[0].length - had;
        this.#start = Buffer.alloc(0);
        this.#picture = { data: this.#room.take(width * height * 3), width, height };
        this.#have = 0;
      }
      const { data } = this.#picture;
      const some = bytes.subarray(at, at + data.length - this.#have);
      data.set(some, this.#have);
      this.#have += some.length;
      at += some.length;
      if (this.#have === data.length) { out.push(this.#picture); this.#picture = null; }
    }
    return out;
  }
}
/** The first line of a picture is this long at least, with the smallest picture there is, and at most. */
const HEAD_LEAST = 20;
const HEAD_MOST = 40;

/** Every picture of a stretch, in order; how many there were, and its subtitles. Throws when there is none and there should be. */
export async function readFilm(film: Film, fromS: number, lengthS: number, room: Storage, each: (picture: Pixels, n: number) => Promise<void>): Promise<{ count: number; subtitles: string }> {
  for (;;) {
    const chain = film.hdr ? HDR[mapping]! : SDR;
    const { count, why, subtitles } = await run(film, filmArgs(film, fromS, lengthS, chain), room, each);
    if (count || !why) return { count, subtitles };
    // Subtitles it can't make text of: the pictures are what matters.
    if (film.subtitles !== undefined && !/filter/i.test(why)) { film = { ...film, subtitles: undefined }; continue; }
    // No such filter in this build: the next way of doing it.
    if (!film.hdr || mapping >= HDR.length - 1 || !/filter/i.test(why)) throw new Error(why);
    mapping += 1;
  }
}

async function run(film: Film, args: string[], room: Storage, each: (picture: Pixels, n: number) => Promise<void>): Promise<{ count: number; why: string | null; subtitles: string }> {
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
    const reader = new PpmReader(room);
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

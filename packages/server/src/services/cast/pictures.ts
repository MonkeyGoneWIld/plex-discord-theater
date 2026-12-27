/**
 * A title's preview pictures, as Plex keeps them (a BIF: one small JPEG every
 * two seconds, or every ten), read by number and by time.
 */
const MAGIC = Buffer.from([0x89, 0x42, 0x49, 0x46, 13, 10, 26, 10]);
/** The largest file taken into memory: some twelve hours of them at two seconds. */
export const MAX_PICTURES_BYTES = 256 * 1024 * 1024;

export class Pictures {
  readonly #file: Buffer;
  readonly #at: Float64Array;
  readonly count: number;

  private constructor(file: Buffer, count: number, at: Float64Array) {
    this.#file = file;
    this.count = count;
    this.#at = at;
  }

  /** Null when it isn't one, or has nothing in it. */
  static read(file: Buffer): Pictures | null {
    if (file.length < 72 || !file.subarray(0, 8).equals(MAGIC)) return null;
    const count = file.readUInt32LE(12);
    if (count < 1 || count > 500_000 || file.length < 64 + (count + 1) * 8) return null;
    // Numbers to be multiplied, seconds by default; or, from some makers, milliseconds as they are.
    const unit = (file.readUInt32LE(16) || 1000) / 1000;
    const at = Float64Array.from({ length: count }, (_, i) => file.readUInt32LE(64 + i * 8) * unit);
    if (count > 1 && at[1]! - at[0]! >= 500) for (let i = 0; i < count; i += 1) at[i]! /= 1000;
    return new Pictures(file, count, at);
  }

  /** Seconds between one and the next. */
  get interval(): number {
    return this.count > 1 ? Math.max(0.5, (this.#at[this.count - 1]! - this.#at[0]!) / (this.count - 1)) : 10;
  }

  timeOf(i: number): number { return this.#at[i]!; }

  /** The JPEG; empty where the file is cut short. */
  jpeg(i: number): Buffer {
    const from = this.#file.readUInt32LE(68 + i * 8);
    const to = i + 1 < this.count ? this.#file.readUInt32LE(68 + (i + 1) * 8) : Math.min(this.#file.length, this.#file.readUInt32LE(68 + this.count * 8) || this.#file.length);
    return from >= 64 && to > from && to <= this.#file.length ? this.#file.subarray(from, to) : Buffer.alloc(0);
  }
}

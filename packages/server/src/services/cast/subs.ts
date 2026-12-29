/**
 * Who is speaking, where a subtitle track says so. Half the anime that comes
 * with styled subtitles has the character's name beside every line of them,
 * for whoever set the type ("Dialogue: …,FERN,…"); subtitles for the hard of
 * hearing name somebody who can't be seen in the text itself ("[Hagrid]",
 * "FURY:"). It is the one thing here that knows a voice.
 */

/** Lines of dialogue, seconds from where the stretch began: who says it, as the subtitles have it. */
export interface Said { from: number; to: number; who: string[] }

const clock = (s: string) => { const [h, m, sec] = s.trim().split(":").map(Number); return h! * 3600 + m! * 60 + sec!; };
/** Set beside a line for something other than who says it. */
const NO_NAME = /^(sign|signs|song|songs|title|ep ?title|eptitle|chptr|chapter|caption|captions|text|note|op|ed|ost|default|main|dialogue|alt|italics?|left|right|top|flashback|unknown|both|all|everyone|crowd|narrat\w*|next ?ep\w*|preview|on-?screen|ntp|n\/a)\b/i;
/** Said of a sound, not of somebody. */
const NOISE = /ing\b|\b(music|door|phone|glass|wind|thunder|applause|laughter|chatter|gasps?|sighs?|grunts?|groans?|screams?|chuckles?|sobs?|whines?|cheers?|baby|crowd|all|both|man|woman|boy|girl|men|women|voice|indistinct|inaudible|continued?|in [a-z]+)\b/i;

/** The lines of an ASS file, or of any other format ffmpeg has made one of. */
export function linesOf(ass: string): Said[] {
  const out: Said[] = [];
  for (const line of ass.split("\n")) {
    if (!line.startsWith("Dialogue:")) continue;
    const part = line.slice(9).split(",");
    if (part.length < 10) continue;
    const [from, to] = [clock(part[1]!), clock(part[2]!)];
    if (!Number.isFinite(from) || !Number.isFinite(to)) continue;
    const beside = part[4]!.split(/[/&;+]|\band\b/i).map((n) => n.replace(/\(.*?\)|\d+$/g, "").trim()).filter((n) => n.length > 1 && !NO_NAME.test(n));
    const who = beside.length ? beside : inText(part.slice(9).join(","));
    if (who.length) out.push({ from, to, who });
  }
  return out;
}

/** Named in the line itself: in brackets, or in capitals before a colon. */
function inText(text: string): string[] {
  const plain = text.replace(/\{[^}]*\}/g, "").replace(/<[^>]*>/g, "").replace(/\\[Nn]/g, "\n");
  const names: string[] = [];
  for (const [, n] of plain.matchAll(/[[(]([A-Z][A-Za-z.' -]{1,30})[\])]/g)) if (!NOISE.test(n!)) names.push(n!.trim());
  for (const [, n] of plain.matchAll(/(?:^|\n)[-\s]*([A-Z][A-Z.' ]{2,24}):/g)) if (!NOISE.test(n!)) names.push(n!.trim());
  return names;
}

const plain = (s: string) => s.normalize("NFKD").toLowerCase().replace(/\p{M}+/gu, "").replace(/ou|oo/g, "o").replace(/uu/g, "u").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** The words of a name, as two spellings of it agree on them. */
export const wordsOf = (name: string): string[] => plain(name).split(" ").filter(Boolean);
/** No name by itself. */
const TITLES = new Set(["mr", "mrs", "ms", "miss", "dr", "sir", "lady", "lord", "the", "of", "de", "von", "van", "young", "old", "agent", "captain", "professor", "prof", "king", "queen", "prince", "princess", "san", "sama", "kun", "chan"]);

/**
 * Which of them a name stands for: the one, and only the one, whose own names
 * have all its words; or, for a single word cut short ("Rei"), begin with it.
 * `least`: letters it has to have.
 */
export function whoIs(name: string, people: readonly (readonly string[][])[], least = 3): number | null {
  const words = wordsOf(name).filter((w) => !TITLES.has(w));
  if (!words.length || words.join("").length < least) return null;
  const only = (fits: (own: string[]) => boolean) => {
    const found = people.flatMap((names, i) => (names.some(fits) ? [i] : []));
    return found.length === 1 ? found[0]! : null;
  };
  const same = only((own) => own.length === words.length && words.every((w) => own.includes(w)));
  if (same !== null) return same;
  const within = only((own) => words.every((w) => own.includes(w)));
  if (within !== null) return within;
  // Somebody's own words are what counts where several share a family name.
  return words.length === 1 ? only((own) => own.some((w) => w.startsWith(words[0]!))) : null;
}

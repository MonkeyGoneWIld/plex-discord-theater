/**
 * Rules learned from scenes marked by eye: a few hundred small trees, each a
 * few questions deep, whose answers add up to how likely something is; who is
 * in a scene is weighed that way (presence.ts).
 */

/** Trees one after another, each of their nodes a clue and a number, and where to go on when the clue is larger; or, in place of a clue, -1 and what it adds. */
export interface Weights { base: number; clue: Int16Array; number: Float64Array; else: Int32Array; roots: number[] }
export function weights(base: number, trees: string): Weights {
  const [clue, number, other, roots]: [number[], number[], number[], number[]] = [[], [], [], []];
  for (const tree of trees.trim().split("\n")) {
    const said = tree.split(" ");
    let at = 0;
    const read = () => {
      const me = clue.length;
      const [c, n] = said[at++]!.split(/[<=]/);
      clue.push(c ? Number(c) : -1); number.push(Number(n)); other.push(0);
      if (!c) return;
      read();
      other[me] = clue.length;
      read();
    };
    roots.push(clue.length);
    read();
  }
  return { base, clue: Int16Array.from(clue), number: Float64Array.from(number), else: Int32Array.from(other), roots };
}
/** How likely it is, with those clues. */
export function chance(w: Weights, clues: Float64Array): number {
  let sum = w.base;
  for (let at of w.roots) {
    for (let c = w.clue[at]!; c >= 0; c = w.clue[at]!) at = clues[c]! <= w.number[at]! ? at + 1 : w.else[at]!;
    sum += w.number[at]!;
  }
  return 1 / (1 + Math.exp(-sum));
}

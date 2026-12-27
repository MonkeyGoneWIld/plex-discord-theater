/**
 * An ONNX file with its weights taken off its list of inputs.
 *
 * Files made with old tools, SFace's among them, name every weight as an input
 * that may be given another value, and the runtime then can't work them into
 * its layers beforehand: reading a face took 17 ms, and takes 12 without them.
 * Nothing else in the file changes, and the numbers that come out are the same.
 */

interface Field { no: number; start: number; from: number; to: number }

/** The fields of a protobuf message, by where they are. */
function fieldsOf(b: Uint8Array, from = 0, to = b.length): Field[] {
  const out: Field[] = [];
  let at = from;
  const varint = () => {
    let value = 0;
    for (let shift = 1; ; shift *= 128) {
      if (at >= to) throw new Error("cut short");
      const byte = b[at++]!;
      value += (byte & 127) * shift;
      if (byte < 128) return value;
    }
  };
  while (at < to) {
    const start = at;
    const key = varint();
    const kind = key % 8;
    let a = at;
    if (kind === 2) { const size = varint(); a = at; at += size; }
    else if (kind === 0) varint();
    else at += kind === 5 ? 4 : 8;
    if (at > to) throw new Error("cut short");
    out.push({ no: Math.floor(key / 8), start, from: a, to: at });
  }
  return out;
}

function lengthOf(n: number): Uint8Array {
  const out: number[] = [];
  do {
    const low = n % 128;
    n = Math.floor(n / 128);
    out.push(n ? low + 128 : low);
  } while (n);
  return Uint8Array.from(out);
}

/** ModelProto.graph, and of a graph its weights (whose name is the 8th field) and inputs (the 1st). */
const [GRAPH, WEIGHT, WEIGHT_NAME, INPUT, INPUT_NAME] = [7, 5, 8, 11, 1];

export function weightsNotInputs(model: Uint8Array): Uint8Array {
  try {
    const top = fieldsOf(model);
    const graph = top.find((f) => f.no === GRAPH);
    if (!graph) return model;
    const parts = fieldsOf(model, graph.from, graph.to);
    const nameOf = (f: Field, no: number) => {
      const name = fieldsOf(model, f.from, f.to).find((x) => x.no === no);
      return name ? new TextDecoder().decode(model.subarray(name.from, name.to)) : null;
    };
    const weights = new Set(parts.filter((f) => f.no === WEIGHT).map((f) => nameOf(f, WEIGHT_NAME)));
    const kept = parts.filter((f) => f.no !== INPUT || !weights.has(nameOf(f, INPUT_NAME)));
    if (kept.length === parts.length) return model;
    const bytes = kept.map((f) => model.subarray(f.start, f.to));
    return Buffer.concat([
      ...top.filter((f) => f !== graph).map((f) => model.subarray(f.start, f.to)),
      Uint8Array.of(GRAPH * 8 + 2), lengthOf(bytes.reduce((n, x) => n + x.length, 0)), ...bytes,
    ]);
  } catch {
    return model;
  }
}

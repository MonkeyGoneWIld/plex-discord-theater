/**
 * The two models the scan looks with (faces.ts). The image has them
 * (Dockerfile); run from the source, they are fetched once into the data
 * folder. Both are checked against what they should be before they are used.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { FaceModels } from "./faces.js";
import { dataDir } from "./store.js";

const ZOO = "https://media.githubusercontent.com/media/opencv/opencv_zoo/48b10fa505aeb51fbd127fc60a5c660040e823b7/models";
const FILES = {
  finder: { name: "face_detection_yunet_2026may.onnx", from: `${ZOO}/face_detection_yunet`, sha256: "ebafce4e3c118d6554634be5c27ab333b4c047a9a8c3faf1d7cf93101c22f0f0" },
  reader: { name: "face_recognition_sface_2021dec.onnx", from: `${ZOO}/face_recognition_sface`, sha256: "0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79" },
} as const;

const here = import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname);
const folders = () => [path.resolve(here, "../../../models"), path.join(dataDir(), "models")];

async function right(file: string, sha256: string): Promise<boolean> {
  try {
    return createHash("sha256").update(await fs.promises.readFile(file)).digest("hex") === sha256;
  } catch {
    return false;
  }
}

async function one({ name, from, sha256 }: { name: string; from: string; sha256: string }): Promise<string> {
  for (const dir of folders()) if (await right(path.join(dir, name), sha256)) return path.join(dir, name);
  const dir = folders()[1]!;
  await fs.promises.mkdir(dir, { recursive: true });
  const res = await fetch(`${from}/${name}`, { signal: AbortSignal.timeout(180_000) });
  if (!res.ok) throw new Error(`${name} could not be fetched: ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) throw new Error(`${name} is not the file it should be`);
  const file = path.join(dir, name);
  await fs.promises.writeFile(`${file}.part`, bytes);
  await fs.promises.rename(`${file}.part`, file);
  return file;
}

let found: Promise<FaceModels> | null = null;
export function faceModels(): Promise<FaceModels> {
  found ??= (async () => ({ finder: await one(FILES.finder), reader: await one(FILES.reader) }))().catch((err: unknown) => { found = null; throw err; });
  return found;
}

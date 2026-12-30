/**
 * The models the scan looks with (faces.ts, places.ts, heads.ts). The image has
 * them (Dockerfile); run from the source, they are fetched once into the data
 * folder. Each is checked against what it should be before it is used.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DrawnModels } from "./drawn-faces.js";
import type { FaceModels } from "./faces.js";
import { dataDir } from "./store.js";

const ZOO = "https://media.githubusercontent.com/media/opencv/opencv_zoo/48b10fa505aeb51fbd127fc60a5c660040e823b7/models";
const DINO = "https://huggingface.co/Xenova/dinov2-small/resolve/c2bb04a51fab207c420665f1946016107bffc701/onnx";
const FILES = {
  finder: { name: "face_detection_yunet_2026may.onnx", from: `${ZOO}/face_detection_yunet/face_detection_yunet_2026may.onnx`, sha256: "ebafce4e3c118d6554634be5c27ab333b4c047a9a8c3faf1d7cf93101c22f0f0" },
  reader: { name: "face_recognition_sface_2021dec.onnx", from: `${ZOO}/face_recognition_sface/face_recognition_sface_2021dec.onnx`, sha256: "0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79" },
  /** From the repository itself: converted from the Keras file its makers have (docs/wiki/Optional-Integrations.md). */
  second: { name: "ghostfacenet_w1.3_s1.onnx", from: "https://raw.githubusercontent.com/MonkeyGoneWIld/plex-discord-theater/main/packages/server/models/ghostfacenet_w1.3_s1.onnx", sha256: "b9f622615dd97fcd957b0929eef4389c8b891ee4ceef8584db74d41155f75f28" },
  heads: { name: "deimv2_pico_wholebody34.onnx", from: "https://github.com/PINTO0309/SC/releases/download/onnx/deimv2_hgnetv2_pico_wholebody34_340query_n_batch_640x640.onnx", sha256: "be78f348942c63b51837944a041735eebf4b63192493fd5460528098586ef8c1" },
  places: { name: "dinov2_small_quantized.onnx", from: `${DINO}/model_quantized.onnx`, sha256: "3afdc8bc63b50558d6e5770f5b799bb82455c2311183a2de43803f343a29d917" },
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
  const res = await fetch(from, { signal: AbortSignal.timeout(180_000) });
  if (!res.ok) throw new Error(`${name} could not be fetched: ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) throw new Error(`${name} is not the file it should be`);
  const file = path.join(dir, name);
  await fs.promises.writeFile(`${file}.part`, bytes);
  await fs.promises.rename(`${file}.part`, file);
  return file;
}

const without = (what: string) => (err: unknown) => { console.warn(`[Cast] no ${what}:`, err instanceof Error ? err.message : err); return undefined; };

/** What anime is looked at with (drawn-faces.ts): 195 MB, fetched into the data folder when somebody first plays one, image or not. */
const DRAWN = {
  heads: { name: "anime_head_detect_v0.5_s.onnx", from: "https://huggingface.co/deepghs/anime_head_detection/resolve/06604feee81983792a57c21081e539c0ae229833/head_detect_v0.5_s/model.onnx", sha256: "345ec7870d519841aa153f1a6383922aa6565c7cce40795e7019bdaea9b96a2a" },
  looks: { name: "ccip_caformer_24.onnx", from: "https://huggingface.co/deepghs/ccip_onnx/resolve/eb2acdd29af1703388d3d0c04221add322bc9110/ccip-caformer-24-randaug-pruned/model_feat.onnx", sha256: "4ea118d16496274f4f6e08d3afc768cc592389e8f7f32f8732ce2215c228ac5f" },
} as const;
let drawn: Promise<DrawnModels> | null = null;
export function drawnModels(): Promise<DrawnModels> {
  drawn ??= (async () => ({ heads: await one(DRAWN.heads), looks: await one(DRAWN.looks) }))().catch((err: unknown) => { drawn = null; throw err; });
  return drawn;
}

let found: Promise<FaceModels> | null = null;
export function faceModels(): Promise<FaceModels> {
  found ??= (async () => ({
    finder: await one(FILES.finder),
    reader: await one(FILES.reader),
    second: await one(FILES.second),
    // Names don't hang on these: without them scenes are told apart by their colours, and nobody is known from behind.
    places: await one(FILES.places).catch(without("places")),
    heads: await one(FILES.heads).catch(without("heads")),
  }))().catch((err: unknown) => { found = null; throw err; });
  return found;
}

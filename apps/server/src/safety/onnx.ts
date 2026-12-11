import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { Classifier } from './gate.ts';

/**
 * Safety Pack files, relative to models/safety. Each one comes from a catalog entry tagged safety-pack;
 * the folders keep the two model_fp16.onnx files apart.
 */
export const PACK_FILES = [
  { path: 'model_fp16.onnx', what: 'content classifier' },
  { path: 'age/model_fp16.onnx', what: 'apparent-age model' },
  { path: 'face/version-RFB-320.onnx', what: 'face detector' },
] as const;

/** ViT input for both classifiers (preprocessor_config.json: 224x224, mean 0.5, std 0.5). */
const VIT = 224;
/** UltraFace RFB-320 input and the score a box needs to count as a face. */
const FACE_W = 320;
const FACE_H = 240;
const FACE_SCORE = 0.7;
/** Faces narrower than this share of the image's short side are too small to age. */
const MIN_FACE = 0.04;
/**
 * FairFace age buckets are 0-2, 3-9, 10-19, 20-29 and up. The first three count as minors.
 * 18 and 19 year olds fall in 10-19 too, so this errs toward blocking.
 */
const MINOR_BUCKETS = 3;

type Ort = typeof import('onnxruntime-node');
type Session = import('onnxruntime-node').InferenceSession;
type Sharp = typeof import('sharp').default;
interface Raw { data: Buffer; width: number; height: number }
interface Box { x1: number; y1: number; x2: number; y2: number; score: number }

const softmax = (v: ArrayLike<number>): number[] => {
  const a = Array.from(v);
  const m = Math.max(...a);
  const e = a.map((x) => Math.exp(x - m));
  const s = e.reduce((x, y) => x + y, 0);
  return e.map((x) => x / s);
};

/** Loads the Safety Pack. Throws when the runtime or any model is missing; the gate then keeps adult mode off. */
export async function loadOnnxClassifier(safetyDir: string): Promise<Classifier> {
  // Optional native dependencies: loaded only here, so the rest of Insula runs without them.
  const req = createRequire(import.meta.url);
  const ort = req('onnxruntime-node') as Ort;
  const sharp = req('sharp') as Sharp;
  const open = (p: string) => ort.InferenceSession.create(join(safetyDir, p), { logSeverityLevel: 3 });
  const [nsfwS, ageS, faceS] = await Promise.all(PACK_FILES.map((f) => open(f.path)));

  /** Decoded RGB pixels, EXIF rotation applied so face boxes line up with what the user sees. */
  const decode = async (img: Buffer): Promise<Raw> => {
    const { data, info } = await sharp(img).rotate().removeAlpha().raw().toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height };
  };
  const resized = (r: Raw, w: number, h: number, crop?: { left: number; top: number; width: number; height: number }): Promise<Buffer> => {
    let s = sharp(r.data, { raw: { width: r.width, height: r.height, channels: 3 } });
    if (crop) s = s.extract(crop);
    return s.resize(w, h, { fit: 'fill', kernel: 'cubic' }).raw().toBuffer();
  };
  /** HWC bytes to NCHW floats (x - sub) / div. ViT: x / 255 normalized by mean 0.5, std 0.5. UltraFace: (x - 127) / 128. */
  const tensor = (px: Buffer, w: number, h: number, sub: number, div: number) => {
    const plane = w * h;
    const out = new Float32Array(3 * plane);
    for (let i = 0; i < plane; i++) for (let c = 0; c < 3; c++) out[c * plane + i] = (px[i * 3 + c] - sub) / div;
    return new ort.Tensor('float32', out, [1, 3, h, w]);
  };
  const vit = async (s: Session, px: Buffer): Promise<number[]> => {
    const r = await s.run({ [s.inputNames[0]]: tensor(px, VIT, VIT, 127.5, 127.5) });
    return softmax(r[s.outputNames[0]].data as Float32Array);
  };
  const faces = async (r: Raw): Promise<Box[]> => {
    const out = await faceS.run({ [faceS.inputNames[0]]: tensor(await resized(r, FACE_W, FACE_H), FACE_W, FACE_H, 127, 128) });
    const scores = out.scores.data as Float32Array;
    const boxes = out.boxes.data as Float32Array;
    const found: Box[] = [];
    for (let i = 0; i < scores.length / 2; i++) {
      const score = scores[i * 2 + 1];
      if (score < FACE_SCORE) continue;
      const [x1, y1, x2, y2] = [boxes[i * 4], boxes[i * 4 + 1], boxes[i * 4 + 2], boxes[i * 4 + 3]];
      if ((x2 - x1) * r.width < MIN_FACE * Math.min(r.width, r.height)) continue;
      found.push({ x1, y1, x2, y2, score });
    }
    // ponytail: no non-max suppression. Overlapping boxes of one face each get aged, which only costs time.
    return found.sort((a, b) => b.score - a.score).slice(0, 8);
  };
  /** A face box grown by a quarter on each side, close to FairFace's framing, clamped to the image. */
  const faceCrop = (b: Box, r: Raw) => {
    const w = (b.x2 - b.x1) * r.width;
    const h = (b.y2 - b.y1) * r.height;
    const left = Math.min(r.width - 1, Math.max(0, Math.floor(b.x1 * r.width - w * 0.25)));
    const top = Math.min(r.height - 1, Math.max(0, Math.floor(b.y1 * r.height - h * 0.25)));
    const right = Math.min(r.width, Math.ceil(b.x2 * r.width + w * 0.25));
    const bottom = Math.min(r.height, Math.ceil(b.y2 * r.height + h * 0.25));
    return { left, top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
  };
  const minorScore = (p: number[]) => p.slice(0, MINOR_BUCKETS).reduce((a, b) => a + b, 0);

  return {
    async nsfw(img) {
      return (await vit(nsfwS, await resized(await decode(img), VIT, VIT)))[1];
    },
    async apparentMinor(img) {
      const r = await decode(img);
      const found = await faces(r);
      // No face the detector can see (drawn styles, cropped bodies): age the whole frame instead.
      if (!found.length) return minorScore(await vit(ageS, await resized(r, VIT, VIT)));
      let worst = 0;
      for (const b of found) worst = Math.max(worst, minorScore(await vit(ageS, await resized(r, VIT, VIT, faceCrop(b, r)))));
      return worst;
    },
    async hasPhotographicFace(img) {
      return (await faces(await decode(img))).length > 0;
    },
  };
}

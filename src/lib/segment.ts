// MediaPipe（selfie_multiclass）で髪・顔の肌・アクセサリーを残して背景を透過する
import { FilesetResolver, ImageSegmenter } from '@mediapipe/tasks-vision';
import { CROP_EXPAND } from './guide';

declare const __MP_VERSION__: string;
const BASE = import.meta.env.BASE_URL;
const SOURCES: Array<{ wasm: string; model: string }> = [
  { wasm: `${BASE}mediapipe/wasm`, model: `${BASE}models/selfie_multiclass_256x256.tflite` },
  {
    wasm: `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${__MP_VERSION__}/wasm`,
    model: 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite',
  },
];
// カテゴリ: 0 背景 / 1 髪 / 2 体の肌 / 3 顔の肌 / 4 服 / 5 その他（メガネ・帽子など）
const HAIR = 1, FACE = 3, OTHERS = 5;
const MAX_OUT = 480;

let loading: Promise<ImageSegmenter | null> | null = null;
export function loadSegmenter() {
  if (!loading) loading = create();
  return loading;
}
async function create(): Promise<ImageSegmenter | null> {
  for (const src of SOURCES) {
    try {
      const fileset = await FilesetResolver.forVisionTasks(src.wasm);
      return await ImageSegmenter.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: src.model, delegate: 'CPU' },
        runningMode: 'IMAGE',
        outputCategoryMask: false,
        outputConfidenceMasks: true,
      });
    } catch (e) {
      console.warn('segmenter load failed', src.wasm, e);
    }
  }
  return null;
}

export interface Cutout { canvas: HTMLCanvasElement; detected: boolean }

export async function cutoutFace(src: HTMLCanvasElement): Promise<Cutout> {
  const seg = await loadSegmenter();
  if (!seg) return { canvas: eggCut(src), detected: false };
  let masks: Float32Array[] = [];
  let mw = 0, mh = 0;
  try {
    seg.segment(src, (res) => {
      const cm = res.confidenceMasks;
      if (cm && cm.length) {
        mw = cm[0].width; mh = cm[0].height;
        masks = cm.map((m) => m.getAsFloat32Array().slice());
      }
    });
  } catch (e) {
    console.warn(e);
  }
  if (masks.length <= FACE) return { canvas: eggCut(src), detected: false };

  const n = mw * mh;
  const alpha = new Float32Array(n);
  const face = masks[FACE];
  let faceCount = 0, fx = 0, fy = 0;
  for (let i = 0; i < n; i++) {
    alpha[i] = Math.min(1, masks[HAIR][i] + face[i] + (masks[OTHERS]?.[i] ?? 0));
    if (face[i] > 0.5) { faceCount++; fx += i % mw; fy += (i / mw) | 0; }
  }
  if (faceCount < n * 0.01) return { canvas: eggCut(src), detected: false };

  // 顔の中心に最も近い「顔の肌」画素から、つながっている領域だけを残す（後ろの人などを除外）
  const cx = fx / faceCount, cy = fy / faceCount;
  let seed = -1, bestD = Infinity;
  for (let i = 0; i < n; i++) {
    if (face[i] <= 0.5) continue;
    const d = (i % mw - cx) ** 2 + (((i / mw) | 0) - cy) ** 2;
    if (d < bestD) { bestD = d; seed = i; }
  }
  let keep = new Uint8Array(n);
  const stack = [seed];
  keep[seed] = 1;
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % mw, y = (i / mw) | 0;
    const nb = [x > 0 ? i - 1 : -1, x < mw - 1 ? i + 1 : -1, y > 0 ? i - mw : -1, y < mh - 1 ? i + mw : -1];
    for (const j of nb) if (j >= 0 && !keep[j] && alpha[j] > 0.35) { keep[j] = 1; stack.push(j); }
  }
  for (let k = 0; k < 3; k++) keep = dilate(keep, mw, mh);
  for (let i = 0; i < n; i++) alpha[i] *= keep[i];
  let a = boxBlur(boxBlur(alpha, mw, mh), mw, mh);
  for (let i = 0; i < n; i++) a[i] = smoothstep(0.2, 0.7, a[i]);

  let minX = mw, minY = mh, maxX = -1, maxY = -1;
  for (let i = 0; i < n; i++) {
    if (a[i] < 0.1) continue;
    const x = i % mw, y = (i / mw) | 0;
    if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  if (maxX < 0) return { canvas: eggCut(src), detected: false };

  const sx = src.width / mw, sy = src.height / mh;
  const pad = 2;
  const rx0 = Math.max(0, (minX - pad) * sx), ry0 = Math.max(0, (minY - pad) * sy);
  const rx1 = Math.min(src.width, (maxX + 1 + pad) * sx), ry1 = Math.min(src.height, (maxY + 1 + pad) * sy);
  const rw = rx1 - rx0, rh = ry1 - ry0;
  const k = Math.min(1, MAX_OUT / Math.max(rw, rh));
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(rw * k));
  out.height = Math.max(1, Math.round(rh * k));
  const ctx = out.getContext('2d')!;
  ctx.drawImage(src, rx0, ry0, rw, rh, 0, 0, out.width, out.height);
  const img = ctx.getImageData(0, 0, out.width, out.height);
  const d = img.data;
  for (let py = 0; py < out.height; py++) {
    const my = (ry0 + (py + 0.5) / k) / sy - 0.5;
    for (let px = 0; px < out.width; px++) {
      const mx = (rx0 + (px + 0.5) / k) / sx - 0.5;
      d[(py * out.width + px) * 4 + 3] *= bilinear(a, mw, mh, mx, my);
    }
  }
  ctx.putImageData(img, 0, 0);
  return { canvas: out, detected: true };
}

/** 顔が見つからない時の予備：卵型で切り抜く */
function eggCut(src: HTMLCanvasElement): HTMLCanvasElement {
  const ew = src.width / CROP_EXPAND.x, eh = src.height / CROP_EXPAND.y;
  const out = document.createElement('canvas');
  out.width = Math.round(ew); out.height = Math.round(eh);
  const ctx = out.getContext('2d')!;
  const p = new Path2D();
  p.ellipse(ew / 2, eh / 2, ew / 2, eh / 2, 0, 0, Math.PI * 2);
  ctx.clip(p);
  ctx.drawImage(src, (src.width - ew) / 2, (src.height - eh) / 2, ew, eh, 0, 0, ew, eh);
  return out;
}

function smoothstep(e0: number, e1: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}
function dilate(m: Uint8Array, w: number, h: number) {
  const o = new Uint8Array(m);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (m[i]) continue;
    if ((x > 0 && m[i - 1]) || (x < w - 1 && m[i + 1]) || (y > 0 && m[i - w]) || (y < h - 1 && m[i + w])) o[i] = 1;
  }
  return o;
}
function boxBlur(a: Float32Array, w: number, h: number) {
  const o = new Float32Array(a.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0, c = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      s += a[yy * w + xx]; c++;
    }
    o[y * w + x] = s / c;
  }
  return o;
}
function bilinear(a: Float32Array, w: number, h: number, x: number, y: number) {
  x = Math.min(w - 1, Math.max(0, x)); y = Math.min(h - 1, Math.max(0, y));
  const x0 = x | 0, y0 = y | 0, x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
  const fx = x - x0, fy = y - y0;
  const top = a[y0 * w + x0] * (1 - fx) + a[y0 * w + x1] * fx;
  const bot = a[y1 * w + x0] * (1 - fx) + a[y1 * w + x1] * fx;
  return top * (1 - fy) + bot * fy;
}

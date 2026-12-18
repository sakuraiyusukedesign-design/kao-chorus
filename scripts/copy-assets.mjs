// MediaPipe の wasm をローカルにコピーし、切り抜きモデルを public/models に用意する。
// （オフラインでも動くようにするため。取得できなければ実行時に CDN へフォールバックする）
import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';

const wasmSrc = 'node_modules/@mediapipe/tasks-vision/wasm';
const wasmDst = 'public/mediapipe/wasm';
mkdirSync(wasmDst, { recursive: true });
for (const f of ['vision_wasm_internal.js', 'vision_wasm_internal.wasm', 'vision_wasm_module_internal.js', 'vision_wasm_module_internal.wasm']) {
  if (existsSync(`${wasmSrc}/${f}`)) cpSync(`${wasmSrc}/${f}`, `${wasmDst}/${f}`);
}

const modelPath = 'public/models/selfie_multiclass_256x256.tflite';
const modelUrl = 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite';
if (!existsSync(modelPath)) {
  mkdirSync('public/models', { recursive: true });
  try {
    const res = await fetch(modelUrl);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    writeFileSync(modelPath, Buffer.from(await res.arrayBuffer()));
    console.log('model downloaded');
  } catch (e) {
    console.warn('モデルを取得できませんでした（実行時にCDNから読み込みます）:', e.message);
  }
}

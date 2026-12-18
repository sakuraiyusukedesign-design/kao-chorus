// 音声処理（オフライン）: 無音カット・正規化・エンベロープ・基本周波数推定・ピッチ変更

/** 前後の無音を切り、DC除去して音量を揃える */
export function trimAndNormalize(x: Float32Array, sr: number): Float32Array {
  const win = Math.max(1, Math.round(sr * 0.01));
  const n = Math.floor(x.length / win);
  if (n < 2) return x.slice();
  const rms = new Float32Array(n);
  let peakRms = 0;
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = 0; j < win; j++) { const v = x[i * win + j]; s += v * v; }
    rms[i] = Math.sqrt(s / win);
    if (rms[i] > peakRms) peakRms = rms[i];
  }
  const thr = Math.max(0.004, peakRms * 0.12);
  let a = 0; while (a < n && rms[a] < thr) a++;
  let b = n - 1; while (b > a && rms[b] < thr) b--;
  if (a >= n) { a = 0; b = n - 1; }
  const out = x.slice(Math.max(0, (a - 3) * win), Math.min(x.length, (b + 10) * win));
  let mean = 0;
  for (let i = 0; i < out.length; i++) mean += out[i];
  mean /= out.length || 1;
  let peak = 0;
  for (let i = 0; i < out.length; i++) { out[i] -= mean; peak = Math.max(peak, Math.abs(out[i])); }
  const g = peak > 1e-5 ? Math.min(0.9 / peak, 40) : 1;
  const fade = Math.min(out.length >> 2, Math.round(sr * 0.005));
  for (let i = 0; i < out.length; i++) {
    let w = 1;
    if (i < fade) w = i / fade; else if (i > out.length - 1 - fade) w = (out.length - 1 - i) / fade;
    out[i] *= g * w;
  }
  return out;
}

export const ENV_FPS = 60;

/** 1/60秒ごとの音量（0〜1）。顔の変形を声に同期させるのに使う */
export function envelope(x: Float32Array, sr: number): Float32Array {
  const hop = Math.max(1, Math.round(sr / ENV_FPS));
  const n = Math.ceil(x.length / hop);
  const env = new Float32Array(n);
  let max = 0;
  for (let i = 0; i < n; i++) {
    let s = 0, c = 0;
    for (let j = i * hop; j < Math.min(x.length, (i + 1) * hop); j++) { s += x[j] * x[j]; c++; }
    env[i] = Math.sqrt(s / (c || 1));
    max = Math.max(max, env[i]);
  }
  if (max > 0) for (let i = 0; i < n; i++) env[i] = Math.min(1, env[i] / max);
  return env;
}

export function envAt(env: Float32Array | null, t: number): number {
  if (!env || t < 0) return 0;
  const i = Math.floor(t * ENV_FPS);
  return i < env.length ? env[i] : 0;
}

/** 自己相関で声の高さ（Hz）を推定する。有声部分が無ければ null */
export function detectF0(x: Float32Array, sr: number): number | null {
  // 計算量を抑えるため 2 倍に間引く
  const step = sr > 32000 ? 2 : 1;
  const fs = sr / step;
  const y = new Float32Array(Math.floor(x.length / step));
  for (let i = 0; i < y.length; i++) y[i] = x[i * step];
  const frame = Math.round(fs * 0.05);
  const minLag = Math.floor(fs / 600), maxLag = Math.ceil(fs / 70);
  const f0s: number[] = [];
  for (let start = 0; start + frame + maxLag < y.length; start += frame >> 1) {
    let e = 0;
    for (let i = 0; i < frame; i++) e += y[start + i] * y[start + i];
    if (Math.sqrt(e / frame) < 0.05) continue;
    const r = new Float32Array(maxLag + 1);
    let best = 0;
    for (let lag = minLag; lag <= maxLag; lag++) {
      let s = 0, e2 = 0;
      for (let i = 0; i < frame; i++) { const b = y[start + i + lag]; s += y[start + i] * b; e2 += b * b; }
      r[lag] = s / Math.sqrt(e * e2 + 1e-9);
      if (r[lag] > best) best = r[lag];
    }
    if (best < 0.6) continue;
    // オクターブ誤りを避けるため、最大値の 9 割を超える最初の山を採用
    for (let lag = minLag + 1; lag < maxLag; lag++) {
      if (r[lag] >= best * 0.9 && r[lag] >= r[lag - 1] && r[lag] >= r[lag + 1]) { f0s.push(fs / lag); break; }
    }
  }
  if (f0s.length < 2) return null;
  f0s.sort((a, b) => a - b);
  return f0s[f0s.length >> 1];
}

/**
 * 長さ（再生速度）を変えずに高さだけを変える。
 * WSOLA で波形の位相をそろえながら ratio 倍に引き伸ばし、それを元の長さに再サンプリングする。
 */
export function pitchShift(x: Float32Array, sr: number, semitones: number): Float32Array {
  if (Math.abs(semitones) < 1e-3) return x.slice();
  const ratio = Math.pow(2, semitones / 12);
  const st = timeStretch(x, sr, ratio);
  const out = new Float32Array(x.length);
  const last = st.length - 1;
  for (let i = 0; i < out.length; i++) {
    const p = i * ratio;
    if (p >= last) break;
    const k = p | 0, f = p - k;
    out[i] = st[k] + (st[k + 1] - st[k]) * f;
  }
  return out;
}

/** WSOLA による時間伸縮（高さは変わらない） */
export function timeStretch(x: Float32Array, sr: number, factor: number): Float32Array {
  const N = 2 * Math.round(sr * 0.015); // 30ms の窓
  const Hs = N / 2;
  const Ha = Hs / factor;
  const tol = Math.round(sr * 0.008);
  const w = new Float32Array(N);
  for (let j = 0; j < N; j++) w[j] = 0.5 - 0.5 * Math.cos((2 * Math.PI * j) / N);
  const outLen = Math.ceil(x.length * factor) + N;
  const out = new Float32Array(outLen);
  const at = (i: number) => (i >= 0 && i < x.length ? x[i] : 0);
  let prev = 0; // 直前に使った入力位置
  for (let k = 0; k * Hs < outLen - N; k++) {
    const nominal = Math.round(k * Ha);
    let pos = nominal;
    if (k > 0) {
      // 直前フレームの自然な続き（prev + Hs）と最もよく似た位置を探す
      const target = prev + Hs;
      const corr = (c: number, stride: number) => {
        let s = 0;
        for (let j = 0; j < Hs; j += stride) s += at(c + j) * at(target + j);
        return s;
      };
      // 粗く探してから周辺を細かく探す
      let best = -Infinity;
      for (let d = -tol; d <= tol; d += 3) {
        const v = corr(nominal + d, 4);
        if (v > best) { best = v; pos = nominal + d; }
      }
      const coarse = pos;
      best = -Infinity;
      for (let d = -2; d <= 2; d++) {
        const v = corr(coarse + d, 2);
        if (v > best) { best = v; pos = coarse + d; }
      }
    }
    const o = k * Hs;
    for (let j = 0; j < N; j++) out[o + j] += at(pos + j) * w[j];
    prev = pos;
  }
  return out;
}

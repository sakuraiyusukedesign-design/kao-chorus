// 話し声を「一定の音程で歌う声」に変える（TD-PSOLA）。
// 声の1周期ごとの位置（ピッチマーク）を見つけ、それを目標の音程の間隔で並べ直す。
// 声の抑揚が消えて音程がぴったり合い、声色（フォルマント）はそのまま残る。

export interface PitchAnalysis {
  marks: Int32Array;     // ピッチマーク（サンプル位置）
  periods: Float32Array; // その位置の1周期の長さ（無声部分は 10ms）
  voiced: Uint8Array;
  f0: number | null;     // 有声部分の中央値 (Hz)
}

const HOP_SEC = 0.01;

/** 10msごとの声の高さ（0 = 無声） */
export function trackF0(x: Float32Array, sr: number): Float32Array {
  const step = sr > 32000 ? 2 : 1;
  const fs = sr / step;
  const y = new Float32Array(Math.floor(x.length / step));
  for (let i = 0; i < y.length; i++) y[i] = x[i * step];
  const hop = Math.round(fs * HOP_SEC);
  const win = Math.round(fs * 0.035);
  const minLag = Math.floor(fs / 700), maxLag = Math.ceil(fs / 65);
  const frames = Math.ceil(y.length / hop);
  const f0 = new Float32Array(frames);
  for (let k = 0; k < frames; k++) {
    const start = k * hop - (win >> 1);
    if (start < 0 || start + win + maxLag >= y.length) continue;
    let e = 0;
    for (let i = 0; i < win; i++) e += y[start + i] * y[start + i];
    if (Math.sqrt(e / win) < 0.03) continue;
    const r = new Float32Array(maxLag + 2);
    let best = 0;
    for (let lag = minLag; lag <= maxLag; lag++) {
      let s = 0, e2 = 0;
      for (let i = 0; i < win; i++) { const b = y[start + i + lag]; s += y[start + i] * b; e2 += b * b; }
      r[lag] = s / Math.sqrt(e * e2 + 1e-9);
      if (r[lag] > best) best = r[lag];
    }
    if (best < 0.55) continue;
    for (let lag = minLag + 1; lag < maxLag; lag++) {
      if (r[lag] >= best * 0.88 && r[lag] >= r[lag - 1] && r[lag] >= r[lag + 1]) {
        // 放物線補間で周期を細かく求める
        const a = r[lag - 1], b = r[lag], c = r[lag + 1];
        const d = a - 2 * b + c;
        const off = d < 0 ? (0.5 * (a - c)) / d : 0;
        f0[k] = fs / (lag + off);
        break;
      }
    }
  }
  // 単発の有声・無声の誤検出を除き、5点の中央値で滑らかにする
  const out = new Float32Array(frames);
  for (let k = 0; k < frames; k++) {
    if (!f0[k]) continue;
    const near: number[] = [];
    for (let j = k - 2; j <= k + 2; j++) if (j >= 0 && j < frames && f0[j]) near.push(f0[j]);
    if (near.length < 3) continue;
    near.sort((p, q) => p - q);
    out[k] = near[near.length >> 1];
  }
  return out;
}

export function analyzePitch(x: Float32Array, sr: number): PitchAnalysis {
  const f0 = trackF0(x, sr);
  const hop = Math.round(sr * HOP_SEC);
  const unvoicedStep = Math.round(sr * 0.01);
  const marks: number[] = [], periods: number[] = [], voiced: number[] = [];
  let t = 0;
  let prevVoiced = false;
  while (t < x.length) {
    const f = f0[Math.min(f0.length - 1, Math.floor(t / hop))];
    if (f > 0) {
      const P = sr / f;
      // 前のマークから約1周期先の、波形の正のピークを次のマークにする
      const lo = Math.round(prevVoiced ? t + 0.8 * P : t);
      const hi = Math.min(x.length - 1, Math.round(prevVoiced ? t + 1.2 * P : t + P));
      if (lo >= x.length - 1) break;
      let m = lo;
      for (let i = lo; i <= hi; i++) if (x[i] > x[m]) m = i;
      marks.push(m); periods.push(P); voiced.push(1);
      t = m;
      prevVoiced = true;
      if (hi <= lo) t += Math.max(1, Math.round(P));
    } else {
      marks.push(t); periods.push(unvoicedStep); voiced.push(0);
      t += unvoicedStep;
      prevVoiced = false;
    }
  }
  const vf = Array.from(f0).filter((v) => v > 0).sort((p, q) => p - q);
  return {
    marks: Int32Array.from(marks),
    periods: Float32Array.from(periods),
    voiced: Uint8Array.from(voiced),
    f0: vf.length >= 3 ? vf[vf.length >> 1] : null,
  };
}

function nearestMark(marks: Int32Array, t: number) {
  let lo = 0, hi = marks.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (marks[mid] <= t) lo = mid; else hi = mid;
  }
  return Math.abs(marks[lo] - t) <= Math.abs(marks[hi] - t) ? lo : hi;
}

/**
 * 声を targetHz の一定の音程で、duration 秒の長さに歌わせる。
 * 言葉全体を音符の長さに伸び縮みさせ、長い音にはビブラートをかける。
 */
export function singNote(
  x: Float32Array, sr: number, an: PitchAnalysis, targetHz: number, duration: number,
): Float32Array {
  const outLen = Math.max(1, Math.round(duration * sr));
  const out = new Float32Array(outLen);
  const ws = new Float32Array(outLen);
  if (!an.marks.length) return out;
  const stretch = outLen / x.length;
  const vibStart = 0.22;
  let to = 0;
  while (to < outLen) {
    const j = nearestMark(an.marks, to / stretch);
    const m = an.marks[j], P = an.periods[j];
    let T: number;
    if (an.voiced[j]) {
      const sec = to / sr;
      let f = targetHz;
      if (duration > 0.45 && sec > vibStart) {
        const depth = Math.min(1, (sec - vibStart) / 0.25) * 0.3; // 最大 ±0.3 半音
        f *= Math.pow(2, (depth * Math.sin(2 * Math.PI * 5.5 * sec)) / 12);
      }
      T = sr / f;
    } else {
      T = P;
    }
    const L = Math.max(2, Math.round(Math.max(P, T)));
    const c = Math.round(to);
    for (let k = -L; k < L; k++) {
      const o = c + k;
      if (o < 0 || o >= outLen) continue;
      const i = m + k;
      const w = 0.5 + 0.5 * Math.cos((Math.PI * k) / L);
      out[o] += (i >= 0 && i < x.length ? x[i] : 0) * w;
      ws[o] += w;
    }
    to += T;
  }
  let peak = 0;
  for (let i = 0; i < outLen; i++) {
    out[i] = ws[i] > 1e-3 ? out[i] / ws[i] : 0;
    peak = Math.max(peak, Math.abs(out[i]));
  }
  const g = peak > 1e-4 ? 0.85 / peak : 1;
  const fade = Math.min(outLen >> 2, Math.round(sr * 0.012));
  for (let i = 0; i < outLen; i++) {
    let w = 1;
    if (i < fade) w = i / fade; else if (i > outLen - 1 - fade) w = (outLen - 1 - i) / fade;
    out[i] *= g * w;
  }
  return out;
}

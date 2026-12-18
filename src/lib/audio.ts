import { detectF0, envelope, pitchShift, trimAndNormalize } from './dsp';
import type { PitchAnalysis } from './psola';

/** 顔ひとつ分の声 */
export interface Voice {
  sr: number;
  trimmed: Float32Array;
  env: Float32Array;
  f0: number | null;
  /** 合唱用のピッチ解析（合唱開始時に一度だけ作る） */
  pitch?: PitchAnalysis;
  /** 半音 -3〜+3 にずらした再生用バッファ（衝突時に遅延なく鳴らすため事前計算） */
  variants: Map<number, AudioBuffer>;
}

export const RANDOM_PITCH_RANGE = 3;

type NavWithSession = Navigator & { audioSession?: { type: string } };
function setSession(type: string) {
  // iOS 17+ : マナーモードでも鳴らす／録音時は録音モードへ
  try { const n = navigator as NavWithSession; if (n.audioSession) n.audioSession.type = type; } catch { /* noop */ }
}

class AudioEngine {
  private _ctx: AudioContext | null = null;
  private out!: GainNode;
  private comp!: DynamicsCompressorNode;
  /** 画面収録に音を入れるため、出力を <audio> 要素経由で鳴らす */
  private mediaEl: HTMLAudioElement | null = null;

  get ctx(): AudioContext {
    if (!this._ctx) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const c = new AC({ latencyHint: 'interactive' });
      const comp = c.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.ratio.value = 6;
      this.out = c.createGain();
      this.out.gain.value = 0.9;
      this.out.connect(comp);
      comp.connect(c.destination);
      this.comp = comp;
      this._ctx = c;
    }
    return this._ctx;
  }

  now() { return this._ctx ? this._ctx.currentTime : 0; }

  /** ユーザー操作の中で呼ぶ（iOS の自動再生制限の解除） */
  async unlock() {
    setSession('playback');
    const c = this.ctx;
    if (c.state !== 'running') { try { await c.resume(); } catch { /* noop */ } }
    const s = c.createBufferSource();
    s.buffer = c.createBuffer(1, 1, c.sampleRate);
    s.connect(c.destination);
    s.start();
    await this.routeThroughMediaElement();
  }

  /**
   * iOS の画面収録は、Web Audio を直接鳴らした音（特にマイク使用後の音声処理モード中）を拾わないことがある。
   * MediaStreamDestination → <audio> 要素で再生すると、動画・音楽と同じ経路になり収録される（マナーモードでも鳴る）。
   * 失敗したら通常の出力のまま。
   */
  private async routeThroughMediaElement() {
    const c = this.ctx;
    if (this.mediaEl) { this.mediaEl.play().catch(() => {}); return; }
    if (typeof c.createMediaStreamDestination !== 'function') return;
    try {
      const dest = c.createMediaStreamDestination();
      const el = new Audio();
      el.setAttribute('playsinline', '');
      el.srcObject = dest.stream;
      await el.play();
      this.comp.connect(dest);
      this.comp.disconnect(c.destination);
      this.mediaEl = el;
    } catch (e) {
      console.warn('media element routing unavailable', e);
    }
  }

  /** マイク使用後などに <audio> 要素が止められていたら再開する */
  resumeOutput() {
    if (this._ctx && this._ctx.state !== 'running') this._ctx.resume().catch(() => {});
    if (this.mediaEl && this.mediaEl.paused) this.mediaEl.play().catch(() => {});
  }

  makeBuffer(data: Float32Array, sr: number): AudioBuffer {
    const b = this.ctx.createBuffer(1, Math.max(1, data.length), sr);
    b.getChannelData(0).set(data);
    return b;
  }

  play(buf: AudioBuffer, when = 0, opts: { duration?: number; gain?: number } = {}) {
    const c = this.ctx;
    const t = Math.max(when, c.currentTime);
    const dur = Math.max(0.03, Math.min(opts.duration ?? buf.duration, buf.duration));
    const gain = opts.gain ?? 1;
    const s = c.createBufferSource();
    s.buffer = buf;
    const g = c.createGain();
    const rel = Math.min(0.06, dur * 0.3);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.008);
    g.gain.setValueAtTime(gain, t + dur - rel);
    g.gain.linearRampToValueAtTime(0, t + dur);
    s.connect(g);
    g.connect(this.out);
    s.start(t);
    s.stop(t + dur + 0.02);
    return { source: s, start: t, duration: dur };
  }

  /** マイクから ms ミリ秒録音する。録音後はマイクを解放する（iOSで再生音が小さくなるのを防ぐ） */
  async record(ms: number, onProgress?: (p: number, level: number) => void): Promise<{ pcm: Float32Array; sr: number }> {
    setSession('play-and-record');
    const c = this.ctx;
    if (c.state !== 'running') await c.resume();
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true },
      });
    } catch (e) {
      setSession('playback');
      throw e;
    }
    const src = c.createMediaStreamSource(stream);
    const proc = c.createScriptProcessor(2048, 1, 1);
    const mute = c.createGain();
    mute.gain.value = 0;
    const need = Math.round((c.sampleRate * ms) / 1000);
    const chunks: Float32Array[] = [];
    let got = 0;
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        proc.onaudioprocess = null;
        try { src.disconnect(); proc.disconnect(); mute.disconnect(); } catch { /* noop */ }
        stream.getTracks().forEach((tr) => tr.stop());
        // 音声処理モードのままだと画面収録に音が入らないので、再生専用に戻して出力を再開する
        setSession('playback');
        this.resumeOutput();
        const pcm = new Float32Array(Math.min(got, need) || 1);
        let off = 0;
        for (const ch of chunks) { const n = Math.min(ch.length, pcm.length - off); if (n <= 0) break; pcm.set(ch.subarray(0, n), off); off += n; }
        resolve({ pcm, sr: c.sampleRate });
      };
      proc.onaudioprocess = (e) => {
        const d = e.inputBuffer.getChannelData(0);
        chunks.push(new Float32Array(d));
        got += d.length;
        let peak = 0;
        for (let i = 0; i < d.length; i += 4) peak = Math.max(peak, Math.abs(d[i]));
        onProgress?.(Math.min(1, got / need), peak);
        if (got >= need) finish();
      };
      src.connect(proc);
      proc.connect(mute);
      mute.connect(c.destination);
      setTimeout(finish, ms + 2000);
    });
  }

  prepareVoice(pcm: Float32Array, sr: number): Voice {
    const trimmed = trimAndNormalize(pcm, sr);
    const variants = new Map<number, AudioBuffer>();
    variants.set(0, this.makeBuffer(trimmed, sr));
    // ピッチ違いは少しずつ裏で作る（起動時に画面が固まらないように）
    const todo: number[] = [];
    for (let s = 1; s <= RANDOM_PITCH_RANGE; s++) todo.push(s, -s);
    const next = () => {
      const s = todo.shift();
      if (s === undefined) return;
      variants.set(s, this.makeBuffer(pitchShift(trimmed, sr, s), sr));
      setTimeout(next, 30);
    };
    setTimeout(next, 50);
    return { sr, trimmed, env: envelope(trimmed, sr), f0: detectF0(trimmed, sr), variants };
  }
}

export const audio = new AudioEngine();

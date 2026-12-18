// 顔オブジェクトの物理挙動・描画・合唱の再生をまとめて扱う（Canvas 2D）
import { audio, RANDOM_PITCH_RANGE, type Voice } from './audio';
import { envAt, envelope } from './dsp';
import { analyzePitch, singNote } from './psola';
import { FINALE, SCALE_FREQS, SCALE_LABELS, type Song } from './songs';

export interface Frame { img: CanvasImageSource; iw: number; ih: number }
/** img/iw/ih は1コマ目。frames は録音中に撮った3コマ（ストップモーション用） */
export interface EngineFace extends Frame { id: string; voice: Voice; frames: Frame[] }

type DeformType = 'h' | 'v';
interface Body extends EngineFace {
  x: number; y: number; vx: number; vy: number; rot: number;
  lastHit: number;
  motionStart: number;
  type: DeformType; a: number; va: number;
  env: Float32Array | null; start: number; dur: number;
}
interface ChorusEvent { idx: number; start: number; dur: number; type: DeformType; env: Float32Array }
interface ChorusRun { events: ChorusEvent[]; end: number; sources: AudioScheduledSourceNode[] }

const GRAVITY_PX = 1300;     // 1G あたりの加速度 (px/s²)
const MIN_SPEED = 120;       // 常に動き続けるための最低速度
const MAX_SPEED = 2600;
const RESTITUTION = 0.82;
const HIT_SPEED = 90;        // この速さ以上で壁に当たったら声を出す（床で静止しかけの小さな跳ねは除く）
const HIT_COOLDOWN = 0.1;    // 同じ壁に触れ続けた時の多重発声だけを防ぐ (秒)
const STOP_MOTION_SEC = 2;   // 壁に当たった時のストップモーションの長さ

export class Engine {
  private ctx: CanvasRenderingContext2D;
  private W = 0; private H = 0; private dpr = 1;
  private bodies: Body[] = [];
  private g = { x: 0, y: 0 };
  private raf = 0;
  private lastT = 0;
  private time = 0;
  private chorus: ChorusRun | null = null;
  mode: 'free' | 'chorus' = 'free';
  onChorusEnd: (() => void) | null = null;

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
    this.resize();
    window.addEventListener('resize', this.resize);
  }

  private resize = () => {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.W = window.innerWidth; this.H = window.innerHeight;
    this.canvas.width = Math.round(this.W * this.dpr);
    this.canvas.height = Math.round(this.H * this.dpr);
  };

  start() {
    const loop = (t: number) => {
      const dt = this.lastT ? Math.min(0.05, (t - this.lastT) / 1000) : 0;
      this.lastT = t;
      this.step(dt);
      this.draw();
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    window.removeEventListener('resize', this.resize);
    this.stopChorus();
  }

  setGravity(x: number, y: number) { this.g = { x, y }; }

  /** 振ったときに全員をはじく */
  shake(strength: number) {
    for (const b of this.bodies) {
      const ang = Math.random() * Math.PI * 2;
      b.vx += Math.cos(ang) * 1400 * strength;
      b.vy += Math.sin(ang) * 1400 * strength;
    }
  }

  setFaces(list: EngineFace[]) {
    const prev = new Map(this.bodies.map((b) => [b.id, b]));
    this.bodies = list.map((f) => {
      const old = prev.get(f.id);
      if (old) return Object.assign(old, f);
      const ang = Math.random() * Math.PI * 2;
      return {
        ...f, x: this.W / 2, y: this.H * 0.4, vx: Math.cos(ang) * 500, vy: Math.sin(ang) * 500, rot: 0,
        lastHit: 0, motionStart: -Infinity, type: 'v', a: 0, va: 0, env: null, start: 0, dur: 0,
      } as Body;
    });
  }

  private size(b: EngineFace) {
    const w = Math.min(this.W, this.H) * 0.3;
    return { w, h: (w * b.ih) / b.iw };
  }

  private step(dt: number) {
    if (dt <= 0) return;
    this.time += dt;
    const now = audio.now();
    if (this.mode === 'chorus') {
      this.stepChorus(now);
    } else {
      for (const b of this.bodies) this.stepBody(b, dt, now);
    }
    for (const b of this.bodies) this.stepDeform(b, dt, now);
  }

  private stepBody(b: Body, dt: number, now: number) {
    b.vx += this.g.x * GRAVITY_PX * dt;
    b.vy += this.g.y * GRAVITY_PX * dt;
    const drag = Math.exp(-0.15 * dt);
    b.vx *= drag; b.vy *= drag;
    let sp = Math.hypot(b.vx, b.vy);
    if (sp < 1) { const a = Math.random() * Math.PI * 2; b.vx = Math.cos(a); b.vy = Math.sin(a); sp = 1; }
    if (sp < MIN_SPEED) { const k = 1 + (MIN_SPEED / sp - 1) * Math.min(1, dt * 3); b.vx *= k; b.vy *= k; }
    if (sp > MAX_SPEED) { b.vx *= MAX_SPEED / sp; b.vy *= MAX_SPEED / sp; }
    b.x += b.vx * dt; b.y += b.vy * dt;

    // 切り抜き画像の端は透明なので、少し内側を当たり判定にする
    const { w, h } = this.size(b);
    const hw = w * 0.42, hh = h * 0.44;
    let impact = 0;
    if (b.x < hw) { b.x = hw; if (b.vx < 0) { impact = Math.max(impact, -b.vx); b.vx = -b.vx * RESTITUTION; } }
    if (b.x > this.W - hw) { b.x = this.W - hw; if (b.vx > 0) { impact = Math.max(impact, b.vx); b.vx = -b.vx * RESTITUTION; } }
    if (b.y < hh) { b.y = hh; if (b.vy < 0) { impact = Math.max(impact, -b.vy); b.vy = -b.vy * RESTITUTION; } }
    if (b.y > this.H - hh) { b.y = this.H - hh; if (b.vy > 0) { impact = Math.max(impact, b.vy); b.vy = -b.vy * RESTITUTION; } }
    if (impact > HIT_SPEED) this.hit(b, now);

    const targetRot = Math.max(-0.3, Math.min(0.3, b.vx * 0.00025));
    b.rot += (targetRot - b.rot) * Math.min(1, dt * 5);
  }

  /** 壁に当たった：ピッチをランダムに変えた声を鳴らし、同時に顔の下半分を伸ばす */
  private hit(b: Body, now: number) {
    if (now - b.lastHit < HIT_COOLDOWN) return;
    b.lastHit = now;
    b.motionStart = this.time;
    const semi = Math.round(Math.random() * RANDOM_PITCH_RANGE * 2) - RANDOM_PITCH_RANGE;
    const buf = b.voice.variants.get(semi) ?? b.voice.variants.get(0);
    if (!buf) return;
    const p = audio.play(buf, 0, { gain: 0.9 });
    b.type = Math.random() < 0.5 ? 'h' : 'v';
    b.env = b.voice.env; b.start = p.start; b.dur = p.duration;
  }

  /** 声の大きさに追従するバネ。音が終わると揺れながら元の形に戻る */
  private stepDeform(b: Body, dt: number, now: number) {
    let target = 0;
    if (now >= b.start && now < b.start + b.dur) target = Math.min(1, envAt(b.env, now - b.start) * 1.25);
    const acc = 260 * (target - b.a) - 13 * b.va;
    b.va += acc * dt;
    b.a += b.va * dt;
  }

  // ───────── 合唱モード ─────────

  async startChorus(song: Song) {
    const faces = this.bodies.slice(0, 8);
    if (faces.length < 8) return;
    // 各自の声を解析（1回だけ）。声の高さの中央値から、歌いやすいオクターブを決める
    for (const b of faces) {
      if (!b.voice.pitch) b.voice.pitch = analyzePitch(b.voice.trimmed, b.voice.sr);
      await new Promise((r) => setTimeout(r, 0)); // 画面を固めない
    }
    const f0s = faces.map((b) => b.voice.pitch?.f0 ?? b.voice.f0).filter((f): f is number => f != null).sort((a, b) => a - b);
    const median = f0s.length ? f0s[f0s.length >> 1] : 220;
    let best = 0, bestD = Infinity;
    for (let k = -3; k <= 1; k++) {
      // 歌声は話し声より少し高めが自然なので、話し声の約1.3倍を中心にする
      const d = Math.abs(Math.log2((370 * 2 ** k) / (median * 1.3)));
      if (d < bestD) { bestD = d; best = k; }
    }

    // 音符ごとに「その音程・その長さで歌った声」を作る（同じ組み合わせは使い回す）
    const cache = new Map<string, { buf: AudioBuffer; env: Float32Array }>();
    const voiceFor = (d: number, len: number) => {
      const key = `${d}:${Math.round(len * 1000)}`;
      let hit = cache.get(key);
      if (!hit) {
        const v = faces[d].voice;
        const pcm = singNote(v.trimmed, v.sr, v.pitch!, SCALE_FREQS[d] * 2 ** best, len);
        hit = { buf: audio.makeBuffer(pcm, v.sr), env: envelope(pcm, v.sr) };
        cache.set(key, hit);
      }
      return hit;
    };

    const events: ChorusEvent[] = [];
    const sources: AudioScheduledSourceNode[] = [];
    const plan: Array<{ degs: number[]; len: number; type: DeformType; at: number }> = [];
    let t = 0;
    for (const [n, units] of song.notes) {
      const len = units * song.unit;
      plan.push({ degs: Array.isArray(n) ? n : [n], len, type: Math.random() < 0.7 ? 'v' : 'h', at: t });
      t += len;
    }
    t += 0.2;
    for (const [chord, len] of FINALE) { plan.push({ degs: chord, len, type: 'h', at: t }); t += len; }

    // 先に全部の声を作ってから、まとめて予約再生する
    let made = 0;
    for (const p of plan) for (const d of p.degs) if (d >= 0 && d <= 7) {
      voiceFor(d, p.len);
      if (++made % 12 === 0) await new Promise((r) => setTimeout(r, 0));
    }
    const t0 = audio.now() + 0.5;
    for (const p of plan) {
      for (const d of p.degs) {
        if (d < 0 || d > 7) continue;
        const { buf, env } = voiceFor(d, p.len);
        const r = audio.play(buf, t0 + p.at, { duration: p.len, gain: p.degs.length > 1 ? 0.55 : 0.95 });
        sources.push(r.source);
        events.push({ idx: d, start: r.start, dur: r.duration, type: p.type, env });
      }
    }
    this.chorus = { events, end: t0 + t + 0.8, sources };
    for (const b of this.bodies) { b.env = null; b.dur = 0; }
    this.mode = 'chorus';
  }

  stopChorus() {
    if (!this.chorus) return;
    for (const s of this.chorus.sources) { try { s.stop(); } catch { /* noop */ } }
    this.chorus = null;
    if (this.mode === 'chorus') {
      this.mode = 'free';
      this.onChorusEnd?.();
    }
  }

  private stepChorus(now: number) {
    const ch = this.chorus;
    if (!ch) return;
    if (now > ch.end) { this.stopChorus(); return; }
    for (const ev of ch.events) {
      if (now >= ev.start && now < ev.start + ev.dur) {
        const b = this.bodies[ev.idx];
        if (b && b.start !== ev.start) { b.start = ev.start; b.dur = ev.dur; b.env = ev.env; b.type = ev.type; }
      }
    }
  }

  // ───────── 描画 ─────────

  private draw() {
    const c = this.ctx;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.clearRect(0, 0, this.W, this.H);
    if (this.mode === 'chorus') { this.drawChorus(); return; }
    for (const b of this.bodies) {
      const { w } = this.size(b);
      const f = this.currentFrame(b);
      drawFace(c, f, b.x, b.y, w, (w * f.ih) / f.iw, b.a, b.type, b.rot);
    }
  }

  /** 壁に当たってから2秒間は3コマを順番に、それ以外は1コマ目 */
  private currentFrame(b: Body): Frame {
    const t = this.time - b.motionStart;
    if (b.frames.length < 2 || t < 0 || t >= STOP_MOTION_SEC) return b;
    return b.frames[Math.min(b.frames.length - 1, Math.floor((t / STOP_MOTION_SEC) * b.frames.length))];
  }

  private drawChorus() {
    const c = this.ctx;
    const W = this.W, H = this.H;
    const grad = c.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, '#1d1033');
    grad.addColorStop(1, '#3a1430');
    c.fillStyle = grad;
    c.fillRect(0, 0, W, H);
    const top = 96, bottom = 24;
    const cw = W / 2, chh = (H - top - bottom) / 4;
    const now = audio.now();
    for (let i = 0; i < 8 && i < this.bodies.length; i++) {
      const b = this.bodies[i];
      const col = i % 2, row = Math.floor(i / 2);
      const cx = cw * col + cw / 2, cy = top + chh * row + chh * 0.45;
      const singing = now >= b.start && now < b.start + b.dur;
      if (singing) {
        const glow = c.createRadialGradient(cx, cy, 0, cx, cy, Math.min(cw, chh) * 0.6);
        glow.addColorStop(0, 'rgba(255,220,120,0.55)');
        glow.addColorStop(1, 'rgba(255,220,120,0)');
        c.fillStyle = glow;
        c.fillRect(cx - cw / 2, cy - chh / 2, cw, chh);
      }
      const maxW = cw * 0.72, maxH = chh * 0.74;
      const s = Math.min(maxW / b.iw, maxH / b.ih);
      const w = b.iw * s, h = b.ih * s;
      drawFace(c, b, cx, cy - h * 0.06, w, h, b.a, b.type, 0);
      c.fillStyle = singing ? '#ffe27a' : 'rgba(255,255,255,0.75)';
      c.font = `bold ${Math.round(chh * 0.11)}px -apple-system, "Hiragino Sans", sans-serif`;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText(`${i + 1}  ${SCALE_LABELS[i]}${i === 7 ? '↑' : ''}`, cx, top + chh * row + chh * 0.92);
    }
  }
}

/** 顔を上下に分け、下半分だけを細い帯に分けて横・縦に伸ばす（継ぎ目がずれないよう上端は等倍） */
export function drawFace(
  c: CanvasRenderingContext2D, f: Frame, x: number, y: number, w: number, h: number,
  a: number, type: DeformType, rot: number,
) {
  let sx = 1, sy = 1;
  if (type === 'h') { sx = 1 + 0.55 * a; sy = 1 - 0.12 * a; } else { sy = 1 + 0.7 * a; sx = 1 - 0.15 * a; }
  const split = 0.5;
  c.save();
  c.translate(x, y);
  c.rotate(rot);
  c.drawImage(f.img, 0, 0, f.iw, f.ih * split, -w / 2, -h / 2, w, h * split + 0.5);
  const n = 28;
  const srcH = (f.ih * (1 - split)) / n;
  let dy = -h / 2 + h * split;
  for (let i = 0; i < n; i++) {
    const e = Math.min(1, ((i + 0.5) / n) * 1.6);
    const kx = 1 + (sx - 1) * e, ky = 1 + (sy - 1) * e;
    const dw = w * kx, dh = ((h * (1 - split)) / n) * ky;
    c.drawImage(f.img, 0, f.ih * split + i * srcH, f.iw, srcH, -dw / 2, dy, dw, dh + 0.6);
    dy += dh;
  }
  c.restore();
}

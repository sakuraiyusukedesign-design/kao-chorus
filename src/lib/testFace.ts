// 開発用：カメラ・マイク無しで動作確認するためのダミーの顔と声
import type { FaceRecord } from './db';
import { canvasToPng, newId } from './faces';

export async function makeTestRecord(i: number): Promise<FaceRecord> {
  const frames: ArrayBuffer[] = [];
  for (let k = 0; k < 3; k++) frames.push(await canvasToPng(drawTestFace(i, k)));
  return { ...makeTestVoice(i), id: newId(), createdAt: Date.now() + i, png: frames[0], frames };
}

/** k コマ目ごとに口の形と色を変える（ストップモーション確認用） */
function drawTestFace(i: number, k: number) {
  const c = document.createElement('canvas');
  c.width = 240; c.height = 300;
  const g = c.getContext('2d')!;
  g.fillStyle = `hsl(${(i * 47 + k * 25) % 360} 70% ${75 - k * 8}%)`;
  g.beginPath(); g.ellipse(120, 155, 100, 135, 0, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#222';
  g.beginPath(); g.ellipse(85, 120, 12, 18, 0, 0, Math.PI * 2); g.ellipse(155, 120, 12, 18, 0, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#c33';
  g.beginPath(); g.ellipse(120, 215, 40 - k * 10, 18 + k * 14, 0, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#000'; g.font = 'bold 40px sans-serif'; g.textAlign = 'center'; g.fillText(String(i + 1), 120, 70);
  return c;
}

function makeTestVoice(i: number) {
  const sr = 44100;
  const pcm = new Float32Array(sr * 2);
  const f0 = 140 + i * 20;
  for (let k = 0; k < pcm.length; k++) {
    const t = k / sr;
    const env = t > 0.2 && t < 0.9 ? Math.sin(((t - 0.2) / 0.7) * Math.PI) : 0;
    pcm[k] = env * (0.3 * Math.sin(2 * Math.PI * f0 * t) + 0.15 * Math.sin(4 * Math.PI * f0 * t) + 0.08 * Math.sin(6 * Math.PI * f0 * t));
  }
  return { pcm, sampleRate: sr };
}

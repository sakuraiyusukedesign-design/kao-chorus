import { audio, type Voice } from './audio';
import type { FaceRecord } from './db';
import type { Frame } from './engine';

export interface LoadedFace {
  record: FaceRecord;
  id: string;
  img: ImageBitmap | HTMLImageElement;
  iw: number;
  ih: number;
  url: string;
  voice: Voice;
  frames: Frame[];
}

async function decodePng(png: ArrayBuffer) {
  const url = URL.createObjectURL(new Blob([png], { type: 'image/png' }));
  const img = new Image();
  img.src = url;
  await img.decode();
  return { img, url, iw: img.naturalWidth, ih: img.naturalHeight };
}

export async function loadFace(record: FaceRecord): Promise<LoadedFace> {
  const first = await decodePng(record.png);
  const frames: Frame[] = [first];
  for (const png of (record.frames ?? []).slice(1)) {
    const f = await decodePng(png);
    URL.revokeObjectURL(f.url);
    frames.push(f);
  }
  return {
    record, id: record.id, img: first.img, iw: first.iw, ih: first.ih, url: first.url, frames,
    voice: audio.prepareVoice(record.pcm, record.sampleRate),
  };
}

export function canvasToPng(c: HTMLCanvasElement): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    c.toBlob((b) => (b ? b.arrayBuffer().then(resolve, reject) : reject(new Error('toBlob failed'))), 'image/png');
  });
}

export function newId() {
  return typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

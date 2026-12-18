// 撮影ガイド（卵型）の位置と、ガイド周辺のカメラ画像の切り出し

export function guideRect(W: number, H: number) {
  const w = Math.min(W * 0.62, H * 0.4);
  return { cx: W / 2, cy: H * 0.44, w, h: w * 1.32 };
}

/** 髪や耳も入るよう、ガイドより広めに切り出す */
export const CROP_EXPAND = { x: 1.6, y: 1.45 };

/** 画面に映っている（左右反転した）カメラ映像のうち、ガイド周辺を切り出す */
export function grabGuideRegion(video: HTMLVideoElement): HTMLCanvasElement {
  const W = window.innerWidth, H = window.innerHeight;
  const g = guideRect(W, H);
  const rw = g.w * CROP_EXPAND.x, rh = g.h * CROP_EXPAND.y;
  const x0 = g.cx - rw / 2, y0 = g.cy - rh / 2;
  const vw = video.videoWidth, vh = video.videoHeight;
  const s = Math.max(W / vw, H / vh);
  const ox = (W - vw * s) / 2, oy = (H - vh * s) / 2;
  // 表示は左右反転しているので、映像上の x は反転して求める
  let vx0 = vw - (x0 + rw - ox) / s;
  let vy0 = (y0 - oy) / s;
  let vrw = rw / s, vrh = rh / s;
  vx0 = Math.max(0, vx0); vy0 = Math.max(0, vy0);
  vrw = Math.min(vrw, vw - vx0); vrh = Math.min(vrh, vh - vy0);
  const scale = Math.min(1, 720 / Math.max(vrw, vrh));
  const c = document.createElement('canvas');
  c.width = Math.round(vrw * scale);
  c.height = Math.round(vrh * scale);
  const ctx = c.getContext('2d')!;
  ctx.translate(c.width, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(video, vx0, vy0, vrw, vrh, 0, 0, c.width, c.height);
  return c;
}

export const EGG_PATH = 'M50 2 C80 2 98 28 98 58 C98 98 74 130 50 130 C26 130 2 98 2 58 C2 28 20 2 50 2 Z';

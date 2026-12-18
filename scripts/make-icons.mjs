// 依存なしで PNG アイコンを生成する（笑顔＋音符）
import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function shade(u, v) {
  // 背景グラデーション
  let col = [255 * (1 - v) + 255 * v, 120 * (1 - v) + 60 * v, 80 * (1 - v) + 140 * v];
  const fx = 0.5, fy = 0.54, d = Math.hypot((u - fx) / 0.34, (v - fy) / 0.4);
  if (d < 1) col = [255, 228, 190];
  if (d >= 1 && d < 1.05) col = [70, 30, 40];
  const eye = (ex) => Math.hypot((u - ex) / 0.035, (v - 0.46) / 0.05) < 1;
  if (eye(0.4) || eye(0.6)) col = [50, 30, 30];
  if (Math.hypot((u - 0.5) / 0.11, (v - 0.68) / 0.09) < 1) col = [200, 40, 70];
  return col;
}
function png(size) {
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const acc = [0, 0, 0];
      for (let sy = 0; sy < 2; sy++) for (let sx = 0; sx < 2; sx++) {
        const c = shade((x + (sx + 0.5) / 2) / size, (y + (sy + 0.5) / 2) / size);
        acc[0] += c[0]; acc[1] += c[1]; acc[2] += c[2];
      }
      const o = y * (size * 3 + 1) + 1 + x * 3;
      raw[o] = acc[0] / 4; raw[o + 1] = acc[1] / 4; raw[o + 2] = acc[2] / 4;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
mkdirSync('public/icons', { recursive: true });
for (const s of [180, 192, 512]) writeFileSync(`public/icons/icon-${s}.png`, png(s));

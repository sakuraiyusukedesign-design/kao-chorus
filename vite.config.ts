import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { readFileSync } from 'node:fs';

const mpVersion = JSON.parse(readFileSync('node_modules/@mediapipe/tasks-vision/package.json', 'utf8')).version;

// iPhone の Safari でカメラ・マイクを使うには HTTPS が必要なので、開発サーバーも自己署名証明書で HTTPS にする
// 本番ビルドは GitHub Pages（https://<ユーザー>.github.io/kao-chorus/）のサブフォルダに置く
export default defineConfig(({ command }) => ({
  base: command === 'build' ? (process.env.BASE_PATH ?? '/kao-chorus/') : '/',
  plugins: process.env.NO_HTTPS ? [react()] : [react(), basicSsl()],
  define: { __MP_VERSION__: JSON.stringify(mpVersion) },
  // トンネル（Cloudflare Tunnel）経由で iPhone から開けるよう、そのホスト名を許可する
  server: { host: true, allowedHosts: ['.trycloudflare.com'] },
}));

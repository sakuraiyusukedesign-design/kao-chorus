# カオコーラス（初期実装）

インカメラ映像の上で、自分の顔と声の分身（最大8つ）が動き回り、壁に当たると声を出し、8つそろうと合唱するPWA。

## 起動

```bash
npm install
npm run dev        # https://<MacのIP>:5173 で起動（自己署名のHTTPS）
```

iPhone の Safari で `https://<MacのIP>:5173` を開く → 証明書の警告で「詳細を表示 → このWebサイトを閲覧」→ 開始。
（カメラ・マイク・モーションセンサーは HTTPS でないと使えません）
PCで確認するだけなら `NO_HTTPS=1 npx vite` で http://localhost:5173 。

## 公開（GitHub Pages）

`main` に push すると GitHub Actions（`.github/workflows/deploy.yml`）がビルドして GitHub Pages に公開します。
iPhone の Safari で公開URLを開き、共有ボタン →「ホーム画面に追加」でアプリとして使えます。
顔と声のデータは iPhone の中（IndexedDB）だけに保存され、どこにもアップロードされません。

## 構成

| ファイル | 役割 |
| --- | --- |
| `src/App.tsx` | 画面・撮影フロー・顔の管理・合唱の開始 |
| `src/lib/engine.ts` | 物理（傾き・振り・壁反射）、衝突時の発声と下半分の変形、合唱の再生と2×4表示 |
| `src/lib/segment.ts` | MediaPipe selfie_multiclass で髪＋顔を残して切り抜き（失敗時は卵型） |
| `src/lib/dsp.ts` | 無音カット、音量エンベロープ、声の高さ推定、WSOLAによるピッチ変更（速度は変えない） |
| `src/lib/audio.ts` | Web Audio：録音（2秒）、再生、iOSの音声セッション |
| `src/lib/songs.ts` | 4曲の8音アレンジ、最後の和音 |
| `src/lib/db.ts` | IndexedDB 保存（PNG＋PCM） |

開発時はブラウザのコンソールで `__kao.addTestFaces(8)` を実行すると、カメラなしでダミーの顔を追加できます。

## 既知の制約・要確認
- 曲は8音（ハ長調1オクターブ）に収めた簡易編曲。臨時記号は近い音に置換。**花のワルツは雰囲気を再構成した仮メロディ**なので、耳で確認して `songs.ts` を差し替えてください。
- 縦向き固定前提（横向きでは傾きの方向がずれます）。
- 実機（iPhone）での切り抜き精度・発声遅延・マナーモード時の音は未確認。

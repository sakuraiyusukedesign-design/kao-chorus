import { useCallback, useEffect, useRef, useState } from 'react';
import { audio } from './lib/audio';
import { deleteFace, getAllFaces, MAX_FACES, putFace, type FaceRecord } from './lib/db';
import { Engine } from './lib/engine';
import { canvasToPng, loadFace, newId, type LoadedFace } from './lib/faces';
import { EGG_PATH, grabGuideRegion, guideRect } from './lib/guide';
import { listenMotion, requestMotionPermission } from './lib/motion';
import { cutoutFace, loadSegmenter } from './lib/segment';
import { randomSong } from './lib/songs';

type Phase = 'idle' | 'aim' | 'recording' | 'processing';
type ChorusState = null | 'preparing' | { title: string; composer: string };

const RECORD_MS = 2000;
const FRAME_COUNT = 3;

export default function App() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<Engine | null>(null);
  const [started, setStarted] = useState(false);
  const [camError, setCamError] = useState<string | null>(null);
  const [faces, setFaces] = useState<LoadedFace[]>([]);
  const [phase, setPhase] = useState<Phase>('idle');
  const [replaceId, setReplaceId] = useState<string | null>(null);
  const [recProgress, setRecProgress] = useState(0);
  const [level, setLevel] = useState(0);
  const [flash, setFlash] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const [chorus, setChorus] = useState<ChorusState>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [vp, setVp] = useState({ w: window.innerWidth, h: window.innerHeight });

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((t) => (t === msg ? null : t)), 2800);
  }, []);

  // 起動時：インカメラ開始・エンジン開始・保存済みの顔を読み込み
  useEffect(() => {
    const engine = new Engine(canvasRef.current!);
    engineRef.current = engine;
    engine.start();
    engine.onChorusEnd = () => setChorus(null);

    let stream: MediaStream | null = null;
    navigator.mediaDevices
      ?.getUserMedia({ video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false })
      .then((s) => {
        stream = s;
        const v = videoRef.current!;
        v.srcObject = s;
        v.play().catch(() => {});
      })
      .catch((e) => setCamError(`カメラを起動できませんでした（${e?.name ?? e}）。設定でカメラへのアクセスを許可してください。`));
    if (!navigator.mediaDevices) setCamError('このブラウザではカメラを使えません（HTTPSで開いてください）。');

    getAllFaces()
      .then((recs) => Promise.all(recs.slice(0, MAX_FACES).map(loadFace)))
      .then(setFaces)
      .catch((e) => console.error(e));

    loadSegmenter(); // モデルを先読み

    const onResize = () => setVp({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', onResize);
    // アプリに戻った時やタップ時に、iOS が止めた音声出力を再開する
    const resume = () => audio.resumeOutput();
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('pointerdown', resume);
    return () => {
      engine.destroy();
      stream?.getTracks().forEach((t) => t.stop());
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('pointerdown', resume);
    };
  }, []);

  useEffect(() => {
    engineRef.current?.setFaces(faces);
  }, [faces]);

  // 開発時のみ：カメラ無しでも確認できるよう、ダミーの顔を追加する（コンソールで __kao.addTestFaces(8)）
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    (window as unknown as { __kao: object }).__kao = {
      addTestFaces: async (n = 1) => {
        const { makeTestRecord } = await import('./lib/testFace');
        const added: LoadedFace[] = [];
        for (let i = 0; i < n; i++) added.push(await loadFace(await makeTestRecord(i)));
        setFaces((prev) => [...prev, ...added].slice(0, MAX_FACES));
      },
      engine: () => engineRef.current,
    };
  }, []);

  // 最初のタップ：音声の再生許可とモーションセンサーの許可（iOSはユーザー操作が必須）
  const handleStart = async () => {
    await audio.unlock();
    const ok = await requestMotionPermission();
    if (ok) {
      let lastShake = 0;
      listenMotion((gx, gy, shake) => {
        const e = engineRef.current;
        if (!e) return;
        e.setGravity(gx, gy);
        const now = performance.now();
        if (shake > 12 && now - lastShake > 250) {
          lastShake = now;
          e.shake(Math.min(1, (shake - 12) / 20));
        }
      });
    }
    setStarted(true);
  };

  const capture = async () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) { showToast('カメラの準備ができていません'); return; }
    // 1コマ目はシャッターと同時。残り2コマは録音の 1/3・2/3 の時点で撮る（ストップモーション用）
    const shots: HTMLCanvasElement[] = [grabGuideRegion(video)];
    setFlash(true);
    window.setTimeout(() => setFlash(false), 180);
    setPhase('recording');
    setRecProgress(0);
    let rec: { pcm: Float32Array; sr: number };
    try {
      rec = await audio.record(RECORD_MS, (p, lvl) => {
        setRecProgress(p);
        setLevel(lvl);
        if (shots.length < FRAME_COUNT && p >= shots.length / FRAME_COUNT) shots.push(grabGuideRegion(video));
      });
      while (shots.length < FRAME_COUNT) shots.push(grabGuideRegion(video));
    } catch (e) {
      console.error(e);
      showToast('マイクを使えませんでした。マイクへのアクセスを許可してください。');
      setPhase('idle');
      return;
    }
    setPhase('processing');
    try {
      const cuts = [];
      for (const shot of shots) cuts.push(await cutoutFace(shot));
      if (!cuts[0].detected) showToast('顔をうまく検出できなかったので、卵型で切り抜きました');
      const frames = await Promise.all(cuts.map((c) => canvasToPng(c.canvas)));
      const replaced = replaceId ? faces.find((f) => f.id === replaceId) : undefined;
      const record: FaceRecord = {
        id: replaced?.id ?? newId(),
        createdAt: replaced?.record.createdAt ?? Date.now(),
        png: frames[0],
        frames,
        pcm: rec.pcm,
        sampleRate: rec.sr,
      };
      await putFace(record);
      const loaded = await loadFace(record);
      setFaces((prev) => {
        if (replaced) {
          URL.revokeObjectURL(replaced.url);
          return prev.map((f) => (f.id === replaced.id ? loaded : f));
        }
        return [...prev, loaded].slice(0, MAX_FACES);
      });
      // 登録直後に一声
      const buf = loaded.voice.variants.get(0);
      if (buf) audio.play(buf);
    } catch (e) {
      console.error(e);
      showToast('保存に失敗しました');
    }
    setReplaceId(null);
    setPhase('idle');
  };

  const onShutter = () => {
    if (phase === 'idle') {
      if (faces.length >= MAX_FACES && !replaceId) return;
      setPhase('aim');
    } else if (phase === 'aim') {
      capture();
    }
  };

  const cancelAim = () => { setPhase('idle'); setReplaceId(null); };

  const removeFace = async (f: LoadedFace) => {
    if (!window.confirm('この顔を削除しますか？')) return;
    await deleteFace(f.id);
    URL.revokeObjectURL(f.url);
    setFaces((prev) => prev.filter((x) => x.id !== f.id));
  };

  const retake = (f: LoadedFace) => {
    setManageOpen(false);
    setReplaceId(f.id);
    setPhase('aim');
  };

  const startChorus = async () => {
    const engine = engineRef.current;
    if (!engine || faces.length < MAX_FACES) return;
    await audio.unlock();
    setChorus('preparing');
    const song = randomSong();
    await engine.startChorus(song);
    setChorus({ title: song.title, composer: song.composer });
  };

  const inChorus = chorus !== null;
  const full = faces.length >= MAX_FACES;
  const g = guideRect(vp.w, vp.h);
  const showShutter = !inChorus && (!full || phase !== 'idle');
  const showMic = !inChorus && full && phase === 'idle';

  return (
    <div className="app">
      <video ref={videoRef} className={`camera ${inChorus ? 'hidden' : ''}`} playsInline muted autoPlay />
      <canvas ref={canvasRef} className="stage" />

      {flash && <div className="flash" />}

      {/* 撮影ガイド */}
      {(phase === 'aim' || phase === 'recording') && (
        <div className="guide-layer">
          <svg className="egg" viewBox="0 0 100 132" style={{ left: g.cx - g.w / 2, top: g.cy - g.h / 2, width: g.w, height: g.h }}>
            <path d={EGG_PATH} className={phase === 'recording' ? 'egg-rec' : ''} />
          </svg>
          <div className="guide-text" style={{ top: g.cy + g.h / 2 + 16 }}>
            {phase === 'aim' ? '顔の位置を合わせてください' : 'ひとことしゃべって！'}
          </div>
          {phase === 'recording' && (
            <div className="rec-meter" style={{ top: g.cy - g.h / 2 - 40 }}>
              <span className="rec-dot" /> 録音中
              <div className="rec-bar"><div style={{ width: `${recProgress * 100}%` }} /></div>
              <div className="rec-level" style={{ transform: `scaleX(${Math.min(1, level * 2)})` }} />
            </div>
          )}
          {phase === 'aim' && <button className="icon-btn cancel" onClick={cancelAim} aria-label="キャンセル">✕</button>}
        </div>
      )}

      {phase === 'processing' && <div className="processing"><div className="spinner" />切り抜き中…</div>}

      {/* 上部 */}
      {!inChorus && (
        <div className="topbar">
          <button className="count" onClick={() => setManageOpen(true)} aria-label="登録した顔の管理">
            {faces.length} / {MAX_FACES}
          </button>
        </div>
      )}

      {/* 下部 */}
      <div className="bottombar">
        {showShutter && (
          <button
            className={`shutter ${phase === 'aim' ? 'armed' : ''}`}
            onClick={onShutter}
            disabled={phase === 'recording' || phase === 'processing'}
            aria-label="シャッター"
          >
            <span />
          </button>
        )}
        {showMic && (
          <button className="mic" onClick={startChorus} aria-label="合唱をはじめる">
            <svg viewBox="0 0 24 24"><path d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2z" /></svg>
          </button>
        )}
      </div>

      {/* 合唱モード */}
      {chorus === 'preparing' && <div className="processing"><div className="spinner" />合唱の準備中…</div>}
      {chorus && chorus !== 'preparing' && (
        <div className="chorus-head">
          <div className="song-title">{chorus.title}</div>
          <div className="song-composer">{chorus.composer}</div>
          <button className="icon-btn stop" onClick={() => engineRef.current?.stopChorus()} aria-label="合唱をやめる">✕</button>
        </div>
      )}

      {/* 顔の管理 */}
      {manageOpen && (
        <div className="sheet-backdrop" onClick={() => setManageOpen(false)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-head">
              <b>登録した顔</b>
              <button className="icon-btn small" onClick={() => setManageOpen(false)} aria-label="閉じる">✕</button>
            </div>
            <div className="slots">
              {Array.from({ length: MAX_FACES }, (_, i) => {
                const f = faces[i];
                return (
                  <div className="slot" key={f?.id ?? `empty-${i}`}>
                    <div className="slot-no">{i + 1}</div>
                    {f ? (
                      <>
                        <img src={f.url} alt="" />
                        <div className="slot-actions">
                          <button onClick={() => { const b = f.voice.variants.get(0); if (b) audio.play(b); }}>▶︎ 声</button>
                          <button onClick={() => retake(f)}>撮り直す</button>
                          <button className="danger" onClick={() => removeFace(f)}>削除</button>
                        </div>
                      </>
                    ) : (
                      <div className="slot-empty">空き</div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}
      {camError && <div className="cam-error">{camError}</div>}

      {/* 開始画面（音とセンサーの許可を取るためのタップ） */}
      {!started && (
        <div className="start" onClick={handleStart}>
          <div className="start-title">カオコーラス</div>
          <div className="start-sub">顔と声で、分身をつくろう</div>
          <div className="start-tap">タップしてはじめる</div>
        </div>
      )}
    </div>
  );
}

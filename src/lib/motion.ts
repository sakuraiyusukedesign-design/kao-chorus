// iPhone の傾き（重力方向）と振りを検出する

type DMEWithPermission = typeof DeviceMotionEvent & { requestPermission?: () => Promise<'granted' | 'denied'> };

/** iOS 13+ はユーザー操作の中で許可を取る必要がある */
export async function requestMotionPermission(): Promise<boolean> {
  const DME = (window as unknown as { DeviceMotionEvent?: DMEWithPermission }).DeviceMotionEvent;
  if (!DME) return false;
  if (typeof DME.requestPermission === 'function') {
    try { return (await DME.requestPermission()) === 'granted'; } catch { return false; }
  }
  return true;
}

const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** gx, gy: 画面座標の重力（1 = 1G、右・下が正）。shake: 重力を除いた加速度の大きさ (m/s²) */
export function listenMotion(cb: (gx: number, gy: number, shake: number) => void) {
  // iOS と Android で符号が逆
  const sign = isIOS ? 1 : -1;
  const h = (e: DeviceMotionEvent) => {
    const a = e.accelerationIncludingGravity;
    if (!a || a.x == null || a.y == null) return;
    const la = e.acceleration;
    const shake = la && la.x != null ? Math.hypot(la.x, la.y ?? 0, la.z ?? 0) : 0;
    cb((sign * a.x) / 9.81, (-sign * a.y) / 9.81, shake);
  };
  window.addEventListener('devicemotion', h);
  return () => window.removeEventListener('devicemotion', h);
}

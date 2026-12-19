import { ELEMENT_COLORS } from '../entities/character.js';

/**
 * 2D 手绘风头像：给队伍栏、抽卡卡片用。
 * 没有立绘素材，全部用 canvas 画一个"够二次元"的胸像。
 */
export function drawPortrait(ctx, W, H, def, opts = {}) {
  const p = def.palette;
  const el = ELEMENT_COLORS[def.element] || '#ffffff';
  ctx.clearRect(0, 0, W, H);

  /* 背景 */
  const bg = ctx.createRadialGradient(W * 0.5, H * 0.38, 0, W * 0.5, H * 0.5, Math.max(W, H) * 0.85);
  bg.addColorStop(0, shade(el, 0.62));
  bg.addColorStop(0.5, shade(el, 0.20));
  bg.addColorStop(1, '#080b12');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  ctx.save();
  ctx.globalAlpha = 0.09;
  ctx.translate(W * 0.5, H * 0.5);
  ctx.rotate(-0.55);
  for (let i = -3; i < 4; i++) {
    ctx.fillStyle = i % 2 ? '#ffffff' : el;
    ctx.fillRect(-W, i * H * 0.14, W * 2, H * 0.045);
  }
  ctx.restore();

  const R = Math.min(W * 0.29, H * 0.215);
  const cx = W * 0.5;
  const cy = H * 0.455;

  /* 肩 / 衣领 */
  ctx.fillStyle = p.cloth;
  ctx.beginPath();
  ctx.moveTo(cx - W * 0.52, H);
  ctx.quadraticCurveTo(cx - W * 0.36, cy + R * 1.30, cx - R * 0.46, cy + R * 1.22);
  ctx.lineTo(cx + R * 0.46, cy + R * 1.22);
  ctx.quadraticCurveTo(cx + W * 0.36, cy + R * 1.30, cx + W * 0.52, H);
  ctx.closePath();
  ctx.fill();
  // 领口
  ctx.fillStyle = p.trim;
  ctx.beginPath();
  ctx.moveTo(cx - R * 0.46, cy + R * 1.22);
  ctx.lineTo(cx, cy + R * 1.95);
  ctx.lineTo(cx + R * 0.46, cy + R * 1.22);
  ctx.closePath();
  ctx.fill();
  // 元素徽记
  ctx.beginPath();
  ctx.arc(cx, cy + R * 2.35, R * 0.16, 0, Math.PI * 2);
  ctx.fillStyle = el;
  ctx.globalAlpha = 0.85;
  ctx.fill();
  ctx.globalAlpha = 1;

  /* 脖子 */
  ctx.fillStyle = shade(p.skin, 0.86);
  ctx.beginPath();
  ctx.roundRect ? ctx.roundRect(cx - R * 0.20, cy + R * 0.82, R * 0.40, R * 0.66, R * 0.1) : ctx.rect(cx - R * 0.20, cy + R * 0.82, R * 0.40, R * 0.66);
  ctx.fill();

  /* 后发 */
  const hairG = ctx.createLinearGradient(0, cy - R * 1.3, 0, cy + R * 1.6);
  hairG.addColorStop(0, shade(p.hair, 1.06));
  hairG.addColorStop(1, shade(p.hair, 0.72));
  ctx.fillStyle = hairG;
  ctx.beginPath();
  ctx.ellipse(cx, cy + R * 0.24, R * 1.16, R * 1.28, 0, 0, Math.PI * 2);
  ctx.fill();
  // 侧发长条
  for (const s of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(cx + s * R * 0.86, cy - R * 0.55);
    ctx.quadraticCurveTo(cx + s * R * 1.22, cy + R * 0.55, cx + s * R * 0.96, cy + R * 1.34);
    ctx.quadraticCurveTo(cx + s * R * 0.72, cy + R * 0.45, cx + s * R * 0.70, cy - R * 0.55);
    ctx.closePath();
    ctx.fill();
  }

  /* 头 */
  const skinG = ctx.createLinearGradient(0, cy - R, 0, cy + R * 1.3);
  skinG.addColorStop(0, shade(p.skin, 1.03));
  skinG.addColorStop(1, shade(p.skin, 0.90));
  ctx.fillStyle = skinG;
  ctx.beginPath();
  ctx.ellipse(cx, cy, R * 0.86, R * 1.02, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(cx - R * 0.88, cy + R * 0.28);
  ctx.quadraticCurveTo(cx - R * 0.62, cy + R * 1.24, cx, cy + R * 1.30);
  ctx.quadraticCurveTo(cx + R * 0.62, cy + R * 1.24, cx + R * 0.88, cy + R * 0.28);
  ctx.closePath();
  ctx.fill();

  /* 刘海 */
  ctx.fillStyle = hairG;
  ctx.beginPath();
  ctx.ellipse(cx, cy - R * 0.18, R * 0.99, R * 0.94, 0, Math.PI, Math.PI * 2);
  ctx.fill();
  for (let i = 0; i < 9; i++) {
    const t = i / 8;
    const x = cx + (t - 0.5) * R * 1.86;
    const len = R * (0.34 + Math.abs(Math.sin(i * 2.4)) * 0.50);
    const dir = i < 4 ? -1 : 1;
    ctx.beginPath();
    ctx.moveTo(x - R * 0.155, cy - R * 0.72);
    ctx.lineTo(x + R * 0.155, cy - R * 0.72);
    ctx.quadraticCurveTo(x + dir * R * 0.06, cy - R * 0.72 + len * 0.65, x + dir * R * 0.14, cy - R * 0.72 + len);
    ctx.closePath();
    ctx.fill();
  }

  /* 眼睛 */
  for (const s of [-1, 1]) {
    const ex = cx + s * R * 0.40;
    const ey = cy + R * 0.12;
    const ew = R * 0.235, eh = R * 0.30;
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(ex, ey, ew, eh, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#fdfaf5';
    ctx.fill();
    const ig = ctx.createLinearGradient(0, ey - eh, 0, ey + eh);
    ig.addColorStop(0, '#1d1526');
    ig.addColorStop(0.34, p.eyes);
    ig.addColorStop(1, '#ffffff');
    ctx.beginPath();
    ctx.ellipse(ex, ey + eh * 0.05, ew * 0.78, eh * 0.86, 0, 0, Math.PI * 2);
    ctx.fillStyle = ig;
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(ex, ey + eh * 0.03, ew * 0.26, eh * 0.44, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#1b1420';
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(ex - ew * 0.26, ey - eh * 0.40, ew * 0.22, eh * 0.20, -0.3, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,.98)';
    ctx.fill();
    ctx.beginPath(); ctx.lineWidth = R * 0.075; ctx.strokeStyle = '#35212c'; ctx.lineCap = 'round';
    ctx.moveTo(ex - ew * 1.05, ey - eh * 0.26);
    ctx.quadraticCurveTo(ex, ey - eh * 1.25, ex + ew * 1.05, ey - eh * 0.34);
    ctx.stroke();
    ctx.restore();
  }
  /* 眉 */
  ctx.strokeStyle = shade(p.hair, 0.5);
  ctx.lineWidth = R * 0.055;
  ctx.lineCap = 'round';
  for (const s of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(cx + s * R * 0.60, cy - R * 0.28);
    ctx.quadraticCurveTo(cx + s * R * 0.42, cy - R * 0.40, cx + s * R * 0.20, cy - R * 0.30);
    ctx.stroke();
  }
  /* 嘴 */
  ctx.strokeStyle = 'rgba(150,80,92,.85)';
  ctx.lineWidth = R * 0.045;
  ctx.beginPath();
  ctx.moveTo(cx - R * 0.09, cy + R * 0.80);
  ctx.quadraticCurveTo(cx, cy + R * 0.87, cx + R * 0.09, cy + R * 0.80);
  ctx.stroke();
  /* 腮红 */
  for (const s of [-1, 1]) {
    const g = ctx.createRadialGradient(cx + s * R * 0.60, cy + R * 0.50, 0, cx + s * R * 0.60, cy + R * 0.50, R * 0.30);
    g.addColorStop(0, 'rgba(255,150,150,.34)');
    g.addColorStop(1, 'rgba(255,150,150,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(cx + s * R * 0.60, cy + R * 0.50, R * 0.30, R * 0.19, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  /* 颈部阴影 */
  ctx.fillStyle = 'rgba(120,80,70,.18)';
  ctx.beginPath();
  ctx.ellipse(cx, cy + R * 1.18, R * 0.34, R * 0.13, 0, 0, Math.PI * 2);
  ctx.fill();

  /* 高光与暗角 */
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  const rim = ctx.createLinearGradient(0, 0, W, H);
  rim.addColorStop(0, 'rgba(255,255,255,.10)');
  rim.addColorStop(0.45, 'rgba(255,255,255,0)');
  rim.addColorStop(1, 'rgba(255,255,255,.12)');
  ctx.fillStyle = rim;
  ctx.fillRect(0, 0, W, H);
  ctx.restore();
  const vg = ctx.createRadialGradient(W * 0.5, H * 0.48, Math.min(W, H) * 0.28, W * 0.5, H * 0.5, Math.max(W, H) * 0.75);
  vg.addColorStop(0, 'rgba(0,0,0,0)');
  vg.addColorStop(1, 'rgba(0,0,0,.52)');
  ctx.fillStyle = vg;
  ctx.fillRect(0, 0, W, H);
}

function shade(hex, k) {
  const c = hex.replace('#', '');
  const r = parseInt(c.slice(0, 2), 16), g = parseInt(c.slice(2, 4), 16), b = parseInt(c.slice(4, 6), 16);
  const f = (v) => Math.max(0, Math.min(255, Math.round(v * k)));
  return `rgb(${f(r)},${f(g)},${f(b)})`;
}

export function portraitCanvas(def, size = 128) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  drawPortrait(cv.getContext('2d'), size, size, def);
  return cv;
}

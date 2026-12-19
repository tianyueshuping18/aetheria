import { ELEMENT_COLORS } from '../entities/character.js';

/**
 * 2D 手绘风头像：给队伍栏、抽卡卡片用。
 * 没有立绘素材，全部用 canvas 画一个"够二次元"的胸像。
 */
export function drawPortrait(ctx, W, H, def, opts = {}) {
  const p = def.palette;
  const el = ELEMENT_COLORS[def.element] || '#ffffff';
  ctx.clearRect(0, 0, W, H);

  // 背景：元素色径向 + 斜向光带
  const bg = ctx.createRadialGradient(W * 0.5, H * 0.42, 0, W * 0.5, H * 0.5, W * 0.9);
  bg.addColorStop(0, shade(el, 0.55));
  bg.addColorStop(0.55, shade(el, 0.18));
  bg.addColorStop(1, '#0b0f18');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  ctx.save();
  ctx.globalAlpha = 0.18;
  ctx.translate(W * 0.5, H * 0.5);
  ctx.rotate(-0.5);
  for (let i = -3; i < 4; i++) {
    ctx.fillStyle = i % 2 ? '#ffffff' : el;
    ctx.fillRect(-W, i * H * 0.12, W * 2, H * 0.04);
  }
  ctx.restore();

  const cx = W * 0.5;
  const cy = H * 0.50;
  const headR = W * 0.235;

  // 肩 / 衣领
  ctx.fillStyle = p.cloth;
  ctx.beginPath();
  ctx.moveTo(cx - W * 0.46, H);
  ctx.quadraticCurveTo(cx - W * 0.34, H * 0.66, cx - W * 0.13, H * 0.63);
  ctx.lineTo(cx + W * 0.13, H * 0.63);
  ctx.quadraticCurveTo(cx + W * 0.34, H * 0.66, cx + W * 0.46, H);
  ctx.closePath();
  ctx.fill();
  // 领口
  ctx.fillStyle = p.trim;
  ctx.beginPath();
  ctx.moveTo(cx - W * 0.13, H * 0.63);
  ctx.lineTo(cx, H * 0.80);
  ctx.lineTo(cx + W * 0.13, H * 0.63);
  ctx.closePath();
  ctx.fill();

  // 后发
  ctx.fillStyle = p.hair;
  ctx.beginPath();
  ctx.ellipse(cx, cy + headR * 0.35, headR * 1.30, headR * 1.42, 0, 0, Math.PI * 2);
  ctx.fill();

  // 脖子
  ctx.fillStyle = shade(p.skin, 0.88);
  ctx.fillRect(cx - headR * 0.30, cy + headR * 0.55, headR * 0.60, headR * 0.55);

  // 头
  const skinG = ctx.createLinearGradient(0, cy - headR, 0, cy + headR * 1.2);
  skinG.addColorStop(0, shade(p.skin, 1.04));
  skinG.addColorStop(1, shade(p.skin, 0.92));
  ctx.fillStyle = skinG;
  ctx.beginPath();
  ctx.ellipse(cx, cy, headR * 0.93, headR * 1.06, 0, 0, Math.PI * 2);
  ctx.fill();
  // 下颌
  ctx.beginPath();
  ctx.moveTo(cx - headR * 0.55, cy + headR * 0.45);
  ctx.quadraticCurveTo(cx, cy + headR * 1.42, cx + headR * 0.55, cy + headR * 0.45);
  ctx.closePath();
  ctx.fill();

  // 刘海
  ctx.fillStyle = p.hair;
  ctx.beginPath();
  ctx.ellipse(cx, cy - headR * 0.52, headR * 1.02, headR * 0.62, 0, Math.PI, Math.PI * 2);
  ctx.fill();
  for (let i = 0; i < 7; i++) {
    const t = i / 6;
    const x = cx + (t - 0.5) * headR * 1.7;
    const len = headR * (0.55 + Math.abs(Math.sin(i * 2.1)) * 0.55);
    ctx.beginPath();
    ctx.moveTo(x - headR * 0.16, cy - headR * 0.95);
    ctx.lineTo(x + headR * 0.16, cy - headR * 0.95);
    ctx.lineTo(x + (i < 3 ? -1 : 1) * headR * 0.10, cy - headR * 0.95 + len);
    ctx.closePath();
    ctx.fill();
  }
  // 侧发
  for (const s of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(cx + s * headR * 0.92, cy - headR * 0.85);
    ctx.quadraticCurveTo(cx + s * headR * 1.24, cy + headR * 0.35, cx + s * headR * 0.86, cy + headR * 1.05);
    ctx.quadraticCurveTo(cx + s * headR * 0.66, cy + headR * 0.1, cx + s * headR * 0.72, cy - headR * 0.85);
    ctx.closePath();
    ctx.fill();
  }

  // 眼睛
  for (const s of [-1, 1]) {
    const ex = cx + s * headR * 0.40;
    const ey = cy + headR * 0.10;
    const ew = headR * 0.30, eh = headR * 0.36;
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(ex, ey, ew, eh, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#fbf7f2';
    ctx.fill();
    const ig = ctx.createLinearGradient(0, ey - eh, 0, ey + eh);
    ig.addColorStop(0, '#241a2a');
    ig.addColorStop(0.35, p.eyes);
    ig.addColorStop(1, '#ffffff');
    ctx.beginPath();
    ctx.ellipse(ex, ey + eh * 0.06, ew * 0.80, eh * 0.86, 0, 0, Math.PI * 2);
    ctx.fillStyle = ig;
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(ex, ey + eh * 0.02, ew * 0.28, eh * 0.42, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#221a26';
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(ex - ew * 0.26, ey - eh * 0.38, ew * 0.24, eh * 0.22, -0.3, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,.95)';
    ctx.fill();
    // 上眼睑
    ctx.beginPath();
    ctx.lineWidth = headR * 0.09;
    ctx.strokeStyle = '#3a2430';
    ctx.lineCap = 'round';
    ctx.moveTo(ex - ew * 1.05, ey - eh * 0.22);
    ctx.quadraticCurveTo(ex, ey - eh * 1.2, ex + ew * 1.05, ey - eh * 0.3);
    ctx.stroke();
    ctx.restore();
  }
  // 眉
  ctx.strokeStyle = shade(p.hair, 0.55);
  ctx.lineWidth = headR * 0.06;
  for (const s of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(cx + s * headR * 0.56, cy - headR * 0.34);
    ctx.quadraticCurveTo(cx + s * headR * 0.40, cy - headR * 0.46, cx + s * headR * 0.22, cy - headR * 0.36);
    ctx.stroke();
  }
  // 嘴
  ctx.strokeStyle = 'rgba(150,80,90,.8)';
  ctx.lineWidth = headR * 0.05;
  ctx.beginPath();
  ctx.moveTo(cx - headR * 0.10, cy + headR * 0.62);
  ctx.quadraticCurveTo(cx, cy + headR * 0.70, cx + headR * 0.10, cy + headR * 0.62);
  ctx.stroke();
  // 腮红
  for (const s of [-1, 1]) {
    const g = ctx.createRadialGradient(cx + s * headR * 0.62, cy + headR * 0.34, 0, cx + s * headR * 0.62, cy + headR * 0.34, headR * 0.34);
    g.addColorStop(0, 'rgba(255,150,150,.35)');
    g.addColorStop(1, 'rgba(255,150,150,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(cx + s * headR * 0.62, cy + headR * 0.34, headR * 0.34, headR * 0.22, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  // 高光边缘
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  const rim = ctx.createLinearGradient(0, 0, W, H);
  rim.addColorStop(0, 'rgba(255,255,255,.10)');
  rim.addColorStop(0.5, 'rgba(255,255,255,0)');
  rim.addColorStop(1, 'rgba(255,255,255,.14)');
  ctx.fillStyle = rim;
  ctx.fillRect(0, 0, W, H);
  ctx.restore();
  // 暗角
  const vg = ctx.createRadialGradient(W * 0.5, H * 0.5, W * 0.3, W * 0.5, H * 0.5, W * 0.8);
  vg.addColorStop(0, 'rgba(0,0,0,0)');
  vg.addColorStop(1, 'rgba(0,0,0,.55)');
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

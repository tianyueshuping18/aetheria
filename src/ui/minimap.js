import { clamp, smoothstep } from '../core/utils.js';

/**
 * 世界地图纹理：一次性把高度场烘焙成一张彩色 + 山体阴影的图，
 * 小地图和大地图共用，避免每帧重复采样。
 */
export function buildMapCanvas(terrain, size = 288, worldSize = 720) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  const img = ctx.createImageData(size, size);
  const data = img.data;
  const heights = new Float32Array(size * size);

  for (let j = 0; j < size; j++) {
    const z = (j / (size - 1) - 0.5) * worldSize;
    for (let i = 0; i < size; i++) {
      const x = (i / (size - 1) - 0.5) * worldSize;
      heights[j * size + i] = terrain.heightAt(x, z);
    }
  }

  const wl = terrain.waterLevel;
  const c = { r: 0, g: 0, b: 0 };
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const idx = j * size + i;
      const h = heights[idx];
      const hx = heights[j * size + Math.min(size - 1, i + 1)] - heights[j * size + Math.max(0, i - 1)];
      const hz = heights[Math.min(size - 1, j + 1) * size + i] - heights[Math.max(0, j - 1) * size + i];
      const slope = Math.min(1, Math.hypot(hx, hz) * 1.6);

      let r, g, b;
      if (h < wl) {
        const d = clamp((wl - h) / 18, 0, 1);
        r = 40 - d * 18; g = 108 - d * 40; b = 122 - d * 20;
      } else if (h < wl + 2.2) {
        r = 196; g = 180; b = 128;
      } else {
        const t = clamp((h - wl) / 60, 0, 1);
        r = 92 + t * 66; g = 138 + t * 24; b = 58 + t * 42;
        if (h > 46) { const s = smoothstep(46, 78, h); r = r * (1 - s) + 150 * s; g = g * (1 - s) + 150 * s; b = b * (1 - s) + 148 * s; }
        if (h > 74) { const s = smoothstep(74, 96, h); r = r * (1 - s) + 236 * s; g = g * (1 - s) + 242 * s; b = b * (1 - s) + 248 * s; }
      }
      // 山体阴影：光来自左上
      const shade = clamp(0.82 + (-hx - hz) * 0.06, 0.55, 1.22);
      // 坡面加一点岩石灰
      const rockK = clamp(slope * 0.8, 0, 0.55);
      r = (r * (1 - rockK) + 138 * rockK) * shade;
      g = (g * (1 - rockK) + 130 * rockK) * shade;
      b = (b * (1 - rockK) + 118 * rockK) * shade;

      const o = idx * 4;
      data[o] = clamp(r, 0, 255);
      data[o + 1] = clamp(g, 0, 255);
      data[o + 2] = clamp(b, 0, 255);
      data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return cv;
}

/** 大地图绘制：地图 + 网格 + 标记 + 玩家 */
export function drawFullMap(ctx, mapCanvas, game, W, H) {
  const { player, camera } = game;
  ctx.clearRect(0, 0, W, H);
  ctx.drawImage(mapCanvas, 0, 0, W, H);
  const worldSize = 720;
  const toPx = (x, z) => [((x + worldSize / 2) / worldSize) * W, ((z + worldSize / 2) / worldSize) * H];

  // 网格
  ctx.strokeStyle = 'rgba(255,255,255,.06)';
  ctx.lineWidth = 1;
  for (let i = 1; i < 8; i++) {
    const p = (i / 8) * W;
    ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, H); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, p); ctx.lineTo(W, p); ctx.stroke();
  }

  // 标记
  for (const m of game.markers || []) {
    const [x, y] = toPx(m.pos.x, m.pos.z);
    ctx.save();
    ctx.translate(x, y);
    if (m.kind === 'waypoint') {
      ctx.fillStyle = m.active ? '#8fe0ff' : '#5f7f8f';
      ctx.beginPath();
      for (let k = 0; k < 4; k++) {
        const a = (k / 4) * Math.PI * 2 + Math.PI / 4;
        const r = k % 2 === 0 ? 7 : 3;
        ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      ctx.closePath(); ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,.6)'; ctx.stroke();
    } else if (m.kind === 'chest') {
      ctx.fillStyle = '#ffd479';
      ctx.fillRect(-4, -3, 8, 6);
      ctx.strokeStyle = 'rgba(0,0,0,.55)'; ctx.strokeRect(-4, -3, 8, 6);
    } else if (m.kind === 'boss') {
      ctx.fillStyle = '#ff6a5a';
      ctx.beginPath(); ctx.arc(0, 0, 8, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#1a0f12';
      ctx.beginPath(); ctx.arc(0, 0, 3.5, 0, Math.PI * 2); ctx.fill();
    } else {
      ctx.fillStyle = m.color || '#fff';
      ctx.beginPath(); ctx.arc(0, 0, 4, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  // 玩家
  if (player) {
    const [x, y] = toPx(player.position.x, player.position.z);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(-player.yaw + Math.PI);
    ctx.fillStyle = '#fff8e0';
    ctx.beginPath();
    ctx.moveTo(0, -9); ctx.lineTo(6, 7); ctx.lineTo(0, 3); ctx.lineTo(-6, 7);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,.6)'; ctx.lineWidth = 1.4; ctx.stroke();
    ctx.restore();
  }
}

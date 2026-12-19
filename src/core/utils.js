import * as THREE from 'three';

export const TAU = Math.PI * 2;
export const DEG = Math.PI / 180;

export const clamp = (v, a, b) => v < a ? a : (v > b ? b : v);
export const saturate = (v) => v < 0 ? 0 : (v > 1 ? 1 : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const damp = (a, b, lambda, dt) => a + (b - a) * (1 - Math.exp(-lambda * dt));
export function smoothstep(a, b, x) { const t = saturate((x - a) / (b - a || 1e-6)); return t * t * (3 - 2 * t); }
export function smootherstep(a, b, x) { const t = saturate((x - a) / (b - a || 1e-6)); return t * t * t * (t * (t * 6 - 15) + 10); }
export const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
export const easeInCubic = (t) => t * t * t;
export const easeInOutSine = (t) => -(Math.cos(Math.PI * t) - 1) / 2;
export const easeOutBack = (t) => { const c = 1.70158, c3 = c + 1; return 1 + c3 * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); };
export const easeOutElastic = (t) => { if (t <= 0) return 0; if (t >= 1) return 1; const p = 0.35; return Math.pow(2, -10 * t) * Math.sin((t - p / 4) * TAU / p) + 1; };
export const angleDiff = (a, b) => { let d = (b - a) % TAU; if (d > Math.PI) d -= TAU; if (d < -Math.PI) d += TAU; return d; };
export const fmt = (n, d = 0) => Number(n).toFixed(d);
export const fmtInt = (n) => Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/* ── 随机 ─────────────────────────────────────────────── */
export function makeRng(seed = 1) {
  let s = (seed | 0) || 1;
  return function () {
    s ^= s << 13; s |= 0;
    s ^= s >>> 17;
    s ^= s << 5; s |= 0;
    return ((s >>> 0) / 4294967296);
  };
}
export const randRange = (rng, a, b) => a + (b - a) * rng();
export const randPick = (rng, arr) => arr[Math.min(arr.length - 1, Math.floor(rng() * arr.length))];

/* ── 噪声 ─────────────────────────────────────────────── */
function hash2i(x, y, seed) {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(seed, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
export function noise2(x, y, seed = 0) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash2i(xi, yi, seed), b = hash2i(xi + 1, yi, seed);
  const c = hash2i(xi, yi + 1, seed), d = hash2i(xi + 1, yi + 1, seed);
  return (lerp(lerp(a, b, u), lerp(c, d, u), v) * 2 - 1);
}
export function fbm2(x, y, opts = {}) {
  const { octaves = 4, gain = 0.5, lacunarity = 2.0, seed = 0, freq = 1 } = opts;
  let amp = 1, f = freq, sum = 0, norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += noise2(x * f, y * f, seed + i * 131) * amp;
    norm += amp; amp *= gain; f *= lacunarity;
  }
  return sum / (norm || 1);
}
export function ridged2(x, y, opts = {}) {
  const { octaves = 4, gain = 0.5, lacunarity = 2.1, seed = 0, freq = 1 } = opts;
  let amp = 1, f = freq, sum = 0, norm = 0;
  for (let i = 0; i < octaves; i++) {
    const n = 1 - Math.abs(noise2(x * f, y * f, seed + i * 57));
    sum += n * n * amp; norm += amp; amp *= gain; f *= lacunarity;
  }
  return sum / (norm || 1);
}

/* ── 纹理工具 ─────────────────────────────────────────── */
export function gradientMap(colors = ['#4b5570', '#9aa3b8', '#ffffff'], steps = 4) {
  const cols = colors.map(c => new THREE.Color(c));
  const n = Math.max(2, steps);
  const data = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    const t = n === 1 ? 0 : i / (n - 1);
    const fi = t * (cols.length - 1);
    const i0 = Math.floor(fi), i1 = Math.min(cols.length - 1, i0 + 1);
    const c = cols[i0].clone().lerp(cols[i1], fi - i0);
    data[i * 4] = Math.round(clamp(c.r, 0, 1) * 255);
    data[i * 4 + 1] = Math.round(clamp(c.g, 0, 1) * 255);
    data[i * 4 + 2] = Math.round(clamp(c.b, 0, 1) * 255);
    data[i * 4 + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, n, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

export function canvasTexture(w, h, draw, opts = {}) {
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d');
  draw(ctx, w, h);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  if (opts.repeat) { tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.repeat.set(opts.repeat[0], opts.repeat[1]); }
  tex.anisotropy = opts.aniso || 4;
  tex.needsUpdate = true;
  return tex;
}

export const tmpV3 = new THREE.Vector3();
export const tmpV3b = new THREE.Vector3();
export const tmpV3c = new THREE.Vector3();
export const tmpQuat = new THREE.Quaternion();

export function disposeObject(obj) {
  obj.traverse?.(o => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) {
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) { for (const k in m) { const v = m[k]; if (v && v.isTexture) v.dispose(); } m.dispose(); }
    }
  });
}

/** 合并若干几何体（避免引入 BufferGeometryUtils 依赖，简单实现 position/normal/uv） */
export function mergeGeoms(geoms) {
  let vcount = 0, icount = 0;
  for (const g of geoms) {
    const ng = g.index ? g : null;
    vcount += g.attributes.position.count;
    icount += ng ? g.index.count : g.attributes.position.count;
  }
  const pos = new Float32Array(vcount * 3);
  const nor = new Float32Array(vcount * 3);
  const uv = new Float32Array(vcount * 2);
  const idx = vcount > 65535 ? new Uint32Array(icount) : new Uint16Array(icount);
  let vo = 0, io = 0;
  for (const g of geoms) {
    const p = g.attributes.position, n = g.attributes.normal, t = g.attributes.uv;
    pos.set(p.array, vo * 3);
    if (n) nor.set(n.array, vo * 3);
    if (t) uv.set(t.array, vo * 2);
    const cnt = p.count;
    if (g.index) {
      const gi = g.index.array;
      for (let i = 0; i < gi.length; i++) idx[io + i] = gi[i] + vo;
      io += gi.length;
    } else {
      for (let i = 0; i < cnt; i++) idx[io + i] = vo + i;
      io += cnt;
    }
    vo += cnt;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return out;
}

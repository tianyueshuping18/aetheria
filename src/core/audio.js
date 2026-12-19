/* ==================================================================
 * src/core/audio.js — AETHERIA 程序化音频引擎（零外部素材）
 * ------------------------------------------------------------------
 * 所有音色都是现场合成的：振荡器 / 噪声缓冲 / biquad 滤波 / 包络，
 * 不下载、不解码任何音频文件。
 *
 * 图：
 *   SFX voices ─┐
 *   music layers┴─→ sfxBus / musicBus ─→ master ─→ DynamicsCompressor ─→ destination
 *
 * 约束（CONTRACT.md §audio）：
 *  · init/resume 幂等，首次手势前 suspended 也不抛异常；
 *  · 没有 window.AudioContext（headless / node）时整模块 no-op；
 *  · 音乐 bar 级 look-ahead 调度（ctx.currentTime 提前 160ms），
 *    由 update(dt) 驱动；若外部忘了调用 update，内部 ticker 兜底；
 *  · 切 mood 1.2s 淡出旧层 / 淡入新层，节点全部回收，无残音、无爆音；
 *  · 所有输出经温和压缩器限峰。
 * ================================================================== */

/* ───────────────────────── 0. 环境探测 ───────────────────────── */

const G = typeof globalThis !== 'undefined' ? globalThis : {};
const AC_CTOR = G.AudioContext || G.webkitAudioContext || null;

const TAU = Math.PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
const rnd = (a, b) => (b === undefined ? Math.random() * a : a + Math.random() * (b - a));
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

const LOOKAHEAD = 0.16;   // 提前排程窗口（秒）——落在要求的 100–200ms 内
const FADE = 1.2;         // mood 交叉淡化
const MUSIC_TRIM = 0.62;  // 音乐床永远压在 SFX 之下
const MAX_SFX_VOICES = 64;
const MAX_MUSIC_ITEMS = 900;

/* ───────────────────────── 1. 全局状态 ───────────────────────── */

const S = {
  ctx: null,
  dead: false,          // 环境不支持 / 创建失败 → 永久 no-op
  master: null,         // master gain（含静音包络）
  comp: null,           // DynamicsCompressor
  musicBus: null,
  sfxBus: null,
  vol: { master: 0.9, music: 0.8, sfx: 0.85 },
  muted: false,
  mood: 'none',
  layer: null,          // 当前音乐层
  pending: [],          // 正在淡出的旧层
  voices: 0,            // 活跃 SFX 源计数
  timer: 0,             // update() 缺席时的兜底 ticker
  lastUpdate: -1e9,
  bound: false,
  noise: null,          // 共享白噪声缓冲（2s，复用不重复分配）
};

/* ───────────────────────── 2. 上下文与总线 ───────────────────────── */

function ensure() {
  if (S.ctx) return S.ctx;
  if (S.dead || !AC_CTOR) return null;

  let ctx = null;
  try { ctx = new AC_CTOR({ latencyHint: 'interactive' }); }
  catch (e) {
    try { ctx = new AC_CTOR(); }
    catch (e2) { S.dead = true; return null; }
  }
  if (!ctx || typeof ctx.createGain !== 'function') { S.dead = true; return null; }

  try {
    const master = ctx.createGain();
    master.gain.value = 0.0001;                       // 从静音起，避免首帧爆音

    const comp = ctx.createDynamicsCompressor();
    if (comp.threshold) comp.threshold.value = -16;
    if (comp.knee) comp.knee.value = 20;
    if (comp.ratio) comp.ratio.value = 3;
    if (comp.attack) comp.attack.value = 0.005;
    if (comp.release) comp.release.value = 0.24;

    const musicBus = ctx.createGain();
    musicBus.gain.value = S.vol.music * MUSIC_TRIM;
    const sfxBus = ctx.createGain();
    sfxBus.gain.value = S.vol.sfx;

    musicBus.connect(master);
    sfxBus.connect(master);
    master.connect(comp);
    comp.connect(ctx.destination);

    S.ctx = ctx; S.master = master; S.comp = comp;
    S.musicBus = musicBus; S.sfxBus = sfxBus;

    const now = ctx.currentTime;
    master.gain.setTargetAtTime(S.muted ? 0.0001 : S.vol.master, now, 0.02);
  } catch (e) {
    S.dead = true; S.ctx = null;
    try { ctx.close && ctx.close(); } catch (e2) { /* ignore */ }
    return null;
  }

  bindGesture();
  return ctx;
}

/** 首次用户手势把上下文拉起来（幂等、只绑一次）。 */
function bindGesture() {
  if (S.bound) return;
  const doc = G.document;
  if (!doc || typeof doc.addEventListener !== 'function') return;
  S.bound = true;
  const evs = ['pointerdown', 'mousedown', 'touchstart', 'keydown'];
  const on = () => {
    resume();
    if (S.ctx && S.ctx.state === 'running') {
      for (let i = 0; i < evs.length; i++) doc.removeEventListener(evs[i], on, true);
    }
  };
  for (let i = 0; i < evs.length; i++) {
    try { doc.addEventListener(evs[i], on, true); } catch (e) { /* ignore */ }
  }
}

function noiseBuf() {
  if (S.noise) return S.noise;
  const ctx = S.ctx;
  const len = Math.max(1, Math.floor(ctx.sampleRate * 2));
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  S.noise = buf;
  return buf;
}

/* ───────────────────────── 3. 节点原语 ───────────────────────── */
/* dst 是一个 sink：{ out:<destination node>, node(n, at) } —— SFX 用 voice，
 * 音乐用 layer。所有创建出来的节点都登记进 sink，便于整层回收。           */

function tone(dst, t, type, f0, f1, dur, amp, dest, opt) {
  opt = opt || {};
  const ctx = S.ctx;
  const o = ctx.createOscillator();
  o.type = type;
  const tA = t + Math.min(opt.attack == null ? 0.004 : opt.attack, dur * 0.6);
  const tEnd = Math.max(tA + 0.01, t + dur);
  const gl = Math.max(0.001, Math.min(opt.glide || dur, tEnd - t));
  o.frequency.setValueAtTime(Math.max(15, f0), t);
  if (f1 && f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(15, f1), t + gl);

  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, amp), tA);
  g.gain.exponentialRampToValueAtTime(0.0001, tEnd);
  g.connect(dest);

  let head = o;
  if (opt.lp) {
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.Q.value = num(opt.q, 0.9);
    f.frequency.setValueAtTime(clamp(opt.lp, 30, 18000), t);
    if (opt.lp1) f.frequency.exponentialRampToValueAtTime(clamp(opt.lp1, 30, 18000), tEnd);
    f.connect(g);
    head = f;
    dst.node(f, tEnd + 0.05);
  }
  o.connect(head === o ? g : head);
  o.start(t); o.stop(tEnd + 0.03);
  dst.node(o, tEnd + 0.05);
  dst.node(g, tEnd + 0.05);
  return o;
}

function noise(dst, t, dur, amp, dest, opt) {
  opt = opt || {};
  const ctx = S.ctx;
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf();
  src.loop = true;
  if (opt.rate) src.playbackRate.value = opt.rate;

  const f = ctx.createBiquadFilter();
  f.type = opt.type || 'bandpass';
  f.Q.value = num(opt.q, 1);
  const f0 = clamp(num(opt.f0, 1200), 30, 19000);
  const f1 = clamp(num(opt.f1, f0), 30, 19000);
  f.frequency.setValueAtTime(f0, t);
  if (f1 !== f0) f.frequency.exponentialRampToValueAtTime(f1, t + dur);

  const g = ctx.createGain();
  const atk = Math.min(num(opt.attack, 0.006), dur * 0.5);
  const tA = t + Math.max(0.002, atk);
  const tEnd = Math.max(tA + 0.012, t + dur);
  const sus = num(opt.sus, 0.22);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, amp), tA);
  if (opt.curve === 'down' || sus <= 0) {
    g.gain.exponentialRampToValueAtTime(0.0001, tEnd);
  } else {
    const tM = Math.max(tA + 0.012, t + dur * 0.55);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, amp * sus), tM);
    g.gain.exponentialRampToValueAtTime(0.0001, tEnd);
  }
  src.connect(f); f.connect(g); g.connect(dest);
  src.start(t, Math.random() * 1.2);
  src.stop(tEnd + 0.03);
  dst.node(src, tEnd + 0.05);
  dst.node(f, tEnd + 0.05);
  dst.node(g, tEnd + 0.05);
  return { src, f, g };
}

/* ───────────────────────── 4. 乐器 ───────────────────────── */

/**
 * 古筝式拨弦：三振荡器（锯/三角/正弦八度）+ 快速衰减 + 指甲触弦噪声瞬态。
 * opt.bright 控制亮度，opt.dark 削弱泛音，opt.pick=false 去掉拨片噪声。
 */
function pluck(dst, t, f, dur, amp, opt) {
  opt = opt || {};
  const ctx = S.ctx;
  const bright = num(opt.bright, 1);
  const tA = t + 0.007;
  const tD = Math.max(tA + 0.002, t + Math.min(0.16, dur * 0.3));
  const tEnd = Math.max(tD + 0.012, t + dur);

  const body = ctx.createGain();
  body.gain.setValueAtTime(0.0001, t);
  body.gain.exponentialRampToValueAtTime(Math.max(0.0002, amp), tA);
  body.gain.exponentialRampToValueAtTime(Math.max(0.0002, amp * 0.26), tD);
  body.gain.exponentialRampToValueAtTime(0.0001, tEnd);

  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.Q.value = 1.0;
  lp.frequency.setValueAtTime(clamp(f * 11 * bright, 300, 14000), t);
  lp.frequency.exponentialRampToValueAtTime(clamp(f * 3.4 * bright, 240, 12000), Math.min(tEnd, t + Math.min(0.34, dur * 0.6)));

  lp.connect(body); body.connect(dst.out);
  dst.node(body, tEnd + 0.05);
  dst.node(lp, tEnd + 0.05);

  const parts = [[1, 'sawtooth', 0.5, -5], [1, 'triangle', 0.5, 6], [2.004, 'sine', 0.19, 3]];
  for (let i = 0; i < parts.length; i++) {
    const mul = parts[i][0], type = parts[i][1], gv = parts[i][2], cents = parts[i][3];
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f * mul * 1.014, t);              // 上扬 1.4%，模拟拨弦瞬间张力
    o.frequency.exponentialRampToValueAtTime(f * mul, t + 0.045);
    o.detune.value = cents;
    const og = ctx.createGain();
    og.gain.value = gv * (opt.dark ? 0.66 : 1);
    o.connect(og); og.connect(lp);
    o.start(t); o.stop(tEnd + 0.05);
    dst.node(o, tEnd + 0.05);
    dst.node(og, tEnd + 0.05);
  }

  if (opt.pick !== false) {
    noise(dst, t, 0.035, amp * 0.5 * bright, dst.out,
      { type: 'bandpass', f0: clamp(f * 7, 700, 9000), q: 1.3, attack: 0.002, sus: 0 });
  }
}

/**
 * 竹笛式领奏：三角/正弦叠加 + 5.3Hz 颤音 + 气声噪声 + 轻微 portamento。
 * opt.wave='sawtooth' 变成簧片/号角音色；opt.from 给上一个音的频率做滑音。
 */
function flute(dst, t, f, dur, amp, opt) {
  opt = opt || {};
  const ctx = S.ctx;
  const atk = num(opt.attack, 0.075);
  const tEnd = Math.max(t + atk + 0.03, t + dur);
  const rel = Math.min(0.32, Math.max(0.05, dur * 0.45));
  const tHold = Math.max(t + atk + 0.02, Math.min(tEnd, t + atk + 0.2));
  const tRel = clamp(tEnd - rel, tHold + 0.005, tEnd - 0.006);
  const sus = amp * 0.8;

  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, amp), t + atk);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, sus), tHold);
  g.gain.setValueAtTime(Math.max(0.0002, sus), tRel);
  g.gain.exponentialRampToValueAtTime(0.0001, tEnd);
  g.connect(dst.out);
  dst.node(g, tEnd + 0.05);

  // 颤音（延迟进入，长音才明显）
  const vib = ctx.createOscillator();
  vib.type = 'sine';
  vib.frequency.value = 5.0 + Math.random() * 1.0;
  const vg = ctx.createGain();
  const vibOn = clamp(t + atk + 0.22, t + 0.01, tEnd - 0.01);
  vg.gain.setValueAtTime(0.0001, t);
  vg.gain.exponentialRampToValueAtTime(Math.max(0.0002, f * 0.007), vibOn);
  vg.gain.exponentialRampToValueAtTime(0.0001, tEnd);
  vib.connect(vg);
  vib.start(t); vib.stop(tEnd + 0.05);
  dst.node(vib, tEnd + 0.05);
  dst.node(vg, tEnd + 0.05);

  const layers = opt.wave === 'sawtooth'
    ? [[0.6, 'sawtooth', 0], [0.26, 'triangle', 7]]
    : [[0.72, 'triangle', 0], [0.28, 'sine', 6], [0.07, 'sine', -5]];

  for (let i = 0; i < layers.length; i++) {
    const gv = layers[i][0], type = layers[i][1], cents = layers[i][2];
    const o = ctx.createOscillator();
    o.type = type;
    o.detune.value = cents;
    const start = num(opt.from, f);
    o.frequency.setValueAtTime(Math.max(15, start), t);
    o.frequency.exponentialRampToValueAtTime(Math.max(15, f), t + Math.min(0.1, dur * 0.35));
    vg.connect(o.frequency);
    const og = ctx.createGain();
    og.gain.value = gv;
    o.connect(og); og.connect(g);
    o.start(t); o.stop(tEnd + 0.05);
    dst.node(o, tEnd + 0.05);
    dst.node(og, tEnd + 0.05);
  }

  if (opt.breath !== false) {
    noise(dst, t, dur, amp * 0.15, g,
      { type: 'bandpass', f0: 2300, f1: 3100, q: 0.8, attack: atk * 0.8, sus: 0.45 });
  }
}

/** FM 钟琴：载波正弦 + 指数衰减的调制指数，短促晶莹。 */
function bell(dst, t, f, dur, amp, opt) {
  opt = opt || {};
  const ctx = S.ctx;
  const tEnd = Math.max(t + 0.05, t + dur);

  const car = ctx.createOscillator();
  car.type = 'sine';
  car.frequency.value = f;

  const mod = ctx.createOscillator();
  mod.type = 'sine';
  mod.frequency.value = f * num(opt.ratio, 3.01);
  const mg = ctx.createGain();
  mg.gain.setValueAtTime(Math.max(0.5, f * num(opt.index, 1.4)), t);
  mg.gain.exponentialRampToValueAtTime(0.5, t + Math.min(0.6, dur * 0.5));
  mod.connect(mg); mg.connect(car.frequency);

  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, amp), t + 0.006);
  g.gain.exponentialRampToValueAtTime(0.0001, tEnd);
  car.connect(g); g.connect(dst.out);

  car.start(t); car.stop(tEnd + 0.05);
  mod.start(t); mod.stop(tEnd + 0.05);
  dst.node(car, tEnd + 0.05);
  dst.node(mod, tEnd + 0.05);
  dst.node(mg, tEnd + 0.05);
  dst.node(g, tEnd + 0.05);
}

/** 低音 Pad：每个音两根微失谐锯齿 → 低通（带慢速 LFO）→ 长包络。 */
function pad(dst, t, freqs, dur, amp, opt) {
  opt = opt || {};
  const ctx = S.ctx;
  const atk = num(opt.attack, 0.9);
  const tEnd = Math.max(t + atk + 0.1, t + dur);
  const rel = Math.min(1.8, Math.max(0.2, dur * 0.45));
  const tRel = Math.max(t + atk + 0.05, tEnd - rel);

  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(Math.max(0.0002, amp), t + atk);
  g.gain.setValueAtTime(Math.max(0.0002, amp), tRel);
  g.gain.linearRampToValueAtTime(0.0001, tEnd);

  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.Q.value = 0.7;
  const cut = clamp(num(opt.cut, 700), 80, 8000);
  lp.frequency.setValueAtTime(cut, t);
  lp.frequency.linearRampToValueAtTime(cut * 1.25, t + dur * 0.5);
  lp.frequency.linearRampToValueAtTime(cut * 0.85, tEnd);
  g.connect(lp); lp.connect(dst.out);
  dst.node(g, tEnd + 0.1);
  dst.node(lp, tEnd + 0.1);

  for (let i = 0; i < freqs.length; i++) {
    for (let k = 0; k < 2; k++) {
      const o = ctx.createOscillator();
      o.type = k === 0 ? 'sawtooth' : 'triangle';
      o.frequency.value = freqs[i];
      o.detune.value = (k === 0 ? -6 : 7) + i * 2;
      const og = ctx.createGain();
      og.gain.value = 0.3 / Math.max(1, freqs.length * 0.9);
      o.connect(og); og.connect(g);
      o.start(t); o.stop(tEnd + 0.05);
      dst.node(o, tEnd + 0.05);
      dst.node(og, tEnd + 0.05);
    }
  }
  // 极慢的滤波呼吸
  const lfo = ctx.createOscillator();
  lfo.type = 'sine';
  lfo.frequency.value = 0.11 + Math.random() * 0.08;
  const lg = ctx.createGain();
  lg.gain.value = cut * 0.16;
  lfo.connect(lg); lg.connect(lp.frequency);
  lfo.start(t); lfo.stop(tEnd + 0.05);
  dst.node(lfo, tEnd + 0.05);
  dst.node(lg, tEnd + 0.05);
}

/** 打击乐：hand 手鼓 / shaker 沙锤 / timpani 定音鼓 / wood 木鱼。 */
function drum(dst, t, amp, kind) {
  const ctx = S.ctx;
  if (kind === 'shaker') {
    noise(dst, t, 0.055, amp, dst.out, { type: 'highpass', f0: 5200, q: 0.7, attack: 0.004, sus: 0 });
    return;
  }
  if (kind === 'wood') {
    tone(dst, t, 'sine', 620, 460, 0.05, amp, dst.out, { attack: 0.002 });
    noise(dst, t, 0.02, amp * 0.5, dst.out, { type: 'bandpass', f0: 2400, q: 2.5, attack: 0.001, sus: 0 });
    return;
  }
  if (kind === 'timpani') {
    tone(dst, t, 'sine', 108, 52, 0.55, amp, dst.out, { attack: 0.006, glide: 0.2 });
    tone(dst, t, 'sine', 162, 86, 0.3, amp * 0.25, dst.out, { attack: 0.006, glide: 0.12 });
    noise(dst, t, 0.28, amp * 0.3, dst.out, { type: 'lowpass', f0: 900, f1: 260, q: 0.8, attack: 0.003 });
    return;
  }
  // hand drum / tom
  const base = kind === 'tom' ? 168 : 150;
  tone(dst, t, 'sine', base, base * 0.62, 0.14, amp, dst.out, { attack: 0.003, glide: 0.1 });
  noise(dst, t, 0.09, amp * 0.55, dst.out, { type: 'bandpass', f0: 260, f1: 180, q: 1.4, attack: 0.002 });
}

/** 低音铜管 / 号角：双锯齿失谐 → 低通扫频 → 有力包络。 */
function brass(dst, t, freqs, dur, amp, opt) {
  opt = opt || {};
  const ctx = S.ctx;
  const atk = num(opt.attack, 0.055);
  const tEnd = Math.max(t + atk + 0.04, t + dur);
  const rel = Math.min(0.26, Math.max(0.05, dur * 0.5));
  const tRel = Math.max(t + atk + 0.01, tEnd - rel);

  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, amp), t + atk);
  g.gain.setValueAtTime(Math.max(0.0002, amp), tRel);
  g.gain.exponentialRampToValueAtTime(0.0001, tEnd);

  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.Q.value = 1.2;
  const cut = clamp(num(opt.cut, 900), 100, 9000);
  lp.frequency.setValueAtTime(clamp(cut * 2.6, 100, 14000), t);
  lp.frequency.exponentialRampToValueAtTime(cut, t + Math.min(dur * 0.7, tEnd - t));
  g.connect(dst.out); lp.connect(g);
  dst.node(g, tEnd + 0.06);
  dst.node(lp, tEnd + 0.06);

  const per = 0.34 / Math.max(1, Math.sqrt(freqs.length));
  for (let i = 0; i < freqs.length; i++) {
    for (let k = 0; k < 2; k++) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = freqs[i];
      o.detune.value = k === 0 ? -8 : 7;
      const og = ctx.createGain();
      og.gain.value = per;
      o.connect(og); og.connect(lp);
      o.start(t); o.stop(tEnd + 0.05);
      dst.node(o, tEnd + 0.05);
      dst.node(og, tEnd + 0.05);
    }
  }
}

/* ───────────────────────── 5. 音效 ───────────────────────── */

function newVoice(level, pan) {
  const ctx = S.ctx;
  const out = ctx.createGain();
  out.gain.value = level;
  const extras = [];
  if (typeof ctx.createStereoPanner === 'function') {
    const p = ctx.createStereoPanner();
    p.pan.value = clamp(num(pan, 0), -1, 1);
    out.connect(p); p.connect(S.sfxBus); extras.push(p);
  } else {
    out.connect(S.sfxBus);
  }
  const v = {
    out, items: [], killAt: 0, dead: false,
    node(n, at) {
      const when = num(at, ctx.currentTime + 2);
      this.items.push({ n, at: when });
      if (when > this.killAt) this.killAt = when;
      if (typeof n.stop === 'function' && typeof n.addEventListener === 'function') {
        S.voices++;
        n.addEventListener('ended', () => { S.voices = Math.max(0, S.voices - 1); }, { once: true });
      }
      return n;
    },
    end(tail) {
      const at = (this.killAt || ctx.currentTime) + num(tail, 0.2);
      const ms = Math.max(40, (at - ctx.currentTime) * 1000 + 150);
      const self = this;
      setTimeout(() => disposeVoice(self), ms);
    },
  };
  return v;
}

function disposeVoice(v) {
  if (v.dead) return;
  v.dead = true;
  for (let i = 0; i < v.items.length; i++) {
    try { v.items[i].n.disconnect(); } catch (e) { /* ignore */ }
  }
  v.items.length = 0;
  try { v.out.disconnect(); } catch (e) { /* ignore */ }
}

/* 每个 SFX：签名 (t, o)，o = { r: 频率倍率, v: voice } */

const SFX = {
  /* 剑击：破空带通扫频 + 三处非谐金属尾音 + 一点低频身体 */
  sword(t, o) {
    const r = o.r, d = o.v;
    noise(d, t, 0.17, 0.5, d.out, { type: 'bandpass', f0: 2600 * r, f1: 620 * r, q: 1.7, attack: 0.008, sus: 0 });
    const base = 2350 * r;
    tone(d, t + 0.008, 'sine', base, base * 0.985, 0.3, 0.2, d.out, { attack: 0.003 });
    tone(d, t + 0.014, 'sine', base * 1.61, base * 1.6, 0.22, 0.12, d.out, { attack: 0.003 });
    tone(d, t + 0.02, 'sine', base * 2.43, base * 2.4, 0.15, 0.07, d.out, { attack: 0.003 });
    tone(d, t, 'sine', 190 * r, 120 * r, 0.09, 0.16, d.out, { attack: 0.002 });
  },

  /* 重剑：更长的破空 + 更重的金属 + 落地闷响 */
  swordHeavy(t, o) {
    const r = o.r, d = o.v;
    noise(d, t, 0.34, 0.6, d.out, { type: 'bandpass', f0: 3000 * r, f1: 420 * r, q: 1.3, attack: 0.02, sus: 0.1 });
    const base = 1420 * r;
    tone(d, t + 0.02, 'sine', base, base * 0.97, 0.55, 0.24, d.out, { attack: 0.004 });
    tone(d, t + 0.03, 'sine', base * 1.68, base * 1.63, 0.4, 0.14, d.out, { attack: 0.004 });
    tone(d, t + 0.04, 'sine', base * 2.71, base * 2.6, 0.26, 0.08, d.out, { attack: 0.004 });
    tone(d, t + 0.03, 'sine', 96 * r, 44 * r, 0.3, 0.34, d.out, { attack: 0.004, glide: 0.16 });
    noise(d, t + 0.02, 0.16, 0.3, d.out, { type: 'lowpass', f0: 700, f1: 180, q: 0.8, attack: 0.004 });
  },

  /* 命中：低频冲击 + 高频瞬态 + 中频肉感 */
  hit(t, o) {
    const r = o.r, d = o.v;
    tone(d, t, 'sine', 152 * r, 56 * r, 0.15, 0.46, d.out, { attack: 0.002, glide: 0.09 });
    noise(d, t, 0.024, 0.4, d.out, { type: 'highpass', f0: 4200, q: 0.7, attack: 0.001, sus: 0 });
    noise(d, t, 0.08, 0.3, d.out, { type: 'lowpass', f0: 1100, f1: 380, q: 0.9, attack: 0.002 });
  },

  /* 暴击：命中 + 铃音表头 + 更深的下潜 */
  hitCrit(t, o) {
    const r = o.r, d = o.v;
    SFX.hit(t, o);
    tone(d, t, 'sine', 76 * r, 38 * r, 0.24, 0.4, d.out, { attack: 0.003, glide: 0.14 });
    bell(d, t + 0.005, 1780 * r, 0.42, 0.16, { ratio: 2.02, index: 1.1 });
    noise(d, t + 0.01, 0.12, 0.22, d.out, { type: 'bandpass', f0: 6200 * r, f1: 3000 * r, q: 1.2, attack: 0.002, sus: 0 });
  },

  /* 施法：上行扫频 + 灵气噪声带 + 收尾铃点 */
  cast(t, o) {
    const r = o.r, d = o.v;
    tone(d, t, 'triangle', 320 * r, 1180 * r, 0.34, 0.22, d.out, { attack: 0.05, glide: 0.3 });
    tone(d, t + 0.02, 'sine', 640 * r, 2360 * r, 0.3, 0.08, d.out, { attack: 0.06, glide: 0.28 });
    noise(d, t, 0.36, 0.16, d.out, { type: 'bandpass', f0: 1300, f1: 3400, q: 0.9, attack: 0.08, sus: 0.6 });
    bell(d, t + 0.3, 1568 * r, 0.4, 0.09, { ratio: 3.01, index: 0.9 });
  },

  /* 元素爆发：吸气上扫 → 低频塌陷 → 噪声爆发 → 铃云 */
  burst(t, o) {
    const r = o.r, d = o.v;
    tone(d, t, 'sine', 220 * r, 900 * r, 0.3, 0.2, d.out, { attack: 0.06, glide: 0.26 });
    noise(d, t, 0.34, 0.22, d.out, { type: 'bandpass', f0: 500, f1: 2600, q: 0.7, attack: 0.14, sus: 0.7 });
    tone(d, t + 0.26, 'sine', 120 * r, 34 * r, 0.8, 0.5, d.out, { attack: 0.005, glide: 0.55 });
    noise(d, t + 0.26, 0.85, 0.5, d.out, { type: 'bandpass', f0: 3000, f1: 380, q: 0.6, attack: 0.004, sus: 0.1 });
    bell(d, t + 0.28, 1046 * r, 1.0, 0.1, { ratio: 2.4, index: 1.0 });
    bell(d, t + 0.34, 1568 * r, 0.85, 0.07, { ratio: 3.2, index: 1.0 });
  },

  /* 箭：弓弦拨响 + 离弦噪声 + 尾随破空 */
  arrow(t, o) {
    const r = o.r, d = o.v;
    tone(d, t, 'triangle', 640 * r, 250 * r, 0.1, 0.3, d.out, { attack: 0.002, glide: 0.08 });
    noise(d, t, 0.05, 0.28, d.out, { type: 'bandpass', f0: 3200 * r, q: 1.1, attack: 0.002, sus: 0 });
    noise(d, t + 0.03, 0.24, 0.1, d.out, { type: 'bandpass', f0: 1700 * r, f1: 2900 * r, q: 2.2, attack: 0.05, sus: 0.5 });
  },

  /* 爆炸：低频塌陷 + 宽噪声 + 碎屑 */ 
  explosion(t, o) {
    const r = o.r, d = o.v;
    noise(d, t, 0.95, 0.75, d.out, { type: 'lowpass', f0: 1900 * r, f1: 170 * r, q: 0.7, attack: 0.004, sus: 0.06 });
    tone(d, t, 'sine', 92 * r, 28 * r, 0.85, 0.55, d.out, { attack: 0.004, glide: 0.6 });
    noise(d, t + 0.02, 0.2, 0.3, d.out, { type: 'highpass', f0: 2600, q: 0.7, attack: 0.002, sus: 0.1 });
    for (let i = 0; i < 3; i++) {
      noise(d, t + 0.25 + i * 0.13 + rnd(0.04), 0.06, 0.12, d.out,
        { type: 'bandpass', f0: rnd(1200, 3600), q: 2, attack: 0.002, sus: 0 });
    }
  },

  /* 治疗：三音上行的 FM 铃 + 灵气沙沙 */
  heal(t, o) {
    const r = o.r, d = o.v;
    const base = 880 * r;
    const notes = [1, Math.pow(2, 4 / 12), Math.pow(2, 7 / 12), 2];
    for (let i = 0; i < notes.length; i++) {
      bell(d, t + i * 0.085, base * notes[i], 0.85 - i * 0.1, 0.13 * (1 - i * 0.12), { ratio: 3.01, index: 1.0 });
    }
    noise(d, t, 0.5, 0.055, d.out, { type: 'highpass', f0: 6500, q: 0.6, attack: 0.15, sus: 0.7 });
  },

  /* 拾取：两声上行清脆拨弦 */
  pickup(t, o) {
    const r = o.r, d = o.v;
    pluck(d, t, 1320 * r, 0.16, 0.2, { bright: 1.2, pick: false });
    pluck(d, t + 0.055, 1760 * r, 0.2, 0.16, { bright: 1.2, pick: false });
  },

  /* 金币：金属双响 + 细碎硬币声 */
  coin(t, o) {
    const r = o.r, d = o.v;
    tone(d, t, 'sine', 2637 * r, 2600 * r, 0.13, 0.18, d.out, { attack: 0.001 });
    tone(d, t, 'sine', 3951 * r, 3900 * r, 0.09, 0.1, d.out, { attack: 0.001 });
    noise(d, t, 0.02, 0.14, d.out, { type: 'highpass', f0: 6000, attack: 0.001, sus: 0 });
    tone(d, t + 0.05, 'sine', 3136 * r, 3080 * r, 0.1, 0.09, d.out, { attack: 0.001 });
  },

  /* 宝箱：木箱闷响 → 光晕铃音（第二声更亮） */
  chest(t, o) {
    const r = o.r, d = o.v;
    noise(d, t, 0.12, 0.4, d.out, { type: 'lowpass', f0: 460, f1: 190, q: 1.1, attack: 0.003 });
    tone(d, t, 'sine', 98 * r, 58 * r, 0.2, 0.4, d.out, { attack: 0.003, glide: 0.12 });
    noise(d, t + 0.05, 0.06, 0.14, d.out, { type: 'bandpass', f0: 1800, q: 2.2, attack: 0.002, sus: 0 });
    bell(d, t + 0.11, 1318 * r, 1.7, 0.16, { ratio: 2.76, index: 1.3 });
    bell(d, t + 0.19, 1975 * r, 1.4, 0.09, { ratio: 3.2, index: 1.1 });
    noise(d, t + 0.1, 0.7, 0.05, d.out, { type: 'highpass', f0: 7200, q: 0.6, attack: 0.2, sus: 0.6 });
  },

  /* 升级：五声音阶上行 + 尾部铃和弦 + 一层柔和铺底 */
  levelup(t, o) {
    const r = o.r, d = o.v;
    const penta = [0, 2, 4, 7, 9, 12];
    let tt = t;
    for (let i = 0; i < penta.length; i++) {
      const f = mtof(60 + penta[i]) * r;
      pluck(d, tt, f, 0.6, 0.14, { bright: 1.1 });
      tt += i < 3 ? 0.075 : 0.085;
    }
    const chord = [mtof(72), mtof(76), mtof(79)];
    for (let i = 0; i < chord.length; i++) bell(d, tt, chord[i] * r, 1.5, 0.09, { ratio: 2.9, index: 1.0 });
    pad(d, t, [mtof(48), mtof(55)], tt - t + 1.2, 0.07, { cut: 900, attack: 0.4 });
  },

  /* UI 点击：极短带肉感的 blip */
  uiClick(t, o) {
    const r = o.r, d = o.v;
    tone(d, t, 'sine', 940 * r, 700 * r, 0.035, 0.16, d.out, { attack: 0.001, glide: 0.03 });
    noise(d, t, 0.012, 0.1, d.out, { type: 'highpass', f0: 3200, attack: 0.001, sus: 0 });
  },

  /* UI 悬停：更轻更亮，不抢戏 */
  uiHover(t, o) {
    const r = o.r, d = o.v;
    tone(d, t, 'sine', 1560 * r, 1520 * r, 0.045, 0.06, d.out, { attack: 0.002 });
    noise(d, t, 0.01, 0.03, d.out, { type: 'highpass', f0: 5000, attack: 0.001, sus: 0 });
  },

  /* 切换角色：风声过场 + 双音确认铃 */
  'switch'(t, o) {
    const r = o.r, d = o.v;
    noise(d, t, 0.2, 0.18, d.out, { type: 'bandpass', f0: 900, f1: 2600, q: 1.1, attack: 0.04, sus: 0.4 });
    bell(d, t + 0.09, 1046 * r, 0.7, 0.11, { ratio: 2.6, index: 1.0 });
    bell(d, t + 0.13, 1568 * r, 0.6, 0.07, { ratio: 3.1, index: 1.0 });
  },

  /* 滑翔：持续气流（一次性 0.9s 的风噪床） */
  glide(t, o) {
    const r = o.r, d = o.v;
    noise(d, t, 0.95, 0.2, d.out, { type: 'bandpass', f0: 620 * r, f1: 1500 * r, q: 0.7, attack: 0.25, sus: 0.75 });
    noise(d, t, 0.95, 0.05, d.out, { type: 'highpass', f0: 4200, q: 0.5, attack: 0.3, sus: 0.6 });
    tone(d, t, 'sine', 210 * r, 240 * r, 0.9, 0.04, d.out, { attack: 0.3 });
  },

  /* 落地：闷响 + 沙土 */
  land(t, o) {
    const r = o.r, d = o.v;
    tone(d, t, 'sine', 116 * r, 42 * r, 0.2, 0.44, d.out, { attack: 0.002, glide: 0.12 });
    noise(d, t, 0.13, 0.28, d.out, { type: 'lowpass', f0: 620, f1: 220, q: 0.9, attack: 0.002 });
    noise(d, t + 0.01, 0.09, 0.08, d.out, { type: 'highpass', f0: 2600, attack: 0.002, sus: 0.1 });
  },

  /* 脚步：短促、低、带随机 */
  step(t, o) {
    const r = o.r, d = o.v;
    noise(d, t, 0.06, 0.15, d.out, { type: 'lowpass', f0: 900 * r, f1: 620 * r, q: 1.2, attack: 0.002, sus: 0 });
    tone(d, t, 'sine', 132 * r, 108 * r, 0.045, 0.07, d.out, { attack: 0.002 });
  },

  /* 涉水：水花 + 气泡 */
  water(t, o) {
    const r = o.r, d = o.v;
    noise(d, t, 0.34, 0.24, d.out, { type: 'bandpass', f0: 1200, f1: 700, q: 0.9, attack: 0.01, sus: 0.3 });
    noise(d, t, 0.12, 0.16, d.out, { type: 'highpass', f0: 2400, q: 0.6, attack: 0.004, sus: 0 });
    for (let i = 0; i < 3; i++) {
      const f = rnd(520, 1250) * r;
      tone(d, t + 0.04 + i * rnd(0.03, 0.09), 'sine', f, f * 1.6, 0.05, 0.06, d.out, { attack: 0.004, glide: 0.04 });
    }
  },

  /* 敌人受击：带通锯齿的“呃” + 一点摩擦噪声 */
  enemyHurt(t, o) {
    const r = o.r, d = o.v;
    tone(d, t, 'sawtooth', 260 * r, 150 * r, 0.13, 0.2, d.out, { attack: 0.006, glide: 0.1, lp: 1400, lp1: 700, q: 2.2 });
    noise(d, t, 0.07, 0.18, d.out, { type: 'bandpass', f0: 1400 * r, f1: 800 * r, q: 1.4, attack: 0.003 });
    tone(d, t, 'sine', 90 * r, 60 * r, 0.1, 0.16, d.out, { attack: 0.003 });
  },

  /* 敌人死亡：下行锯齿 + 噪声 + 低频收束 */
  enemyDie(t, o) {
    const r = o.r, d = o.v;
    tone(d, t, 'sawtooth', 430 * r, 82 * r, 0.55, 0.24, d.out, { attack: 0.01, glide: 0.42, lp: 2200, lp1: 380, q: 3 });
    noise(d, t, 0.5, 0.26, d.out, { type: 'bandpass', f0: 1600, f1: 260, q: 0.8, attack: 0.01, sus: 0.2 });
    tone(d, t + 0.16, 'sine', 72 * r, 40 * r, 0.35, 0.26, d.out, { attack: 0.006, glide: 0.22 });
  },

  /* 护盾：玻璃质“铛” + 金属泛音 */
  shield(t, o) {
    const r = o.r, d = o.v;
    tone(d, t, 'sine', 1180 * r, 1150 * r, 0.28, 0.2, d.out, { attack: 0.002 });
    tone(d, t, 'sine', 1770 * r, 1730 * r, 0.22, 0.12, d.out, { attack: 0.002 });
    tone(d, t, 'triangle', 590 * r, 575 * r, 0.3, 0.08, d.out, { attack: 0.003 });
    noise(d, t, 0.02, 0.16, d.out, { type: 'highpass', f0: 5200, attack: 0.001, sus: 0 });
  },

  /* 冻结：冰晶铃簇 + 高频霜噪声 + 细裂 */
  freeze(t, o) {
    const r = o.r, d = o.v;
    const fr = [1760, 2349, 3136];
    for (let i = 0; i < fr.length; i++) {
      bell(d, t + i * 0.02, fr[i] * r, 0.7 - i * 0.12, 0.1, { ratio: 3.4, index: 0.8 });
    }
    noise(d, t, 0.55, 0.12, d.out, { type: 'highpass', f0: 5600, q: 0.6, attack: 0.02, sus: 0.4 });
    for (let i = 0; i < 3; i++) {
      noise(d, t + 0.1 + i * 0.09, 0.03, 0.05, d.out,
        { type: 'bandpass', f0: rnd(3000, 6000), q: 3, attack: 0.001, sus: 0 });
    }
  },

  /* 燃烧：噪声带通上扫 + 爆裂颗粒 + 低频热风 */
  burn(t, o) {
    const r = o.r, d = o.v;
    noise(d, t, 0.5, 0.2, d.out, { type: 'bandpass', f0: 520 * r, f1: 1900 * r, q: 0.8, attack: 0.03, sus: 0.5 });
    noise(d, t, 0.42, 0.08, d.out, { type: 'lowpass', f0: 320, q: 0.7, attack: 0.05, sus: 0.6 });
    for (let i = 0; i < 5; i++) {
      noise(d, t + rnd(0.05, 0.42), 0.03, rnd(0.05, 0.1), d.out,
        { type: 'bandpass', f0: rnd(1500, 4800), q: 2.5, attack: 0.001, sus: 0 });
    }
  },

  /* 雷电：撕裂噪声 + 亚低频滚动 + 二次炸响 */
  thunder(t, o) {
    const r = o.r, d = o.v;
    noise(d, t, 0.18, 0.5, d.out, { type: 'highpass', f0: 2200, q: 0.6, attack: 0.001, sus: 0.1 });
    noise(d, t, 1.15, 0.6, d.out, { type: 'lowpass', f0: 3000 * r, f1: 190 * r, q: 0.7, attack: 0.006, sus: 0.08 });
    tone(d, t, 'sine', 74 * r, 30 * r, 1.0, 0.4, d.out, { attack: 0.01, glide: 0.7 });
    noise(d, t + 0.16, 0.35, 0.24, d.out, { type: 'bandpass', f0: 1300, f1: 420, q: 0.9, attack: 0.004, sus: 0.15 });
  },

  /* 风：带通气流 + 极轻的口哨泛音 */
  wind(t, o) {
    const r = o.r, d = o.v;
    noise(d, t, 0.92, 0.22, d.out, { type: 'bandpass', f0: 520 * r, f1: 1150 * r, q: 0.9, attack: 0.28, sus: 0.8 });
    noise(d, t, 0.92, 0.09, d.out, { type: 'bandpass', f0: 2600 * r, f1: 3400 * r, q: 1.6, attack: 0.36, sus: 0.7 });
    tone(d, t, 'sine', 1400 * r, 1520 * r, 0.88, 0.03, d.out, { attack: 0.4 });
  },

  /* Boss：低沉咆哮（双锯齿失谐）+ 不协和二度 + 轰隆 */
  boss(t, o) {
    const r = o.r, d = o.v;
    brass(d, t, [55 * r, 82.4 * r], 1.15, 0.34, { cut: 780 });
    brass(d, t + 0.03, [58.3 * r], 1.0, 0.16, { cut: 900 });   // 小二度不协和
    noise(d, t, 1.1, 0.34, d.out, { type: 'bandpass', f0: 420, f1: 240, q: 0.6, attack: 0.05, sus: 0.35 });
    tone(d, t, 'sine', 46 * r, 26 * r, 1.1, 0.34, d.out, { attack: 0.02, glide: 0.8 });
    noise(d, t + 0.5, 0.5, 0.12, d.out, { type: 'highpass', f0: 3000, q: 0.6, attack: 0.1, sus: 0.3 });
  },
};

const SFX_ALIAS = {
  slash: 'sword', swing: 'sword', attack: 'sword', heavy: 'swordHeavy',
  damage: 'hit', crit: 'hitCrit', skill: 'cast', ultimate: 'burst',
  bow: 'arrow', boom: 'explosion', potion: 'heal', loot: 'pickup', gold: 'coin',
  treasure: 'chest', level: 'levelup', click: 'uiClick', hover: 'uiHover',
  swap: 'switch', waterfall: 'water', hurt: 'enemyHurt', die: 'enemyDie',
  dead: 'enemyDie', block: 'shield', frozen: 'freeze', fire: 'burn',
  lightning: 'thunder', gust: 'wind', roar: 'boss',
};

/* ───────────────────────── 6. 音乐 ───────────────────────── */

const PENTA_MAJOR = [0, 2, 4, 7, 9];    // 宫 商 角 徵 羽
const PENTA_MINOR = [0, 3, 5, 7, 10];   // 羽调式小五声

const MOODS = {
  explore: { bpm: 76, beats: 4, key: 62, scale: PENTA_MAJOR },
  menu: { bpm: 60, beats: 4, key: 60, scale: PENTA_MAJOR },
  battle: { bpm: 128, beats: 4, key: 57, scale: PENTA_MAJOR },
  boss: { bpm: 100, beats: 4, key: 50, scale: PENTA_MINOR },
  night: { bpm: 52, beats: 4, key: 57, scale: PENTA_MINOR },
};

const MOOD_ALIAS = {
  field: 'explore', world: 'explore', title: 'menu', ui: 'menu',
  fight: 'battle', combat: 'battle', calm: 'night', sleep: 'night',
  silence: 'none', off: 'none', stop: 'none', null: 'none',
};

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function degMidi(cfg, deg, oct) {
  const n = cfg.scale.length;
  const o = Math.floor(deg / n);
  const i = ((deg % n) + n) % n;
  return cfg.key + 12 * (o + (oct || 0)) + cfg.scale[i];
}

const hz = (L, deg, oct) => mtof(degMidi(L.cfg, deg, oct));

function makeLayer(mood) {
  const ctx = S.ctx;
  const cfg = MOODS[mood];
  const gain = ctx.createGain();
  gain.gain.value = 0.0001;
  gain.connect(S.musicBus);
  const beat = 60 / cfg.bpm;
  const L = {
    mood, cfg, gain, out: gain,
    items: [], bar: 0, killAt: 0, dead: false,
    beat, barDur: beat * cfg.beats,
    rnd: mulberry32((Math.random() * 1e9) | 0),
    next: ctx.currentTime + 0.12,
    node(n, at) {
      this.items.push({ n, at: at || ctx.currentTime + 2 });
      if (at > this.killAt) this.killAt = at;
      return n;
    },
  };
  return L;
}

function pruneLayer(L, now) {
  if (L.items.length < 40) return;
  let w = 0;
  for (let i = 0; i < L.items.length; i++) {
    const it = L.items[i];
    if (it.at > now - 0.3) L.items[w++] = it;
    else { try { it.n.disconnect(); } catch (e) { /* ignore */ } }
  }
  L.items.length = w;
  if (L.items.length > MAX_MUSIC_ITEMS) L.items.splice(0, L.items.length - MAX_MUSIC_ITEMS);
}

function killLayer(L) {
  if (!L || L.dead) return;
  L.dead = true;
  for (let i = 0; i < L.items.length; i++) {
    const n = L.items[i].n;
    try { if (typeof n.stop === 'function') n.stop(0); } catch (e) { /* ignore */ }
    try { n.disconnect(); } catch (e) { /* ignore */ }
  }
  L.items.length = 0;
  try { L.gain.disconnect(); } catch (e) { /* ignore */ }
}

/* ── 各 mood 的 bar 内容 ── */

function barExplore(L, t0) {
  const beat = L.beat, R = L.rnd, bar = L.bar;
  const patterns = [
    [0, 2, 3, 4, 2, 3, 1, 2],
    [0, 3, 4, 2, 1, 2, 3, 0],
    [4, 3, 2, 1, 2, 0, 1, 3],
    [0, 2, 4, 2, 4, 3, 2, 1],
  ];
  const pat = patterns[bar % 4];

  // 古筝式琶音（8 个八分音符，重音交错 + 时间/力度人化）
  for (let i = 0; i < 8; i++) {
    const t = t0 + i * beat * 0.5 + (R() - 0.5) * 0.012;
    const accent = i % 4 === 0 ? 1 : (i % 2 === 0 ? 0.82 : 0.64);
    pluck(L, t, hz(L, pat[i], 0), 0.9 + R() * 0.35, 0.105 * accent * (0.9 + R() * 0.2), { bright: 1 });
  }
  // 低音拨弦
  pluck(L, t0, hz(L, 0, -1), 1.5, 0.16, { bright: 0.5, dark: true });
  pluck(L, t0 + beat * 2.5, hz(L, 3, -1), 0.9, 0.09, { bright: 0.45, dark: true });

  // 低音 pad（两小节一换）
  if (bar % 2 === 0) {
    pad(L, t0, [hz(L, 0, -1), hz(L, 3, -1), hz(L, 0, 0)], L.barDur * 2, 0.07,
      { cut: 620, attack: 1.2 });
  }
  // 竹笛领奏（奇数小节）
  if (bar % 2 === 1) {
    const motifs = [
      [[4, 1.5], [3, 0.75], [2, 0.75]],
      [[2, 1], [4, 1], [3, 1.5]],
      [[3, 1.5], [2, 0.5], [4, 1]],
      [[4, 1], [2, 1.25], [0, 1.25]],
    ];
    const m = motifs[(bar >> 1) % 4];
    let tt = t0 + beat * 0.5, prev = 0;
    for (let i = 0; i < m.length; i++) {
      const len = m[i][1];
      const f = hz(L, m[i][0], 1);
      flute(L, tt, f, len * beat * 0.95, 0.075 * (0.85 + R() * 0.3),
        { from: prev ? prev * 0.99 : f * 0.985 });
      prev = f;
      tt += len * beat;
    }
  }
  // 偶尔的钟琴
  if (bar % 4 === 3 && R() < 0.8) {
    bell(L, t0 + beat * (1 + ((R() * 2) | 0)), hz(L, 4, 2), 2.2, 0.05, { ratio: 3.01, index: 1.0 });
  }
  // 泛音点缀
  if (R() < 0.3) {
    pluck(L, t0 + beat * (2 + Math.floor(R() * 2)), hz(L, 4, 1), 1.6, 0.035, { bright: 1.3, pick: false });
  }
}

function barMenu(L, t0) {
  const beat = L.beat, R = L.rnd, bar = L.bar;
  pluck(L, t0, hz(L, 0, -1), 2.0, 0.16, { bright: 0.5, dark: true });
  if (bar % 2 === 0) {
    pad(L, t0, [hz(L, 0, -1), hz(L, 3, 0), hz(L, 0, 0)], L.barDur * 2, 0.085,
      { cut: 720, attack: 1.5 });
  }
  const seqs = [[0, 3, 4], [2, 3, 0], [4, 2, 3], [3, 0, 2]];
  const q = seqs[bar % 4];
  const times = [0, 1.5, 2.5];
  for (let i = 0; i < 3; i++) {
    bell(L, t0 + beat * times[i], hz(L, q[i], 1), 1.8, 0.075, { ratio: 2.9, index: 0.9 });
  }
  for (let i = 0; i < 4; i++) {
    pluck(L, t0 + beat * (i + 0.5), hz(L, q[i % 3], 0), 0.7, 0.065 * (0.85 + R() * 0.3), { bright: 0.8 });
  }
  if (bar % 4 === 2) {
    flute(L, t0 + beat * 1, hz(L, 4, 1), beat * 1.5, 0.058, {});
    flute(L, t0 + beat * 2.5, hz(L, 2, 1), beat * 1.2, 0.05, {});
  }
}

function barBattle(L, t0) {
  const beat = L.beat, R = L.rnd, bar = L.bar;
  // 手鼓 + 沙锤
  const accents = [0.3, 0.13, 0.2, 0.14];
  for (let i = 0; i < 4; i++) drum(L, t0 + i * beat, accents[i], 'hand');
  for (let i = 0; i < 4; i++) drum(L, t0 + (i + 0.5) * beat, 0.045, 'shaker');

  const patterns = [
    [0, 2, 4, 2, 3, 2, 1, 0],
    [0, 3, 2, 4, 2, 1, 0, 2],
    [4, 2, 3, 1, 2, 0, 2, 3],
    [0, 2, 3, 4, 3, 2, 4, 0],
  ];
  const pat = patterns[bar % 4];
  for (let i = 0; i < 8; i++) {
    pluck(L, t0 + i * beat * 0.5, hz(L, pat[i], 0), 0.42 + R() * 0.2, 0.08 * (i % 4 === 0 ? 1 : 0.72),
      { bright: 0.9 });
  }
  pluck(L, t0, hz(L, 0, -1), 0.55, 0.18, { bright: 0.45, dark: true });
  pluck(L, t0 + beat * 2, hz(L, 0, -1), 0.5, 0.14, { bright: 0.45, dark: true });

  // 簧片短句
  if (bar % 2 === 0) {
    const mel = [[4, 0.5], [3, 0.5], [2, 1.0]];
    let tt = t0 + beat * 1.5;
    for (let i = 0; i < mel.length; i++) {
      flute(L, tt, hz(L, mel[i][0], 1), mel[i][1] * beat * 0.8, 0.06,
        { attack: 0.03, wave: 'sawtooth', breath: false });
      tt += mel[i][1] * beat;
    }
  }
  // 强拍短和音
  if (bar % 4 === 2) {
    pad(L, t0 + beat * 2, [hz(L, 0, 0), hz(L, 2, 0)], beat * 0.45, 0.06,
      { cut: 1500, attack: 0.02 });
  }
  // 乐句末加花
  if (bar % 4 === 3) {
    const fill = [4, 3, 2, 1];
    for (let i = 0; i < 4; i++) {
      pluck(L, t0 + beat * (3 + i * 0.25), hz(L, fill[i], 0), 0.3, 0.07, { bright: 1 });
    }
  }
}

function barBoss(L, t0) {
  const beat = L.beat, R = L.rnd, bar = L.bar;
  drum(L, t0, 0.3, 'timpani');
  drum(L, t0 + beat * 2, 0.18, 'timpani');
  if (bar % 2 === 1) drum(L, t0 + beat * 3.5, 0.14, 'timpani');

  // 低音铜管和弦（小五声骨架：宫 + 角 + 徵）
  brass(L, t0, [hz(L, 0, -1), hz(L, 2, -1), hz(L, 4, -1)], beat * 0.95, 0.13, { cut: 820 });
  if (bar % 2 === 0) {
    brass(L, t0 + beat * 2.5, [hz(L, 0, -1), hz(L, 2, -1), hz(L, 4, -1)], beat * 0.5, 0.09, { cut: 760 });
  }
  // 闷音低音琶音
  const pat = [0, 2, 4, 2, 0, 2, 3, 2];
  for (let i = 0; i < 8; i++) {
    pluck(L, t0 + i * beat * 0.5, hz(L, pat[i], -1), 0.45, 0.07, { bright: 0.35, dark: true });
  }
  // 不协和二度点缀
  if (bar % 2 === 1) {
    const tt = t0 + beat * (2.5 + R() * 1.1);
    const f = mtof(degMidi(L.cfg, 0, 1) + 1);
    tone(L, tt, 'sawtooth', f, f * 0.99, 0.26, 0.05, L.out, { attack: 0.01, lp: 3200, q: 4 });
    tone(L, tt, 'sine', f * 2.02, f * 2, 0.22, 0.03, L.out, { attack: 0.01 });
  }
  if (bar % 4 === 3) {
    tone(L, t0 + beat * 3, 'sawtooth', mtof(degMidi(L.cfg, 0, 1)), mtof(degMidi(L.cfg, 0, 1)) * 0.995,
      0.22, 0.04, L.out, { attack: 0.01, lp: 2600, q: 3 });
  }
  // 铺底
  if (bar % 2 === 0) {
    pad(L, t0, [hz(L, 0, -1), hz(L, 3, -1)], L.barDur * 2, 0.065, { cut: 380, attack: 1.6 });
  }
  // 上行 riser（第 4 小节打进下一句）
  if (bar % 4 === 3) {
    noise(L, t0 + beat * 2, beat * 1.9, 0.09, L.out,
      { type: 'bandpass', f0: 380, f1: 2600, q: 0.8, attack: beat * 1.5, sus: 0.9 });
  }
  // 高音号角
  if (bar % 4 === 0) {
    brass(L, t0 + beat, [hz(L, 0, 0)], beat * 1.6, 0.06, { cut: 1600 });
  }
}

function barNight(L, t0) {
  const beat = L.beat, R = L.rnd, bar = L.bar;
  if (bar % 2 === 0) {
    pad(L, t0, [hz(L, 0, -1), hz(L, 3, -1), hz(L, 0, 0)], L.barDur * 2, 0.115,
      { cut: 540, attack: 1.8 });
  }
  const count = R() < 0.5 ? 3 : 2;
  for (let i = 0; i < count; i++) {
    const t = t0 + beat * (0.2 + R() * 3.4);
    const d = [0, 2, 3, 4][(R() * 4) | 0];
    pluck(L, t, hz(L, d, 0), 2.2 + R() * 1.0, 0.105 * (0.8 + R() * 0.5), { bright: 0.72, dark: true });
  }
  if (bar % 4 === 2 && R() < 0.75) {
    bell(L, t0 + beat * 1.5, hz(L, 4, 2), 2.8, 0.07, { ratio: 3.01, index: 0.8 });
  }
  if (bar % 4 === 3) {
    noise(L, t0, L.barDur * 0.9, 0.045, L.out,
      { type: 'bandpass', f0: 560, f1: 880, q: 0.6, attack: 1.2, sus: 0.8 });
  }
}

const BARS = { explore: barExplore, menu: barMenu, battle: barBattle, boss: barBoss, night: barNight };

function scheduleBar(L, bar, t0) {
  const fn = BARS[L.mood];
  if (!fn) return;
  L.bar = bar;
  try { fn(L, t0); } catch (e) { /* 单小节出错不拖垮整层 */ }
}

/* ── 调度泵（look-ahead） ── */

function pump() {
  const ctx = S.ctx;
  if (!ctx || S.dead) return;
  const now = ctx.currentTime;

  // 回收已淡出的旧层
  for (let i = S.pending.length - 1; i >= 0; i--) {
    if (now >= S.pending[i].killAt) { killLayer(S.pending[i]); S.pending.splice(i, 1); }
  }

  const L = S.layer;
  if (!L || L.dead) return;

  if (ctx.state !== 'running') {
    L.next = Math.max(L.next, now + 0.06);   // 挂起时不排程，恢复后重新对齐
    return;
  }
  // 标签页休眠 / 长时间无泵：不补播，直接对齐到“现在”
  if (L.next < now - 1.5) {
    L.next = now + 0.05;
    L.bar += 1;
  }
  let guard = 0;
  while (L.next < now + LOOKAHEAD && guard++ < 4) {
    scheduleBar(L, L.bar, L.next);
    L.bar += 1;
    L.next += L.barDur;
  }
  pruneLayer(L, now);
}

function tick() {
  if (!S.ctx || S.dead) { stopTimer(); return; }
  if (!S.layer && !S.pending.length) { stopTimer(); return; }
  const now = S.ctx.currentTime;
  if (now - S.lastUpdate > 0.5) pump();     // 外部没在调 update()，兜底
}

function startTimer() {
  if (S.timer) return;
  if (typeof G.setInterval !== 'function') return;
  S.timer = G.setInterval(tick, 120);
  if (S.timer && typeof S.timer.unref === 'function') S.timer.unref();
}

function stopTimer() {
  if (!S.timer) return;
  try { G.clearInterval(S.timer); } catch (e) { /* ignore */ }
  S.timer = 0;
}

/* ───────────────────────── 7. 公共 API ───────────────────────── */

function init() {
  try {
    const ctx = ensure();
    if (!ctx) return;
    applyVolumes();
    if (ctx.state === 'suspended') resume();
  } catch (e) { /* 永不抛 */ }
}

function resume() {
  try {
    const ctx = ensure();
    if (!ctx) return;
    if (ctx.state !== 'running') {
      const p = ctx.resume();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    }
    if (S.layer) S.layer.next = Math.max(S.layer.next, ctx.currentTime + 0.08);
    if (S.layer || S.pending.length) startTimer();
  } catch (e) { /* 永不抛 */ }
}

function applyVolumes() {
  const ctx = S.ctx;
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    S.master.gain.setTargetAtTime(S.muted ? 0.0001 : Math.max(0.0001, S.vol.master), now, 0.035);
    S.musicBus.gain.setTargetAtTime(Math.max(0.0001, S.vol.music * MUSIC_TRIM), now, 0.05);
    S.sfxBus.gain.setTargetAtTime(Math.max(0.0001, S.vol.sfx), now, 0.05);
  } catch (e) { /* ignore */ }
}

function setVolume(kind, v) {
  try {
    if (kind !== 'master' && kind !== 'music' && kind !== 'sfx') return;
    S.vol[kind] = clamp(num(v, S.vol[kind]), 0, 1);
    applyVolumes();
  } catch (e) { /* ignore */ }
}

function setMuted(v) {
  try {
    S.muted = !!v;
    applyVolumes();     // 平滑增益到 0，不是断音
  } catch (e) { /* ignore */ }
}

function play(name, opts) {
  try {
    const ctx = ensure();
    if (!ctx || S.dead) return;
    const key = SFX[name] ? name : SFX_ALIAS[name];
    const fn = key ? SFX[key] : null;
    if (!fn) return;
    if (S.muted) { if (ctx.state !== 'running') resume(); return; }
    if (ctx.state !== 'running') {
      resume();
      if (ctx.state !== 'running') return;   // 手势之前不排程，避免解除静音时一次性倾倒
    }
    if (S.voices > MAX_SFX_VOICES) return;

    const o = opts || {};
    const level = clamp(num(o.volume, 1), 0, 4) * 0.9 * rnd(0.94, 1.06);
    const rate = clamp(num(o.rate, 1), 0.25, 4) * rnd(0.96, 1.04);
    const pan = o.pan == null ? rnd(-0.12, 0.12) : clamp(num(o.pan, 0), -1, 1);
    const v = newVoice(level, pan);
    const t0 = ctx.currentTime + 0.002;
    fn(t0, { r: rate, v });
    v.end(0.25);
  } catch (e) { /* 音频永不打断游戏 */ }
}

function music(mood) {
  try {
    const ctx = ensure();
    if (!ctx || S.dead) return;
    let m = mood;
    if (m == null) m = 'none';
    if (MOOD_ALIAS[m]) m = MOOD_ALIAS[m];
    if (m !== 'none' && !MOODS[m]) return;      // 未知 mood：保持现状，不抛
    if (m === S.mood) return;                   // 幂等

    const now = ctx.currentTime;

    // 旧层：1.2s 线性淡出，之后连节点一起回收
    const old = S.layer;
    S.layer = null;
    if (old) {
      const g = old.gain.gain;
      try {
        g.cancelScheduledValues(now);
        g.setValueAtTime(Math.max(0.0001, g.value), now);
      } catch (e) { /* ignore */ }
      try { g.linearRampToValueAtTime(0.0001, now + FADE); } catch (e) { /* ignore */ }
      old.killAt = now + FADE + 0.2;
      S.pending.push(old);
    }

    S.mood = m;
    if (m === 'none') {
      if (S.pending.length) startTimer();
      return;
    }

    // 新层：1.2s 淡入
    const L = makeLayer(m);
    S.layer = L;
    try {
      L.gain.gain.setValueAtTime(0.0001, now);
      L.gain.gain.linearRampToValueAtTime(1, now + FADE);
    } catch (e) { /* ignore */ }

    startTimer();
    if (ctx.state === 'running') pump();
  } catch (e) { /* ignore */ }
}

function update(dt) {
  try {
    if (!S.ctx || S.dead) return;
    const now = S.ctx.currentTime;
    S.lastUpdate = now;
    if (S.layer || S.pending.length) pump();
    else if (S.timer) stopTimer();
    void dt;
  } catch (e) { /* ignore */ }
}

function debug() {
  const ctx = S.ctx;
  return {
    ok: !!ctx && !S.dead,
    dead: S.dead,
    state: ctx ? ctx.state : 'none',
    sampleRate: ctx ? ctx.sampleRate : 0,
    mood: S.mood,
    bar: S.layer ? S.layer.bar : -1,
    nextBarIn: S.layer && ctx ? Math.round((S.layer.next - ctx.currentTime) * 1000) / 1000 : -1,
    layerNodes: S.layer ? S.layer.items.length : 0,
    pending: S.pending.length,
    voices: S.voices,
    muted: S.muted,
    vol: { master: S.vol.master, music: S.vol.music, sfx: S.vol.sfx },
    masterGain: S.master ? Math.round(S.master.gain.value * 1000) / 1000 : 0,
    timer: !!S.timer,
  };
}

/** 旁路分析器：返回主输出当前的 rms / peak（QA 用，不影响主链）。 */
function probe() {
  const ctx = S.ctx;
  if (!ctx || !S.master) return { rms: 0, peak: 0 };
  try {
    if (!S.analyser) {
      const an = ctx.createAnalyser();
      an.fftSize = 2048;
      an.smoothingTimeConstant = 0;
      S.master.connect(an);          // 支路分接：master 仍正常流向压缩器
      S.analyser = an;
      S.anBuf = new Float32Array(an.fftSize);
    }
    S.analyser.getFloatTimeDomainData(S.anBuf);
    let sum = 0, peak = 0;
    for (let i = 0; i < S.anBuf.length; i++) {
      const v = S.anBuf[i];
      sum += v * v;
      const a = v < 0 ? -v : v;
      if (a > peak) peak = a;
    }
    return { rms: Math.sqrt(sum / S.anBuf.length), peak };
  } catch (e) { return { rms: 0, peak: 0 }; }
}

export const audio = {
  init,
  resume,
  setVolume,
  get muted() { return S.muted; },
  setMuted,
  play,
  music,
  update,
  debug,      // 为非契约的调试钩子：QA 用，不影响正式 API
  probe,      // 同上：只读电平表
};

export default audio;

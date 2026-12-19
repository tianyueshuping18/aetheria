#!/usr/bin/env node
/**
 * AETHERIA · QA shot —— 零依赖 headless Chrome / CDP 截图 + 自测工具
 *
 * 不装 npm 包：用 Node 24 自带的全局 fetch + WebSocket 直接说 DevTools Protocol。
 *
 *   node tools/qa/shot.mjs --url http://localhost:8787/ --out shots/name --w 1600 --h 900 \
 *     --wait 6000 --shots 1000,3000,6000 --keys "KeyW:1500,Space:200:1200" --eval "window.__diag?.()"
 *
 * 时间轴（唯一口径，所有毫秒都相对它）：
 *   origin = 页面就绪时刻(readyState complete 且 canvas 尺寸非 0) + --wait
 *   --shots 的毫秒、--keys 的第一个动作，全部从 origin 起算。
 *
 * 退出码：0 = 全干净；1 = 有错误/就绪失败；2 = 用法或环境错误。
 *
 * 详细用法见 tools/qa/README.md。本文件不写仓库以外的东西（除了 /tmp 临时 profile）。
 */

import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const out = (s = '') => { try { fs.writeSync(1, s + '\n'); } catch { /* EPIPE */ } };
const errOut = (s = '') => { try { fs.writeSync(2, s + '\n'); } catch { /* EPIPE */ } };
let QUIET = false; // --json：stdout 只许有一行 JSON
const LOG = (...a) => { if (!QUIET) out('[qa] ' + a.join(' ')); };
const disp = (p) => (p && p.startsWith(REPO + path.sep) ? path.relative(process.cwd(), p) : p);

/* ─────────────────────────── CLI ─────────────────────────── */

const USAGE = `AETHERIA QA shot —— 零依赖 headless Chrome 截图 / 自测

  node tools/qa/shot.mjs --url <URL> [选项]

  --url URL         目标页面（默认 http://localhost:8787/）
  --out NAME        输出前缀，截图落 <dir>/<base>-<ms>.png（默认 shots/shot）
  --w N --h N       视口宽高（默认 1600x900）
  --wait MS         页面就绪之后再静置多久才开始时间轴（默认 0）
  --shots A,B,C     在 origin+A / +B / +C 毫秒各截一张 png
  --keys "..."      真实输入序列：Code:holdMs:delayMs，逗号分隔
                    支持 KeyW Space KeyE KeyQ Digit1 ShiftLeft MouseLeft MouseMove:dx,dy
  --eval EXPR       最后执行一次 JS，结果 JSON 打 stdout（截断 4000 字符）
  --fps             注入 rAF 采样 3 秒，报平均 FPS 与最差帧
  --serve           URL 是 localhost 且端口没监听时，自动 python3 -m http.server
  --root DIR        --serve 的站点根（默认仓库根；自测页面用这个指向别处）
  --port N          --serve 用的端口（默认取 URL 里的端口）
  --timeout MS      Page.loadEventFired 超时（默认 20000）
  --ready MS        就绪轮询上限（默认 5000，低于 5000 按 5000）
  --ignore REG      忽略匹配的错误原文（可重复，正则）；--ignore-warn 只忽略 warning
  --report PATH     报告路径（默认 docs/qa-last.md）；--no-report 不写
  --json            stdout 只打一行机器可读 JSON
  --keep            保留临时 profile（调试用）
  -h, --help        这份说明
`;

function die(msg, code = 2) {
  errOut('[qa] ' + msg);
  process.exit(code);
}

function parseArgs(argv) {
  const a = {
    url: 'http://localhost:8787/',
    out: 'shots/shot',
    w: 1600,
    h: 900,
    wait: 0,
    shots: [],
    keys: '',
    eval: null,
    fps: false,
    serve: false,
    root: null,
    port: null,
    timeout: 20000,
    ready: 5000,
    ignore: [],
    ignoreWarn: false,
    report: 'docs/qa-last.md',
    json: false,
    keep: false,
  };
  const num = (v, name) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) die(`${name} 需要非负数字，收到 ${JSON.stringify(v)}`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined) die(`${k} 缺少参数值`);
      return v;
    };
    switch (k) {
      case '--url': a.url = val(); break;
      case '--out': a.out = val(); break;
      case '--w': a.w = Math.round(num(val(), '--w')); break;
      case '--h': a.h = Math.round(num(val(), '--h')); break;
      case '--wait': a.wait = num(val(), '--wait'); break;
      case '--shots':
        a.shots = val().split(/[,\s]+/).filter(Boolean).map((s) => Math.round(num(s, '--shots')));
        break;
      case '--keys': a.keys = val(); break;
      case '--eval': a.eval = val(); break;
      case '--fps': a.fps = true; break;
      case '--serve': a.serve = true; break;
      case '--root': a.root = val(); break;
      case '--port': a.port = Math.round(num(val(), '--port')); break;
      case '--timeout': a.timeout = num(val(), '--timeout'); break;
      case '--ready': a.ready = num(val(), '--ready'); break;
      case '--ignore': a.ignore.push(val()); break;
      case '--ignore-warn': a.ignoreWarn = true; break;
      case '--report': a.report = val(); break;
      case '--no-report': a.report = null; break;
      case '--json': a.json = true; break;
      case '--keep': a.keep = true; break;
      case '-h': case '--help': process.stdout.write(USAGE); process.exit(0); break;
      default: die(`未知参数 ${k}\n\n${USAGE}`);
    }
  }
  if (a.ready < 5000) a.ready = 5000; // 需求：5 秒还没 complete 就算失败，不能比 5 秒更松
  return a;
}

/* ─────────────────────── 小工具 ─────────────────────── */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => Date.now();
const rand = () => Math.random().toString(36).slice(2, 10);

/** 让内核挑一个空闲端口，然后立刻释放（去绑定 Chrome）。 */
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

/** 端口上有没有人在听。 */
function isListening(port, host = '127.0.0.1', timeout = 700) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host });
    let done = false;
    const fin = (v) => {
      if (done) return;
      done = true;
      s.destroy();
      resolve(v);
    };
    s.setTimeout(timeout);
    s.on('connect', () => fin(true));
    s.on('timeout', () => fin(false));
    s.on('error', () => fin(false));
  });
}

async function waitUntil(fn, timeoutMs, stepMs = 100) {
  const t0 = now();
  for (;;) {
    let v;
    try { v = await fn(); } catch { v = null; }
    if (v) return v;
    if (now() - t0 > timeoutMs) return null;
    await sleep(stepMs);
  }
}

/* ─────────────────── Chrome 可执行文件发现 ─────────────────── */

function findChrome() {
  const explicit = [process.env.CHROME_PATH, process.env.CHROME_BIN].filter(Boolean);
  for (const p of explicit) if (p && fs.existsSync(p)) return { bin: p, kind: 'env' };

  const cache = path.join(os.homedir(), '.cache', 'ms-playwright');
  const found = [];
  try {
    for (const dir of fs.readdirSync(cache)) {
      for (const rel of ['chrome-linux64/chrome', 'chrome-linux/chrome']) {
        const p = path.join(cache, dir, rel);
        if (fs.existsSync(p)) found.push({ bin: p, kind: 'playwright-chromium', dir });
      }
      const shell = path.join(cache, dir, 'chrome-headless-shell-linux64/chrome-headless-shell');
      if (fs.existsSync(shell)) found.push({ bin: shell, kind: 'headless-shell', dir });
    }
  } catch { /* 没有 ms-playwright 就算了 */ }
  // 完整 chromium 优先于 headless shell：shell 没有 --headless=new 之外的 chrome 栈
  const full = found.filter((f) => f.kind === 'playwright-chromium').sort((x, y) => y.dir.localeCompare(x.dir, undefined, { numeric: true }));
  if (full.length) return full[0];
  const shell = found.find((f) => f.kind === 'headless-shell');
  if (shell) return shell;

  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium']) {
    if (fs.existsSync(p)) return { bin: p, kind: 'system' };
  }
  return null;
}

/* ─────────────── Chrome 缺库自愈（这台机器 nss/nspr 不在默认路径） ─────────────── */

function missingLibs(bin) {
  try {
    const r = spawnSync('ldd', [bin], { encoding: 'utf8', timeout: 15000 });
    const text = (r.stdout || '') + (r.stderr || '');
    if (!text.trim()) return null; // ldd 不可用
    return [...new Set(
      text.split('\n').filter((l) => l.includes('not found')).map((l) => l.trim().split(/\s+/)[0]),
    )];
  } catch { return null; }
}

/** 找一个装了缺失库的目录，用作 LD_LIBRARY_PATH 前缀。 */
function libDirFor(missing) {
  if (!missing || !missing.length) return null;
  const cands = [
    process.env.CHROME_LIBS,
    path.join(os.homedir(), 'opt/chrome-libs/usr/lib/x86_64-linux-gnu'),
    '/usr/lib/x86_64-linux-gnu',
    '/usr/lib64',
    '/usr/lib',
  ].filter(Boolean);
  for (const d of cands) {
    try { if (!fs.statSync(d).isDirectory()) continue; } catch { continue; }
    if (missing.some((m) => fs.existsSync(path.join(d, m)))) return d;
  }
  return null;
}

/* ─────────────────────── CDP 客户端 ─────────────────────── */

class CDP {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
    this.closed = false;
  }

  connect(timeout = 10000) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      const to = setTimeout(() => reject(new Error('CDP WebSocket 连接超时')), timeout);
      ws.addEventListener('open', () => { clearTimeout(to); resolve(); });
      ws.addEventListener('error', () => { clearTimeout(to); reject(new Error('CDP WebSocket 连接失败: ' + this.wsUrl)); });
      ws.addEventListener('message', (ev) => this._onMessage(ev));
      ws.addEventListener('close', () => {
        this.closed = true;
        for (const p of this.pending.values()) p.reject(new Error('CDP 连接已关闭'));
        this.pending.clear();
      });
    });
  }

  _onMessage(ev) {
    let raw = ev.data;
    if (typeof raw !== 'string') {
      if (raw instanceof ArrayBuffer) raw = Buffer.from(raw).toString('utf8');
      else if (Buffer.isBuffer(raw)) raw = raw.toString('utf8');
      else raw = String(raw);
    }
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg.id !== undefined) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(Object.assign(new Error(msg.error.message || 'CDP error'), { cdp: msg.error }));
      else p.resolve(msg.result);
      return;
    }
    if (!msg.method) return;
    const ls = this.listeners.get(msg.method);
    if (!ls) return;
    for (const fn of ls) { try { fn(msg.params, msg.sessionId); } catch { /* 监听器不许炸主循环 */ } }
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method).add(fn);
    return () => this.listeners.get(method)?.delete(fn);
  }

  send(method, params = {}, { sessionId, timeout = 20000 } = {}) {
    if (this.closed) return Promise.reject(new Error(`CDP 已关闭，无法发送 ${method}`));
    const id = ++this.id;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.ws.send(JSON.stringify(payload));
      } catch (e) {
        this.pending.delete(id);
        return reject(e);
      }
      const t = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`CDP ${method} 超时 ${timeout}ms`));
      }, timeout);
      const p = this.pending.get(id);
      p.resolve = ((orig) => (v) => { clearTimeout(t); orig(v); })(p.resolve);
      p.reject = ((orig) => (e) => { clearTimeout(t); orig(e); })(p.reject);
    });
  }

  once(method, timeout = 20000) {
    return new Promise((resolve) => {
      let off = null;
      const t = setTimeout(() => { off?.(); resolve(null); }, timeout);
      off = this.on(method, (params) => { clearTimeout(t); off?.(); resolve(params); });
    });
  }

  close() {
    try { this.ws?.close(); } catch { /* ignore */ }
  }
}

/* ─────────────────── 错误收集器（核心） ─────────────────── */

function frameInfo(stackTrace) {
  const f = stackTrace?.callFrames?.[0];
  if (!f) return { stack: [], url: null, line: null, col: null, fn: null };
  return {
    stack: stackTrace.callFrames.map(
      (c) => `  at ${c.functionName || '<anonymous>'} (${c.url || '<eval>'}:${(c.lineNumber ?? 0) + 1}:${(c.columnNumber ?? 0) + 1})`,
    ),
    url: f.url || null,
    line: (f.lineNumber ?? 0) + 1,
    col: (f.columnNumber ?? 0) + 1,
    fn: f.functionName || '<anonymous>',
  };
}

function argToString(a) {
  if (a == null) return String(a);
  if (a.type === 'string') return a.value ?? '';
  if ('value' in a) {
    try { return JSON.stringify(a.value); } catch { return String(a.value); }
  }
  if (a.unserializableValue) return a.unserializableValue;
  if (a.description) return a.description;
  return `<${a.type}>`;
}

class ErrorSink {
  constructor() { this.items = []; this.byKey = new Map(); this.capped = false; }

  add(e) {
    const key = `${e.kind}\u0000${e.level || ''}\u0000${e.text}\u0000${e.url || ''}\u0000${e.line || ''}`;
    const hit = this.byKey.get(key);
    if (hit) { hit.count++; return; }
    if (this.items.length >= 300) { this.capped = true; return; }
    e.count = 1;
    this.byKey.set(key, e);
    this.items.push(e);
  }

  attach(cdp) {
    cdp.on('Runtime.exceptionThrown', (p) => {
      const d = p.exceptionDetails || {};
      const desc = d.exception?.description || '';
      const text = desc || d.text || 'Unknown exception';
      const first = text.split('\n')[0];
      const info = frameInfo(d.stackTrace);
      this.add({
        kind: 'exception',
        level: 'error',
        text: first,
        detail: text.split('\n').slice(0, 12).join('\n'),
        url: d.url || info.url,
        line: (d.lineNumber ?? -1) >= 0 ? d.lineNumber + 1 : info.line,
        col: (d.columnNumber ?? -1) >= 0 ? d.columnNumber + 1 : info.col,
        stack: info.stack,
      });
    });

    cdp.on('Log.entryAdded', (p) => {
      const e = p.entry || {};
      if (e.level !== 'error' && e.level !== 'warning') return;
      const info = frameInfo(e.stackTrace);
      this.add({
        kind: 'log',
        level: e.level,
        text: e.text || '(empty log entry)',
        source: e.source,
        url: e.url || info.url,
        line: (e.lineNumber ?? -1) >= 0 ? e.lineNumber + 1 : info.line,
        col: info.col,
        stack: info.stack,
      });
    });

    cdp.on('Runtime.consoleAPICalled', (p) => {
      const t = p.type;
      if (t !== 'error' && t !== 'warning' && t !== 'assert') return;
      const parts = (p.args || []).map(argToString);
      const info = frameInfo(p.stackTrace);
      this.add({
        kind: 'console.' + t,
        level: t === 'warning' ? 'warning' : 'error',
        text: parts.join(' ').slice(0, 2000) || `(console.${t} with no args)`,
        url: info.url,
        line: info.line,
        col: info.col,
        stack: info.stack,
      });
    });
  }
}

/* ─────────────────────── 输入 ─────────────────────── */

const KEYMAP = {
  Space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
  Enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  Escape: { key: 'Escape', code: 'Escape', vk: 27 },
  Tab: { key: 'Tab', code: 'Tab', vk: 9 },
  ShiftLeft: { key: 'Shift', code: 'ShiftLeft', vk: 16, modifiers: 8 },
  ShiftRight: { key: 'Shift', code: 'ShiftRight', vk: 16, modifiers: 8 },
  ControlLeft: { key: 'Control', code: 'ControlLeft', vk: 17, modifiers: 2 },
  AltLeft: { key: 'Alt', code: 'AltLeft', vk: 18, modifiers: 1 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  Backquote: { key: '`', code: 'Backquote', vk: 192, text: '`' },
  Minus: { key: '-', code: 'Minus', vk: 189, text: '-' },
  Equal: { key: '=', code: 'Equal', vk: 187, text: '=' },
};

function keyInfo(code) {
  if (KEYMAP[code]) return KEYMAP[code];
  let m = /^Key([A-Z])$/.exec(code);
  if (m) return { key: m[1].toLowerCase(), code, vk: m[1].charCodeAt(0), text: m[1].toLowerCase() };
  m = /^Digit([0-9])$/.exec(code);
  if (m) return { key: m[1], code, vk: m[1].charCodeAt(0), text: m[1] };
  m = /^Numpad([0-9])$/.exec(code);
  if (m) return { key: m[1], code, vk: 96 + Number(m[1]), text: m[1] };
  m = /^F([1-9]|1[0-2])$/.exec(code);
  if (m) return { key: 'F' + m[1], code, vk: 111 + Number(m[1]) };
  return null;
}

/**
 * 解析 --keys："KeyW:1500,Space:200:1200,MouseMove:40,20:100"
 * MouseMove 的两个数字是 dx,dy（逗号连着写），第三个才是 delay。
 */
function parseKeys(str) {
  const out = [];
  let i = 0;
  const isSep = (c) => c === ',' || c === ';' || (c !== undefined && /\s/.test(c));
  while (i < str.length) {
    while (i < str.length && isSep(str[i])) i++;
    if (i >= str.length) break;
    let j = i;
    while (j < str.length && str[j] !== ':' && str[j] !== ',' && str[j] !== ';') j++;
    const name = str.slice(i, j).trim();
    i = j;
    const nums = [];
    while (i < str.length && str[i] === ':') {
      i++;
      while (i < str.length && str[i] === ' ') i++;
      let k = i;
      while (k < str.length && /[0-9.+-]/.test(str[k])) k++;
      let n = str.slice(i, k);
      i = k;
      if (/^mouse(move|drag)$/i.test(name) && str[i] === ',') {
        i++;
        while (i < str.length && str[i] === ' ') i++;
        let m = i;
        while (m < str.length && /[0-9.+-]/.test(str[m])) m++;
        n += ',' + str.slice(i, m);
        i = m;
      }
      nums.push(n);
    }
    if (!name) continue;
    out.push({ name, nums });
  }

  return out.map(({ name, nums }) => {
    if (/^mouse(move|drag)$/i.test(name)) {
      const [dx, dy] = String(nums[0] ?? '0,0').split(',').map((v) => Number(v) || 0);
      const delay = Number(nums[1] ?? 0) || 0;
      return { type: 'mousemove', dx, dy, delay, label: `MouseMove ${dx},${dy}` };
    }
    if (/^mouse$/i.test(name) || /^mouseleft$/i.test(name)) {
      return {
        type: 'mouseleft',
        hold: Number(nums[0] ?? 60) || 60,
        delay: Number(nums[1] ?? 0) || 0,
        label: 'MouseLeft',
      };
    }
    const info = keyInfo(name);
    if (!info) die(`--keys 不认识 "${name}"（支持 KeyA–KeyZ / Digit0–9 / Space / ShiftLeft / MouseLeft / MouseMove:dx,dy 等）`);
    return {
      type: 'key',
      code: info.code,
      info,
      hold: Number(nums[0] ?? 80) || 80,
      delay: Number(nums[1] ?? 0) || 0,
      label: `${info.code} hold ${Number(nums[0] ?? 80) || 80}ms`,
    };
  });
}

/* ─────────────────────── 主流程 ─────────────────────── */

const t0 = now();
const args = parseArgs(process.argv.slice(2));
QUIET = args.json;

// 输出路径
const outAbs = path.isAbsolute(args.out) ? args.out : path.resolve(process.cwd(), args.out);
const outDir = path.dirname(outAbs) === process.cwd() ? path.join(process.cwd(), 'shots') : path.dirname(outAbs);
const outBase = path.basename(outAbs);
fs.mkdirSync(outDir, { recursive: true });

let u;
try { u = new URL(args.url); } catch { die(`--url 不是合法 URL: ${args.url}`); }
const isLocal = ['localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]'].includes(u.hostname);
const servePort = args.port || Number(u.port || (u.protocol === 'https:' ? 443 : 80));

let server = null;
let chrome = null;
let cdp = null;
let profileDir = null;
let cleaned = false;
const keys = args.keys ? parseKeys(args.keys) : [];
const sink = new ErrorSink();

const result = {
  ok: false,
  url: args.url,
  viewport: { w: args.w, h: args.h },
  ready: null,
  shots: [],
  keys: [],
  fps: null,
  eval: null,
  errors: [],
  serve: null,
  elapsedMs: 0,
  exit: 0,
  notes: [],
  phase: [],
};
const mark = (name) => result.phase.push({ name, atMs: now() - t0 });

function cleanup() {
  if (cleaned) return;
  cleaned = true;
  try { cdp?.close(); } catch { /* ignore */ }
  if (chrome && chrome.pid) {
    // detached → 自成进程组，负号一次带走整棵树（renderer/gpu/zygote）
    try { process.kill(-chrome.pid, 'SIGKILL'); }
    catch { try { chrome.kill('SIGKILL'); } catch { /* 已经死了 */ } }
  }
  if (server && server.pid) {
    try { process.kill(-server.pid, 'SIGKILL'); }
    catch { try { server.kill('SIGKILL'); } catch { /* 已经死了 */ } }
  }
  if (profileDir && !args.keep) {
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch { /* 下一轮 /tmp 自己清 */ }
  }
}

process.on('exit', cleanup);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => { cleanup(); process.exit(sig === 'SIGINT' ? 130 : 143); });
}

async function main() {
  /* 1. 可选：起静态服务 */
  if (isLocal && (args.serve || !(await isListening(servePort)))) {
    const alive = await isListening(servePort);
    if (alive) {
      result.serve = { started: false, port: servePort, reason: 'port already listening' };
      LOG(`serve   ${servePort} 已在监听，复用`);
    } else {
      if (!args.serve) {
        die(`127.0.0.1:${servePort} 没有服务在跑。加上 --serve 让工具自己起 python3 -m http.server，或先手动起服务。`);
      }
      const root = args.root
        ? path.resolve(process.cwd(), args.root)
        : (fs.existsSync(path.join(REPO, 'index.html')) ? REPO : process.cwd());
      if (!fs.existsSync(root)) die(`--root ${root} 不存在`);
      server = spawn('python3', ['-m', 'http.server', String(servePort), '--bind', '127.0.0.1'], {
        cwd: root,
        detached: true,
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      server.stderr.on('data', () => { /* python 的日志不用转出来 */ });
      server.on('error', (e) => die(`起 python3 -m http.server 失败: ${e.message}`));
      const up = await waitUntil(() => isListening(servePort), 5000, 100);
      if (!up) die(`python3 -m http.server 在 ${servePort} 起不来`);
      result.serve = { started: true, port: servePort, root };
      LOG(`serve   python3 -m http.server ${servePort}  (root ${root})`);
    }
  }

  /* 2. Chrome */
  const found = findChrome();
  if (!found) die('找不到 Chrome。设 CHROME_PATH，或装 playwright chromium。');
  const port = await freePort();
  profileDir = path.join('/tmp', `aetheria-qa-${rand()}`);
  fs.mkdirSync(profileDir, { recursive: true });
  const chromeArgs = [
    '--headless=new',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    `--remote-debugging-port=${port}`,
    `--window-size=${args.w},${args.h}`,
    '--hide-scrollbars',
    '--mute-audio',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-features=CalculateNativeWinOcclusion,Translate,MediaRouter',
    '--autoplay-policy=no-user-gesture-required',
    `--user-data-dir=${profileDir}`,
    'about:blank',
  ];
  const miss = missingLibs(found.bin);
  const libDir = libDirFor(miss);
  const env = { ...process.env };
  if (libDir) {
    env.LD_LIBRARY_PATH = env.LD_LIBRARY_PATH ? `${libDir}:${env.LD_LIBRARY_PATH}` : libDir;
  }
  const stillMissing = (miss || []).filter((m) => !libDir || !fs.existsSync(path.join(libDir, m)));
  if (stillMissing.length && miss) {
    die(`Chrome 缺动态库: ${stillMissing.join(', ')}\n  这台机器没有，装包属于系统改动（需 YG 授权）。\n  也可用 CHROME_LIBS=<含这些 .so 的目录> 指给我。`);
  }
  if (libDir && miss && miss.length) result.notes.push(`LD_LIBRARY_PATH 补了 ${miss.length} 个缺失库：${libDir}`);

  chrome = spawn(found.bin, chromeArgs, { detached: true, stdio: ['ignore', 'pipe', 'pipe'], env });
  let chromeStderr = '';
  chrome.stderr.on('data', (b) => { if (chromeStderr.length < 8000) chromeStderr += b.toString('utf8'); });
  chrome.on('exit', (code, sig) => {
    if (!cleaned && code !== 0) {
      errOut(`[qa] Chrome 提前退出 code=${code} sig=${sig}\n${chromeStderr.split('\n').slice(-6).join('\n')}`);
    }
  });
  result.chrome = { bin: found.bin, kind: found.kind, port };
  mark('chrome');
  if (!args.json) LOG(`chrome  ${found.bin}\n        port ${port}  profile ${profileDir}`);

  const ver = await waitUntil(async () => {
    const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1200) });
    if (!r.ok) return null;
    return r.json();
  }, 15000, 120);
  if (!ver) {
    die(`Chrome 的 DevTools 端点没起来（port ${port}）。stderr:\n${chromeStderr.split('\n').slice(-10).join('\n')}`);
  }
  mark('devtools');
  if (!args.json) LOG(`browser ${ver.Browser}`);

  /* 3. 连 CDP，拿 page target */
  cdp = new CDP(ver.webSocketDebuggerUrl);
  await cdp.connect(10000);
  sink.attach(cdp); // 先挂监听，再导航 —— 加载期的报错一条都不能漏

  let pageSession;
  const targets = await cdp.send('Target.getTargets');
  const page = (targets.targetInfos || []).find((t) => t.type === 'page');
  if (page) {
    pageSession = (await cdp.send('Target.attachToTarget', { targetId: page.targetId, flatten: true })).sessionId;
  } else {
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    pageSession = (await cdp.send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
  }
  const S = { sessionId: pageSession };
  const send = (m, p = {}, opt = {}) => cdp.send(m, p, { ...S, ...opt });
  const evaluate = (expression, extra = {}, timeout = 20000) =>
    send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, ...extra }, { timeout });

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Page.bringToFront').catch(() => {});
  // headless 里 document.hasFocus() 常为 false，游戏若判失焦会停 rAF；强制当成聚焦
  await send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
  await send('Emulation.setDeviceMetricsOverride', {
    width: args.w, height: args.h, deviceScaleFactor: 1, mobile: false,
  }).catch(() => {});
  await send('Input.setIgnoreInputEvents', { ignore: false }).catch(() => {});
  mark('cdp');

  /* 4. 导航 + 等 load */
  const navStart = now();
  const loadP = cdp.once('Page.loadEventFired', args.timeout);
  const navRes = await send('Page.navigate', { url: args.url }, { timeout: args.timeout });
  if (navRes.errorText) result.notes.push(`Page.navigate: ${navRes.errorText}`);
  const loadFired = await loadP;
  const loadMs = now() - navStart;
  mark('load');
  if (!loadFired) result.notes.push(`loadEventFired 在 ${args.timeout}ms 内没到`);

  /* 5. 就绪门禁：readyState complete + canvas 非 0（上限 max(5000, --ready)） */
  const probeExpr = `(() => {
    const c = document.querySelector('canvas');
    let gl = null, renderer = null;
    try { gl = c && (c.getContext('webgl2') || c.getContext('webgl')); } catch (e) { gl = null; }
    if (gl) {
      try {
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
      } catch (e) { renderer = 'unknown'; }
    }
    const r = c ? c.getBoundingClientRect() : null;
    return JSON.stringify({
      ready: document.readyState,
      innerW: innerWidth, innerH: innerHeight, dpr: devicePixelRatio,
      scrollW: document.documentElement.scrollWidth,
      canvas: c ? { id: c.id || '', w: c.width, h: c.height, cw: Math.round(r.width), ch: Math.round(r.height) } : null,
      webgl: !!gl, renderer: renderer,
      errors: (window.__errors || []).length
    });
  })()`;

  const readyDeadline = Math.max(5000, args.ready);
  // 软渲染下一帧可能几秒，探针超时必须大于帧时，否则永远判「阻塞」
  const probeTimeout = Math.max(700, Math.min(12000, Math.round(readyDeadline / 8)));
  let lastProbe = null;
  let probeTimeouts = 0;
  let probe = await waitUntil(async () => {
    let r;
    try { r = await evaluate(probeExpr, {}, probeTimeout); }
    catch (e) { probeTimeouts++; return null; }
    if (!r || r.exceptionDetails) return null;
    let info;
    try { info = JSON.parse(r.result.value); } catch { return null; }
    lastProbe = info;
    const canvasOk = info.canvas && info.canvas.w > 0 && info.canvas.h > 0;
    if (info.ready === 'complete' && canvasOk) return { info, at: now() };
    if (now() - navStart > readyDeadline) return { info, at: now(), failed: true };
    return null;
  }, readyDeadline + 1500, 100);
  if (!probe && !lastProbe) {
    // 一次都没探到：再用长超时捞一发，报告里至少要留下真实的 readyState / canvas
    try {
      const r = await evaluate(probeExpr, {}, 10000);
      if (r?.result?.value) lastProbe = JSON.parse(r.result.value);
    } catch { /* 实在拿不到就写 probe failed */ }
  }
  if (!probe && lastProbe) probe = { info: lastProbe, at: now(), failed: true };

  const readyInfo = probe?.info || null;
  mark('ready');
  result.ready = {
    ok: !!(readyInfo && readyInfo.ready === 'complete' && readyInfo.canvas && readyInfo.canvas.w > 0 && readyInfo.canvas.h > 0),
    readyState: readyInfo?.ready ?? '(probe failed)',
    canvas: readyInfo?.canvas ?? null,
    webgl: !!readyInfo?.webgl,
    renderer: readyInfo?.renderer ?? null,
    innerW: readyInfo?.innerW ?? null,
    innerH: readyInfo?.innerH ?? null,
    scrollW: readyInfo?.scrollW ?? null,
    loadMs,
    readyMs: probe ? probe.at - navStart : null,
  };
  if (!args.json) {
    const c = result.ready.canvas;
    LOG(`load    ${loadMs}ms   readyState=${result.ready.readyState}   canvas=${c ? `${c.w}x${c.h} (css ${c.cw}x${c.ch})` : 'null'}`);
    if (result.ready.renderer) LOG(`webgl   ${String(result.ready.renderer).slice(0, 120)}`);
    if (result.ready.innerW && result.ready.innerW !== args.w) {
      result.notes.push(`视口漂移：请求 ${args.w} 实际 innerWidth=${result.ready.innerW}（headless 已知坑，以页面内探针为准）`);
    }
  }

  if (!result.ready.ok) {
    // 就绪失败：截图存档，然后按失败收尾
    const f = path.join(outDir, `${outBase}-fail.png`);
    const b64 = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, { timeout: 12000 })
      .then((r) => r.data).catch(() => null);
    if (b64) { fs.writeFileSync(f, Buffer.from(b64, 'base64')); result.shots.push({ kind: 'fail', file: f, bytes: fs.statSync(f).size }); }
    const canvasPx = args.w * args.h;
    const why = !result.ready.canvas
      ? `探针始终没返回（${probeTimeouts} 次超时，主线程被渲染阻塞；readyState=${result.ready.readyState}）`
        + (canvasPx > 700000 ? `。${args.w}×${args.h} 的软渲染每帧太久，换 --w 1024 --h 576 再试` : '')
      : (result.ready.canvas.w === 0 || result.ready.canvas.h === 0)
        ? 'canvas 尺寸为 0'
        : `readyState 在 ${readyDeadline}ms 内没到 complete（实际 ${result.ready.readyState}）`;
    result.ready.reason = why;
    sink.add({
      kind: 'readiness',
      level: 'error',
      text: `页面未就绪：${why}`,
      url: args.url, line: null, col: null, stack: [],
    });
    result.ready.failShot = b64 ? f : null;
    if (!args.json) LOG(`FAIL    ${result.ready.reason}${b64 ? `，已存档 ${disp(f)}` : ''}`);
    return finish();
  }

  /* 6. 时间轴 origin */
  const origin = now() + args.wait;
  if (args.wait > 0 && !args.json) LOG(`wait    ${args.wait}ms 静置后开始时间轴`);

  const at = (ms) => sleep(Math.max(0, origin + ms - now()));

  /* 7. 截图与按键并发跑（同一个 origin，截图才能抓到按键中的状态） */
  const shotJobs = args.shots.map(async (ms) => {
    await at(ms);
    const late = now() - (origin + ms);
    const file = path.join(outDir, `${outBase}-${ms}.png`);
    try {
      const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, { timeout: 25000 });
      fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
      const bytes = fs.statSync(file).size;
      result.shots.push({ kind: 'timeline', ms, file, bytes, lateMs: late });
      if (!args.json) LOG(`shot    +${ms}ms → ${disp(file)}  ${bytes} B${late > 50 ? `  (晚 ${late}ms，主线程卡住)` : ''}`);
    } catch (e) {
      sink.add({ kind: 'screenshot', level: 'error', text: `截图 ${ms}ms 失败: ${e.message}`, url: args.url, line: null, col: null, stack: [] });
    }
  });

  let cursor = { x: Math.round(args.w / 2), y: Math.round(args.h / 2) };
  const keyJobs = (async () => {
    await sleep(Math.max(0, origin - now())); // 和截图共用同一个 origin
    for (const k of keys) {
      const start = now();
      try {
        if (k.type === 'key') {
          const base = {
            code: k.info.code, key: k.info.key, windowsVirtualKeyCode: k.info.vk,
            nativeVirtualKeyCode: k.info.vk, modifiers: k.info.modifiers || 0,
          };
          await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base, ...(k.info.text ? { text: k.info.text, unmodifiedText: k.info.text } : {}) });
          await sleep(k.hold);
          await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
        } else if (k.type === 'mouseleft') {
          const p = cursor;
          await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', buttons: 1, clickCount: 1 });
          await sleep(k.hold);
          await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', buttons: 0, clickCount: 1 });
        } else if (k.type === 'mousemove') {
          cursor.x = Math.max(1, Math.min(args.w - 2, cursor.x + k.dx));
          cursor.y = Math.max(1, Math.min(args.h - 2, cursor.y + k.dy));
          await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cursor.x, y: cursor.y, button: 'none', buttons: 0 });
        }
        result.keys.push({ label: k.label, atMs: start - origin, ok: true });
        if (!args.json) LOG(`key     +${start - origin}ms  ${k.label}`);
      } catch (e) {
        result.keys.push({ label: k.label, atMs: start - origin, ok: false, error: e.message });
        sink.add({ kind: 'input', level: 'error', text: `输入 ${k.label} 失败: ${e.message}`, url: args.url, line: null, col: null, stack: [] });
      }
      if (k.delay) await sleep(k.delay);
    }
  })();

  await Promise.all([Promise.all(shotJobs), keyJobs]);
  mark('timeline');

  /* 8. FPS 采样 */
  if (args.fps) {
    const sample = await evaluate(`(async () => {
      const N = 3000, t0 = performance.now(), d = [];
      await new Promise((res) => {
        let last = performance.now();
        const step = (now) => { d.push(now - last); last = now; (now - t0 < N) ? requestAnimationFrame(step) : res(); };
        requestAnimationFrame(step);
      });
      const dur = performance.now() - t0, x = d.slice(1);
      if (!x.length) return JSON.stringify({ frames: 0, durationMs: Math.round(dur) });
      const sum = x.reduce((a, b) => a + b, 0), mean = sum / x.length;
      const sorted = [...x].sort((a, b) => a - b);
      return JSON.stringify({
        frames: x.length,
        durationMs: Math.round(dur),
        fps: +(1000 / mean).toFixed(1),
        worstFrameMs: +Math.max(...x).toFixed(1),
        p95FrameMs: +sorted[Math.floor((sorted.length - 1) * 0.95)].toFixed(1),
        fpsMin: +(1000 / Math.max(...x)).toFixed(1),
      });
    })()`);
    if (sample?.exceptionDetails) {
      sink.add({ kind: 'fps', level: 'error', text: 'FPS 采样抛异常: ' + (sample.exceptionDetails.exception?.description || sample.exceptionDetails.text), url: args.url, line: null, col: null, stack: [] });
    } else {
      try { result.fps = JSON.parse(sample.result.value); } catch { result.fps = { raw: sample?.result?.value }; }
      if (!args.json && result.fps) {
        LOG(`fps     avg ${result.fps.fps}  worst ${result.fps.worstFrameMs}ms  p95 ${result.fps.p95FrameMs}ms  frames ${result.fps.frames}/3s`);
        LOG('        （headless + swiftshader 软渲染，只作相对参考，不代表真机帧率）');
      }
    }
  }

  mark('fps');

  /* 9. --eval */
  if (args.eval) {
    let r = await evaluate(args.eval);
    if (r?.exceptionDetails && /SyntaxError/.test(r.exceptionDetails.text || '') && !/ReferenceError|TypeError/.test(r.exceptionDetails.text || '')) {
      r = await evaluate(`(async () => { ${args.eval} })()`);
    }
    if (r?.exceptionDetails) {
      const d = r.exceptionDetails;
      const text = (d.exception?.description || d.text || 'eval 抛异常').split('\n')[0];
      sink.add({ kind: 'eval', level: 'error', text, detail: d.exception?.description, url: d.url || args.url, line: d.lineNumber >= 0 ? d.lineNumber + 1 : null, col: d.columnNumber >= 0 ? d.columnNumber + 1 : null, stack: frameInfo(d.stackTrace).stack });
      result.eval = { ok: false, error: text };
      if (!args.json) LOG(`eval    ✗ ${text}`);
    } else {
      const v = r?.result;
      let out;
      if (v?.type === 'undefined') out = 'undefined';
      else if (v && 'value' in v && (v.type === 'string' || v.type === 'number' || v.type === 'boolean' || v.value === null)) out = typeof v.value === 'string' ? v.value : JSON.stringify(v.value);
      else out = JSON.stringify(v?.value ?? v, null, 2);
      const full = String(out);
      result.eval = { ok: true, value: full.length > 4000 ? full.slice(0, 4000) + `\n… (截断，原长 ${full.length})` : full, truncated: full.length > 4000 };
      if (!args.json) LOG(`eval    ${result.eval.value}`);
    }
  }

  mark('eval');

  /* 10. 收 window.__errors */
  try {
    const r = await evaluate(`JSON.stringify(window.__errors || [])`);
    const arr = JSON.parse(r.result.value || '[]');
    for (const e of arr) {
      sink.add({ kind: 'window.__errors', level: 'error', text: String(e).slice(0, 2000), url: args.url, line: null, col: null, stack: [] });
    }
    result.pageErrors = arr.length;
  } catch (e) {
    result.notes.push('读 window.__errors 失败: ' + e.message);
  }

  return finish();
}

function finish() {
  // 过滤
  const ignoreRes = args.ignore.map((p) => {
    try { return new RegExp(p); } catch { return null; }
  }).filter(Boolean);
  const kept = sink.items.filter((e) => {
    if (args.ignoreWarn && e.level === 'warning') return false;
    if (ignoreRes.some((re) => re.test(e.text) || re.test(e.url || ''))) return false;
    return true;
  });
  result.errors = kept;
  result.errorCount = kept.reduce((a, e) => a + e.count, 0);
  result.ok = kept.length === 0 && result.ready?.ok !== false;
  result.elapsedMs = now() - t0;
  result.exit = result.ok ? 0 : 1;
  if (sink.capped) result.notes.push('错误超过 300 条，后面的没进报告（前面的已足以判失败）');

  writeReport();

  if (!args.json) {
    if (!result.ok) {
      LOG(`FAIL    ${kept.length} 类 / ${result.errorCount} 条错误${args.report ? `，详情 ${args.report}` : ''}`);
      for (const e of kept.slice(0, 8)) {
        const loc = e.url ? `${e.url}${e.line ? ':' + e.line : ''}` : '(no url)';
        LOG(`  ${e.count > 1 ? `x${e.count} ` : ''}[${e.kind}] ${String(e.text).split('\n')[0]}  @ ${loc}`);
      }
      if (kept.length > 8) LOG(`  … 还有 ${kept.length - 8} 类`);
    } else {
      LOG(`PASS    ${result.shots.filter((s) => s.kind === 'timeline').length} 张截图，0 错误，${result.elapsedMs}ms`);
    }
  } else {
    out(JSON.stringify({
      ok: result.ok,
      url: result.url,
      viewport: result.viewport,
      ready: result.ready,
      shots: result.shots.map((s) => ({ ms: s.ms ?? s.kind, file: s.file, bytes: s.bytes })),
      fps: result.fps,
      eval: result.eval,
      errors: result.errors.map((e) => ({ kind: e.kind, level: e.level, text: e.text, url: e.url, line: e.line, count: e.count })),
      errorCount: result.errorCount,
      elapsedMs: result.elapsedMs,
      notes: result.notes,
      phase: result.phase,
    }));
  }
  if (!args.json && result.phase.length) {
    const p = result.phase.map((x) => `${x.name} ${x.atMs}ms`).join(' · ');
    if (process.env.QA_VERBOSE) LOG(`phase   ${p}`);
  }
  // chrome / python 的 stdio 管道会吊住事件循环，必须显式收尾再退
  cleanup();
  process.exit(result.exit);
}

function writeReport() {
  if (!args.report) return;
  const file = path.isAbsolute(args.report) ? args.report : path.resolve(process.cwd(), args.report);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const L = [];
    const stamp = new Date().toISOString().replace('T', ' ').slice(0, 19);
    L.push('# QA 运行报告（工具自动生成 · 勿手改）');
    L.push('');
    L.push(`- 时间：${stamp}（本机时区）`);
    L.push(`- URL：\`${args.url}\``);
    L.push(`- 视口：${args.w}×${args.h}（DPR 1）${result.ready?.innerW ? ` · 页面内 innerWidth=${result.ready.innerW}` : ''}`);
    L.push(`- 结果：**${result.ok ? 'PASS' : 'FAIL'}** · 退出码 ${result.exit} · 耗时 ${result.elapsedMs}ms`);
    L.push(`- Chrome：\`${result.chrome?.bin || '?'}\` · 端口 ${result.chrome?.port || '?'}${result.serve?.started ? ` · 自起服务 :${result.serve.port}` : ''}`);
    if (result.ready) {
      const c = result.ready.canvas;
      L.push(`- 就绪：readyState=${result.ready.readyState} · load ${result.ready.loadMs}ms · canvas ${c ? `${c.w}×${c.h}` : 'null'} · webgl=${result.ready.webgl}`);
      if (result.ready.renderer) L.push(`- 渲染器：${result.ready.renderer}`);
      if (result.ready.readyMs != null) L.push(`- 实际就绪耗时：${result.ready.readyMs}ms${result.ready.readyMs > 5000 ? '（>5s：首屏慢/主线程阻塞，按要求记失败）' : ''}`);
      if (result.ready.reason) L.push(`- 失败原因：${result.ready.reason}`);
    }
    if (result.fps) {
      L.push(`- FPS：avg ${result.fps.fps} · p95 ${result.fps.p95FrameMs}ms · worst ${result.fps.worstFrameMs}ms · ${result.fps.frames} 帧/3s —— **headless swiftshader 软渲染，只能做相对比较，不等于真机帧率**`);
    }
    if (result.eval) {
      L.push('');
      L.push('## --eval');
      L.push('');
      L.push('```json');
      L.push(String(result.eval.ok ? result.eval.value : result.eval.error).slice(0, 4000));
      L.push('```');
    }
    L.push('');
    L.push(`## 错误（${result.errors.length} 类 / ${result.errorCount} 条）`);
    L.push('');
    if (!result.errors.length) {
      L.push('无。加载期无 exception、无 error/warning 日志、`window.__errors` 为空。');
    } else {
      L.push('| # | 类型 | 次数 | 位置 | 原文 |');
      L.push('|---|---|---|---|---|');
      result.errors.forEach((e, i) => {
        const loc = e.url ? `${e.url}${e.line ? ':' + e.line : ''}` : '—';
        L.push(`| ${i + 1} | ${e.kind}${e.level === 'warning' ? ' (warn)' : ''} | ${e.count} | \`${loc}\` | ${String(e.text).split('\n')[0].replace(/\|/g, '\\|').slice(0, 300)} |`);
      });
      L.push('');
      result.errors.forEach((e, i) => {
        L.push(`### ${i + 1}. [${e.kind}]${e.count > 1 ? ` ×${e.count}` : ''} ${String(e.text).split('\n')[0].slice(0, 200)}`);
        L.push('');
        if (e.url) L.push(`- sourceURL：\`${e.url}${e.line ? ':' + e.line + (e.col ? ':' + e.col : '') : ''}\``);
        if (e.source) L.push(`- 来源：${e.source}`);
        L.push('- 原文：');
        L.push('```');
        L.push(String(e.detail || e.text).slice(0, 1600));
        L.push('```');
        if (e.stack?.length) {
          L.push('- stack 首行 / 完整帧：');
          L.push('```');
          L.push(e.stack.slice(0, 8).join('\n'));
          L.push('```');
        }
        L.push('');
      });
    }
    if (result.shots.length) {
      L.push('## 截图');
      L.push('');
      for (const s of result.shots) {
        L.push(`- \`${path.relative(REPO, s.file)}\` ${s.kind === 'fail' ? '(就绪失败存档)' : `+${s.ms}ms`} · ${s.bytes} B${s.lateMs > 50 ? ` · 晚 ${s.lateMs}ms` : ''}`);
      }
      L.push('');
    }
    if (result.keys.length) {
      L.push('## 输入');
      L.push('');
      for (const k of result.keys) L.push(`- +${k.atMs}ms \`${k.label}\` ${k.ok ? 'ok' : '失败: ' + k.error}`);
      L.push('');
    }
    if (result.phase.length) {
      L.push('## 耗时');
      L.push('');
      L.push(result.phase.map((x) => `${x.name} ${x.atMs}ms`).join(' · '));
      L.push('');
    }
    if (result.notes.length) {
      L.push('## 备注');
      L.push('');
      for (const n of result.notes) L.push(`- ${n}`);
      L.push('');
    }
    fs.writeFileSync(file, L.join('\n'), 'utf8');
  } catch (e) {
    errOut('[qa] 写报告失败: ' + e.message);
  }
}

main().catch((e) => {
  errOut('[qa] 未捕获错误: ' + (e?.stack || e));
  cleanup();
  process.exit(2);
});

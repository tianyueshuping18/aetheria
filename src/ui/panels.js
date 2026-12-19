import * as THREE from 'three';
import { drawFullMap } from './minimap.js';
import { portraitCanvas, drawPortrait } from './portrait.js';
import { CHARACTERS, ELEMENT_CN, WEAPON_CN } from '../data/characters.js';
import { ELEMENT_COLORS } from '../entities/character.js';
import { bus } from '../core/bus.js';
import { clamp, easeOutCubic, smoothstep } from '../core/utils.js';

const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
const fnum = (n) => Math.round(n).toLocaleString('en-US');

const WEAPONS_3 = [
  { name: '猎弓', type: 'bow' }, { name: '铁影阔剑', type: 'claymore' }, { name: '鸦羽弓', type: 'bow' },
  { name: '翡玉法球', type: 'catalyst' }, { name: '白铁大剑', type: 'claymore' }, { name: '冷刃', type: 'sword' },
  { name: '黑缨枪', type: 'polearm' }, { name: '黎明神剑', type: 'sword' },
];

export class UIManager {
  constructor(game) {
    this.game = game;
    this.root = document.getElementById('ui');
    this.current = null;
    this.el = null;
    this.wishes = 24;
    this.pity = 0;
    this.history = [];
    this.unlocked = new Set(game.player.party.map(p => p.def.id));
    this.dialogState = null;
    this._time = 0;
  }

  /* ── 开关 ─────────────────────────────────────────── */
  toggle(name) {
    if (this.current === name) { this.close(); return; }
    this.close();
    if (name === 'map') this.openMap();
    else if (name === 'gacha') this.openGacha();
    else if (name === 'help') this.openHelp();
    else if (name === 'audio') this.openAudioQuick();
    if (this.current) this.game.paused = true;
  }

  close() {
    if (this.el) { this.el.remove(); this.el = null; }
    this.current = null;
    this.dialogState = null;
    this.game.paused = false;
  }

  escape() {
    if (this.current) this.close();
  }

  _mount(name, cls) {
    const wrap = el('div', 'ui-root ' + (cls || ''));
    wrap.dataset.panel = name;
    this.root.appendChild(wrap);
    this.el = wrap;
    this.current = name;
    return wrap;
  }

  /* ── 地图 ─────────────────────────────────────────── */
  openMap() {
    const w = this._mount('map');
    const scrim = el('div', 'scrim'); w.appendChild(scrim);
    const wrap = el('div', 'mapwrap');
    const panel = el('div', 'paper map-panel');
    panel.innerHTML = `
      <div class="map-head">
        <div><h2>提 瓦 特 大 陆</h2><div style="font-size:11px;letter-spacing:.3em;color:#8a6a33;margin-top:4px">AETHERIA · 探索度 <b id="map-pct">0%</b></div></div>
        <button class="x-btn" data-close>✕</button>
      </div>
      <div class="hr"></div>
      <div class="map-body"><canvas id="map-canvas"></canvas></div>
      <div class="map-legend">
        <span><i style="background:#8fe0ff"></i>传送锚点（点击传送）</span>
        <span><i style="background:#ffd479"></i>宝箱</span>
        <span><i style="background:#ff6a5a"></i>强敌</span>
        <span><i style="background:#fff"></i>当前位置</span>
      </div>`;
    wrap.appendChild(panel);
    w.appendChild(wrap);
    panel.querySelector('[data-close]').onclick = () => this.close();

    requestAnimationFrame(() => {
      const cv = panel.querySelector('#map-canvas');
      const rect = cv.getBoundingClientRect();
      cv.width = Math.round(rect.width * Math.min(2, devicePixelRatio || 1));
      cv.height = Math.round(rect.height * Math.min(2, devicePixelRatio || 1));
      const ctx = cv.getContext('2d');
      const draw = () => {
        drawFullMap(ctx, this.game.mapCanvas, this.game, cv.width, cv.height);
      };
      draw();
      this._mapDraw = draw;
      const pct = panel.querySelector('#map-pct');
      if (pct) pct.textContent = Math.round((this.game.props?.explored() || 0) * 100) + '%';
      cv.onclick = (ev) => {
        const r = cv.getBoundingClientRect();
        const x = (ev.clientX - r.left) / r.width;
        const y = (ev.clientY - r.top) / r.height;
        const wx = (x - 0.5) * 720, wz = (y - 0.5) * 720;
        const wp = (this.game.props?.waypoints || []).filter(p => p.active);
        let best = null, bd = 40;
        for (const p of wp) {
          const d = Math.hypot(p.pos.x - wx, p.pos.z - wz);
          if (d < bd) { bd = d; best = p; }
        }
        if (best) {
          this.game.teleportTo(best.pos);
          this.close();
        }
      };
    });
  }

  /* ── 抽卡 ─────────────────────────────────────────── */
  openGacha() {
    const w = this._mount('gacha', 'gacha');
    const bg = el('div', 'gacha-bg'); w.appendChild(bg);
    const stars = el('div', 'stars');
    for (let i = 0; i < 90; i++) {
      const s = el('i', 'star');
      s.style.left = Math.random() * 100 + '%';
      s.style.top = Math.random() * 100 + '%';
      s.style.animationDelay = (Math.random() * 3).toFixed(2) + 's';
      s.style.opacity = 0.2 + Math.random() * 0.7;
      stars.appendChild(s);
    }
    w.appendChild(stars);

    const top = el('div', 'gacha-top');
    top.innerHTML = `
      <div>
        <div class="gacha-title">祈 愿</div>
        <div class="gacha-sub">WISH · 命运的星轨</div>
      </div>
      <div class="pity">相遇之缘 <b id="g-wishes">${this.wishes}</b><br>距保底 <b id="g-pity">${60 - this.pity}</b> 抽</div>`;
    w.appendChild(top);
    const closeBtn = el('button', 'x-btn', '✕');
    closeBtn.style.cssText = 'position:absolute;right:26px;top:78px;color:#f0d7a0;border-color:rgba(240,215,160,.4);z-index:9';
    closeBtn.onclick = () => this.close();
    w.appendChild(closeBtn);

    // 本期展示位
    const feature = CHARACTERS.filter(c => c.rarity === 5)[1] || CHARACTERS[0];
    const showcase = el('div', 'gacha-showcase');
    const fcv = document.createElement('canvas');
    fcv.width = 420; fcv.height = 560;
    drawPortrait(fcv.getContext('2d'), 420, 560, feature);
    showcase.appendChild(fcv);
    const badge = el('div', 'showcase-badge', `<b>${feature.name}</b><span>${ELEMENT_CN[feature.element]} · ${feature.title}</span>
      <em>五星概率 UP</em>`);
    showcase.appendChild(badge);
    w.appendChild(showcase);

    const stage = el('div', 'gacha-stage'); w.appendChild(stage);
    const beam = el('div', 'stage-beam'); stage.appendChild(beam);
    const cards = el('div', 'cards'); stage.appendChild(cards);

    const btns = el('div', 'gacha-btns');
    btns.innerHTML = `
      <button class="wishbtn" data-pull="1"><div class="w1">祈 愿 ×1</div><div class="w2">1 相遇之缘</div></button>
      <button class="wishbtn" data-pull="10"><div class="w1">祈 愿 ×10</div><div class="w2">10 相遇之缘 · 必出四星</div></button>`;
    w.appendChild(btns);
    for (const b of btns.querySelectorAll('[data-pull]')) {
      b.onclick = () => this.doPull(Number(b.dataset.pull), cards, beam);
    }
    this._updateGachaHud();
  }

  _updateGachaHud() {
    const w = document.getElementById('g-wishes');
    const p = document.getElementById('g-pity');
    if (w) w.textContent = this.wishes;
    if (p) p.textContent = Math.max(1, 60 - this.pity);
    for (const b of this.el?.querySelectorAll('[data-pull]') || []) {
      const n = Number(b.dataset.pull);
      b.classList.toggle('dis', this.wishes < n);
    }
  }

  _roll() {
    this.pity++;
    let rarity;
    if (this.pity >= 60) rarity = 5;
    else {
      const r = Math.random();
      if (r < 0.016) rarity = 5;
      else if (r < 0.016 + 0.13) rarity = 4;
      else rarity = 3;
    }
    if (rarity === 5) this.pity = 0;
    if (rarity === 3) return { kind: 'weapon', rarity: 3, ...WEAPONS_3[Math.floor(Math.random() * WEAPONS_3.length)] };
    const pool = CHARACTERS.filter(c => c.rarity === rarity);
    const def = pool[Math.floor(Math.random() * pool.length)] || CHARACTERS[0];
    return { kind: 'char', rarity, def };
  }

  doPull(count, cardsEl, beam) {
    if (this.wishes < count) return;
    this.wishes -= count;
    const results = [];
    for (let i = 0; i < count; i++) results.push(this._roll());
    // 十连保底
    if (count === 10 && !results.some(r => r.rarity >= 4)) {
      results[results.length - 1] = { kind: 'char', rarity: 4, def: CHARACTERS.filter(c => c.rarity === 4)[Math.floor(Math.random() * 4)] };
    }
    this._updateGachaHud();
    cardsEl.innerHTML = '';
    cardsEl.opacity = 1;
    beam.classList.remove('go');
    void beam.offsetWidth;
    beam.classList.add('go');
    bus.emit('audio', { name: 'levelup', volume: 0.8 });

    const has5 = results.some(r => r.rarity === 5);
    if (has5) setTimeout(() => bus.emit('audio', { name: 'chest', volume: 0.9 }), 700);

    results.forEach((r, i) => {
      const card = el('div', 'card r' + r.rarity);
      card.style.animationDelay = (0.28 + i * 0.085) + 's';
      const art = el('div', 'card-art');
      const cv = document.createElement('canvas');
      cv.width = 220; cv.height = 315;
      if (r.kind === 'char') drawPortrait(cv.getContext('2d'), 220, 315, r.def);
      else drawWeaponCard(cv.getContext('2d'), 220, 315, r);
      art.appendChild(cv);
      const glow = el('div', 'card-glow');
      glow.style.setProperty('--c', r.kind === 'char' ? ELEMENT_COLORS[r.def.element] : '#9fc0ff');
      art.appendChild(glow);
      card.appendChild(art);
      const isNew = r.kind === 'char' && !this.unlocked.has(r.def.id);
      if (isNew) card.appendChild(el('div', 'new', 'NEW'));
      const foot = el('div', 'card-foot');
      const name = r.kind === 'char' ? r.def.name : r.name;
      const sub = r.kind === 'char' ? WEAPON_CN[r.def.weapon] : WEAPON_CN[r.type];
      foot.innerHTML = `<div><div class="card-name">${name}</div><div style="font-size:9px;opacity:.55;letter-spacing:.1em">${sub}</div></div>
        <div class="card-stars">${'★'.repeat(r.rarity)}</div>`;
      card.appendChild(foot);
      cardsEl.appendChild(card);
      if (isNew) this.unlocked.add(r.def.id);
      this.history.push(r);
    });
    if (has5) setTimeout(() => this.game.hud?.banner('五 星 降 临', '命运的星轨为你偏转'), 620);
  }

  /* ── 帮助 / 设置 ──────────────────────────────────── */
  openHelp() {
    const w = this._mount('help');
    const scrim = el('div', 'scrim'); w.appendChild(scrim);
    const wrap = el('div', 'mapwrap');
    const panel = el('div', 'paper help');
    panel.innerHTML = `
      <button class="x-btn" data-close>✕</button>
      <h2>操 作 与 设 置</h2>
      <div class="sub">AETHERIA · 一个跑在浏览器里的开放世界</div>
      <div class="keys">
        <div><span>移动</span><kbd>W A S D</kbd></div>
        <div><span>冲刺（消耗体力）</span><kbd>Shift</kbd></div>
        <div><span>跳跃 / 滑翔（空中长按）</span><kbd>Space</kbd></div>
        <div><span>普通攻击（可连击）</span><kbd>鼠标左键</kbd></div>
        <div><span>元素战技</span><kbd>E</kbd></div>
        <div><span>元素爆发</span><kbd>Q</kbd></div>
        <div><span>切换角色</span><kbd>1 2 3 4</kbd></div>
        <div><span>交互 / 开箱</span><kbd>F</kbd></div>
        <div><span>地图</span><kbd>M</kbd></div>
        <div><span>祈愿</span><kbd>G</kbd></div>
        <div><span>转动镜头</span><kbd>鼠标右键拖动</kbd></div>
        <div><span>缩放</span><kbd>滚轮</kbd></div>
      </div>
      <div class="hr"></div>
      <div class="meter"><span style="width:80px">音乐音量</span><input type="range" min="0" max="100" value="70" data-vol="music"><b data-v="music">70</b></div>
      <div class="meter"><span style="width:80px">音效音量</span><input type="range" min="0" max="100" value="85" data-vol="sfx"><b data-v="sfx">85</b></div>
      <div class="note">
        · 手机端：左下摇杆移动，右下滑动转视角，右下按钮战斗。<br>
        · 体力条在冲刺、滑翔时可见；耗尽会跌落并受伤。<br>
        · 元素反应：火+水=蒸发、火+冰=融化、雷+水=感电、冰+水=冻结、风+任意=扩散、岩+任意=结晶。<br>
        · 队伍全灭会在出生点复活；宝箱给相遇之缘，可在祈愿里抽新角色。
      </div>`;
    wrap.appendChild(panel);
    w.appendChild(wrap);
    panel.querySelector('[data-close]').onclick = () => this.close();
    for (const input of panel.querySelectorAll('[data-vol]')) {
      const kind = input.dataset.vol;
      input.oninput = () => {
        const v = Number(input.value) / 100;
        panel.querySelector(`[data-v="${kind}"]`).textContent = input.value;
        this.game.audio?.setVolume?.(kind, v);
      };
    }
  }

  openAudioQuick() {
    const muted = this.game.audio?.muted;
    this.game.audio?.setMuted?.(!muted);
    this.game.hud?.toast(!muted ? '已静音' : '声音已开启');
  }

  /* ── 对话 ─────────────────────────────────────────── */
  openDialog(speaker, lines, onEnd) {
    this.close();
    this.game.paused = true;
    const w = this._mount('dialog');
    const box = el('div', 'paper dialog');
    box.innerHTML = `<div class="speaker">${speaker}</div><div class="line" id="dlg-line"></div><div class="next">点击继续</div>`;
    w.appendChild(box);
    this.dialogState = { lines, i: 0, onEnd, char: 0, text: '', box };
    this._typeLine();
    w.onclick = () => this._advanceDialog();
  }

  _typeLine() {
    const st = this.dialogState;
    if (!st) return;
    st.text = st.lines[st.i] || '';
    st.char = 0;
    st.full = st.text;
  }

  _advanceDialog() {
    const st = this.dialogState;
    if (!st) return;
    const lineEl = st.box.querySelector('#dlg-line');
    if (st.char < st.full.length) { st.char = st.full.length; lineEl.textContent = st.full; return; }
    st.i++;
    if (st.i >= st.lines.length) {
      const cb = st.onEnd;
      this.close();
      cb?.();
      return;
    }
    this._typeLine();
  }

  update(dt) {
    this._time += dt;
    if (this.dialogState) {
      const st = this.dialogState;
      const lineEl = st.box.querySelector('#dlg-line');
      if (lineEl && st.char < st.full.length) {
        st.char = Math.min(st.full.length, st.char + dt * 34);
        lineEl.textContent = st.full.slice(0, Math.floor(st.char));
      }
    }
    if (this.current === 'map' && this._mapDraw && this._time % 0.5 < dt) this._mapDraw();
  }
}

function drawWeaponCard(ctx, W, H, item) {
  ctx.clearRect(0, 0, W, H);
  const g = ctx.createRadialGradient(W / 2, H * 0.45, 0, W / 2, H * 0.5, W);
  g.addColorStop(0, '#2a3350');
  g.addColorStop(1, '#0b0e18');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  ctx.save();
  ctx.translate(W / 2, H * 0.5);
  ctx.rotate(-0.35);
  ctx.fillStyle = '#c8ccd6';
  if (item.type === 'bow') {
    ctx.strokeStyle = '#c8ccd6'; ctx.lineWidth = 10;
    ctx.beginPath(); ctx.arc(0, 0, 78, -1.2, 1.2); ctx.stroke();
    ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(28, -72); ctx.lineTo(28, 72); ctx.stroke();
  } else if (item.type === 'catalyst') {
    ctx.beginPath();
    for (let i = 0; i < 4; i++) {
      const a = i / 4 * Math.PI * 2;
      ctx.lineTo(Math.cos(a) * 60, Math.sin(a) * 60);
    }
    ctx.closePath(); ctx.fill();
  } else {
    const w = item.type === 'claymore' ? 26 : 14;
    const h = item.type === 'polearm' ? 200 : 150;
    ctx.fillRect(-w / 2, -h / 2, w, h);
    ctx.fillRect(-40, h / 2 - 6, 80, 12);
  }
  ctx.restore();
}

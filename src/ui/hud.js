import * as THREE from 'three';
import { ELEMENT_CN } from '../data/characters.js';
import { ELEMENT_COLORS } from '../entities/character.js';
import { clamp, fmtInt } from '../core/utils.js';
import { portraitCanvas } from './portrait.js';

const $ = (s, r = document) => r.querySelector(s);
const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };

/** 把世界坐标投影到屏幕（用于伤害数字、标记） */
const _v = new THREE.Vector3();
export function projectToScreen(pos, camera, out = {}) {
  _v.copy(pos).project(camera);
  out.x = (_v.x * 0.5 + 0.5) * window.innerWidth;
  out.y = (-_v.y * 0.5 + 0.5) * window.innerHeight;
  out.visible = _v.z < 1 && _v.z > -1;
  return out;
}

export class HUD {
  constructor(game) {
    this.game = game;
    this.root = $('#hud');
    this.dmgLayer = $('#dmglayer');
    this.feedEl = $('#feed');
    this.partyEl = $('#party');
    this.promptEl = $('#prompt');
    this.promptText = $('#prompt-text');
    this.bannerEl = $('#banner');
    this.hpFill = $('#hp-fill');
    this.hpGhost = $('#hp-ghost');
    this.hpText = $('#hp-text');
    this.stamWrap = $('#stamwrap');
    this.stamFill = $('#stam-fill');
    this.vName = $('#v-name');
    this.skE = $('#sk-e');
    this.skQ = $('#sk-q');
    this.skECd = $('#sk-e-cd');
    this.skQCd = $('#sk-q-cd');
    this.skEnergy = $('#sk-energy');
    this.mm = $('#mm-canvas');
    this.mmCtx = this.mm?.getContext('2d');
    this.mmCoords = $('#mm-coords');
    this.clockEl = $('#clock-time');
    this.clockIcon = $('#clock-icon');
    this.feedLines = [];
    this.dmgCount = 0;
    this.partyCards = [];
    this._bindButtons();
    this.buildParty();
    this._lastHp = null;
  }

  _bindButtons() {
    const { input } = this.game;
    for (const btn of document.querySelectorAll('#hud [data-ui]')) {
      btn.addEventListener('click', () => {
        this.game.ui?.toggle(btn.dataset.ui);
      });
    }
    this.skE?.addEventListener('click', () => input?.pressAction('skill'));
    this.skQ?.addEventListener('click', () => input?.pressAction('burst'));
  }

  buildParty() {
    const { player } = this.game;
    if (!player || !this.partyEl) return;
    this.partyEl.innerHTML = '';
    this.partyCards = [];
    player.party.forEach((p, i) => {
      const c = p.def;
      const card = el('div', 'pc el-' + c.element);
      card.innerHTML = `
        <div class="pc-av"></div>
        <div class="pc-meta">
          <div class="pc-nm">${c.name}</div>
          <div class="pc-hp"><i style="width:100%"></i></div>
        </div>
        <span class="pc-key">${i + 1}</span>`;
      const av = card.querySelector('.pc-av');
      if (av) av.appendChild(portraitCanvas(c, 72));
      card.addEventListener('click', () => this.game.switchCharacter(i));
      this.partyEl.appendChild(card);
      this.partyCards.push(card);
    });
    this.refreshParty();
  }

  refreshParty() {
    const { player } = this.game;
    if (!player) return;
    player.party.forEach((p, i) => {
      const card = this.partyCards[i];
      if (!card) return;
      card.classList.toggle('on', i === player.active);
      card.classList.toggle('dead', !p.alive);
      const hp = card.querySelector('.pc-hp i');
      if (hp) hp.style.width = (100 * clamp(p.hp / p.maxHp, 0, 1)) + '%';
    });
    const def = player.current.def;
    if (this.vName) {
      this.vName.className = 'v-name el-' + def.element;
      this.vName.innerHTML = `${def.name} <span class="v-elem">${ELEMENT_CN[def.element]}</span>`;
    }
    this.root.querySelectorAll('.vitals, .skills').forEach(e => {
      e.className = e.className.replace(/el-\w+/g, '');
      e.classList.add('el-' + def.element);
    });
    this.root.style.setProperty('--el', ELEMENT_COLORS[def.element] || '#ffffff');
    const skE = this.skE?.querySelector('.sk-ico');
    if (skE) skE.textContent = def.skill.name.slice(0, 1);
    const skQ = this.skQ?.querySelector('.sk-ico');
    if (skQ) skQ.textContent = def.burst.name.slice(0, 1);
  }

  update(dt, state = {}) {
    const { player, sky } = this.game;
    if (sky && this.clockEl) {
      this.clockEl.textContent = sky.clockText;
      this.clockIcon.textContent = sky.isNight ? '☾' : '☀';
    }
    if (!player) return;
    const p = player.current;

    // 生命
    const hpPct = clamp(p.hp / p.maxHp, 0, 1);
    if (this.hpFill) this.hpFill.style.right = (100 - hpPct * 100) + '%';
    if (this.hpText) this.hpText.textContent = `${Math.ceil(p.hp)} / ${Math.round(p.maxHp)}`;
    if (this.hpGhost) {
      if (this._lastHp == null) this._lastHp = hpPct;
      if (hpPct < this._lastHp - 0.001) {
        this.hpGhost.style.transition = 'none';
        this.hpGhost.style.right = (100 - this._lastHp * 100) + '%';
        requestAnimationFrame(() => {
          this.hpGhost.style.transition = '';
          this.hpGhost.style.right = (100 - hpPct * 100) + '%';
        });
      } else {
        this.hpGhost.style.right = (100 - hpPct * 100) + '%';
      }
      this._lastHp = hpPct;
    }

    // 体力
    const showStam = player.stamina < 99.5 || player.gliding;
    this.stamWrap?.classList.toggle('on', showStam);
    if (this.stamFill) this.stamFill.style.width = (player.stamina) + '%';

    // 技能冷却
    if (this.skE) {
      const frac = p.skillCd / p.skillCdMax;
      this.skE.classList.toggle('cooling', frac > 0.001);
      this.skE.classList.toggle('ready', frac <= 0.001);
      if (this.skECd) this.skECd.style.setProperty('--cd', (frac * 360) + 'deg');
    }
    if (this.skQ) {
      const efrac = clamp(p.energy / p.maxEnergy, 0, 1);
      this.skQ.classList.toggle('ready', efrac >= 1);
      this.skQ.classList.toggle('dim', efrac < 1);
      if (this.skEnergy) this.skEnergy.style.setProperty('--en', (efrac * 360) + 'deg');
    }

    // 队伍血量
    for (let i = 0; i < this.partyCards.length; i++) {
      const hp = this.partyCards[i].querySelector('.pc-hp i');
      const pp = player.party[i];
      if (hp) hp.style.width = (100 * clamp(pp.hp / pp.maxHp, 0, 1)) + '%';
    }

    // 小地图
    this.drawMinimap();

    // 交互提示
    if (state.prompt !== undefined) this.setPrompt(state.prompt);
  }

  drawMinimap() {
    const g = this.game;
    if (!this.mmCtx || !g.mapCanvas || !g.player) return;
    const ctx = this.mmCtx;
    const W = this.mm.width, H = this.mm.height;
    const R = 3.1; // 小地图覆盖半径（世界单位 * 比例）
    const scale = W / (120 / 720); // 小地图显示 120 世界单位的直径
    const px = g.player.position.x, pz = g.player.position.z;
    const mapSize = g.mapCanvas.width;
    const worldSize = 720;
    const toMap = (x, z) => [((x + worldSize / 2) / worldSize) * mapSize, ((z + worldSize / 2) / worldSize) * mapSize];

    ctx.save();
    ctx.clearRect(0, 0, W, H);
    ctx.beginPath(); ctx.arc(W / 2, H / 2, W / 2, 0, Math.PI * 2); ctx.clip();
    // 背景
    ctx.fillStyle = '#0d1a16'; ctx.fillRect(0, 0, W, H);

    const [mx, mz] = toMap(px, pz);
    const src = (120 / worldSize) * mapSize;
    const yaw = g.camera.yaw;
    ctx.translate(W / 2, H / 2);
    // 让小地图随镜头旋转（上方=镜头前方）
    ctx.rotate(0);
    ctx.drawImage(g.mapCanvas, mx - src / 2, mz - src / 2, src, src, -W / 2, -H / 2, W, H);

    // 玩家箭头（朝向）
    ctx.rotate(0);
    ctx.restore();
    ctx.save();
    ctx.translate(W / 2, H / 2);
    ctx.beginPath();
    ctx.arc(0, 0, W / 2 - 1, 0, Math.PI * 2);
    ctx.clip();

    // 标记
    for (const m of g.markers || []) {
      const dx = (m.pos.x - px) * (W / 120), dz = (m.pos.z - pz) * (W / 120);
      if (Math.abs(dx) > W / 2 - 6 || Math.abs(dz) > H / 2 - 6) continue;
      ctx.fillStyle = m.color || '#ffd479';
      ctx.beginPath(); ctx.arc(dx, dz, m.size || 3.2, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,.5)'; ctx.lineWidth = 1; ctx.stroke();
    }
    // 视线扇形
    const dir = -g.camera.yaw + Math.PI / 2;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, W * 0.44, dir - 0.42, dir + 0.42);
    ctx.closePath();
    const grd = ctx.createRadialGradient(0, 0, 0, 0, 0, W * 0.44);
    grd.addColorStop(0, 'rgba(255,244,214,.30)');
    grd.addColorStop(1, 'rgba(255,244,214,0)');
    ctx.fillStyle = grd; ctx.fill();

    // 玩家
    ctx.fillStyle = '#fff8e0';
    ctx.beginPath(); ctx.arc(0, 0, 3.4, 0, Math.PI * 2); ctx.fill();
    ctx.restore();

    if (this.mmCoords) {
      this.mmCoords.textContent = `${Math.round(px)}, ${Math.round(pz)}`;
    }
  }

  setPrompt(text) {
    if (!this.promptEl) return;
    if (!text) { this.promptEl.hidden = true; return; }
    this.promptEl.hidden = false;
    if (this.promptText) this.promptText.textContent = text;
  }

  damage(number, worldPos, element = 'phys', crit = false) {
    if (!this.dmgLayer || !this.game.camera) return;
    const s = projectToScreen(worldPos, this.game.camera);
    if (!s.visible) return;
    this.dmgCount++;
    if (this.dmgCount > 26) {
      const old = this.dmgLayer.firstChild;
      if (old) old.remove();
    }
    const d = el('div', 'dmg' + (crit ? ' crit' : ''));
    d.style.left = s.x + 'px';
    d.style.top = s.y + 'px';
    d.style.color = ELEMENT_COLORS[element] || '#fff';
    d.textContent = fmtInt(number);
    if (crit) d.innerHTML += '<span class="cm">暴击</span>';
    const dx = (Math.random() - 0.5) * 46;
    this.dmgLayer.appendChild(d);
    d.animate([
      { transform: `translate(calc(-50% + ${dx * 0.3}px), -50%) scale(${crit ? 1.45 : 1.2})`, opacity: 0 },
      { transform: `translate(calc(-50% + ${dx}px), -70%) scale(${crit ? 1.12 : 1})`, opacity: 1, offset: 0.22 },
      { transform: `translate(calc(-50% + ${dx * 1.3}px), -150%) scale(${crit ? 0.98 : 0.9})`, opacity: 0 },
    ], { duration: crit ? 1100 : 900, easing: 'cubic-bezier(.2,.8,.3,1)' }).onfinish = () => d.remove();
  }

  reaction(name, worldPos) {
    if (!this.dmgLayer || !this.game.camera) return;
    const s = projectToScreen(worldPos, this.game.camera);
    if (!s.visible) return;
    const d = el('div', 'reaction', name);
    d.style.left = s.x + 'px';
    d.style.top = (s.y - 26) + 'px';
    d.style.color = '#fff3cf';
    this.dmgLayer.appendChild(d);
    d.animate([
      { transform: 'translate(-50%,-50%) scale(.6)', opacity: 0 },
      { transform: 'translate(-50%,-50%) scale(1.1)', opacity: 1, offset: 0.3 },
      { transform: 'translate(-50%,-140%) scale(1)', opacity: 0 },
    ], { duration: 1100, easing: 'cubic-bezier(.2,.8,.3,1)' }).onfinish = () => d.remove();
  }

  toast(msg, kind = '') {
    if (!this.feedEl) return;
    const line = el('div', 'ln ' + kind, msg);
    this.feedEl.appendChild(line);
    this.feedLines.push(line);
    if (this.feedLines.length > 5) {
      const old = this.feedLines.shift();
      old.classList.add('out');
      setTimeout(() => old.remove(), 520);
    }
    setTimeout(() => {
      line.classList.add('out');
      setTimeout(() => line.remove(), 520);
    }, 4200);
  }

  banner(title, sub = '') {
    if (!this.bannerEl) return;
    $('#b-title').textContent = title;
    $('#b-sub').textContent = sub;
    this.bannerEl.classList.remove('show');
    void this.bannerEl.offsetWidth;
    this.bannerEl.classList.add('show');
  }

  setQuest(title, text) {
    const t = $('#q-title'), x = $('#q-text');
    if (t) t.textContent = title;
    if (x) x.textContent = text;
  }
}

function glyph(element) {
  return { anemo: '风', pyro: '火', hydro: '水', electro: '雷', cryo: '冰', geo: '岩', dendro: '草', phys: '物' }[element] || '✦';
}

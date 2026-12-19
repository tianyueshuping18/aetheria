import * as THREE from 'three';
import { Engine } from './core/engine.js';
import { Input } from './core/input.js';
import { FollowCamera } from './core/camera.js';
import { bus } from './core/bus.js';
import { SkySystem } from './world/sky.js';
import { Terrain, WORLD } from './world/terrain.js';
import { Vegetation } from './world/vegetation.js';
import { Props } from './world/props.js';
import { Player } from './entities/player.js';
import { Guardian, spawnCamp } from './entities/enemies.js';
import { CombatSystem } from './combat/combat.js';
import { HUD } from './ui/hud.js';
import { UIManager } from './ui/panels.js';
import { buildMapCanvas } from './ui/minimap.js';
import { CHARACTERS, STARTERS } from './data/characters.js';
import { audio } from './core/audio.js';
import { clamp, damp } from './core/utils.js';

const $ = (s) => document.querySelector(s);

class Game {
  constructor() {
    this.canvas = $('#view');
    this.engine = new Engine(this.canvas);
    this.scene = this.engine.scene;
    this.camera = this.engine.camera;
    this.input = new Input(this.canvas);
    this.sky = new SkySystem(this.scene, this.engine.renderer, { timeOfDay: 0.34, auto: true, daySpeed: 1 / 840 });
    this.terrain = new Terrain(this.scene, { segments: 200 });
    this.markers = [];
    this.paused = false;
    this.playtime = 0;
    this.audio = audio;
    this.params = new URLSearchParams(location.search);
    this.quest = { step: 0, done: false };
    this.camps = [];
    this.bossSpawned = false;
    this.bossDefeated = false;
  }

  async init(progress = () => {}) {
    progress(10, '正在铺展大地……');
    this.terrain.build();
    progress(24, '正在种下草木……');
    this.veg = new Vegetation(this.scene, this.terrain, this.sky);
    this.veg.attachGrass(this.scene, new THREE.Vector3(WORLD.spawn.x, 0, WORLD.spawn.y));
    progress(40, '正在绘制世界地图……');
    await new Promise(r => setTimeout(r, 0));
    this.mapCanvas = buildMapCanvas(this.terrain, 288, 720);
    progress(54, '正在唤醒元素力……');

    const starters = STARTERS.map(id => CHARACTERS.find(c => c.id === id));
    this.player = new Player(this, starters);
    this.cam = new FollowCamera(this.camera);
    this.cam.yaw = 5.56;
    this.cam.pitch = 0.245;
    this.cam.targetDist = 5.9;
    this.camController = this.cam;
    progress(66, '正在布置世界……');
    this.combat = new CombatSystem(this);
    this.props = new Props(this);
    this.spawnCamps();
    progress(80, '正在校准风与光……');
    this.hud = new HUD(this);
    this.ui = new UIManager(this);
    this.input.setTouchUI($('#hud'));
    if (this.input.isTouch || /Android|iPhone|iPad/i.test(navigator.userAgent)) {
      $('#mobile').hidden = false;
    }
    this.bindEvents();
    this.updateMarkers();
    const panel = this.params.get('panel');
    if (panel) setTimeout(() => this.ui.toggle(panel), 300);
    if (this.params.has('demo')) this.setupDemo();
    this.hud.setQuest('序章 · 风起之地', '与风之祭坛共鸣');
    progress(92, '正在系紧风之翼……');
  }

  setupDemo() {
    // 自动战斗演示：把玩家放到史莱姆营地旁，自动靠近并攻击
    const camp = new THREE.Vector3(44, 0, -14);
    const h = this.terrain.heightAt(camp.x - 6, camp.z + 6);
    this.player.position.set(camp.x - 6, h + 0.2, camp.z + 6);
    this.cam.yaw = Math.atan2(-(camp.x - this.player.position.x), -(camp.z - this.player.position.z));
    this.cam.pivotSmooth.set(this.player.position.x, h + 1.4, this.player.position.z);
    this.demoT = 0;
  }

  updateDemo(dt) {
    const p = this.player;
    const inp = this.input;
    inp.touchAxis.x = 0; inp.touchAxis.y = 0;
    this.demoT = (this.demoT || 0) + dt;
    const target = this.combat.nearestEnemy(p.position, 70);
    if (!target) {
      // 没敌人就朝营地走
      const camp = new THREE.Vector3(48, 0, -18);
      const d = camp.clone().sub(p.position).setY(0);
      this.cam.yaw = Math.atan2(-d.x, -d.z);
      inp.touchAxis.y = 1;
      return;
    }
    const d = target.position.clone().sub(p.position).setY(0);
    const dist = d.length();
    this.cam.yaw = Math.atan2(-d.x, -d.z);
    if (dist > 3.4) {
      inp.touchAxis.y = 1;
    } else {
      if (!p.attack.active) p.startAttack();
      if (p.current.skillCd <= 0) p.castSkill();
      if (p.current.energy >= p.current.maxEnergy) p.castBurst();
      if (Math.floor(this.demoT / 7) % 2 === 1 && this._demoSwitched !== Math.floor(this.demoT / 7)) {
        this._demoSwitched = Math.floor(this.demoT / 7);
        this.switchCharacter((p.active + 1) % p.party.length);
      }
    }
  }

  spawnCamps() {
    const spots = [
      ['slime', new THREE.Vector3(48, 0, -18), 4],
      ['slime', new THREE.Vector3(-46, 0, -40), 3],
      ['brute', new THREE.Vector3(86, 0, 46), 2],
      ['archer', new THREE.Vector3(-70, 0, 60), 3],
      ['brute', new THREE.Vector3(-120, 0, 100), 3],
    ];
    for (const [kind, pos, n] of spots) {
      const enemies = spawnCamp(this, kind, pos, n);
      this.camps.push({ kind, pos, n, enemies, cleared: false, timer: 0 });
    }
  }

  updateMarkers() {
    const m = [];
    for (const wp of this.props.waypoints) {
      m.push({ pos: wp.pos, kind: 'waypoint', active: wp.active });
    }
    for (const c of this.props.chests) if (!c.opened) m.push({ pos: c.pos, kind: 'chest' });
    m.push({ pos: new THREE.Vector3(WORLD.arena.x, 0, WORLD.arena.y), kind: 'boss' });
    this.markers = m;
  }

  bindEvents() {
    bus.on('audio', (e) => this.audio?.play?.(e.name, e));
    bus.on('quest:statue', () => this.advanceQuest(1));
    bus.on('quest:waypoint', () => this.advanceQuest(2));
    bus.on('quest:chest', () => { this.updateMarkers(); this.advanceQuest(3); });
    bus.on('enemy:die', () => { this.updateMarkers(); });
    window.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      switch (e.code) {
        case 'Digit1': this.switchCharacter(0); break;
        case 'Digit2': this.switchCharacter(1); break;
        case 'Digit3': this.switchCharacter(2); break;
        case 'Digit4': this.switchCharacter(3); break;
        case 'KeyM': this.ui?.toggle('map'); break;
        case 'KeyG': this.ui?.toggle('gacha'); break;
        case 'KeyH': this.ui?.toggle('help'); break;
        case 'Escape': this.ui?.escape(); break;
      }
    });
  }

  advanceQuest(step) {
    if (this.quest.done) return;
    if (step < this.quest.step) return;
    this.quest.step = step;
    const q = [
      ['序章 · 风起之地', '与风之祭坛共鸣'],
      ['序章 · 风起之地', '激活一座传送锚点'],
      ['序章 · 风起之地', '打开一个宝箱'],
      ['序章 · 风起之地', '前往守卫庭，击败遗落守卫'],
      ['序章 · 完', '世界的风，才刚刚开始'],
    ][clamp(step, 0, 4)];
    this.hud?.setQuest(q[0], q[1]);
  }

  switchCharacter(i) {
    if (!this.player || i >= this.player.party.length) return;
    this.player.switchTo(i);
    this.hud.refreshParty();
  }

  teleportTo(pos) {
    const p = this.player;
    const h = this.terrain.heightAt(pos.x, pos.z);
    p.position.set(pos.x, h + 0.2, pos.z);
    p.vel.set(0, 0, 0);
    this.cam.pivotSmooth.set(pos.x, h + 1.4, pos.z);
    this.combat?.vfx.flash(new THREE.Vector3(pos.x, h + 1, pos.z), { color: '#8fe0ff', size: 6, dur: 0.6, s0: 0.5 });
    this.hud?.toast('传送完成');
  }

  updateCameraInput() {
    const look = this.input.look;
    if (look.dx || look.dy) this.cam.rotate(look.dx, look.dy);
    if (this.input.wheel) this.cam.zoom(this.input.wheel);
  }

  updateBoss(dt) {
    const p = this.player;
    const d = Math.hypot(p.position.x - WORLD.arena.x, p.position.z - WORLD.arena.y);
    if (!this.bossSpawned && d < 34) {
      this.bossSpawned = true;
      const pos = new THREE.Vector3(WORLD.arena.x, this.terrain.heightAt(WORLD.arena.x, WORLD.arena.y), WORLD.arena.y + 8);
      this.boss = new Guardian(this, pos);
      this.combat.addEnemy(this.boss);
      this.hud?.banner('遗落守卫', '守卫庭 · 强敌来袭');
      this.audio?.music?.('boss');
      bus.emit('audio', { name: 'boss' });
    }
    if (this.boss && !this.boss.alive && !this.bossDefeated) {
      this.bossDefeated = true;
      this.quest.done = true;
      this.advanceQuest(4);
      this.hud?.banner('序章 · 完', '遗落守卫已被击败');
      this.audio?.music?.('explore');
      bus.emit('audio', { name: 'levelup' });
    }
  }

  updateCamps(dt) {
    for (const c of this.camps) {
      if (c.cleared) {
        c.timer -= dt;
        if (c.timer <= 0) {
          c.cleared = false;
          c.enemies = spawnCamp(this, c.kind, c.pos, c.n);
        }
        continue;
      }
      if (c.enemies.every(e => !e.alive)) {
        c.cleared = true;
        c.timer = 70;
      }
    }
  }

  update(dt) {
    this.input.update();
    if (this.inspectMode) { this.renderInspect(dt); return; }
    if (!this.paused) {
      this.playtime += dt;
      this.updateCameraInput();
      const p = this.player;
      if (p) {
        if (this.input.pressedAction('attack')) p.startAttack();
        else if (this.input.action('attack')) {
          p.autoAttackT = (p.autoAttackT || 0) + dt;
          if (p.autoAttackT > 0.32 && !p.attack.active) { p.startAttack(); p.autoAttackT = 0; }
        } else p.autoAttackT = 0;

        if (this.input.pressedAction('skill')) p.castSkill();
        if (this.input.pressedAction('burst')) p.castBurst();
        if (this.input.pressedAction('interact')) {
          if (!this.props?.interact()) { /* 没东西可交互 */ }
        }
        p.update(dt, this.input, this.cam, {});
      }
      this.sky.update(dt, this.camera, p?.position);
      this.terrain.update(dt, this.sky);
      this.veg.update(dt, p?.position || new THREE.Vector3(), this.sky, this.engine.quality);
      this.updateDemo(dt);
      this.combat?.update(dt);
      this.props?.update(dt);
      this.updateBoss(dt);
      this.updateCamps(dt);
      this.cam.update(dt, p.position, 1.42, this.terrain, p.speed > 6.2);

      // 战斗音乐
      const near = this.combat.enemies.some(e => e.alive && e.position.distanceTo(p.position) < 22);
      const wantMood = this.boss && this.boss.alive && this.boss.position.distanceTo(p.position) < 60 ? 'boss' : (near ? 'battle' : (this.sky.isNight ? 'night' : 'explore'));
      if (this._mood !== wantMood) { this._mood = wantMood; this.audio?.music?.(wantMood); }
    }
    this.hud?.update(dt, {});
    this.ui?.update(dt);
    this.engine.render();
    this.engine.adapt(dt);
    this.input.endFrame();
  }

  renderInspect(dt) {
    const shot = Number(this.params.get('shot') || 0);
    const a = Number(this.params.get('angle') || 0) * Math.PI / 180;
    const dists = [3.2, 1.6, 5.5];
    const heights = [1.15, 1.5, 1.6];
    const p0 = this.player.position;
    const d = dists[shot] || 3.2;
    this.camera.position.set(p0.x + Math.sin(a) * d, p0.y + heights[shot], p0.z + Math.cos(a) * d);
    this.camera.lookAt(p0.x, p0.y + (shot === 1 ? 1.5 : 1.05), p0.z);
    this.player.rig.update(dt, { speed: 0, grounded: true, vy: 0 });
    this.sky.update(dt, this.camera, p0);
    this.terrain.update(dt, this.sky);
    this.veg.update(dt, p0, this.sky, 1);
    this.engine.render();
    this.input.endFrame();
  }
}

async function boot() {
  const fill = $('#boot-fill');
  const status = $('#boot-status');
  const step = (pct, text) => {
    if (fill) fill.style.right = (100 - pct) + '%';
    if (status && text) status.textContent = text;
  };

  const game = new Game();
  window.__game = game;
  await game.init(step);

  step(100, '愿风神护佑你');
  const boot = $('#boot');
  const start = $('#boot-start');
  const noIntro = new URLSearchParams(location.search).has('nointro');
  const enter = () => {
    boot.classList.add('gone');
    boot.hidden = true;
    game.audio?.init?.();
    game.audio?.resume?.();
    game.audio?.music?.('explore');
    game.hud?.toast('欢迎来到提瓦特 · 按 H 查看操作');
    setTimeout(() => {
      if (game.params.has('demo') || game.params.has('panel')) return;
      if (!game.ui.current) game.ui.openDialog('旁白', [
        '风把一封没有署名的信吹到了你手里，信上只有一句话——「去风之祭坛看看」。',
        'WASD 行走，Shift 冲刺，空格跳跃；从高处落下时长按空格，风之翼会接住你。',
        '鼠标左键普攻，E 元素战技，Q 元素爆发，数字键 1-4 切换角色。F 交互，M 地图，G 祈愿。',
      ]);
    }, 1400);
  };
  if (noIntro) enter();
  else if (start) { start.hidden = false; start.onclick = enter; }
  else enter();

  let last = performance.now();
  function frame(now) {
    const dt = Math.min(0.05, Math.max(0.0001, (now - last) / 1000));
    last = now;
    try { game.update(dt); }
    catch (e) { window.__errors.push('frame: ' + (e && e.stack || e)); console.error(e); throw e; }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  window.__diag = () => ({
    fps: Math.round(game.engine.fps), dpr: game.engine.dpr,
    calls: game.engine.info.calls, tris: game.engine.info.tris,
    errors: window.__errors.slice(-6),
    pos: game.player ? game.player.position.toArray().map(v => Math.round(v * 10) / 10) : null,
    hp: game.player ? Math.round(game.player.current.hp) : null,
    enemies: game.combat ? game.combat.enemies.filter(e => e.alive).length : 0,
    quest: game.quest.step,
  });
  console.log('[aetheria] ready', window.__diag());
}

boot().catch((e) => {
  window.__errors.push('boot: ' + (e && e.stack || e));
  const status = document.querySelector('#boot-status');
  if (status) status.textContent = '启动失败：' + (e && e.message || e);
  console.error(e);
});

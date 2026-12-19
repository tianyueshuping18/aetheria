import * as THREE from 'three';
import { gradientMap, TAU, clamp, damp, canvasTexture } from '../core/utils.js';
import { bus } from '../core/bus.js';
import { ELEMENT_COLORS } from '../entities/character.js';

const RAMP = gradientMap(['#6f7c92', '#bdc9d6', '#ffffff'], 4);
const toon = (c, o = {}) => new THREE.MeshToonMaterial({ color: c, gradientMap: RAMP, ...o });

function glowSprite(color, size = 1.4) {
  const tex = canvasTexture(64, 64, (ctx, w, h) => {
    const g = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.3, `rgba(${color},0.72)`);
    g.addColorStop(0.7, `rgba(${color},0.22)`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  });
  const m = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  const s = new THREE.Sprite(m);
  s.scale.setScalar(size);
  return s;
}

/**
 * 世界交互物：风之祭坛 / 传送锚点 / 宝箱。
 * 每帧找出玩家附近最近的可交互对象，显示提示，F 触发。
 */
export class Props {
  constructor(game) {
    this.game = game;
    this.group = new THREE.Group();
    game.scene.add(this.group);
    this.items = [];
    this.waypoints = [];
    this.chests = [];
    this.statue = null;
    this.nearest = null;
    this.opened = 0;
    this.time = 0;
    this.build();
  }

  _place(x, z) {
    return new THREE.Vector3(x, this.game.terrain.heightAt(x, z), z);
  }

  build() {
    this.buildStatue();
    this.buildWaypoint(70, -60, '湖畔');
    this.buildWaypoint(-120, 90, '荒原');
    this.buildWaypoint(-150, 138, '守卫庭');
    this.buildWaypoint(150, 120, '北岭');
    const chestSpots = [[18, 8], [-30, 46], [92, -78], [-96, 130], [130, 34], [-58, -34]];
    chestSpots.forEach(([x, z], i) => this.buildChest(x, z, i === 5 ? 'precious' : (i % 2 ? 'exquisite' : 'common')));
    this.buildSignpost();
  }

  buildStatue() {
    const pos = this._place(12, 12);
    const g = new THREE.Group();
    g.position.copy(pos);
    const stone = toon('#8e8a80'), stoneDark = toon('#6b675f'), gold = toon('#d9b46a');
    const base = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 2.6, 0.5, 8), stoneDark);
    base.position.y = 0.25; base.receiveShadow = true;
    g.add(base);
    const col = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.8, 4.2, 8), stone);
    col.position.y = 2.5; col.castShadow = true;
    g.add(col);
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 0.6, 0.4, 8), gold);
    cap.position.y = 4.7;
    g.add(cap);
    // 风元素结晶
    const crystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.55, 0), new THREE.MeshBasicMaterial({
      color: new THREE.Color(ELEMENT_COLORS.anemo), transparent: true, opacity: 0.9,
    }));
    crystal.position.y = 5.6;
    g.add(crystal);
    const halo = glowSprite('121,207,174', 4.2);
    halo.position.y = 5.6;
    g.add(halo);
    // 环
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1.05, 0.05, 6, 32), gold);
    ring.position.y = 5.1; ring.rotation.x = Math.PI / 2;
    g.add(ring);
    const ring2 = new THREE.Mesh(new THREE.TorusGeometry(1.5, 0.035, 6, 32), gold);
    ring2.position.y = 0.55; ring2.rotation.x = Math.PI / 2;
    g.add(ring2);
    this.group.add(g);
    this.statue = { kind: 'statue', pos, mesh: g, crystal, halo, active: false, radius: 3.4, label: '与风之祭坛共鸣' };
    this.items.push(this.statue);
  }

  buildWaypoint(x, z, name) {
    const pos = this._place(x, z);
    const g = new THREE.Group();
    g.position.copy(pos);
    const stone = toon('#9a948a'), gold = toon('#d9b46a');
    const base = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.4, 0.3, 8), stone);
    base.position.y = 0.15; base.receiveShadow = true;
    g.add(base);
    const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.34, 2.0, 6), stone);
    pillar.position.y = 1.15; pillar.castShadow = true;
    g.add(pillar);
    const tip = new THREE.Mesh(new THREE.OctahedronGeometry(0.32, 0), new THREE.MeshBasicMaterial({
      color: new THREE.Color('#8fe0ff'), transparent: true, opacity: 0.35,
    }));
    tip.position.y = 2.5;
    g.add(tip);
    const halo = glowSprite('143,224,255', 2.2);
    halo.position.y = 2.5;
    halo.material.opacity = 0.25;
    g.add(halo);
    this.group.add(g);
    const wp = { kind: 'waypoint', pos, mesh: g, tip, halo, active: false, radius: 2.6, label: `激活传送锚点 · ${name}`, name };
    this.items.push(wp);
    this.waypoints.push(wp);
    return wp;
  }

  buildChest(x, z, tier) {
    const pos = this._place(x, z);
    const g = new THREE.Group();
    g.position.copy(pos);
    g.rotation.y = Math.random() * TAU;
    const wood = toon('#8a5f3a'), gold = toon('#e0b76a'), dark = toon('#5b3d26');
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.62, 0.7), wood);
    body.position.y = 0.34; body.castShadow = true;
    g.add(body);
    const lid = new THREE.Mesh(new THREE.BoxGeometry(1.04, 0.26, 0.74), dark);
    lid.position.set(0, 0.74, 0);
    g.add(lid);
    lid.geometry.translate(0, 0.13, 0);
    lid.position.y = 0.62;
    for (const s of [-1, 1]) {
      const band = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.66, 0.76), gold);
      band.position.set(s * 0.34, 0.34, 0);
      g.add(band);
    }
    const lock = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.2, 0.06), gold);
    lock.position.set(0, 0.52, 0.37);
    g.add(lock);
    const shine = glowSprite('255,212,121', 1.6);
    shine.position.y = 0.8;
    shine.material.opacity = tier === 'precious' ? 0.75 : 0.4;
    g.add(shine);
    this.group.add(g);
    const chest = {
      kind: 'chest', pos, mesh: g, lid, shine, active: false, opened: false,
      radius: 2.2, label: tier === 'precious' ? '打开华丽的宝箱' : (tier === 'exquisite' ? '打开精致的宝箱' : '打开普通的宝箱'),
      tier, wishValue: tier === 'precious' ? 10 : (tier === 'exquisite' ? 6 : 3),
    };
    this.items.push(chest);
    this.chests.push(chest);
  }

  buildSignpost() {
    const pos = this._place(-4, 20);
    const g = new THREE.Group();
    g.position.copy(pos);
    const wood = toon('#7a5636');
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 1.9, 6), wood);
    post.position.y = 0.95;
    g.add(post);
    const board = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.34, 0.07), wood);
    board.position.set(0.35, 1.55, 0);
    board.rotation.z = -0.08;
    g.add(board);
    this.group.add(g);
    this.items.push({ kind: 'sign', pos, mesh: g, active: false, radius: 2.4, label: '阅读路牌' });
  }

  /** 每帧：更新动画 + 找最近可交互 */
  update(dt) {
    this.time += dt;
    const p = this.game.player;
    if (!p) return;
    let best = null, bd = 1e9;

    for (const it of this.items) {
      const d = it.pos.distanceTo(p.position);
      if (d < it.radius && d < bd) { bd = d; best = it; }
    }
    this.nearest = best;
    this.game.hud?.setPrompt(best ? best.label : null);

    // 动画
    if (this.statue) {
      this.statue.crystal.rotation.y += dt * 0.8;
      this.statue.crystal.position.y = 5.6 + Math.sin(this.time * 1.4) * 0.12;
      this.statue.halo.material.opacity = 0.55 + Math.sin(this.time * 2) * 0.15;
    }
    for (const wp of this.waypoints) {
      wp.tip.rotation.y += dt * 1.2;
      wp.tip.position.y = 2.5 + Math.sin(this.time * 1.6 + wp.pos.x) * 0.08;
      wp.halo.material.opacity = (wp.active ? 0.6 : 0.18) + Math.sin(this.time * 2.4) * 0.1;
    }
    for (const c of this.chests) {
      if (!c.opened) {
        c.shine.material.opacity = 0.35 + Math.sin(this.time * 2.6 + c.pos.x) * 0.15;
        if (this.nearest === c) c.shine.material.opacity = 0.8;
      } else if (c.lid.rotation.x < 1.5) {
        c.lid.rotation.x = Math.min(1.5, c.lid.rotation.x + dt * 4);
      }
    }
  }

  interact() {
    const it = this.nearest;
    if (!it) return false;
    const g = this.game;
    if (it.kind === 'statue') {
      if (!it.active) {
        it.active = true;
        it.label = '风之祭坛（已共鸣）';
        g.hud?.banner('风之祭坛', '风元素力已与你共鸣');
        g.hud?.toast('获得：风之翼的祝福 · 体力上限提升', 'pick');
        g.player.current.maxHp *= 1.1;
        g.player.heal(9999);
        g.player.stamina = 100;
        bus.emit('audio', { name: 'levelup', volume: 0.9 });
        bus.emit('quest:statue', {});
      } else {
        g.player.heal(g.player.current.maxHp);
        g.hud?.toast('在祭坛旁休息，队伍已完全恢复', 'pick');
      }
      return true;
    }
    if (it.kind === 'waypoint') {
      if (!it.active) {
        it.active = true;
        it.label = `传送锚点 · ${it.name}（已激活）`;
        it.tip.material.opacity = 0.9;
        it.tip.material.color.set('#8fe0ff');
        g.hud?.toast(`传送锚点「${it.name}」已激活`, 'pick');
        bus.emit('audio', { name: 'coin' });
        bus.emit('quest:waypoint', {});
      } else {
        g.ui?.openMap();
      }
      return true;
    }
    if (it.kind === 'chest' && !it.opened) {
      it.opened = true;
      this.opened++;
      const pos = it.pos.clone().setY(it.pos.y + 0.8);
      g.combat?.vfx.burst(pos, { color: '#ffd479', count: 40, speed: 5, size: 0.45, life: 1.0, gravity: -4, radius: 0.3 });
      g.combat?.vfx.flash(pos, { color: '#ffe9a8', size: 3.4, dur: 0.5, s0: 0.4 });
      bus.emit('audio', { name: 'chest' });
      if (g.ui) g.ui.wishes += it.wishValue;
      g.hud?.toast(`宝箱：相遇之缘 ×${it.wishValue}`, 'pick');
      bus.emit('quest:chest', {});
      return true;
    }
    if (it.kind === 'sign') {
      g.ui?.openDialog('破旧的路牌', [
        '「往东是湖畔，水里有会咬人的史莱姆；往南是荒原，风很大，别在这儿滑翔。」',
        '「守卫庭的遗迹里……算了，你最好别去。」',
      ]);
      return true;
    }
    return false;
  }

  explored() {
    const wp = this.waypoints.filter(w => w.active).length / Math.max(1, this.waypoints.length);
    const ch = this.opened / Math.max(1, this.chests.length);
    return clamp((wp * 0.5 + ch * 0.5) * 0.9 + (this.statue?.active ? 0.1 : 0), 0, 1);
  }
}

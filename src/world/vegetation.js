import * as THREE from 'three';
import { makeRng, randRange, smoothstep, clamp, gradientMap, mergeGeoms, TAU } from '../core/utils.js';

const TOON = gradientMap(['#7b8ba3', '#cfd9e2', '#ffffff'], 4);

function toon(color, opts = {}) {
  return new THREE.MeshToonMaterial({
    color, gradientMap: TOON, ...opts,
  });
}

function jitterGeometry(geo, amount, rng) {
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const n = 0.7 + 0.6 * rng();
    p.setXYZ(i, x * n, y * (0.85 + 0.3 * rng()), z * n);
  }
  geo.computeVertexNormals();
  return geo;
}

/* ── 树的两种原型 ─────────────────────────────────────────── */
function broadleafGeo(rng) {
  const trunk = new THREE.CylinderGeometry(0.13, 0.30, 2.9, 5, 1);
  trunk.translate(0, 1.45, 0);
  const blobs = [];
  const add = (x, y, z, r) => {
    const g = new THREE.IcosahedronGeometry(r, 0);
    jitterGeometry(g, r, rng);
    g.scale(1.15, 0.95, 1.15);
    g.translate(x, y, z);
    blobs.push(g);
  };
  add(0, 3.9, 0, 1.5);
  add(1.15, 3.35, 0.35, 1.1);
  add(-1.05, 3.45, -0.3, 1.0);
  add(0.2, 4.9, -0.15, 1.15);
  add(-0.5, 3.2, 1.0, 0.9);
  return { trunk, leaves: mergeGeoms(blobs) };
}

function pineGeo(rng) {
  const trunk = new THREE.CylinderGeometry(0.12, 0.24, 3.4, 5, 1);
  trunk.translate(0, 1.7, 0);
  const cones = [];
  const add = (y, r, h) => {
    const g = new THREE.ConeGeometry(r, h, 7, 1);
    jitterGeometry(g, r, rng);
    g.translate(0, y, 0);
    cones.push(g);
  };
  add(2.1, 1.55, 2.0);
  add(3.2, 1.15, 1.8);
  add(4.2, 0.8, 1.5);
  return { trunk, leaves: mergeGeoms(cones) };
}

/* ── 草：实例化 + 风 + 推草，跟随玩家环形回收 ─────────────── */
function bladeGeometry() {
  const segs = 2, height = 0.36;
  const half = [0.030, 0.019, 0.006];
  const curve = [0, 0.02, 0.065];
  const verts = [], norms = [], uvs = [], idx = [];
  for (let s = 0; s <= segs; s++) {
    const y = (s / segs) * height;
    verts.push(-half[s], y, curve[s], half[s], y, curve[s]);
    norms.push(0, 1, 0, 0, 1, 0);
    uvs.push(0, s / segs, 1, s / segs);
  }
  for (let s = 0; s < segs; s++) {
    const a = s * 2, b = a + 1, c = a + 2, d = a + 3;
    idx.push(a, c, b, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(norms, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(idx);
  // 交叉两片
  const g2 = g.clone(); g2.rotateY(Math.PI / 2); g2.translate(0, 0, 0);
  return mergeGeoms([g, g2]);
}

const GRASS_VERT = /* glsl */`
  attribute vec3 aColor;
  uniform float uTime;
  uniform vec3 uPlayer;
  uniform vec3 uSunDir;
  varying vec3 vColor;
  varying vec3 vWorld;
  varying float vT;
  void main(){
    vec3 p = position;
    float t = clamp(p.y / 0.36, 0.0, 1.0);
    vT = t;
    vec4 wp = instanceMatrix * vec4(p, 1.0);
    float phase = wp.x * 0.34 + wp.z * 0.26;
    float sway = sin(phase + uTime * 1.55) * 0.055 + sin(phase * 2.7 - uTime * 2.2) * 0.018;
    wp.x += sway * t * t * 1.2;
    wp.z += cos(phase * 0.8 + uTime * 1.1) * 0.035 * t * t;
    vec2 dp = wp.xz - uPlayer.xz;
    float dd = length(dp);
    float push = smoothstep(1.5, 0.1, dd) * 0.34 * t * t;
    wp.xz += normalize(dp + vec2(0.0001)) * push;
    vWorld = wp.xyz;
    vColor = aColor;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }`;

const GRASS_FRAG = /* glsl */`
  varying vec3 vColor;
  varying vec3 vWorld;
  varying float vT;
  uniform vec3 uSunColor, uAmbColor, uFogColor;
  uniform float uFogDensity, uNight;
  void main(){
    vec3 base = vColor * mix(0.30, 1.12, vT * vT);
    float spec = smoothstep(0.72, 1.0, vT) * 0.5;
    vec3 col = base * (uAmbColor * 0.55 + uSunColor * 0.62) + uSunColor * spec * 0.08;
    col *= 1.0 - uNight * 0.66;
    float d = length(cameraPosition - vWorld);
    float f = 1.0 - exp(-uFogDensity * uFogDensity * d * d);
    col = mix(col, uFogColor, clamp(f, 0.0, 0.95));
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

export class GrassField {
  constructor(scene, terrain, count = 5200) {
    this.terrain = terrain;
    this.count = count;
    this.radius = 34;
    this.mesh = null;
    this._cursor = 0;
    this._rng = makeRng(4242);
    this._mat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uPlayer: { value: new THREE.Vector3() },
        uSunDir: { value: new THREE.Vector3(0.4, 0.8, 0.2) },
        uSunColor: { value: new THREE.Color('#fff4da') },
        uAmbColor: { value: new THREE.Color('#8fa8c0') },
        uFogColor: { value: new THREE.Color('#cfe2ec') },
        uFogDensity: { value: 0.0024 },
        uNight: { value: 0 },
      },
      vertexShader: GRASS_VERT,
      fragmentShader: GRASS_FRAG,
      side: THREE.DoubleSide,
    });
  }

  build(center) {
    const geo = bladeGeometry();
    const colors = new Float32Array(this.count * 3);
    const rng = this._rng;
    const c = new THREE.Color();
    const tints = ['#8fb84a', '#7aa841', '#a3c958', '#6d9a3c', '#b6d06a'];
    for (let i = 0; i < this.count; i++) {
      c.set(tints[Math.floor(rng() * tints.length)]);
      c.multiplyScalar(0.85 + rng() * 0.3);
      colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b;
    }
    geo.setAttribute('aColor', new THREE.InstancedBufferAttribute(colors, 3));

    const mesh = new THREE.InstancedMesh(geo, this._mat, this.count);
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    this.mesh = mesh;
    this.geo = geo;
    this._px = new Float32Array(this.count);
    this._pz = new Float32Array(this.count);
    for (let i = 0; i < this.count; i++) this._place(i, center);
    mesh.instanceMatrix.needsUpdate = true;
    return mesh;
  }

  _place(i, center) {
    const rng = this._rng;
    const t = this.terrain;
    let x = 0, z = 0, h = 0, tries = 0;
    do {
      const a = rng() * TAU;
      const r = Math.sqrt(rng()) * this.radius;
      x = center.x + Math.cos(a) * r;
      z = center.z + Math.sin(a) * r;
      h = t.heightAt(x, z);
      tries++;
    } while (tries < 6 && (h < t.waterLevel + 0.35 || t.slopeAt(x, z) > 0.72));

    const s = 0.65 + rng() * 0.75;
    const mat = new THREE.Matrix4();
    mat.compose(
      new THREE.Vector3(x, h - 0.04, z),
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rng() * TAU),
      new THREE.Vector3(s, s * (0.8 + rng() * 0.5), s)
    );
    if (this.mesh) this.mesh.setMatrixAt(i, mat);
    this._px[i] = x; this._pz[i] = z;
  }

  attach(scene, center) {
    this.scene = scene;
    this.build(center);
    scene.add(this.mesh);
  }

  update(dt, playerPos, sky, quality = 1) {
    const m = this.mesh;
    if (!m) return;
    this._mat.uniforms.uTime.value += dt;
    this._mat.uniforms.uPlayer.value.copy(playerPos);
    this._mat.uniforms.uSunColor.value.copy(sky.uniforms.uSunColor.value);
    this._mat.uniforms.uAmbColor.value.copy(sky.hemi.color);
    const fog = this.scene && this.scene.fog;
    if (fog) {
      this._mat.uniforms.uFogColor.value.copy(fog.color);
      this._mat.uniforms.uFogDensity.value = fog.density;
    }
    this._mat.uniforms.uNight.value = sky.uniforms.uNight.value;

    // 环形回收：每帧迁移少量离玩家过远的草
    const budget = Math.round(90 * quality);
    const R2 = (this.radius * 0.96) ** 2;
    let changed = false;
    for (let k = 0; k < budget; k++) {
      const i = this._cursor++ % this.count;
      const dx = this._px[i] - playerPos.x, dz = this._pz[i] - playerPos.z;
      if (dx * dx + dz * dz > R2) { this._place(i, playerPos); changed = true; }
    }
    if (changed) m.instanceMatrix.needsUpdate = true;
  }
}

/* ── 汇总 ─────────────────────────────────────────────────── */
export class Vegetation {
  constructor(scene, terrain, sky) {
    this.scene = scene;
    this.terrain = terrain;
    this.sky = sky;
    this.group = new THREE.Group();
    this.group.name = 'vegetation';
    scene.add(this.group);
    this.grass = new GrassField(scene, terrain, 20000);
    this._buildTrees();
    this._buildRocks();
    this._buildBushes();
    this._buildFlowers();
  }

  _rndPoints(count, rng, filter) {
    const out = [];
    let tries = 0;
    while (out.length < count && tries < count * 40) {
      tries++;
      const a = rng() * TAU;
      const r = Math.sqrt(rng()) * 330;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (filter(x, z)) out.push([x, z]);
    }
    return out;
  }

  _buildTrees() {
    const rng = makeRng(90210);
    const t = this.terrain;
    const pts = this._rndPoints(210, rng, (x, z) => {
      const d = Math.hypot(x, z);
      if (d < 12) return false;
      const dl = Math.hypot(x - 120, z + 104);
      if (dl < 70) return false;
      const da = Math.hypot(x + 150, z - 152);
      if (da < 34) return false;
      return t.canPlace(x, z, 0.5) && this.terrain.heightAt(x, z) < 52;
    });

    const variants = [broadleafGeo(makeRng(1)), broadleafGeo(makeRng(2)), pineGeo(makeRng(3)), pineGeo(makeRng(4))];
    this.trees = [];
    const trunkMat = toon('#7a5b43');
    const leafMats = [toon('#5f8f39'), toon('#4f7c32'), toon('#3f6b34'), toon('#638f3f')];

    for (let v = 0; v < variants.length; v++) {
      const { trunk, leaves } = variants[v];
      const n = Math.floor(pts.length / variants.length);
      const tm = new THREE.InstancedMesh(trunk, trunkMat, n);
      const lm = new THREE.InstancedMesh(leaves, leafMats[v], n);
      tm.castShadow = true; lm.castShadow = true; lm.receiveShadow = true;
      const m4 = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      const col = new THREE.Color();
      const counted = { tm: 0 };
      for (let i = 0; i < n; i++) {
        const [x, z] = pts[v * n + i];
        const y = this.terrain.heightAt(x, z) - 0.15;
        const s = 0.75 + rng() * 0.7;
        q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rng() * TAU);
        m4.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(s, s * (0.9 + rng() * 0.35), s));
        tm.setMatrixAt(i, m4); lm.setMatrixAt(i, m4);
        col.setHSL(0.24 + (rng() - 0.5) * 0.045, 0.42 + rng() * 0.12, 0.42 + rng() * 0.12);
        lm.setColorAt(i, col);
        counted.tm++;
      }
      lm.instanceColor && (lm.instanceColor.needsUpdate = true);
      tm.computeBoundingSphere?.(); lm.computeBoundingSphere?.();
      this.group.add(tm, lm);
      this.trees.push(tm, lm);
    }
  }

  _buildRocks() {
    const rng = makeRng(31337);
    const t = this.terrain;
    const pts = this._rndPoints(120, rng, (x, z) => {
      if (Math.hypot(x - 120, z + 104) < 60) return false;
      return t.heightAt(x, z) > t.waterLevel + 0.6;
    });
    const geo = jitterGeometry(new THREE.IcosahedronGeometry(1, 2), 0.28, makeRng(9));
    const mat = toon('#a09788');
    const mesh = new THREE.InstancedMesh(geo, mat, pts.length);
    mesh.castShadow = true; mesh.receiveShadow = true;
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), col = new THREE.Color();
    pts.forEach(([x, z], i) => {
      const y = t.heightAt(x, z);
      const s = 0.4 + rng() * 1.1;
      q.setFromEuler(new THREE.Euler(rng() * 0.5, rng() * TAU, rng() * 0.5));
      m4.compose(new THREE.Vector3(x, y + s * 0.15, z), q, new THREE.Vector3(s * (0.8 + rng() * 0.6), s * (0.6 + rng() * 0.5), s));
      mesh.setMatrixAt(i, m4);
      col.setHSL(0.09, 0.06 + rng() * 0.06, 0.42 + rng() * 0.14);
      mesh.setColorAt(i, col);
    });
    mesh.instanceColor && (mesh.instanceColor.needsUpdate = true);
    mesh.computeBoundingSphere?.();
    this.group.add(mesh);
  }

  _buildBushes() {
    const rng = makeRng(5150);
    const pts = this._rndPoints(260, rng, (x, z) => Math.hypot(x, z) > 14 && this.terrain.canPlace(x, z, 0.55));
    const geo = jitterGeometry(new THREE.IcosahedronGeometry(0.52, 1), 0.25, makeRng(4));
    geo.scale(1.25, 1.05, 1.25);
    const mat = toon('#5d8a3f');
    const mesh = new THREE.InstancedMesh(geo, mat, pts.length);
    mesh.castShadow = true; mesh.receiveShadow = true;
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion();
    pts.forEach(([x, z], i) => {
      const y = this.terrain.heightAt(x, z);
      const s = 0.45 + rng() * 0.6;
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rng() * TAU);
      m4.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(s, s * 0.8, s));
      mesh.setMatrixAt(i, m4);
    });
    mesh.computeBoundingSphere?.();
    this.group.add(mesh);
  }

  _buildFlowers() {
    const rng = makeRng(8080);
    const pts = this._rndPoints(700, rng, (x, z) => {
      if (Math.hypot(x, z) > 170) return false;
      const h = this.terrain.heightAt(x, z);
      return h > this.terrain.waterLevel + 1.5 && this.terrain.slopeAt(x, z) < 0.45;
    });
    const tex = (ctx, w, h) => {
      ctx.clearRect(0, 0, w, h);
      ctx.translate(w / 2, h / 2);
      for (let i = 0; i < 5; i++) {
        ctx.rotate(TAU / 5);
        ctx.beginPath();
        ctx.ellipse(0, -w * 0.17, w * 0.13, w * 0.20, 0, 0, TAU);
        ctx.fillStyle = '#fffdf6'; ctx.fill();
      }
      ctx.beginPath(); ctx.arc(0, 0, w * 0.10, 0, TAU);
      ctx.fillStyle = '#ffd95e'; ctx.fill();
    };
    const mat = new THREE.MeshBasicMaterial({
      map: (() => { const c = document.createElement('canvas'); c.width = c.height = 64; tex(c.getContext('2d'), 64, 64); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t; })(),
      transparent: true, alphaTest: 0.4, side: THREE.DoubleSide, fog: true,
    });
    const geo = new THREE.PlaneGeometry(0.34, 0.34);
    geo.translate(0, 0.2, 0);
    const mesh = new THREE.InstancedMesh(geo, mat, pts.length * 2);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), col = new THREE.Color();
    let n = 0;
    for (const [x, z] of pts) {
      if (n >= mesh.count) break;
      const y = this.terrain.heightAt(x, z);
      const s = 0.7 + rng() * 0.8;
      for (let k = 0; k < 2; k++) {
        q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rng() * TAU);
        m4.compose(new THREE.Vector3(x + (rng() - 0.5) * 0.5, y, z + (rng() - 0.5) * 0.5), q, new THREE.Vector3(s, s, s));
        mesh.setMatrixAt(n, m4);
        col.setHSL(rng() < 0.5 ? 0.13 : 0.95, 0.45, 0.85);
        mesh.setColorAt(n, col);
        n++;
      }
    }
    mesh.count = n;
    mesh.computeBoundingSphere?.();
    this.group.add(mesh);
  }

  attachGrass(scene, center) {
    this.grass.attach(scene, center);
  }

  update(dt, playerPos, sky, quality) {
    this.grass.update(dt, playerPos, sky, quality);
  }
}

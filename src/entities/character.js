import * as THREE from 'three';
import { gradientMap, damp, clamp, lerp, TAU, mergeGeoms, easeOutCubic, easeOutBack } from '../core/utils.js';

const RAMP = gradientMap(['#6f7c92', '#bdc9d6', '#ffffff'], 4);
const OUTLINE_COLOR = '#241a12';

export const ELEMENT_COLORS = {
  anemo: '#79cfae', pyro: '#ff7b4a', hydro: '#4fc3ff', electro: '#b98cff',
  cryo: '#9fe8f5', geo: '#f7c14b', dendro: '#a5d84a', phys: '#e8e2d8',
};

/** 二次元材质：toon ramp + 边缘光（rim）补丁 */
export function animeMaterial(color, opts = {}) {
  const { rim, rimColor, ...rest } = opts;
  const mat = new THREE.MeshToonMaterial({ color, gradientMap: RAMP, ...rest });
  const rimCol = new THREE.Color(rimColor || '#cfe4ff');
  const rimK = rim ?? 0.30;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uRim = { value: rimCol };
    shader.uniforms.uRimK = { value: rimK };
    shader.vertexShader = 'varying vec3 vRimN; varying vec3 vRimV;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
       vRimN = normalize(normalMatrix * normal);
       vRimV = normalize(-(modelViewMatrix * vec4(position, 1.0)).xyz);`
    );
    shader.fragmentShader = 'varying vec3 vRimN; varying vec3 vRimV; uniform vec3 uRim; uniform float uRimK;\n' + shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      `#include <opaque_fragment>
       float rimF = pow(1.0 - clamp(dot(normalize(vRimN), normalize(vRimV)), 0.0, 1.0), 3.4);
       gl_FragColor.rgb += uRim * rimF * uRimK;`
    );
  };
  mat.customProgramCacheKey = () => 'anime' + rimK;
  return mat;
}

const outlineMat = new THREE.ShaderMaterial({
  uniforms: { uColor: { value: new THREE.Color(OUTLINE_COLOR) }, uWidth: { value: 2.0 } },
  vertexShader: /* glsl */`
    uniform float uWidth;
    void main(){
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      vec3 n = normalize(normalMatrix * normal);
      // 屏幕空间等宽（以 900px 视高为基准）
      float w = uWidth * max(0.25, -mv.z) * 0.00185;
      mv.xyz += n * w;
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: /* glsl */`
    uniform vec3 uColor;
    void main(){ gl_FragColor = vec4(uColor, 1.0); }`,
  side: THREE.BackSide,
  depthWrite: true,
});

export function addOutline(mesh, width = 2.0) {
  const m = new THREE.Mesh(mesh.geometry, outlineMat.clone());
  m.material.uniforms.uWidth.value = width;
  m.castShadow = false; m.receiveShadow = false;
  m.position.copy(mesh.position);
  m.quaternion.copy(mesh.quaternion);
  m.scale.copy(mesh.scale);
  return m;
}

/* ── 面部贴图 ─────────────────────────────────────────────── */
const faceCache = new Map();
function faceTexture(palette, closed) {
  const key = palette.eyes + (closed ? 'c' : 'o');
  if (faceCache.has(key)) return faceCache.get(key);
  const W = 512, H = 168;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const c = cv.getContext('2d');
  const eye = palette.eyes;
  const dark = '#3a2430';

  const drawEye = (cx, dir) => {
    c.save();
    c.translate(cx, H * 0.46);
    const ew = W * 0.104, eh = H * 0.31;
    if (closed) {
      c.strokeStyle = dark; c.lineWidth = H * 0.05; c.lineCap = 'round';
      c.beginPath(); c.moveTo(-ew, 0); c.quadraticCurveTo(0, eh * 0.55, ew, 0); c.stroke();
      c.restore(); return;
    }
    c.beginPath(); c.ellipse(0, 0, ew, eh, 0, 0, TAU);
    c.fillStyle = '#fbf7f2'; c.fill();
    const g = c.createLinearGradient(0, -eh, 0, eh);
    g.addColorStop(0, '#1b1424');
    g.addColorStop(0.30, eye);
    g.addColorStop(1, '#ffffff');
    c.beginPath(); c.ellipse(0, eh * 0.06, ew * 0.76, eh * 0.88, 0, 0, TAU);
    c.fillStyle = g; c.fill();
    c.beginPath(); c.ellipse(0, eh * 0.02, ew * 0.30, eh * 0.48, 0, 0, TAU);
    c.fillStyle = '#241a2a'; c.fill();
    c.beginPath(); c.ellipse(-ew * 0.28, -eh * 0.34, ew * 0.25, eh * 0.27, -0.3, 0, TAU);
    c.fillStyle = 'rgba(255,255,255,.97)'; c.fill();
    c.beginPath(); c.ellipse(ew * 0.30, eh * 0.42, ew * 0.15, eh * 0.14, 0, 0, TAU);
    c.fillStyle = 'rgba(255,255,255,.55)'; c.fill();
    c.beginPath(); c.lineWidth = H * 0.05; c.strokeStyle = dark; c.lineCap = 'round';
    c.moveTo(-ew * 1.02, -eh * 0.24);
    c.quadraticCurveTo(0, -eh * 1.18, ew * 1.02, -eh * 0.30);
    c.stroke();
    c.beginPath(); c.lineWidth = H * 0.034;
    c.moveTo(dir * ew * 0.98, -eh * 0.34); c.lineTo(dir * ew * 1.18, -eh * 0.56); c.stroke();
    c.restore();
  };

  drawEye(W * 0.315, -1);
  drawEye(W * 0.685, 1);
  c.strokeStyle = 'rgba(60,40,45,.8)'; c.lineWidth = H * 0.024; c.lineCap = 'round';
  for (const x of [W * 0.315, W * 0.685]) {
    c.beginPath(); c.moveTo(x - W * 0.05, H * 0.19);
    c.quadraticCurveTo(x, H * 0.12, x + W * 0.05, H * 0.18); c.stroke();
  }
  c.strokeStyle = 'rgba(150,80,90,.72)'; c.lineWidth = H * 0.019;
  c.beginPath(); c.moveTo(W * 0.5 - W * 0.02, H * 0.84);
  c.quadraticCurveTo(W * 0.5, H * 0.885, W * 0.5 + W * 0.02, H * 0.84); c.stroke();
  for (const x of [W * 0.20, W * 0.80]) {
    const rg = c.createRadialGradient(x, H * 0.68, 0, x, H * 0.68, W * 0.055);
    rg.addColorStop(0, 'rgba(255,150,150,.28)'); rg.addColorStop(1, 'rgba(255,150,150,0)');
    c.fillStyle = rg;
    c.beginPath(); c.ellipse(x, H * 0.68, W * 0.058, H * 0.15, 0, 0, TAU); c.fill();
  }
  c.fillStyle = 'rgba(170,120,110,.20)';
  c.beginPath(); c.ellipse(W * 0.5, H * 0.70, W * 0.007, H * 0.028, 0, 0, TAU); c.fill();

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  faceCache.set(key, tex);
  return tex;
}

/* ── 几何辅助 ─────────────────────────────────────────────── */
function taperedStrand(len, r0, r1, segs = 3) {
  const g = new THREE.CylinderGeometry(r1, r0, len, 6, segs, true);
  g.translate(0, -len / 2, 0);
  return g;
}
function lathe(profile, seg = 16) {
  return new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), seg);
}
function capsule(r, len) { return new THREE.CapsuleGeometry(r, len, 4, 10); }

/** 发片：严格贴着颅骨球面向下扫的带状面片，末端收尖 */
function hairPlate(opts) {
  const {
    theta = 0, yStart = 0.165, yEnd = 0.095, w0 = 0.05, w1 = 0.006,
    R = 0.126, cy = 0.05, offset = 0.007, flare = 0.008, curve = 0, segs = 6,
  } = opts;
  const pos = [], uv = [], idx = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const y = lerp(yStart, yEnd, t);
    const dy = y - cy;
    const base = Math.sqrt(Math.max(0.0009, R * R - dy * dy));
    const rr = base + offset + flare * t * t;
    const th = theta + curve * t * t;
    const w = lerp(w0, w1, Math.pow(t, 0.7));
    const tx = Math.cos(th), tz = -Math.sin(th);
    const cx = Math.sin(th) * rr, cz = Math.cos(th) * rr;
    pos.push(cx - tx * w, y, cz - tz * w, cx + tx * w, y, cz + tz * w);
    uv.push(0, t, 1, t);
  }
  for (let i = 0; i < segs; i++) {
    const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
    idx.push(a, c, b, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/**
 * 程序化二次元角色。朝向 +Z，原点在脚底，总高约 1.64m。
 * 没有骨骼文件：Group 层级 + 程序化关键帧。
 */
export class CharacterRig {
  constructor(opts) {
    const { element = 'anemo', weapon = 'sword', palette = {}, scale = 1, outline = true } = opts;
    this.element = element;
    this.weaponType = weapon;
    this.scale = scale;
    this.palette = {
      hair: '#d9cdb8', cloth: '#2f6f63', accent: '#e7c98a', skin: '#f6d9c4', eyes: '#79cfae',
      trim: '#f2e6c8', pants: '#3b3a4a', ...palette,
    };
    this.root = new THREE.Group();
    this.root.name = 'character';
    this.bob = new THREE.Group();
    this.root.add(this.bob);
    this.outline = outline;
    this._tmp = new THREE.Vector3();
    this.bones = {};

    this._buildBody();
    this._buildHead();
    this._buildHair();
    this.root.scale.setScalar(scale);

    this.anim = { name: 'idle', t: 0, dur: 0, attackIndex: 0, locked: false };
    this.clock = 0;
    this.blinkT = 2 + Math.random() * 3;
    this.blink = 0;
    this.faceOpen = this.faceMesh ? this.faceMesh.material.map : null;
    this.faceClosed = this.faceMesh ? faceTexture(this.palette, true) : null;
    this._speed = 0;
  }

  _mat(color, opts = {}) {
    return animeMaterial(color, { rimColor: '#d6e6ff', rim: 0.26, ...opts });
  }

  _add(parent, mesh, outlineWidth = 2.0, cast = true) {
    mesh.castShadow = cast;
    mesh.receiveShadow = false;
    parent.add(mesh);
    if (this.outline && outlineWidth > 0) {
      const o = addOutline(mesh, outlineWidth);
      parent.add(o);
      mesh.userData.outline = o;
    }
    return mesh;
  }

  _bone(name, parent, x = 0, y = 0, z = 0) {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.name = name;
    parent.add(g);
    this.bones[name] = g;
    return g;
  }

  _buildBody() {
    const p = this.palette;
    const dark = (c, k = 0.72) => '#' + new THREE.Color(c).multiplyScalar(k).getHexString();
    const leather = dark(p.pants, 0.85);
    const hips = this._bone('hips', this.bob, 0, 0.90, 0);

    /* 骨盆 / 短裤 */
    const pelvis = new THREE.Mesh(lathe([[0.005, -0.10], [0.092, -0.075], [0.106, -0.01], [0.098, 0.05], [0.005, 0.07]], 16), this._mat(p.pants));
    pelvis.scale.z = 0.80;
    this._add(hips, pelvis, 2.0);

    /* 躯干 */
    const spine = this._bone('spine', hips, 0, 0.03, 0);
    const torso = new THREE.Mesh(lathe([
      [0.005, 0.0], [0.090, 0.02], [0.096, 0.10], [0.116, 0.20], [0.134, 0.29], [0.124, 0.35], [0.060, 0.39], [0.005, 0.40],
    ], 18), this._mat(p.cloth));
    torso.scale.z = 0.70;
    this._add(spine, torso, 2.0);

    /* 内衬 + 领口 */
    const inner = new THREE.Mesh(lathe([[0.005, 0.09], [0.076, 0.14], [0.096, 0.27], [0.005, 0.30]], 14), this._mat(p.trim, { side: THREE.DoubleSide }));
    inner.scale.z = 0.68;
    inner.position.z = 0.014;
    this._add(spine, inner, 1.2);

    /* 斜挎带 */
    const strap = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.46, 0.014), this._mat(p.accent));
    strap.position.set(-0.01, 0.19, 0.088);
    strap.rotation.set(0.06, 0, 0.62);
    this._add(spine, strap, 1.2);

    /* 元素徽记 */
    const plate = new THREE.Mesh(new THREE.CircleGeometry(0.038, 18), new THREE.MeshBasicMaterial({
      color: new THREE.Color(ELEMENT_COLORS[this.element] || '#ffffff'),
      transparent: true, opacity: 0.8, side: THREE.DoubleSide, toneMapped: false,
    }));
    plate.position.set(0, 0.20, 0.100);
    spine.add(plate);
    this.emblem = plate;
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.046, 0.005, 6, 20), this._mat(p.accent));
    ring.position.set(0, 0.20, 0.098);
    this._add(spine, ring, 0);

    /* 腰带 + 扣 */
    const belt = new THREE.Mesh(new THREE.TorusGeometry(0.102, 0.015, 6, 22), this._mat(leather));
    belt.rotation.x = Math.PI / 2;
    belt.position.set(0, 0.045, 0);
    belt.scale.set(1, 1, 0.76);
    this._add(spine, belt, 1.2);
    const buckle = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.045, 0.02), this._mat(p.accent));
    buckle.position.set(0, 0.045, 0.085);
    this._add(spine, buckle, 1.0);

    /* 外袍：前开，下摆微张 */
    const coatDS = this._mat(p.cloth, { side: THREE.DoubleSide, rim: 0.34 });
    const coat = new THREE.Mesh(new THREE.CylinderGeometry(0.102, 0.198, 0.30, 22, 1, true, -Math.PI * 0.78, Math.PI * 1.56), coatDS);
    coat.position.set(0, -0.135, 0);
    this._add(hips, coat, 1.8);
    const hem = new THREE.Mesh(new THREE.CylinderGeometry(0.198, 0.202, 0.016, 22, 1, true, -Math.PI * 0.78, Math.PI * 1.56), this._mat(p.accent, { side: THREE.DoubleSide }));
    hem.position.set(0, -0.285, 0);
    this._add(hips, hem, 1.2);
    /* 后摆长一点的燕尾 */
    const tail = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.20, 0.22, 12, 1, true, Math.PI * 0.35, Math.PI * 0.95), this._mat(p.cloth, { side: THREE.DoubleSide }));
    tail.position.set(0, -0.30, -0.02);
    this._add(hips, tail, 1.6);

    /* 披风 */
    const capeRoot = this._bone('capeRoot', spine, 0, 0.34, -0.078);
    const cape = new THREE.Mesh(new THREE.PlaneGeometry(0.28, 0.36, 3, 4), this._mat(p.accent, { side: THREE.DoubleSide, rim: 0.45 }));
    cape.position.set(0, -0.18, 0);
    this._add(capeRoot, cape, 1.5);
    const capeMid = this._bone('capeMid', capeRoot, 0, -0.36, 0);
    const cape2 = new THREE.Mesh(new THREE.PlaneGeometry(0.24, 0.30, 3, 3), this._mat(p.accent, { side: THREE.DoubleSide, rim: 0.45 }));
    cape2.position.set(0, -0.15, 0);
    this._add(capeMid, cape2, 1.5);

    /* 脖子 */
    const neck = this._bone('neck', spine, 0, 0.375, 0);
    const neckMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.043, 0.11, 10), this._mat(p.skin));
    neckMesh.position.y = 0.025;
    this._add(neck, neckMesh, 1.2);
    const collar = new THREE.Mesh(new THREE.TorusGeometry(0.052, 0.012, 6, 16), this._mat(p.accent));
    collar.rotation.x = Math.PI / 2;
    collar.position.y = 0.005;
    this._add(neck, collar, 0.9);
    const head = this._bone('head', neck, 0, 0.115, 0);

    /* 手臂 */
    const mkArm = (side) => {
      const s = side === 'L' ? 1 : -1;
      const shoulder = this._bone('shoulder' + side, spine, s * 0.128, 0.312, 0);
      const pad = new THREE.Mesh(new THREE.SphereGeometry(0.050, 12, 8), this._mat(p.accent));
      pad.scale.set(1.15, 0.62, 1.0);
      pad.position.set(s * 0.008, 0.010, 0);
      this._add(shoulder, pad, 1.4);
      const upperArm = this._bone('upperArm' + side, shoulder, s * 0.026, -0.012, 0);
      const ua = new THREE.Mesh(capsule(0.041, 0.175), this._mat(p.cloth));
      ua.position.y = -0.11;
      this._add(upperArm, ua, 1.8);
      const foreArm = this._bone('foreArm' + side, upperArm, 0, -0.245, 0);
      const fa = new THREE.Mesh(capsule(0.034, 0.155), this._mat(p.cloth));
      fa.position.y = -0.095;
      this._add(foreArm, fa, 1.8);
      const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.043, 0.040, 0.055, 12), this._mat(p.accent));
      cuff.position.y = -0.175;
      this._add(foreArm, cuff, 1.0);
      const hand = this._bone('hand' + side, foreArm, 0, -0.205, 0);
      const hm = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.078, 0.036), this._mat(leather));
      hm.position.y = -0.034;
      this._add(hand, hm, 1.2);
      const thumb = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.036, 0.02), this._mat(leather));
      thumb.position.set(s * 0.028, -0.028, 0.012);
      this._add(hand, thumb, 0.8);
    };
    mkArm('L'); mkArm('R');

    /* 腿：大腿(紧身裤) + 长靴 */
    const mkLeg = (side) => {
      const s = side === 'L' ? 1 : -1;
      const thigh = this._bone('thigh' + side, hips, s * 0.070, -0.045, 0);
      const th = new THREE.Mesh(capsule(0.062, 0.245), this._mat(p.pants));
      th.position.y = -0.175;
      this._add(thigh, th, 1.8);
      const shin = this._bone('shin' + side, thigh, 0, -0.395, 0);
      const sh = new THREE.Mesh(capsule(0.047, 0.215), this._mat(leather));
      sh.position.y = -0.165;
      this._add(shin, sh, 1.8);
      const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.055, 0.05, 12), this._mat(p.accent));
      cuff.position.y = -0.035;
      this._add(shin, cuff, 1.0);
      const boot = new THREE.Mesh(new THREE.CylinderGeometry(0.053, 0.047, 0.20, 12), this._mat(leather));
      boot.position.y = -0.255;
      this._add(shin, boot, 1.4);
      const foot = this._bone('foot' + side, shin, 0, -0.385, 0.006);
      const ft = new THREE.Mesh(new THREE.BoxGeometry(0.070, 0.055, 0.165), this._mat(leather));
      ft.position.set(0, 0.0, 0.042);
      this._add(foot, ft, 1.4);
      const toe = new THREE.Mesh(new THREE.SphereGeometry(0.036, 10, 8), this._mat(p.accent));
      toe.scale.set(1.0, 0.7, 1.1);
      toe.position.set(0, 0.0, 0.115);
      this._add(foot, toe, 1.0);
    };
    mkLeg('L'); mkLeg('R');

    this._buildWeapon();
  }

  _buildHead() {
    const p = this.palette;
    const head = this.bones.head;
    const R = 0.119;
    const cy = 0.05;
    const skull = new THREE.Mesh(new THREE.SphereGeometry(R, 28, 20), this._mat(p.skin, { rim: 0.16 }));
    skull.scale.set(1.0, 1.04, 0.94);
    skull.position.y = cy;
    this._add(head, skull, 1.5);
    this.skull = skull;

    // 下巴：倒锥，和颅骨接出二次元脸型的下半部
    const chin = new THREE.Mesh(new THREE.ConeGeometry(R * 0.74, 0.10, 20, 1, true), this._mat(p.skin, { rim: 0.16 }));
    chin.rotation.x = Math.PI;
    chin.position.set(0, -0.018, 0.006);
    chin.scale.set(1.0, 1.0, 0.92);
    this._add(head, chin, 1.5);

    // 面部贴图：从额头到下巴的球面片
    const phiLen = 1.80, thetaStart = 1.00, thetaLen = 1.58;
    const faceGeo = new THREE.SphereGeometry(R * 1.006, 28, 20, Math.PI / 2 - phiLen / 2, phiLen, thetaStart, thetaLen);
    faceGeo.scale(1.0, 1.04, 0.945);
    faceGeo.translate(0, cy, 0);
    const faceMat = new THREE.MeshBasicMaterial({
      map: faceTexture(p, false), transparent: true, depthWrite: false, side: THREE.FrontSide, toneMapped: false,
    });
    const face = new THREE.Mesh(faceGeo, faceMat);
    face.renderOrder = 5;
    head.add(face);
    this.faceMesh = face;

    for (const s of [-1, 1]) {
      const ear = new THREE.Mesh(new THREE.SphereGeometry(0.023, 8, 6), this._mat(p.skin));
      ear.scale.set(0.5, 1.0, 0.9);
      ear.position.set(s * 0.119, 0.045, 0.004);
      head.add(ear);
    }
  }

  _buildHair() {
    const p = this.palette;
    const head = this.bones.head;
    const hairMat = this._mat(p.hair, { rim: 0.40, rimColor: '#ffffff' });
    const hairMatDS = new THREE.MeshToonMaterial({
      color: new THREE.Color(p.hair), gradientMap: RAMP, side: THREE.DoubleSide,
    });
    const R = 0.119, cy = 0.05;

    // 头顶罩（只覆盖到眉线以上）
    const cap = new THREE.Mesh(new THREE.SphereGeometry(R * 1.03, 26, 18, 0, TAU, 0, Math.PI * 0.42), hairMat);
    cap.scale.set(1.0, 1.045, 0.965);
    cap.position.y = cy;
    this._add(head, cap, 1.8);

    // 后脑（留出面部缺口）
    const back = new THREE.Mesh(new THREE.SphereGeometry(R * 1.045, 26, 18, Math.PI / 2 + 0.50, TAU - 1.00, 0, Math.PI * 0.92), hairMat);
    back.scale.set(1.0, 1.045, 0.965);
    back.position.y = cy;
    this._add(head, back, 1.8);

    const plates = [];
    const addPlate = (o) => plates.push(hairPlate({ R, cy, ...o }));

    // 主刘海：从头顶扫到眉上
    const bangs = [
      { theta: -0.92, yStart: 0.150, yEnd: 0.085, w0: 0.052, curve: -0.20 },
      { theta: -0.50, yStart: 0.172, yEnd: 0.098, w0: 0.062, curve: -0.08 },
      { theta: -0.05, yStart: 0.178, yEnd: 0.100, w0: 0.058, curve: 0.04 },
      { theta: 0.42, yStart: 0.172, yEnd: 0.096, w0: 0.060, curve: 0.10 },
      { theta: 0.88, yStart: 0.152, yEnd: 0.088, w0: 0.050, curve: 0.22 },
    ];
    for (const b of bangs) addPlate({ ...b, w1: 0.005, offset: 0.021, flare: 0.012 });
    // 碎发层：更短、更贴
    for (let i = 0; i < 4; i++) {
      const th = -0.68 + i * 0.45;
      addPlate({ theta: th, yStart: 0.176, yEnd: 0.128 - (i % 2) * 0.012, w0: 0.040, w1: 0.004, offset: 0.030, flare: 0.010, curve: th * 0.3 });
    }
    // 侧发：贴脸垂到下颌
    addPlate({ theta: -1.06, yStart: 0.140, yEnd: -0.035, w0: 0.046, w1: 0.006, offset: 0.018, flare: 0.026, curve: -0.12 });
    addPlate({ theta: 1.08, yStart: 0.140, yEnd: -0.030, w0: 0.044, w1: 0.006, offset: 0.018, flare: 0.026, curve: 0.12 });
    // 后颈长发
    for (let i = 0; i < 5; i++) {
      const th = 2.12 + i * 0.24;
      addPlate({ theta: th, yStart: 0.150, yEnd: -0.055, w0: 0.058, w1: 0.008, offset: 0.022, flare: 0.028, curve: (th - Math.PI) * 0.16 });
    }

    const hairMesh = new THREE.Mesh(mergeGeoms(plates), hairMatDS);
    hairMesh.castShadow = true;
    head.add(hairMesh);
    const hairOutline = addOutline(hairMesh, 1.6);
    head.add(hairOutline);

    // 马尾
    const tailRoot = this._bone('hairTail0', head, 0, 0.155, -0.075);
    tailRoot.rotation.x = 0.85;
    let parent = tailRoot;
    for (let i = 0; i < 3; i++) {
      const seg = new THREE.Mesh(taperedStrand(0.15, 0.058 - i * 0.013, 0.046 - i * 0.013, 3), hairMat);
      seg.position.y = -0.13;
      this._add(parent, seg, 1.5);
      const next = this._bone('hairTail' + (i + 1), parent, 0, -0.145, 0);
      parent = next;
    }

    // 呆毛
    const ahoge = new THREE.Mesh(new THREE.ConeGeometry(0.009, 0.125, 4), hairMat);
    ahoge.position.set(0.012, 0.185, 0.012);
    ahoge.rotation.set(-0.5, 0, 0.32);
    this._add(head, ahoge, 0.9);
  }

  _buildWeapon() {
    const p = this.palette;
    const hand = this.bones.handR;
    const group = new THREE.Group();
    hand.add(group);
    const steel = this._mat('#cfd4de', { rimColor: '#ffffff', rim: 0.55 });
    const gold = this._mat(p.accent);
    this.weapon = group;

    if (this.weaponType === 'sword') {
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.038, 0.56, 0.010), steel);
      blade.position.set(0, -0.34, 0);
      this._add(group, blade, 1.0);
      const tip = new THREE.Mesh(new THREE.ConeGeometry(0.030, 0.10, 4), steel);
      tip.rotation.set(Math.PI, Math.PI / 4, 0);
      tip.position.set(0, -0.66, 0);
      this._add(group, tip, 1.0);
      const guard = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.026, 0.032), gold);
      guard.position.set(0, -0.06, 0);
      this._add(group, guard, 0.9);
      const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.019, 0.15, 8), this._mat('#4a3324'));
      grip.position.set(0, 0.02, 0);
      this._add(group, grip, 0.9);
    } else if (this.weaponType === 'polearm') {
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 1.30, 8), this._mat('#6b4a2f'));
      shaft.position.set(0, -0.42, 0);
      this._add(group, shaft, 0.9);
      const head1 = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.22, 4), steel);
      head1.position.set(0, -1.12, 0);
      head1.rotation.x = Math.PI;
      this._add(group, head1, 0.9);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.05, 0.011, 5, 12), gold);
      ring.rotation.x = Math.PI / 2;
      ring.position.set(0, -1.0, 0);
      this._add(group, ring, 0.9);
    } else if (this.weaponType === 'claymore') {
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.84, 0.028), steel);
      blade.position.set(0, -0.50, 0);
      this._add(group, blade, 1.2);
      const tip = new THREE.Mesh(new THREE.ConeGeometry(0.105, 0.17, 4), steel);
      tip.rotation.set(Math.PI, Math.PI / 4, 0);
      tip.position.set(0, -1.0, 0);
      this._add(group, tip, 1.2);
      const guard = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.045, 0.055), gold);
      guard.position.set(0, -0.06, 0);
      this._add(group, guard, 1.2);
    } else if (this.weaponType === 'bow') {
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0, 0.40, 0.05), new THREE.Vector3(0.055, 0.10, 0),
        new THREE.Vector3(0.02, -0.18, -0.03), new THREE.Vector3(0, -0.40, 0),
      ]);
      group.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 12, 0.014, 5, false), gold));
      const string = new THREE.Mesh(new THREE.CylinderGeometry(0.003, 0.003, 0.80, 3), new THREE.MeshBasicMaterial({ color: 0xffffff }));
      string.position.set(0.045, 0, 0);
      group.add(string);
    } else {
      const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.095, 0), new THREE.MeshBasicMaterial({
        color: new THREE.Color(ELEMENT_COLORS[this.element]), transparent: true, opacity: 0.92, toneMapped: false,
      }));
      core.position.set(0, -0.13, 0);
      group.add(core);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.125, 0.007, 4, 20), gold);
      ring.rotation.x = Math.PI / 2.4;
      ring.position.set(0, -0.13, 0);
      group.add(ring);
      this.catalyst = { core, ring };
    }
    group.rotation.set(0.55, 0, 0.05);
  }

  /* ── 动画 ────────────────────────────────────────────── */
  setPose(name) {
    if (this.anim.locked && name !== 'idle') return;
    this.anim.name = name;
    this.anim.t = 0;
  }

  playAttack(index = 0, dur = 0.5) {
    this.anim.name = 'attack'; this.anim.attackIndex = index;
    this.anim.t = 0; this.anim.dur = dur; this.anim.locked = true;
    return dur;
  }
  playSkill(dur = 0.7) {
    this.anim.name = 'skill'; this.anim.t = 0; this.anim.dur = dur; this.anim.locked = true;
    return dur;
  }
  playBurst(dur = 1.1) {
    this.anim.name = 'burst'; this.anim.t = 0; this.anim.dur = dur; this.anim.locked = true;
    return dur;
  }

  _poseLocomotion(dt, speed, grounded, gliding) {
    const B = this.bones;
    const t = this.clock;
    const runF = clamp(speed / 5.2, 0, 1.35);

    if (!grounded) {
      if (gliding) {
        B.upperArmL.rotation.set(-0.25, 0, 1.34);
        B.upperArmR.rotation.set(-0.25, 0, -1.34);
        B.foreArmL.rotation.set(-0.12, 0, 0.12);
        B.foreArmR.rotation.set(-0.12, 0, -0.12);
        B.thighL.rotation.set(-0.30, 0, 0.10);
        B.thighR.rotation.set(-0.18, 0, -0.10);
        B.shinL.rotation.set(0.60, 0, 0);
        B.shinR.rotation.set(0.45, 0, 0);
        B.spine.rotation.set(0.12, 0, 0);
        B.head.rotation.set(0.12, 0, 0);
        B.capeRoot.rotation.set(-0.95 + Math.sin(t * 6) * 0.08, 0, 0);
        B.capeMid.rotation.set(-0.35, 0, 0);
        this.bob.position.y = Math.sin(t * 3) * 0.02;
      } else {
        const falling = this._vy < -1;
        B.upperArmL.rotation.set(falling ? -0.55 : 0.15, 0, falling ? 0.55 : 0.32);
        B.upperArmR.rotation.set(falling ? -0.55 : 0.15, 0, falling ? -0.55 : -0.32);
        B.foreArmL.rotation.set(-0.45, 0, 0.1);
        B.foreArmR.rotation.set(-0.45, 0, -0.1);
        B.thighL.rotation.set(falling ? 0.45 : 0.72, 0, 0.08);
        B.thighR.rotation.set(falling ? 0.18 : 0.32, 0, -0.08);
        B.shinL.rotation.set(falling ? -0.65 : -1.2, 0, 0);
        B.shinR.rotation.set(falling ? -0.3 : -0.8, 0, 0);
        B.spine.rotation.set(0.06, 0, 0);
        this.bob.position.y = 0;
      }
      return;
    }

    if (speed > 0.35) {
      const phase = t * (7.0 + runF * 5.2);
      const amp = 0.52 + runF * 0.46;
      B.thighL.rotation.set(Math.sin(phase) * amp - 0.05, 0, 0.03);
      B.thighR.rotation.set(Math.sin(phase + Math.PI) * amp - 0.05, 0, -0.03);
      B.shinL.rotation.set(-Math.max(0, Math.sin(phase - 0.9)) * (0.95 + runF * 0.5), 0, 0);
      B.shinR.rotation.set(-Math.max(0, Math.sin(phase + Math.PI - 0.9)) * (0.95 + runF * 0.5), 0, 0);
      B.footL.rotation.set(0.12 + Math.sin(phase) * 0.1, 0, 0);
      B.footR.rotation.set(0.12 - Math.sin(phase) * 0.1, 0, 0);
      B.upperArmL.rotation.set(-Math.sin(phase) * (0.5 + runF * 0.35), 0, 0.2 + runF * 0.08);
      B.upperArmR.rotation.set(Math.sin(phase) * (0.5 + runF * 0.35), 0, -0.2 - runF * 0.08);
      B.foreArmL.rotation.set(-0.5 - runF * 0.55, 0, 0.06);
      B.foreArmR.rotation.set(-0.5 - runF * 0.55, 0, -0.06);
      B.spine.rotation.set(0.10 + runF * 0.22, Math.sin(phase) * 0.06, 0);
      B.neck.rotation.set(-0.06 - runF * 0.1, Math.sin(phase * 0.5) * 0.03, 0);
      B.head.rotation.set(-0.05 - runF * 0.04, 0, Math.sin(phase) * 0.02);
      this.bob.position.y = Math.abs(Math.sin(phase)) * (0.028 + runF * 0.042) - 0.008;
      B.capeRoot.rotation.set(-0.22 - runF * 0.55 + Math.sin(t * 7) * 0.05, 0, 0);
      B.capeMid.rotation.set(-0.08 - runF * 0.25, 0, 0);
      return;
    }

    const b = Math.sin(t * 1.6) * 0.012;
    B.thighL.rotation.set(0.02, 0, 0.015);
    B.thighR.rotation.set(0.02, 0, -0.015);
    B.shinL.rotation.set(-0.03, 0, 0);
    B.shinR.rotation.set(-0.03, 0, 0);
    B.footL.rotation.set(0.02, 0, 0);
    B.footR.rotation.set(0.02, 0, 0);
    B.upperArmL.rotation.set(0.04 + b, 0, 0.19);
    B.upperArmR.rotation.set(0.04 + b, 0, -0.19);
    B.foreArmL.rotation.set(-0.22, 0, 0.08);
    B.foreArmR.rotation.set(-0.22, 0, -0.08);
    B.spine.rotation.set(0.02 + b * 0.6, Math.sin(t * 0.5) * 0.02, 0);
    B.neck.rotation.set(0, Math.sin(t * 0.42) * 0.05, 0);
    B.head.rotation.set(-0.02, Math.sin(t * 0.36) * 0.10, 0);
    B.capeRoot.rotation.set(-0.08 + Math.sin(t * 1.2) * 0.03, 0, 0);
    B.capeMid.rotation.set(-0.04 + Math.sin(t * 1.2 + 0.6) * 0.025, 0, 0);
    this.bob.position.y = Math.sin(t * 1.6) * 0.008;
  }

  _poseAttack(norm) {
    const B = this.bones;
    const k = this.anim.attackIndex % 3;
    if (k === 0) {
      const t = norm;
      const swing = t < 0.26 ? -1.0 * easeOutCubic(t / 0.26) : lerp(-1.0, 1.3, easeOutCubic((t - 0.26) / 0.44));
      B.upperArmR.rotation.set(-1.15 + swing * 0.4, swing * 0.5, -0.55 + swing * 1.55);
      B.foreArmR.rotation.set(-0.35, 0, -0.15);
      B.upperArmL.rotation.set(-0.3, 0, 0.68);
      B.foreArmL.rotation.set(-0.9, 0, 0.2);
      B.spine.rotation.set(0.08, swing * 0.55, 0);
      B.head.rotation.set(0, swing * 0.28, 0);
      B.thighL.rotation.set(0.25, 0, 0.15);
      B.thighR.rotation.set(-0.18, 0, -0.12);
      B.shinL.rotation.set(-0.2, 0, 0);
    } else if (k === 1) {
      const t = norm;
      const swing = t < 0.3 ? -1.1 * easeOutCubic(t / 0.3) : lerp(-1.1, 1.35, easeOutCubic((t - 0.3) / 0.44));
      B.upperArmR.rotation.set(-0.5, -swing * 0.4, 0.4 - swing * 1.45);
      B.foreArmR.rotation.set(-0.5, 0, 0);
      B.upperArmL.rotation.set(-0.5, 0, 0.38);
      B.spine.rotation.set(0.05, -swing * 0.5, 0);
      B.head.rotation.set(0, -swing * 0.22, 0);
      B.thighL.rotation.set(-0.1, 0, 0.12);
      B.thighR.rotation.set(0.22, 0, -0.12);
    } else {
      const t = norm;
      const up = t < 0.34 ? easeOutBack(t / 0.34) : 1;
      const down = t < 0.34 ? 0 : easeOutCubic((t - 0.34) / 0.5);
      B.upperArmR.rotation.set(-2.2 * up + down * 2.9, 0, -0.15);
      B.foreArmR.rotation.set(-0.2 - up * 0.3, 0, 0);
      B.upperArmL.rotation.set(-0.2 - up * 1.6 + down * 1.4, 0, 0.5);
      B.spine.rotation.set(0.05 + up * 0.2 - down * 0.35, 0, 0);
      B.head.rotation.set(-up * 0.14 + down * 0.2, 0, 0);
      B.thighL.rotation.set(0.1, 0, 0.1);
      B.thighR.rotation.set(0.1, 0, -0.1);
      this.bob.position.y = -down * 0.06;
    }
  }

  _poseSkill(norm) {
    const B = this.bones;
    const raise = norm < 0.35 ? easeOutCubic(norm / 0.35) : 1 - easeOutCubic(Math.max(0, (norm - 0.55) / 0.45)) * 0.55;
    B.upperArmR.rotation.set(-1.9 * raise, 0, -0.25 - raise * 0.2);
    B.foreArmR.rotation.set(-0.25, 0, 0);
    B.upperArmL.rotation.set(-0.35 * raise, 0, 0.5 + raise * 0.5);
    B.foreArmL.rotation.set(-0.7, 0, 0.2);
    B.spine.rotation.set(-0.06 * raise, 0.15 * raise, 0);
    B.head.rotation.set(-0.1 * raise, 0.1 * raise, 0);
    B.thighL.rotation.set(0.12, 0, 0.12);
    B.thighR.rotation.set(-0.08, 0, -0.14);
    this.bob.position.y = raise * 0.03;
  }

  _poseBurst(norm) {
    const B = this.bones;
    const up = norm < 0.3 ? easeOutCubic(norm / 0.3) : 1;
    const settle = norm > 0.7 ? easeOutCubic((norm - 0.7) / 0.3) : 0;
    B.upperArmL.rotation.set(-2.6 * up + settle * 1.4, 0, 0.55 - settle * 0.3);
    B.upperArmR.rotation.set(-2.6 * up + settle * 1.4, 0, -0.55 + settle * 0.3);
    B.foreArmL.rotation.set(-0.15, 0, 0.1);
    B.foreArmR.rotation.set(-0.15, 0, -0.1);
    B.spine.rotation.set(-0.18 * up + settle * 0.2, 0, 0);
    B.neck.rotation.set(-0.2 * up, 0, 0);
    B.head.rotation.set(-0.24 * up + settle * 0.2, 0, 0);
    B.thighL.rotation.set(0.18 * up, 0, 0.18);
    B.thighR.rotation.set(0.18 * up, 0, -0.18);
    B.shinL.rotation.set(-0.22 * up, 0, 0);
    B.shinR.rotation.set(-0.22 * up, 0, 0);
    B.capeRoot.rotation.set(-0.7 * up, 0, 0);
    this.bob.position.y = up * (0.05 + Math.sin(norm * 20) * 0.01);
  }

  update(dt, state = {}) {
    this.clock += dt;
    const speed = state.speed || 0;
    const grounded = state.grounded !== false;
    const gliding = !!state.gliding;
    this._vy = state.vy || 0;
    const a = this.anim;
    a.t += dt;

    if (a.locked) {
      const norm = clamp(a.t / (a.dur || 0.5), 0, 1);
      if (a.name === 'attack') this._poseAttack(norm);
      else if (a.name === 'skill') this._poseSkill(norm);
      else if (a.name === 'burst') this._poseBurst(norm);
      if (norm >= 1) { a.locked = false; a.name = 'idle'; a.t = 0; }
    } else {
      this._poseLocomotion(dt, speed, grounded, gliding);
    }

    if (state.lookAt && !a.locked) {
      const local = this.root.worldToLocal(this._tmp.copy(state.lookAt));
      const yaw = Math.atan2(local.x, local.z);
      this.bones.head.rotation.y = damp(this.bones.head.rotation.y, clamp(yaw, -0.7, 0.7), 8, dt);
    }

    const spdK = clamp(speed / 6, 0, 1.4);
    const sway = Math.sin(this.clock * (2.2 + spdK * 4)) * (0.06 + spdK * 0.12);
    if (this.bones.hairTail0) this.bones.hairTail0.rotation.x = damp(this.bones.hairTail0.rotation.x, 0.55 + spdK * 0.5 + sway * 0.5, 8, dt);
    for (let i = 1; i <= 3; i++) {
      const b = this.bones['hairTail' + i];
      if (b) b.rotation.x = damp(b.rotation.x, 0.10 + spdK * 0.16 + sway * (0.6 + i * 0.2) * 0.5, 9, dt);
    }

    if (this.catalyst) {
      this.catalyst.core.rotation.y += dt * 1.8;
      this.catalyst.core.position.y = -0.13 + Math.sin(this.clock * 2.2) * 0.02;
      this.catalyst.ring.rotation.z += dt * 0.9;
    }
    if (this.emblem) this.emblem.material.opacity = 0.55 + Math.sin(this.clock * 2.4) * 0.22;

    this.blinkT -= dt;
    if (this.blinkT <= 0) { this.blinkT = 2.4 + Math.random() * 4.2; this.blink = 0.11; }
    if (this.blink > 0) {
      this.blink -= dt;
      if (this.faceMesh && this.faceClosed) this.faceMesh.material.map = this.faceClosed;
    } else if (this.faceMesh && this.faceMesh.material.map !== this.faceOpen) {
      this.faceMesh.material.map = this.faceOpen;
    }
  }

  get handWorld() {
    this.bones.handR.getWorldPosition(this._tmp);
    return this._tmp;
  }

  dispose() {
    this.root.traverse(o => { if (o.geometry) o.geometry.dispose(); });
  }
}

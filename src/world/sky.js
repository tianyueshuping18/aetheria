import * as THREE from 'three';
import { clamp, lerp, smoothstep, canvasTexture, TAU } from '../core/utils.js';

/**
 * 天空 / 太阳 / 月亮 / 云 / 昼夜循环 / 全局雾与光照。
 * 天空用 ShaderMaterial 直接输出，渲染色空间手动对齐（NoToneMapping）。
 */
const SKY_VERT = /* glsl */`
varying vec3 vWorld;
void main(){
  vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const SKY_FRAG = /* glsl */`
varying vec3 vWorld;
uniform vec3 uZenith, uHorizon, uGround, uSunColor, uSunDir, uMoonDir;
uniform float uNight, uTime, uStar;
void main(){
  vec3 dir = normalize(vWorld - vec3(0.0, 40.0, 0.0));
  float h = dir.y;
  float t = pow(smoothstep(-0.04, 0.62, h), 0.78);
  vec3 col = mix(uHorizon, uZenith, t);
  col = mix(col, uGround, smoothstep(0.03, -0.30, h));
  float sd = max(dot(dir, uSunDir), 0.0);
  col += uSunColor * pow(sd, 1200.0) * 4.0;
  col += uSunColor * pow(sd, 22.0) * 0.45;
  col += uSunColor * pow(sd, 3.0) * 0.13;
  float md = max(dot(dir, uMoonDir), 0.0);
  col += vec3(0.82,0.87,1.0) * pow(md, 2200.0) * 2.4 * uNight;
  col += vec3(0.55,0.66,0.95) * pow(md, 60.0) * 0.10 * uNight;
  vec3 sp = floor(dir * 300.0);
  float rnd = fract(sin(dot(sp, vec3(12.9898,78.233,37.719))) * 43758.5453);
  float star = step(0.9982, rnd) * uNight * smoothstep(-0.02, 0.22, h);
  col += vec3(0.9,0.94,1.0) * star * (0.55 + 0.45 * sin(uTime * 2.2 + rnd * 42.0)) * uStar;
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/* 昼夜关键帧：颜色都是 sRGB hex，THREE.Color 会转到线性工作空间 */
const KEYS = [
  { t: 0.00, zenith: '#1d2b4d', horizon: '#3f4a66', ground: '#161a26', sun: '#5b6c9c', sunI: 0.05, amb: '#2a3550', ambI: 0.34, fog: '#2b3345', fogD: 0.0032, exp: 0.9 },
  { t: 0.18, zenith: '#4a6da8', horizon: '#f0a878', ground: '#6b5a4e', sun: '#ffb069', sunI: 0.72, amb: '#6a6f93', ambI: 0.50, fog: '#c9a58c', fogD: 0.0028, exp: 1.0 },
  { t: 0.30, zenith: '#5f9bd8', horizon: '#cfe0ea', ground: '#9fb0a8', sun: '#fff0cf', sunI: 1.02, amb: '#9db6d6', ambI: 0.52, fog: '#c8dbe6', fogD: 0.0019, exp: 1.0 },
  { t: 0.50, zenith: '#4f93dc', horizon: '#d8e8f0', ground: '#a8b8ae', sun: '#fffaf0', sunI: 1.10, amb: '#a9c2dc', ambI: 0.55, fog: '#cfe2ec', fogD: 0.0017, exp: 1.0 },
  { t: 0.68, zenith: '#5b86c4', horizon: '#f3c58e', ground: '#b09a86', sun: '#ffd39a', sunI: 0.92, amb: '#b7a9a0', ambI: 0.50, fog: '#e6c8a6', fogD: 0.0022, exp: 1.0 },
  { t: 0.80, zenith: '#3b4a7e', horizon: '#f08a63', ground: '#6d5462', sun: '#ff8a52', sunI: 0.40, amb: '#7c6a8e', ambI: 0.42, fog: '#b07a76', fogD: 0.0030, exp: 0.95 },
  { t: 0.90, zenith: '#1f2a4c', horizon: '#5b4a6e', ground: '#2a2334', sun: '#6f5e90', sunI: 0.06, amb: '#3a3f60', ambI: 0.36, fog: '#3b3550', fogD: 0.0042, exp: 0.9 },
  { t: 1.00, zenith: '#1d2b4d', horizon: '#3f4a66', ground: '#161a26', sun: '#5b6c9c', sunI: 0.05, amb: '#2a3550', ambI: 0.34, fog: '#2b3345', fogD: 0.0032, exp: 0.9 },
];

function sample(t) {
  let a = KEYS[0], b = KEYS[KEYS.length - 1];
  for (let i = 0; i < KEYS.length - 1; i++) {
    if (t >= KEYS[i].t && t <= KEYS[i + 1].t) { a = KEYS[i]; b = KEYS[i + 1]; break; }
  }
  const span = (b.t - a.t) || 1;
  const f = smoothstep(0, 1, (t - a.t) / span);
  const C = (x, y) => new THREE.Color(x).lerp(new THREE.Color(y), f);
  return {
    zenith: C(a.zenith, b.zenith), horizon: C(a.horizon, b.horizon), ground: C(a.ground, b.ground),
    sun: C(a.sun, b.sun), amb: C(a.amb, b.amb),
    fog: C(a.fog, b.fog),
    sunI: lerp(a.sunI, b.sunI, f), ambI: lerp(a.ambI, b.ambI, f),
    fogD: lerp(a.fogD, b.fogD, f),
  };
}

function cloudTexture(seed = 1) {
  return canvasTexture(512, 256, (ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    // 一朵蓬松积云的剪影：多个径向渐变叠加
    const blobs = [];
    let s = seed * 9301 + 49297;
    const rnd = () => { s = (s * 9301 + 49297) % 233280; return s / 233280; };
    for (let i = 0; i < 26; i++) {
      const cx = w * (0.18 + rnd() * 0.64);
      const cy = h * (0.42 + rnd() * 0.34);
      const r = w * (0.07 + rnd() * 0.14);
      blobs.push([cx, cy, r]);
    }
    for (const [cx, cy, r] of blobs) {
      const g = ctx.createRadialGradient(cx, cy - r * 0.15, r * 0.2, cx, cy, r);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(0.55, 'rgba(250,250,255,.95)');
      g.addColorStop(1, 'rgba(235,240,255,0)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, TAU); ctx.fill();
    }
    // 底部一点点冷色阴影，让云有体积
    const g2 = ctx.createLinearGradient(0, h * 0.45, 0, h);
    g2.addColorStop(0, 'rgba(0,0,0,0)');
    g2.addColorStop(1, 'rgba(120,140,190,.30)');
    ctx.globalCompositeOperation = 'source-atop';
    ctx.fillStyle = g2;
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'source-over';
  });
}

export class SkySystem {
  constructor(scene, renderer, opts = {}) {
    this.scene = scene;
    this.renderer = renderer;
    this.timeOfDay = opts.timeOfDay ?? 0.34; // 0=午夜 0.25=日出 0.5=正午 0.75=日落
    this.daySpeed = opts.daySpeed ?? 1 / 900; // 每秒推进的归一化时间
    this.time = 0;
    this.auto = opts.auto ?? true;

    const geo = new THREE.SphereGeometry(900, 32, 20);
    this.uniforms = {
      uZenith: { value: new THREE.Color('#4f93dc') },
      uHorizon: { value: new THREE.Color('#d8e8f0') },
      uGround: { value: new THREE.Color('#a8b8ae') },
      uSunColor: { value: new THREE.Color('#fffaf0') },
      uSunDir: { value: new THREE.Vector3(0.4, 0.7, 0.3) },
      uMoonDir: { value: new THREE.Vector3(-0.4, 0.6, -0.3) },
      uNight: { value: 0 },
      uStar: { value: 1 },
      uTime: { value: 0 },
    };
    const mat = new THREE.ShaderMaterial({
      vertexShader: SKY_VERT, fragmentShader: SKY_FRAG, uniforms: this.uniforms,
      side: THREE.BackSide, depthWrite: false, fog: false,
    });
    this.dome = new THREE.Mesh(geo, mat);
    this.dome.frustumCulled = false;
    this.dome.renderOrder = -100;
    scene.add(this.dome);

    // 光照
    this.sun = new THREE.DirectionalLight(0xfff2d8, 1.0);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(1024, 1024);
    const sc = this.sun.shadow.camera;
    sc.near = 1; sc.far = 160; sc.left = -42; sc.right = 42; sc.top = 42; sc.bottom = -42;
    this.sun.shadow.bias = -0.0009;
    this.sun.shadow.normalBias = 0.045;
    scene.add(this.sun);
    scene.add(this.sun.target);

    this.hemi = new THREE.HemisphereLight(0xbcd6f0, 0x5d6a4a, 0.55);
    scene.add(this.hemi);

    // 补一盏反方向的冷光，给角色边缘补"月光/环境反射"
    this.fill = new THREE.DirectionalLight(0x9fc0ff, 0.25);
    this.fill.position.set(-0.6, 0.7, -0.5);
    scene.add(this.fill);

    scene.fog = new THREE.FogExp2(0xcfe2ec, 0.0024);

    // 云
    this.clouds = new THREE.Group();
    this.clouds.renderOrder = -90;
    scene.add(this.clouds);
    const cloudMats = [1, 2, 3].map(i => new THREE.MeshBasicMaterial({
      map: cloudTexture(i), transparent: true, depthWrite: false, opacity: 0.9, fog: false,
    }));
    let s = 7;
    const rnd = () => { s = (s * 9301 + 49297) % 233280; return s / 233280; };
    for (let i = 0; i < 22; i++) {
      const mat = cloudMats[i % 3].clone();
      mat.opacity = 0.55 + rnd() * 0.4;
      const w = 160 + rnd() * 220;
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, w * 0.5), mat);
      const ang = rnd() * TAU;
      const rad = 320 + rnd() * 380;
      m.position.set(Math.cos(ang) * rad, 95 + rnd() * 120, Math.sin(ang) * rad);
      m.userData.spin = 0.004 + rnd() * 0.006;
      m.userData.phase = rnd() * TAU;
      this.clouds.add(m);
    }

    // 太阳精灵（近距离光晕，CSS 之外的第二层）
    this.sunSpriteMat = new THREE.SpriteMaterial({
      map: canvasTexture(128, 128, (ctx, w, h) => {
        const g = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
        g.addColorStop(0, 'rgba(255,255,255,1)');
        g.addColorStop(0.18, 'rgba(255,246,214,.95)');
        g.addColorStop(0.45, 'rgba(255,214,150,.35)');
        g.addColorStop(1, 'rgba(255,190,120,0)');
        ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
      }),
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    });
    this.sunSprite = new THREE.Sprite(this.sunSpriteMat);
    this.sunSprite.scale.set(140, 140, 1);
    this.sunSprite.renderOrder = -95;
    scene.add(this.sunSprite);

    this.apply();
  }

  get isNight() { return this.timeOfDay < 0.22 || this.timeOfDay > 0.86; }
  get clockText() {
    const h = (this.timeOfDay * 24 + 6) % 24;
    const hh = Math.floor(h), mm = Math.floor((h - hh) * 60);
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  }

  setTime(t) { this.timeOfDay = ((t % 1) + 1) % 1; this.apply(); }

  apply() {
    const k = sample(this.timeOfDay);
    const u = this.uniforms;
    u.uZenith.value.copy(k.zenith);
    u.uHorizon.value.copy(k.horizon);
    u.uGround.value.copy(k.ground);
    u.uSunColor.value.copy(k.sun);

    // 太阳轨迹：t=0.25 东方升起，t=0.5 天顶，t=0.75 西落
    const ang = (this.timeOfDay - 0.25) * TAU;
    const sunDir = new THREE.Vector3(Math.cos(ang) * 0.55, Math.sin(ang), Math.cos(ang) * 0.35).normalize();
    u.uSunDir.value.copy(sunDir);
    u.uMoonDir.value.set(-sunDir.x, -sunDir.y, -sunDir.z);

    const night = smoothstep(0.10, -0.06, sunDir.y);
    u.uNight.value = night;
    this.sun.position.copy(sunDir).multiplyScalar(90);
    this.sun.intensity = k.sunI * (1 - night * 0.92);
    this.sun.color.copy(k.sun);
    this.sun.castShadow = k.sunI > 0.25;
    this.hemi.color.copy(k.amb);
    this.hemi.intensity = k.ambI;
    this.fill.intensity = 0.15 + night * 0.35;
    this.scene.fog.color.copy(k.fog);
    this.scene.fog.density = k.fogD;
    this.renderer.toneMappingExposure = k.exp;
    this.sunSprite.position.copy(sunDir).multiplyScalar(760);
    this.sunSpriteMat.opacity = clamp(1 - night * 1.1, 0, 1);
    this._night = night;

    for (const c of this.clouds.children) {
      c.material.color.setRGB(1, 1, 1).lerp(new THREE.Color('#5c6a92'), night * 0.85);
      c.material.color.multiplyScalar(0.55 + 0.45 * (1 - night));
    }
  }

  update(dt, camera, playerPos) {
    this.time += dt;
    this.uniforms.uTime.value = this.time;
    if (this.auto) {
      this.timeOfDay = (this.timeOfDay + dt * this.daySpeed) % 1;
      this.apply();
    }
    // 天空与云跟随相机（无限远）
    this.dome.position.set(camera.position.x, camera.position.y * 0.25 + 30, camera.position.z);
    this.clouds.position.set(camera.position.x * 0.85, 0, camera.position.z * 0.85);
    for (const c of this.clouds.children) {
      c.rotation.y += c.userData.spin * dt;
      c.lookAt(camera.position.x, c.position.y + this.clouds.position.y, camera.position.z);
    }
    this.sunSprite.position.set(
      camera.position.x + this.uniforms.uSunDir.value.x * 600,
      camera.position.y * 0.2 + this.uniforms.uSunDir.value.y * 600 + 20,
      camera.position.z + this.uniforms.uSunDir.value.z * 600
    );
    // 阴影相机跟随玩家，保证近景阴影分辨率
    if (playerPos) {
      this.sun.target.position.copy(playerPos);
      this.sun.target.updateMatrixWorld();
      this.sun.position.copy(playerPos).addScaledVector(this.uniforms.uSunDir.value, 70);
    }
  }

  /** 给其它系统用的环境色 */
  ambientColor() { return this.hemi.color; }
}

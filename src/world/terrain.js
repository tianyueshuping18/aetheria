import * as THREE from 'three';
import { fbm2, noise2, ridged2, smoothstep, clamp, lerp, makeRng, gradientMap } from '../core/utils.js';

export const WORLD = {
  size: 720,
  lake: new THREE.Vector2(120, -104),
  lakeR: 96,
  arena: new THREE.Vector2(-150, 152),
  arenaR: 30,
  spawn: new THREE.Vector2(6, 26),
};

/**
 * 地形：解析高度场（高度 / 法线 / 坡度），网格只是它的采样。
 * 世界 720×720，中央草原 + 湖泊 + 环形山脉 + 两处平台。
 */
export class Terrain {
  constructor(scene, opts = {}) {
    this.scene = scene;
    this.size = WORLD.size;
    this.waterLevel = opts.waterLevel ?? -3.4;
    this.segments = opts.segments ?? 208;
    this.mesh = null;
    this.water = null;
    this._time = 0;
    this._waterUniforms = null;
  }

  heightAt(x, z) {
    const S = 0.0021;
    let h = fbm2(x * S, z * S, { octaves: 4, gain: 0.52, lacunarity: 2.03, seed: 11 }) * 27;
    h += fbm2(x * 0.0105, z * 0.0105, { octaves: 3, gain: 0.55, seed: 37 }) * 3.4;
    h += noise2(x * 0.055, z * 0.055, 91) * 0.42;

    // 湖盆
    const lx = x - WORLD.lake.x, lz = z - WORLD.lake.y;
    const lake = Math.exp(-(lx * lx + lz * lz) / (2 * 74 * 74));
    h -= lake * 26;

    // 环形山脉
    const d = Math.hypot(x, z);
    const m = smoothstep(210, 352, d);
    if (m > 0.001) {
      const ridge = ridged2(x * 0.0055, z * 0.0055, { octaves: 5, seed: 77 });
      h += m * (26 + ridge * 88);
    }
    // 世界外沿强制抬升，形成墙
    const edge = Math.max(Math.abs(x), Math.abs(z));
    if (edge > 330) h += Math.pow((edge - 330) / 30, 2) * 26;

    // 出生台地（平缓、面向湖泊）
    const sx = x - WORLD.spawn.x, sz = z - WORLD.spawn.y;
    const sp = Math.exp(-(sx * sx + sz * sz) / (2 * 34 * 34));
    h = lerp(h, 2.4, clamp(sp * 1.05, 0, 0.94));

    // 竞技场平台
    const ax = x - WORLD.arena.x, az = z - WORLD.arena.y;
    const ad = Math.hypot(ax, az);
    h = lerp(h, 16.5, smoothstep(46, 22, ad) * 0.95);

    return h;
  }

  normalAt(x, z, out = new THREE.Vector3()) {
    const e = 0.9;
    const hL = this.heightAt(x - e, z), hR = this.heightAt(x + e, z);
    const hD = this.heightAt(x, z - e), hU = this.heightAt(x, z + e);
    return out.set(hL - hR, 2 * e, hD - hU).normalize();
  }

  slopeAt(x, z) {
    const n = this.normalAt(x, z, new THREE.Vector3());
    return 1 - clamp(n.y, 0, 1);
  }

  isWater(x, z) { return this.heightAt(x, z) < this.waterLevel; }

  /** 给植被用：是否适合放树 */
  canPlace(x, z, minSlope = 0.55) {
    const h = this.heightAt(x, z);
    if (h < this.waterLevel + 1.2) return false;
    if (this.slopeAt(x, z) > minSlope) return false;
    if (h > 62) return false;
    return true;
  }

  colorAt(x, z, h, slope, out = new THREE.Color()) {
    const v = noise2(x * 0.021, z * 0.021, 5) * 0.5 + 0.5;
    const v2 = noise2(x * 0.006, z * 0.006, 13) * 0.5 + 0.5;
    const wl = this.waterLevel;

    // 草原基色：三段绿 + 噪声斑块
    const grassLight = new THREE.Color('#b0d05e');
    const grassMid = new THREE.Color('#6ba033');
    const grassDark = new THREE.Color('#31501c');
    out.copy(grassDark).lerp(grassMid, smoothstep(0.18, 0.80, v)).lerp(grassLight, smoothstep(0.45, 1.0, v2) * 0.7);

    // 近水：沙 / 湿土
    const sand = new THREE.Color('#d8c79a');
    const wet = new THREE.Color('#a99770');
    if (h < wl + 2.6) {
      const t = smoothstep(wl + 2.6, wl - 0.4, h);
      out.lerp(sand, smoothstep(0.15, 0.9, t));
      if (h < wl + 0.5) out.lerp(wet, smoothstep(wl + 0.5, wl - 1.5, h));
    }
    // 陡坡 / 高处：岩
    const rock = new THREE.Color('#8e8778');
    const rockDark = new THREE.Color('#6a655c');
    const rockMix = clamp(smoothstep(0.34, 0.62, slope) + smoothstep(44, 78, h) * 0.9, 0, 1);
    if (rockMix > 0.001) {
      const r = rock.clone().lerp(rockDark, v);
      out.lerp(r, rockMix);
    }
    // 雪线
    if (h > 74) {
      const snow = new THREE.Color('#eef3f6');
      out.lerp(snow, smoothstep(74, 96, h) * clamp(1 - slope * 0.9, 0, 1));
    }
    // 竞技场：踩踏出的土色
    const ad = Math.hypot(x - WORLD.arena.x, z - WORLD.arena.y);
    if (ad < 30) out.lerp(new THREE.Color('#8a7b5f'), smoothstep(30, 14, ad) * 0.6);
    return out;
  }

  build() {
    const { size, segments } = this;
    const geo = new THREE.PlaneGeometry(size, size, segments, segments);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    const c = new THREE.Color();
    const n = new THREE.Vector3();

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      const h = this.heightAt(x, z);
      pos.setY(i, h);
      this.normalAt(x, z, n);
      this.colorAt(x, z, h, 1 - n.y, c);
      colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const mat = new THREE.MeshToonMaterial({
      vertexColors: true,
      color: 0xffffff,
      gradientMap: gradientMap(['#5c6b7d', '#c2ced8', '#ffffff'], 4),
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.name = 'terrain';
    this.mesh = mesh;
    this.scene.add(mesh);

    this.buildWater();
    return mesh;
  }

  buildWater() {
    const seg = 96;
    const geo = new THREE.CircleGeometry(WORLD.lakeR + 20, seg, 0, Math.PI * 2);
    geo.rotateX(-Math.PI / 2);

    const uniforms = {
      uTime: { value: 0 },
      uSunDir: { value: new THREE.Vector3(0.4, 0.8, 0.2) },
      uSunColor: { value: new THREE.Color('#fff6e0') },
      uSky: { value: new THREE.Color('#cfe6f2') },
      uDeep: { value: new THREE.Color('#124a5c') },
      uShallow: { value: new THREE.Color('#2f8f92') },
      uFogColor: { value: new THREE.Color('#cfe2ec') },
      uFogDensity: { value: 0.0024 },
      uNight: { value: 0 },
    };

    const vert = /* glsl */`
      varying vec3 vW; varying vec2 vUv;
      uniform float uTime;
      void main(){
        vUv = uv;
        vec3 p = position;
        float w = sin(p.x * 0.16 + uTime * 0.75) * 0.05 + sin(p.z * 0.21 - uTime * 0.55) * 0.04;
        p.y += w;
        vec4 wp = modelMatrix * vec4(p, 1.0);
        vW = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`;

    const frag = /* glsl */`
      varying vec3 vW; varying vec2 vUv;
      uniform float uTime, uFogDensity, uNight;
      uniform vec3 uSunDir, uSunColor, uSky, uDeep, uShallow, uFogColor;
      void main(){
        vec2 p = vW.xz;
        float w1 = sin(p.x * 0.55 + uTime * 0.85) * cos(p.y * 0.42 - uTime * 0.65);
        float w2 = sin((p.x + p.y) * 0.31 - uTime * 1.35);
        float w3 = sin((p.x - p.y) * 1.1 + uTime * 1.9) * 0.5;
        vec3 n = normalize(vec3(w1 * 0.10 + w2 * 0.05 + w3 * 0.02, 1.0, w2 * 0.10 - w1 * 0.05));
        vec3 V = normalize(cameraPosition - vW);
        float fres = pow(1.0 - max(dot(n, V), 0.0), 4.2);
        vec3 col = mix(uDeep, uShallow, 0.45 + 0.35 * w2);
        col = mix(col, uSky, clamp(fres * 0.26, 0.0, 0.45));
        float spec = pow(max(dot(reflect(-normalize(uSunDir), n), V), 0.0), 120.0);
        col += uSunColor * spec * 2.2;
        float spark = smoothstep(0.982, 1.0, sin(p.x * 2.3 + uTime * 1.7) * sin(p.y * 2.9 - uTime * 1.3));
        col += vec3(0.9, 0.98, 1.0) * spark * (0.35 - uNight * 0.2);
        col *= (1.0 - uNight * 0.55);
        float d = length(cameraPosition - vW);
        float f = 1.0 - exp(-uFogDensity * uFogDensity * d * d);
        col = mix(col, uFogColor, clamp(f, 0.0, 0.92));
        gl_FragColor = vec4(col, 0.90);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`;

    const mat = new THREE.ShaderMaterial({
      uniforms, vertexShader: vert, fragmentShader: frag,
      transparent: true, depthWrite: true, side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(WORLD.lake.x, this.waterLevel, WORLD.lake.y);
    mesh.renderOrder = 2;
    mesh.name = 'water';
    this.water = mesh;
    this._waterUniforms = uniforms;
    this.scene.add(mesh);
  }

  syncWater(sky) {
    if (!this._waterUniforms) return;
    const u = this._waterUniforms;
    u.uSunDir.value.copy(sky.uniforms.uSunDir.value);
    u.uSunColor.value.copy(sky.uniforms.uSunColor.value);
    u.uSky.value.copy(sky.uniforms.uHorizon.value);
    u.uFogColor.value.copy(this.scene.fog.color);
    u.uFogDensity.value = this.scene.fog.density;
    u.uNight.value = sky.uniforms.uNight.value;
  }

  update(dt, sky) {
    this._time += dt;
    if (this._waterUniforms) this._waterUniforms.uTime.value = this._time;
    if (sky) this.syncWater(sky);
  }
}

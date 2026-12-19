import * as THREE from 'three';

/**
 * 渲染壳：renderer / scene / camera / 自适应分辨率 / 轻量统计。
 * 不引入 EffectComposer —— 后处理全部用 CSS 叠加与加法精灵。
 */
export class Engine {
  constructor(canvas) {
    this.canvas = canvas;
    this.dprCap = Math.min(window.devicePixelRatio || 1, 1.5);
    this.dpr = this.dprCap;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.autoClear = true;
    this.renderer.info.autoReset = true;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(46, 1, 0.1, 1600);
    this.camera.position.set(0, 8, 14);

    this.clock = new THREE.Clock();
    this.time = 0;
    this.frame = 0;
    this.fps = 60;
    this._acc = 0;
    this._frames = 0;
    this._slowFrames = 0;
    this.quality = 1; // 1 = 全开，0.8/0.65 逐级降

    this.resize();
    window.addEventListener('resize', () => this.resize());
    window.addEventListener('orientationchange', () => setTimeout(() => this.resize(), 120));
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.width = w; this.height = h;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.setSize(w, h, false);
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }

  /** 每帧调用；据帧时间自适应分辨率，保证不拖死 4 核集显 */
  adapt(dt) {
    this._acc += dt;
    this._frames++;
    if (dt > 0.026) this._slowFrames++;
    if (this._acc >= 1.0) {
      this.fps = this._frames / this._acc;
      const slowRatio = this._slowFrames / Math.max(1, this._frames);
      if (this.fps < 42 && this.dpr > 0.75 && slowRatio > 0.3) {
        this.dpr = Math.max(0.7, this.dpr - 0.18);
        this.renderer.setPixelRatio(this.dpr);
        this.renderer.setSize(this.width, this.height, false);
      } else if (this.fps > 57 && this.dpr < this.dprCap) {
        this.dpr = Math.min(this.dprCap, this.dpr + 0.08);
        this.renderer.setPixelRatio(this.dpr);
        this.renderer.setSize(this.width, this.height, false);
      }
      this._acc = 0; this._frames = 0; this._slowFrames = 0;
    }
  }

  get info() {
    const r = this.renderer.info;
    return { calls: r.render.calls, tris: r.render.triangles, mem: r.memory.geometries, fps: this.fps, dpr: this.dpr };
  }
}

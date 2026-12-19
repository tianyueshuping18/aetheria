/**
 * 输入：键鼠 + 触屏摇杆 + 手柄。语义动作（action）与物理按键解耦。
 */
const ACTIONS = {
  attack: ['Mouse0'],
  skill: ['KeyE'],
  burst: ['KeyQ'],
  jump: ['Space'],
  glide: ['Space'],
  sprint: ['ShiftLeft', 'ShiftRight'],
  dive: ['ControlLeft'],
  interact: ['KeyF'],
  map: ['KeyM'],
  gacha: ['KeyG'],
  help: ['KeyH'],
  menu: ['Escape'],
  switch1: ['Digit1'], switch2: ['Digit2'], switch3: ['Digit3'], switch4: ['Digit4'],
  look: ['Mouse2'],
};

const KEY_ALIASES = {
  ArrowUp: 'KeyW', ArrowDown: 'KeyS', ArrowLeft: 'KeyA', ArrowRight: 'KeyD',
};

export class Input {
  constructor(dom) {
    this.dom = dom;
    this.codes = new Set();
    this.pressedCodes = new Set();
    this.releasedCodes = new Set();
    this.buttons = new Set();
    this.mouseDX = 0; this.mouseDY = 0;
    this.wheelDelta = 0;
    this.touchAxis = { x: 0, y: 0 };
    this.touchPressed = new Map();
    this.touchHeld = new Set();
    this.touchLook = { active: false, id: -1, lx: 0, ly: 0, dx: 0, dy: 0 };
    this.isTouch = false;
    this._axis = { x: 0, y: 0 };
    this._padPrev = {};
    this._bind();
  }

  _bind() {
    const dom = this.dom;
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Tab') e.preventDefault();
      if (e.target && e.target.tagName === 'INPUT') return;
      const code = KEY_ALIASES[e.code] || e.code;
      if (!this.codes.has(code)) this.pressedCodes.add(code);
      this.codes.add(code);
    }, { passive: false });

    window.addEventListener('keyup', (e) => {
      const code = KEY_ALIASES[e.code] || e.code;
      this.codes.delete(code);
      this.releasedCodes.add(code);
    });

    window.addEventListener('blur', () => { this.codes.clear(); this.buttons.clear(); });

    dom.addEventListener('contextmenu', (e) => e.preventDefault());

    dom.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch') return;
      if (e.button === 2) { this.buttons.add('Mouse2'); dom.setPointerCapture?.(e.pointerId); }
      if (e.button === 0) { this.buttons.add('Mouse0'); this.pressedCodes.add('Mouse0'); }
      if (e.button === 1) e.preventDefault();
    });
    window.addEventListener('pointerup', (e) => {
      if (e.pointerType === 'touch') return;
      if (e.button === 2) this.buttons.delete('Mouse2');
      if (e.button === 0) this.buttons.delete('Mouse0');
    });
    window.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') return;
      if (this.buttons.has('Mouse2')) {
        this.mouseDX += e.movementX || 0;
        this.mouseDY += e.movementY || 0;
      }
    });
    dom.addEventListener('wheel', (e) => {
      this.wheelDelta += Math.sign(e.deltaY) * Math.min(120, Math.abs(e.deltaY));
      e.preventDefault();
    }, { passive: false });

    /* 触屏拖拽转视角（画布区域） */
    dom.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'touch') return;
      if (this.touchLook.active) return;
      this.touchLook.active = true;
      this.touchLook.id = e.pointerId;
      this.touchLook.lx = e.clientX; this.touchLook.ly = e.clientY;
    });
    dom.addEventListener('pointermove', (e) => {
      if (e.pointerType !== 'touch' || e.pointerId !== this.touchLook.id) return;
      this.touchLook.dx += e.clientX - this.touchLook.lx;
      this.touchLook.dy += e.clientY - this.touchLook.ly;
      this.touchLook.lx = e.clientX; this.touchLook.ly = e.clientY;
    });
    const endTouchLook = (e) => {
      if (e.pointerType !== 'touch' || e.pointerId !== this.touchLook.id) return;
      this.touchLook.active = false; this.touchLook.id = -1;
    };
    dom.addEventListener('pointerup', endTouchLook);
    dom.addEventListener('pointercancel', endTouchLook);
  }

  /** 绑定移动端摇杆与按钮（幂等） */
  setTouchUI(hudRoot) {
    const stick = hudRoot.querySelector('#stick');
    const knob = hudRoot.querySelector('#stick-knob');
    if (stick && !stick._bound) {
      stick._bound = true;
      let sid = -1, cx = 0, cy = 0, R = 46;
      const start = (e) => {
        sid = e.pointerId; const r = stick.getBoundingClientRect();
        cx = r.left + r.width / 2; cy = r.top + r.height / 2; R = r.width * 0.38;
        this.isTouch = true;
        move(e);
      };
      const move = (e) => {
        if (e.pointerId !== sid) return;
        let dx = e.clientX - cx, dy = e.clientY - cy;
        const len = Math.hypot(dx, dy) || 1;
        if (len > R) { dx *= R / len; dy *= R / len; }
        this.touchAxis.x = dx / R;
        this.touchAxis.y = -dy / R;
        if (knob) { knob.style.transform = `translate(${dx}px,${dy}px)`; }
        e.preventDefault();
      };
      const end = (e) => {
        if (e.pointerId !== sid) return;
        sid = -1; this.touchAxis.x = 0; this.touchAxis.y = 0;
        if (knob) knob.style.transform = '';
      };
      stick.addEventListener('pointerdown', start, { passive: false });
      stick.addEventListener('pointermove', move, { passive: false });
      stick.addEventListener('pointerup', end);
      stick.addEventListener('pointercancel', end);
    }

    for (const btn of hudRoot.querySelectorAll('[data-act]')) {
      if (btn._bound) continue;
      btn._bound = true;
      const act = btn.dataset.act;
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault(); e.stopPropagation();
        this.isTouch = true;
        this.touchPressed.set(act, (this.touchPressed.get(act) || 0) + 1);
        this.touchHeld.add(act);
        btn.classList.add('dn');
      });
      const up = () => { this.touchHeld.delete(act); btn.classList.remove('dn'); };
      btn.addEventListener('pointerup', up);
      btn.addEventListener('pointercancel', up);
      btn.addEventListener('pointerleave', up);
    }
  }

  _pad() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : null;
    if (!pads) return null;
    for (const p of pads) if (p && p.connected) return p;
    return null;
  }

  update() {
    let ax = 0, ay = 0;
    if (this.codes.has('KeyD')) ax += 1;
    if (this.codes.has('KeyA')) ax -= 1;
    if (this.codes.has('KeyW')) ay += 1;
    if (this.codes.has('KeyS')) ay -= 1;
    if (this.touchAxis.x || this.touchAxis.y) { ax = this.touchAxis.x; ay = this.touchAxis.y; }

    const pad = this._pad();
    if (pad) {
      const dz = 0.22;
      if (Math.abs(pad.axes[0]) > dz) ax = pad.axes[0];
      if (Math.abs(pad.axes[1]) > dz) ay = -pad.axes[1];
      const map = { 0: 'jump', 2: 'attack', 1: 'skill', 3: 'burst', 4: 'interact', 5: 'sprint', 6: 'menu' };
      for (const [i, act] of Object.entries(map)) {
        const b = pad.buttons[i];
        const was = !!this._padPrev[i];
        if (b && b.pressed && !was) this.touchPressed.set(act, 1);
        if (b && b.pressed) this.touchHeld.add(act); else if (this.touchHeld.has(act) && !b?.pressed && i in map) this.touchHeld.delete(act);
        this._padPrev[i] = b ? b.pressed : false;
      }
    }

    const len = Math.hypot(ax, ay);
    if (len > 1) { ax /= len; ay /= len; }
    this._axis.x = ax; this._axis.y = ay;
  }

  endFrame() {
    this.pressedCodes.clear();
    this.releasedCodes.clear();
    this.mouseDX = 0; this.mouseDY = 0;
    this.wheelDelta = 0;
    this.touchPressed.clear();
    this.touchLook.dx = 0; this.touchLook.dy = 0;
  }

  get axis() { return this._axis; }
  get look() {
    if (this.touchLook.active) return { dx: this.touchLook.dx, dy: this.touchLook.dy };
    return { dx: this.mouseDX, dy: this.mouseDY };
  }
  get wheel() { return this.wheelDelta; }

  _codesOf(name) { return ACTIONS[name] || [name]; }

  down(code) { return this.codes.has(code) || this.buttons.has(code); }

  pressed(code) {
    if (code === 'Mouse0') return this.buttons.has('Mouse0') && this.pressedCodes.has('Mouse0');
    return this.pressedCodes.has(code);
  }
  released(code) { return this.releasedCodes.has(code); }

  action(name) {
    if (this.touchHeld.has(name)) return true;
    for (const c of this._codesOf(name)) if (this.down(c)) return true;
    return false;
  }
  pressedAction(name) {
    if (this.touchPressed.has(name)) return true;
    for (const c of this._codesOf(name)) if (this.pressedCodes.has(c)) return true;
    return false;
  }
  releasedAction(name) {
    for (const c of this._codesOf(name)) if (this.releasedCodes.has(c)) return true;
    return false;
  }

  /** 程序化触发（UI 按钮用） */
  pressAction(name) {
    this.touchPressed.set(name, 1);
    this.touchHeld.add(name);
    setTimeout(() => this.touchHeld.delete(name), 90);
  }
  /** 鼠标左键按下时补一条 pressed 记录（pointerdown 未进 pressedCodes） */
  markMousePress(button = 0) {
    const c = 'Mouse' + button;
    this.buttons.add(c);
    this.pressedCodes.add(c);
  }
}

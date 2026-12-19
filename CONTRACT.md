# AETHERIA — module contract (v1)

Static site, **no bundler**. Native ES modules. Three.js r160 loaded from jsDelivr via an
import map in `index.html` (`"three"`, `"three/addons/"`). Everything else is hand-written.

Serve locally: `python3 -m http.server 8787` from repo root, open `http://localhost:8787/`.

## Hard rules for every module

1. **No build step.** Plain `.js`, ESM `import`/`export`. Only bare specifier allowed is `three`
   and `three/addons/...` (resolved by the import map).
2. **No new runtime dependencies** (no npm packages, no remote assets other than Three.js).
   All textures/audio are generated in code (canvas / WebAudio) unless the file already exists
   in `assets/` and is listed in `CREDITS.md`.
3. **Never allocate in the hot loop.** Reuse vectors; use the object pools in `src/combat/vfx.js`
   and `src/core/utils.js`.
4. **Budget:** 60 fps on a 4-core / Intel-iGPU laptop. ≤ 250 draw calls, ≤ 400k triangles,
   DPR capped at 1.5. No `EffectComposer` (post FX are CSS overlays + additive sprites).
5. Every module must survive being imported in a headless browser with no user gesture
   (audio starts suspended — that is fine, never throw).
6. Chinese-first UI copy, English subtitles where natural. UTF-8, no BOM.

## Global bus

`src/core/bus.js` exports `bus` (a tiny emitter: `bus.on(name, fn)`, `bus.off`, `bus.emit(name, payload)`).
Cross-module signalling goes through the bus, never through import cycles.

Events used: `skill`, `burst`, `hit`, `enemy:die`, `loot`, `pickup`, `quest:advance`,
`character:switch`, `gacha:pull`, `ui:toast`, `ui:dialog`.

---

## src/core/utils.js

```js
export const TAU; export const DEG;
export function clamp(v,a,b); lerp(a,b,t); damp(a,b,lambda,dt); smoothstep(a,b,x);
export function rand(seedObj?) -> [0,1)          // seeded xorshift32, returns function
export function makeRng(seed:number) -> ()=>number
export function noise2(x,y,seed?):number         // value noise, [-1,1]
export function fbm2(x,y,{octaves,gain,lacunarity,seed}):number
export function ridged(x,y,...):number
export function gradientMap(steps=4, colors?:[string,...]):THREE.DataTexture  // toon ramp
export function canvasTexture(w,h,draw):THREE.CanvasTexture
export function easeOutCubic / easeInOutSine / easeOutBack t->t
export function fmt(n, digits=0):string
export const tmpV3 // shared THREE.Vector3 for greedy math
```

## src/core/bus.js

```js
export const bus = { on(n,f), off(n,f), emit(n,p), once(n,f) };
```

## src/core/input.js

```js
export class Input {
  constructor(domElement)
  update(dt)                       // call once per frame, clears per-frame edges
  get axis()                       // {x,y} strafe/forward in [-1,1]
  get look()                       // {dx,dy} accumulated since last update (px)
  get wheel()                      // accumulated wheel delta
  down(code):boolean               // 'KeyW', 'Space', ...
  pressed(code):boolean            // edge, true on the frame it went down
  released(code):boolean
  action(name):boolean             // semantic: 'attack','skill','burst','jump','sprint','glide','interact','map','menu','switch1'..'switch4'
  pressedAction(name):boolean
  setTouchUI(rootEl)               // binds mobile joystick/buttons; no-op on desktop
  pointerLocked:boolean
}
```

## src/core/audio.js  (owned by subagent `audio`)

```js
export const audio = {
  init(): void,                     // safe to call many times; creates AudioContext on first gesture
  resume(): void,
  setVolume(kind:'master'|'music'|'sfx', v:number):void,
  get muted():boolean, setMuted(v):void,
  play(name:string, opts?:{volume?:number, rate?:number, pan?:number}):void,
  // SFX names: 'sword','swordHeavy','hit','hitCrit','cast','burst','arrow','explosion','heal',
  //  'pickup','coin','chest','levelup','uiClick','uiHover','switch','glide','land','step','water',
  //  'enemyHurt','enemyDie','shield','freeze','burn','thunder','wind','boss'
  music(mood:'explore'|'battle'|'boss'|'menu'|'night'|'none'):void,
  update(dt:number):void            // for any scheduling
}
```
Music must be **procedurally generated** (pentatonic, plucked-string / bell / pad), seamless loops,
no clicks, never louder than the SFX bed, and it must not leak voices when switching moods.

## src/world/terrain.js

```js
export class Terrain {
  constructor(scene, opts)
  heightAt(x,z):number              // analytic, matches the mesh
  normalAt(x,z, out:Vector3):Vector3
  slopeAt(x,z):number               // 0 flat .. 1 vertical
  waterLevel:number
  isWater(x,z):boolean
  build():void
  update(dt, camera)
  size:number                       // world is [-size/2, size/2] on both axes
}
```

## src/entities/character.js

```js
export class CharacterRig {
  constructor(opts:{ element, weapon, palette:{hair,cloth,accent,skin,eyes} , scale })
  root: THREE.Group
  update(dt, state:{speed, grounded, gliding, attacking, casting, hurt, dead})
  setPose(name)                     // 'idle'|'run'|'sprint'|'jump'|'fall'|'glide'|'attack1'..'attack4'|'skill'|'burst'|'hurt'|'dead'
  playAttack(index)                 // returns duration
  get handWorld(): Vector3
  dispose()
}
```

## src/data/characters.js

```js
export const CHARACTERS = [{ id:'kael', name:'凯尔', title:'风咏者', element:'anemo', weapon:'sword',
  rarity:5, palette:{...}, atk:1.0, hp:1.0, describes, skill:{name,cd,desc}, burst:{name,cost,desc} }]
```

## src/ui/*  (owned by root)

`hud.js` `export const hud = { mount(), update(dt, state), toast(msg, kind), damage(number, worldPos, element, crit), reaction(name, worldPos), setParty(list, active), cooldown(i, frac), quest(text), interactPrompt(text|null), banner(title, sub), bounty(...) }`

---

## Ownership map (do not edit outside your scope)

| scope | owner |
|---|---|
| `src/core/audio.js` | subagent **audio** |
| `tools/qa/**`, `shots/**`, `docs/qa-*.md` | subagent **qa** |
| `docs/design-ref.md` | subagent **ref** |
| `docs/critique-*.md` | subagent **critic** |
| everything else | root (`lead`) |

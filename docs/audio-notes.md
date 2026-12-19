# audio.js — 实现说明
**信号链**：`sfxBus` / `musicBus` → `master` → `DynamicsCompressor`(−16dB, 3:1, knee 20) → destination。
静音是把 master 用 `setTargetAtTime` 平滑压到 0，不是断音；`init/resume` 幂等，无 WebAudio 时整模块 no-op。

**音色（零素材，全现场合成）**
- 拨弦：3 振荡器（锯齿＋三角＋正弦八度）＋拨片噪声瞬态＋指数衰减＋起音上扬 1.4%（模拟拨弦张力）。
- 竹笛：三角/正弦叠加＋5.3Hz 延迟颤音＋带通气声＋portamento；`wave:'sawtooth'` 变簧片。
- 钟琴：FM（ratio 3.01，调制指数指数衰减）；Pad：双失谐锯齿→低通＋0.11Hz 呼吸；铜管：双锯齿失谐→低通扫频。
- 鼓：手鼓＝正弦下扫＋带通噪声；定音鼓＝108→52Hz＋低频噪声；沙锤＝高通噪声。

**音乐**：骨架是五声（宫商角徵羽 0/2/4/7/9），boss 与 night 用小调五声 0/3/5/7/10。
调度是 bar 级 look-ahead：`update(dt)` 每帧把下一小节排到 `ctx.currentTime + 160ms`，定时器只唤醒调度器。
mood：explore 76bpm 琶音＋笛＋pad＋偶发钟琴；battle 128bpm 手鼓沙锤＋快速琶音＋簧片；
boss 100bpm 低音铜管＋小二度不谐和＋定音鼓；menu 60bpm 以铃为主；night 52bpm 只剩稀疏拨弦与暗 pad。
切换 1.2s 交叉淡化（旧层淡出后整层 stop+disconnect），小节随机用 mulberry32 种子化，人化 ±12ms/±20%。

**调音量**：`setVolume('master'|'music'|'sfx', 0..1)`，默认 0.9 / 0.8 / 0.85；音乐再乘 `MUSIC_TRIM = 0.62`，
保证永远低于 SFX 床；单次音效用 `play(name,{volume,rate,pan})` 微调（rate 默认自带 ±4% 抖动）。
**调试**：`audio.debug()` 看 state/mood/bar/voices/pending，`audio.probe()` 读主输出 rms/peak（headless 也能量）。

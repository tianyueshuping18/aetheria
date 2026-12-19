# AETHERIA — build progress / resume file

> 任何被中断的会话（含定时看护任务）先读这个文件，再读 `CONTRACT.md`，然后从「下一步」继续。
> 仓库：https://github.com/tianyueshuping18/aetheria ，线上：https://tianyueshuping18.github.io/aetheria/

## 目标

浏览器里的开放世界动作 RPG，尽可能接近《原神》的观感与手感：卡通渲染的草原与远山、
第三人称镜头、滑翔、七元素与元素反应、四人队伍切换、E/Q 技能、抽卡、宝箱、传送锚点、Boss。
纯静态站（GitHub Pages），**零构建**：原生 ES module + import map 引 Three.js r160。

## 硬约束

- 不加 npm 依赖、不加打包步骤、不引外部素材（纹理/音频全部代码生成，字体除外）。
- 4 核 / 集显笔记本要 60fps：DPR ≤ 1.5、≤250 draw call、不用 EffectComposer。
- 不写 Windows 盘、不动 `~/.dsh`、不动 systemd / 系统包。
- 提交历史只往 `main` 追加，不 force push。

## 目录

```
index.html  styles.css  src/{main,core,world,entities,combat,ui,data}  tools/qa  shots  docs
```

## 当前状态

- [x] 仓库 + 本地脚手架 + CONTRACT.md
- [ ] index.html / styles.css
- [ ] core: utils / bus / input / engine
- [ ] world: sky / terrain / water / vegetation / props
- [ ] entities: character rig / player / enemies
- [ ] combat: elements / skills / vfx
- [ ] ui: hud / gacha / map / dialog
- [ ] audio（subagent audio）
- [ ] QA 截图（subagent qa）
- [ ] 部署 Pages + 线上验证

## 下一步

1. `python3 -m http.server 8787` 本地起服务，`tools/qa/shot.mjs` 截图。
2. 按 `docs/qa-*.md` 修问题。

## 部署

```
cd ~/work/projects/aetheria
git add -A && git commit -m "..." && git push origin main
# 首次开 Pages：
gh api -X POST repos/tianyueshuping18/aetheria/pages -f 'source[branch]=main' -f 'source[path]=/'
```

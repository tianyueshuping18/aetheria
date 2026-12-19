# tools/qa —— AETHERIA 的无头浏览器 QA

零依赖：不装 npm 包，Node 24 自带 `fetch` + `WebSocket`，直接对 Chrome DevTools Protocol 说话。
自己 `spawn` Playwright 缓存里的 chromium（swiftshader 软渲染 WebGL），跑完杀进程树、删临时 profile。

## 用法（10 行）

```bash
bash tools/qa/smoke.sh                                  # 1. 起服务→截图→检查→PASS/FAIL，日常就用这条
node tools/qa/shot.mjs --url http://localhost:8787/ --out shots/name --w 1600 --h 900 \
  --wait 6000 --shots 1000,3000,6000 --keys "KeyW:1500,Space:200:1200" --eval "window.__diag?.()"
node tools/qa/shot.mjs --url http://localhost:8787/ --serve --shots 2000,6000 --fps
node tools/qa/shot.mjs --url http://localhost:8787/ --keys "MouseLeft:60:200,MouseMove:120,-40:100,KeyE:120" # 真实输入
node tools/qa/shot.mjs --url http://localhost:8787/ --json                      # 一行机器可读 JSON，给 CI 吃
node tools/qa/shot.mjs --url http://localhost:8787/ --ignore "favicon" --report docs/qa-hero.md
node tools/qa/shot.mjs --help                                                   # 全部参数
```
`--shots`/`--keys` 的毫秒都相对 **origin = 页面就绪(readyState complete 且 canvas 非 0) + `--wait`**；
输入序列格式 `Code:holdMs:delayMs`（`MouseMove` 是 `MouseMove:dx,dy:delay`），与截图共用同一 origin。

## 判定

退出码 `0` = 干净；`1` = 有错误；`2` = 环境/用法错。**任何一条** `Runtime.exceptionThrown`、
`Log.entryAdded`(error/warning)、`Runtime.consoleAPICalled`(error/warning)、`window.__errors`
都算失败——错误原文（首行、sourceURL、行号、stack）写进 `docs/qa-last.md`。
就绪 5 秒内不 complete 或 canvas 为 0 也算失败，并存档 `<out>-fail.png`。

## 这台机器要知道的三件事

1. **chromium 缺系统库**：`libnspr4/libnss3/libasound2` 不在默认路径，预置在 `~/opt/chrome-libs/usr/lib/x86_64-linux-gnu`。
   工具会自动 `ldd` 探测并补 `LD_LIBRARY_PATH`；也可以 `CHROME_LIBS=...` 指别的目录。装包属系统改动，没授权就不装。
2. **没有中文字体**：截图里所有汉字是豆腐块（`fc-list` 里无 CJK）。所以截图**不能**用来验文案/排版，
   中文只能靠 `--eval` 读 DOM 文本验。要修得装 `fonts-noto-cjk`（apt，需授权）。
3. **`--fps` 只能横向比**：headless + swiftshader 是纯 CPU 光栅化，同一页 20–40fps 是常态，
   1000fps 不代表真机流畅、20fps 也不代表真机卡。真机帧率必须上真 GPU 量。

其它已知限制：`Emulation.setDeviceMetricsOverride` 已强制视口尺寸，但 headless 的 `innerWidth`
偶尔仍与请求值差几十 px（历史上踩过），所以判定一律以页面内探针 `innerWidth/scrollWidth` 为准，
报告里会把两者都记下来；指针锁定（Pointer Lock）在 headless 下不保证成功，需要鼠标视角的用例可能拿不到 `movementX`。

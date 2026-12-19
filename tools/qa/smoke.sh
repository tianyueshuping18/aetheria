#!/usr/bin/env bash
# AETHERIA · QA smoke —— 一条命令：起服务 → 截图 → 检查 → 打印 PASS/FAIL
#
#   bash tools/qa/smoke.sh                       # 打仓库自己的 8787
#   bash tools/qa/smoke.sh --keys "KeyW:1500"    # 多出来的参数原样透传给 shot.mjs
#   QA_ROOT=/tmp/qa-selftest QA_PORT=8811 QA_PAGE=index.html bash tools/qa/smoke.sh
#
# 环境变量：QA_ROOT 站点根（默认仓库根）· QA_PORT 端口（默认 8787）· QA_PAGE 子路径
#           QA_URL 整条 URL（优先）· QA_OUT 输出前缀 · QA_W/QA_H 视口 · QA_SHOTS 时间轴
# 退出码：0 = PASS，1 = 有错误，2 = 环境/用法错（和 shot.mjs 一致）。

set -uo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO=$(cd "$HERE/../.." && pwd)

PORT=${QA_PORT:-8787}
ROOT=${QA_ROOT:-$REPO}
PAGE=${QA_PAGE:-}
URL=${QA_URL:-http://127.0.0.1:$PORT/$PAGE}
OUT=${QA_OUT:-shots/smoke}
W=${QA_W:-1600}
H=${QA_H:-900}
SHOTS=${QA_SHOTS:-2000,5000}
REPORT=${QA_REPORT:-docs/qa-last.md}
# 就绪预算：契约是 5 秒。但这台机器是 4 核 + swiftshader 软渲染，真页面 complete 实测 6–30s，
# 按 5 秒卡会天天红。所以 smoke 默认放宽到 25s 并在输出里写明；要严格按契约卡：QA_READY=5000
READY=${QA_READY:-25000}

command -v node >/dev/null || { echo "[smoke] 没有 node"; exit 2; }
[ -f "$HERE/shot.mjs" ] || { echo "[smoke] 找不到 $HERE/shot.mjs"; exit 2; }

SRV_PID=""
cleanup() {
  if [ -n "$SRV_PID" ] && kill -0 "$SRV_PID" 2>/dev/null; then
    kill -TERM -- "-$SRV_PID" 2>/dev/null || kill -TERM "$SRV_PID" 2>/dev/null
    wait "$SRV_PID" 2>/dev/null
  fi
}
trap cleanup EXIT INT TERM

# ── 1. 服务：端口没人听才起，起完确认真的通了
if ! (exec 3<>/dev/tcp/127.0.0.1/"$PORT") 2>/dev/null; then
  [ -d "$ROOT" ] || { echo "[smoke] QA_ROOT 不存在: $ROOT"; exit 2; }
  command -v python3 >/dev/null || { echo "[smoke] 没有 python3"; exit 2; }
  echo "[smoke] serve  python3 -m http.server $PORT  (root $ROOT)"
  setsid python3 -m http.server "$PORT" --bind 127.0.0.1 --directory "$ROOT" \
    >/dev/null 2>&1 &
  SRV_PID=$!
  for _ in $(seq 1 50); do
    (exec 3<>/dev/tcp/127.0.0.1/"$PORT") 2>/dev/null && break
    sleep 0.1
  done
  (exec 3<>/dev/tcp/127.0.0.1/"$PORT") 2>/dev/null || { echo "[smoke] 服务在 $PORT 起不来"; exit 2; }
else
  echo "[smoke] serve  $PORT 已在监听，复用"
fi
exec 3>&- 2>/dev/null || true

# ── 2. 截图 + 检查（shot.mjs 自己判退出码）
JSON=$(mktemp /tmp/aetheria-smoke-XXXXXX.json)
ERRS=$(mktemp /tmp/aetheria-smoke-XXXXXX.err)
echo "[smoke] shot   $URL  ${W}x${H}  shots=$SHOTS  ready<=${READY}ms"
node "$HERE/shot.mjs" --url "$URL" --out "$OUT" --w "$W" --h "$H" \
  --shots "$SHOTS" --ready "$READY" --report "$REPORT" --json "$@" >"$JSON" 2>"$ERRS"
CODE=$?

# ── 3. 结论
node --input-type=module -e '
  import fs from "node:fs";
  const p = process.argv[1];
  let r = null;
  try { r = JSON.parse(fs.readFileSync(p, "utf8")); } catch { r = null; }
  if (!r) { console.log("FAIL  工具没吐出 JSON（看上面的 stderr）"); process.exit(1); }
  const shots = (r.shots || []).map((s) => s.file.split("/").pop()).join(" ");
  if (r.ok) {
    console.log(`PASS  ${shots || "(无截图)"}  · 0 错误 · ${r.elapsedMs}ms`);
    if (r.fps) console.log(`      fps avg ${r.fps.fps} · worst ${r.fps.worstFrameMs}ms（swiftshader 软渲染，仅相对参考）`);
  } else {
    console.log(`FAIL  ${shots || "(无截图)"}  · ${r.errorCount} 条错误 / ${(r.errors || []).length} 类`);
    for (const e of (r.errors || []).slice(0, 8)) {
      const loc = e.url ? `${e.url}${e.line ? ":" + e.line : ""}` : "-";
      console.log(`      ${e.count > 1 ? "x" + e.count + " " : ""}[${e.kind}] ${String(e.text).split("\n")[0].slice(0, 160)}  @ ${loc}`);
    }
    if ((r.errors || []).length > 8) console.log(`      … 还有 ${r.errors.length - 8} 类`);
  }
  if (r.ready && !r.ready.ok) console.log(`      readyState=${r.ready.readyState} canvas=${JSON.stringify(r.ready.canvas)}`);
' "$JSON"

if [ -s "$ERRS" ]; then sed -n '1,12p' "$ERRS" | sed 's/^/      /'; fi
[ "$CODE" -eq 0 ] && [ -f "$REPORT" ] && echo "[smoke] report $REPORT"
rm -f "$JSON" "$ERRS"
exit "$CODE"

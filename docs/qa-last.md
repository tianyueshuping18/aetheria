# QA 运行报告（工具自动生成 · 勿手改）

- 时间：2026-12-19 20:13:23（本机时区）
- URL：`http://127.0.0.1:8787/?nointro=1`
- 视口：1024×576（DPR 1）
- 结果：**FAIL** · 退出码 1 · 耗时 39745ms
- Chrome：`/home/tianyue/.cache/ms-playwright/chromium-1259/chrome-linux64/chrome` · 端口 45959
- 就绪：readyState=(probe failed) · load 9317ms · canvas null · webgl=false
- 失败原因：探针始终没返回（9 次超时，主线程被渲染阻塞；readyState=(probe failed)）

## 错误（1 类 / 1 条）

| # | 类型 | 次数 | 位置 | 原文 |
|---|---|---|---|---|
| 1 | readiness | 1 | `http://127.0.0.1:8787/?nointro=1` | 页面未就绪：探针始终没返回（9 次超时，主线程被渲染阻塞；readyState=(probe failed)） |

### 1. [readiness] 页面未就绪：探针始终没返回（9 次超时，主线程被渲染阻塞；readyState=(probe failed)）

- sourceURL：`http://127.0.0.1:8787/?nointro=1`
- 原文：
```
页面未就绪：探针始终没返回（9 次超时，主线程被渲染阻塞；readyState=(probe failed)）
```

## 耗时

chrome 118ms · devtools 879ms · cdp 1276ms · load 10593ms · ready 27739ms

## 备注

- LD_LIBRARY_PATH 补了 5 个缺失库：/home/tianyue/opt/chrome-libs/usr/lib/x86_64-linux-gnu

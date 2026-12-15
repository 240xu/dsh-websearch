# Audit 203 — 第四轮收尾加固（2026-12-15）

基线 `v2.45.9`（`41b4002`），修复后 **2.45.10**；测试 642 → **655**。

## 计划复核修正（相对初版计划）

- `lib/settings-api.js` 的 `readBody` 未导出，且 `lib/inspect-api.js` 有重复实现；
  改为共享 `lib/util/read-body.js`，两处 POST 路由统一接入。
- T8 仅影响 `tunneledFetch` 的自跟重定向；原生 fetch 遵循规范，forwarder 委托 sidecar。
  测试用 `HTTP_PROXY` + 记录型本地代理锁定隧道路径。
- 敏感 header 集合显式扩展为 `authorization`、`proxy-authorization`、`cookie`、
  `x-api-key`、`api-key`、`x-goog-api-key`、`x-auth-token`；未列入的自定义 header
  不自动清理（需调用方明确）。
- `readThroughProxy` 改为返回 `{ text, truncated }`，修复字节截断先于字符上限命中时
  `truncated` 误报为 false 的边界；两个内部调用点合并截断标志。

## 修复

| ID | 问题 | 处置 |
|---|---|---|
| T6 | reader 正文用 `response.text()` 无界读取，不遵守 `maxResponseBytes` | `lib/web-fetch.js` 新增 `readResponseText`：流式读取、只保留上限内字节、超限 `cancel()`；`readThroughProxy` 返回 `{ text, truncated }`；调用处合并标志；README 说明 |
| T8 | 隧道路径跨源重定向保留全部调用方 header | `lib/util/egress-fetch.js` 将 `withoutBodyHeaders` 重构为通用 `stripHeaders(raw, dropSet)`；`crossOrigin = next.origin !== target.origin` 时额外剥离敏感 header；同源/非凭据 header 保持 |
| S8 | settings 正文无读取 deadline；history clear 不 drain | 新增 `lib/util/read-body.js`（参数化 `maxBytes`/`timeoutMs`）：413/408 都排空并清理监听器与定时器；settings（64 KiB）与 inspect（8 KiB）改用；history clear 调 `req.resume?.()`；OPERATIONS 记录 |

新增回归 13 条：
- `tests/read-body.test.js` 6 条（分块、超限 413、超时 408、流错误、正常结束清定时器、恰好等于上限）；
- `tests/settings-api.test.js` 1 条（10s 延时的 408 + drain）；
- `tests/history-route.test.js` 1 条（clear drain）；
- `tests/up-egress-fetch.test.js` 4 条（跨源剥离、同源保留、302 POST→GET、307 保留 body 剥凭据）；
- `tests/web-fetch-provider.test.js` 1 条（reader 字节上限 + truncated）。

## 验证

```
node --test tests/*.test.js      655/655 ×10（发布前复跑）
coverage                         93.29 / 79.88 / 85.77（下限 90/77/82，exit 0）
compat patches                   48/48 ×2
docs-consistency                 26/26
```

## 明确不做（保留）

| ID | 问题 | 原因 |
|---|---|---|
| B6 | 自定义 endpoint 检查不解析 DNS（`localtest.me` 可解析回环） | 需要异步 resolver 注入并改 `normalizeCustomBackends` 同步契约，单独评估 |
| C7 | `available()` 同步、宿主不调用 `ready()` | seam 设计限制 |

其余 audit 201/202 已记录 P3 噪声保持不变。

## 结论

audit 202 的 T6/T8/S8 已处理；剩余 B6/C7 为需要单独设计的限制项。2.45.10 按
`docs/OPERATIONS.md` 发布并热部署，未重启服务。

## 发布后复查：tag workflow 引号笔误

2.45.8–2.45.10 的 `verify-release` 运行失败：最后一个步骤把
`version="$(node -p 'require("./package.json").version')"` 写成了错误的引号顺序
（`...version")'`），bash 报 `unexpected EOF while looking for matching ')'`。
发布与热部署不受影响；该步骤只在 tag 上验证 npm 上已有对应版本。已在 `main`
修复（后续提交），并用 `bash -n` 对工作流每个 `run` 块做语法校验；下一次 tag 起生效。

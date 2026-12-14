# Audit 202 — 第三轮加固（2026-12-14）

基线 `v2.45.8`（`09a650b`），修复后 **2.45.9**；测试 638 → **642**。

## 修复

| ID | 问题 | 处置 |
|---|---|---|
| K3 | Discover 探测是异步的；期间编辑会被探测返回的旧快照覆盖 | 点击时记录草稿快照，返回时与 `card.currentCustomBackendsText()` 比对；不一致则保留用户草稿并提示（新增 i18n `customDiscoverChanged`）；回归用 gate 延迟 probe |
| S2 | 宿主没有 `connection` 服务时，结构围栏只校验 loopback/Origin，写方法无浏览器 cookie 鉴权 | settings POST 与 history clear 在 `getConnection()` 为空时 503；GET 保持可用；两个回归 |
| S7 | settings `mutate` 错误只做空白压缩，回显 provider 文案/路径 | 统一 `redact` + 绝对路径替换；回归断言无 `/home/...` 与 `sk-live` |

新增回归 4 条（K3、S2×2、S7）。

## 仍未处理

| ID | 问题 | 说明 |
|---|---|---|
| S8 | settings 正文无读取 deadline；history clear 不 drain | 依赖 Node requestTimeout，收益低 |
| T6 | reader 正文不遵守 `maxResponseBytes` | 字符上限仍生效，内存由 egress 10 MiB 兜底 |
| T8 | 跨源重定向敏感 header | 当前无 follow+凭据调用，属潜在风险 |
| B6 | 自定义 endpoint DNS 解析 | 需注入 resolver |
| C7 | `available()` 不查凭证、宿主不调用 `ready()` | seam 限制 |

## 验证

```
node --test tests/*.test.js      642/642 ×10
coverage                         见 release note 2.45.9
compat patches                   48/48 ×2
```

## 结论

audit 201 列出的 K3/S2/S7 已处理；剩余均为已记录的 P3 或 seam 限制。
2.45.9 按 `docs/OPERATIONS.md` 发布并热部署，未重启服务。

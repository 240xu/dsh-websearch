# Audit 201 — 第二轮加固（2026-12-14）

基线 `v2.45.7`（`568f8ee`），修复后 **2.45.8**；测试 631 → **638**。
本轮只处理 audit 200 的遗留，不重复上一轮已修项。

## 修复

| ID | 来源 | 问题 | 处置 |
|---|---|---|---|
| C2 | core | 并发搜索的 breaker/health 折叠用陈旧时间戳：晚到的旧成功可抹掉新冷却，旧失败可制造新 streak | `recordBackendHealth` 记录 `lastFoldedAt`，早于它的结果直接忽略；新增双 provider 竞态回归 |
| K2 | client | 保存飞行中把值改回旧 committed 值，`edit()` 相等判断删掉草稿，写入落地后用户最后一次输入消失 | 保存中且有草稿时保留为新的待保存草稿；新增回归 |
| K4 | client | 密钥保存失败的 `<p>` 无 id，keyed/optional 输入 `aria-describedby` 悬空或缺失 | 两处补 id，optional 输入补关联；新增回归 |
| K5 | client | 其它插件的 `credentials/reference-updated` 会进入本卡片 `readErrors`，重试只读自己的 ref，横幅永久存在 | `readCredential` 只处理本卡片 `OWN_KEY_REFS`；新增回归 |
| S3 | settings | health/history 响应无 `cache-control: no-store` | 两处 send 统一加；测试断言 |
| S4 | settings | 405 缺 `Allow`；settings 接受 HEAD 却只声明 GET/POST | health/history 补 `Allow`；settings 改为 `GET, HEAD, POST`；测试断言 |
| O2 | ops | tag workflow 不跑门禁即 `npm publish` | 改为**验证器**：tag/版本/README 钉/CHANGELOG/release note、tarball 禁止路径、版本必须已在 npm；不再无人值守发布 |
| O8 | ops | `dev-instance.sh` 指向已退役 host，`restart` 丢端口，`stop` 按端口杀任意进程 | 默认 host 改 0.3.0-rc.1；只杀本脚本 dev 二进制；拒绝动 `dsh-web` MainPID；`restart` 保留端口；已用外部 listener 验证拒绝路径 |
| B7 | backend | 第 9 个 custom backend 静默丢弃 | 明确报错“only the first 8…N ignored”；测试 |
| B9 | backend | 带空格的文本标签（`Source URL`）被字段校验拒绝，而 inspect 恰好会推导出它们 | 字段正则允许中间空格；测试 inspect→normalize 往返 |
| B10 | backend | inspect 的 413 被 guarded 映射成 500 | catch 保留 `err.status`；代码修复 |
| C4 | core | plan-only 多查询成功覆盖全部 facet，却报 “facets not run (search budget)” 且不缓存 | 成功 plan 且 facet ≤3 时 `variantsSkipped=0`；测试 |

新增回归 7 条：breaker 竞态、K2、K4、K5、B7、B9、C4；route 测试补充 header 断言。

## 仍未处理（下一轮）

| ID | 问题 | 原因 |
|---|---|---|
| K3 | Discover 探测期间编辑会被旧快照覆盖 | 需要在组件内做快照比对与提示，改动面较大，单独一轮 |
| S2 | 无 `connection` 服务的宿主，loopback 写方法没有浏览器 cookie 校验 | 需评估旧宿主兼容策略，fail-closed 会改变行为 |
| S7 | settings mutate 错误未脱敏 | 可用 `redact` 统一，但需要确认哪些错误形态要保留 |
| S8 | settings body 无读取 deadline；history clear 不 drain | 依赖 Node 服务器超时，收益低 |
| T6 | reader 正文不遵守 `maxResponseBytes` | 字符上限仍生效，内存由 egress 10 MiB 兜底 |
| T8 | 隧道路径跨源重定向保留敏感 header | 当前无 follow+凭据调用，属潜在风险 |
| B6 | private endpoint 检查不解析 DNS | 需要 resolver 注入 |
| C7 | `available()` 不查凭证、宿主不调用 `ready()` | seam 设计限制 |
| O3/O5/O9/O10 | 覆盖率盲区、热重载未证、g5 自证、日志 token | 已写入 OPERATIONS 的检查/警示 |

## 验证

```
node --test tests/*.test.js      638/638 ×10
coverage                         见 release note 2.45.8
compat patches                   48/48 ×2
tag workflow                     YAML 解析通过；本地等价门禁通过
```

## 结论

audit 200 标为 P1/P2 的条目中，除 K3/S2（需要独立设计）外均已修复；其余遗留为已记录的
P3 或 seam 限制。发布与部署按 `docs/OPERATIONS.md`，tag workflow 现在是发布后的验证器。

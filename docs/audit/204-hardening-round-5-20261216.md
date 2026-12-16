# Audit 204 — 第五轮加固（2026-12-16）

基线 `v2.45.10`（`c6c20f5`），修复后 **2.45.11**；测试 655 → **660**。

> 本轮从 GitHub 新克隆 `/home/dsh/dsh-websearch-round-9` 继续（原工作树位于
> `/mnt/wd500/...` 冷数据盘，当前 `dsh` 用户 ACL 无访问权限）；基线提交与远端
> `main` 的 `c6c20f5` 一致。

## 修复

| ID | 问题 | 处置 |
|---|---|---|
| B6 | 自定义 endpoint 的静态检查不解析 DNS，`localtest.me` 等名称可解析到回环/私有地址 | 新增 `lib/util/endpoint-dns.js`：`isPrivateAddress()`（BlockList 覆盖 IPv4/IPv6 私有/保留段，含 IPv4-mapped IPv6）与 `endpointDnsReason()`（默认 `dns.promises.lookup`，1.5s 超时，失败 fail-open）；搜索、MCP fetch 抽取、inspect 探测在请求前调用；`lib/index.js` 统一注入 `checkEndpoint` |

新增回归 5 条（`tests/custom-mcp-dns.test.js`）：
- 私有/公有地址分类（含 mapped IPv6、CGNAT、文档段、link-local 等）；
- 域名解析到私有地址拒绝、公有地址放行、解析失败/超时 fail-open、localhost 与 IP 字面量；
- 自定义后端搜索在 DNS 私有解析时拒绝且不发起调用；
- MCP fetch 抽取遇到私有解析端点直接跳过；
- 端点探测在 DNS 私有解析时返回 `stage: "endpoint"` 且不列工具。

## 明确不做（保留）

| ID | 问题 | 原因 |
|---|---|---|
| C7 | `available()` 同步、宿主不调用 `ready()` | seam 设计限制；运行期检查已在 search/fetch/inspect 覆盖 |

## 验证

```
node --test tests/*.test.js      660/660 ×10（发布前复跑）
coverage                         93.42 / 80.13 / 85.94（下限 90/77/82，exit 0）
compat patches                   2.8.8 patch 50/50、G5 49/49
docs-consistency                 26/26
```

## 结论

audit 203 遗留的 B6 已处理；仅余 C7 seam 限制。2.45.11 按 `docs/OPERATIONS.md`
发布并热部署，未重启服务。

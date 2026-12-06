# Audit 196 — DeepSeek 装配复审修复（2.45.1）

日期：2026-12-06
范围：`v2.44.1..v2.45.0`（21 个文件），修复发布 2.45.1
性质：**复审驱动的修复**，没有新增功能

## 1. 复审结论

2.45.0 的 `npm test` 是 575/575 全绿，但复审发现两个新能力在真实装配里**根本不可达**。原因是测试绕过了
`apply()`：直接实例化 backend / extractor，于是 `resolveOptions()` 与卡片开关之间的断链没有暴露。

5 个 P1：

| # | 问题 | 代码位置（修复前） |
|---|---|---|
| 1 | `deepseekApiEnabled` 打开后后端不进扇出 | `lib/index.js` 启用集合只读 `enable<Id>` |
| 2 | Fetch 抽取器在 apply 路径不可达 | `lib/index.js` resolved options 缺 3 个 deepseek 字段 |
| 3 | 账号撤销 `revoked` 被丢弃 | `lib/util/deepseek-auth.js` 只复制 4 个字段 |
| 4 | 抽取文本绕过 `maxBodyChars` | `lib/web-fetch.js` 原样返回 |
| 5 | 取消/超时被抽取层吞掉 | `lib/web-fetch.js` catch-all + 抽取器 `return ""` |

复审还给出 7 个 P2 与 3 个 P3；处理清单见 `docs/releases/2.45.1.md` 表格。

## 2. 复现（修复前）

启用集合断链（当时的 `resolveOptions`）：

```
{deepseekApiEnabled: true}          -> enabledBackends = [exa, parallel, ddg, searxng]
{enableDeepseekApi: true}           -> enabledBackends = [deepseekApi]   （该字段不在 schema）
```

Fetch 抽取器不可达：provider 装配处读 `live.deepseekApiEnabled`，而 `resolveOptions()` 的返回对象没有这个键，
三个值全部 `undefined`，`createDeepseekFetchExtractor()` 不会被调用。

抽取上限：2,000,000 字符输入 → 2,000,051 字符输出（超过默认 `maxBodyChars: 100000`），provider 只把
`truncated` 置真。

取消：调用方 abort 后 helper 返回 `undefined`；若 fetcher 在 abort 后仍返回文本，helper 返回成功结果。

## 3. 修复后新增的回归测试

`tests/deepseek-wiring.test.js`（10 条）是装配级测试：`apply(ctx, config)` 之后调用注册出来的
`ctx.providers.fetch[0]` 抓 `https://example.com/paper.pdf`（打桩传输层），断言：

```
- POST https://api.deepseek.com/v1/tools/fetch
- headers.authorization = "Bearer sk-test"
- body = {"url":"https://example.com/paper.pdf"}
- 返回 content 以 [extracted by the DeepSeek Fetch API; the response was application/pdf …] 开头
- 150,000 字符输入 -> content.length <= 100000 且 truncated = true
- 开关关闭 -> 只请求文档本身，随后 WEB_UNSUPPORTED_CONTENT_TYPE
```

`tests/deepseek-api.test.js` +5：预撤销、飞行中撤销、非法 baseURL、取消、宿主授权错误上报。
`tests/custom-mcp-fetch.test.js` +5：取消、预取消、超时、截断、来源声明。
`tests/web-fetch-provider.test.js` +1：reader 停摆时的取消。

## 4. 门禁证伪（实测输出）

不是"跑一遍通过"就算；每个新门禁都做了人为破坏：

| 破坏 | 结果 |
|---|---|
| `PATH_APPENDED.deepseekApi.suffix = "/regressed-route"` | `✖ a path-appended Config default is the prefix the module concatenates` |
| 删除 `wsc-deepseekApiEnabled-hint` 元素 | `✖ the DeepSeek switch renders the hint its control points at` |
| `requiresKey` 退回旧表达式 | `✖ readiness requires a DeepSeek credential…` + `✖ health reports deepseekApi as metered…` |
| reader catch 去掉 abort 短路 | `✖ a cancelled fetch surfaces as cancellation while the reader is stalled` |

## 5. 全量验证

```
node --test tests/*.test.js           598/598 pass, 0 fail
npm run test:coverage                 92.54 / 79.22 / 84.15   （下限 90 / 77 / 82，退出码 0）
bash g5/refresh.sh                    2.8.8 patch 48/48 files byte-identical
                                      G5 (2.8.4) 48/48 files byte-identical
```

## 6. 文档修正

- README（en/zh）与 CHANGELOG、`docs/releases/2.45.0.md` 的凭证顺序改成宿主的真实顺序：
  `billing:"auto"`、无模型路由时 `order() = ['api-key', 'account']`。
- audit 195 第 41 行写的是"账号登录态优先"，那是当轮的描述；**以本文为准**。
- CHANGELOG 与 2.45.0 说明保留原文并用括号标注 2.45.1 的修正，避免"改写历史"式沉默。

## 7. 未验证

真实 `200` 响应仍未端到端验证：本机没有 `DEEPSEEK_API_KEY`，也没有 DeepSeek 账号登录记录。fake 契约覆盖
请求体、字段映射、401、撤销、限流窗口与凭证降级；真实成功响应需要在有凭证的部署上跑一次。

## 8. 部署（2.45.2 上线实测，未重启服务）

`dsh plugin --profile web add @240xu/dsh-websearch@2.45.2 --registry=https://registry.npmjs.org` 之后，
宿主在同一进程内热重载了插件（`dsh-web.service` 的 `ActiveEnterTimestamp` 仍是 21:24，`MainPID` 803802 不变，
`NRestarts=0`）。在线证据：

```
GET /api/unified-search/health   -> 200
  deepseekApi: {enabled:false, keyless:false, metered:true}   # 2.45.0 会报 keyless:true
GET /api/unified-search/settings -> 200  writable:true
GET /api/websearch/history       -> 200
served client bundle             -> wsc-deepseekApiEnabled-hint ×2, "incl. metered backends" ×1,
                                    "2 metered backends" ×0
web_search (live)                -> parallel/tinyfish/exa/firecrawl ✓，ddg/searxng 出口超时
```

安装面：profile 的 `@240xu/dsh-websearch` 为 `2.45.2`（semver），`node_modules/lib` 与发布 tarball **逐文件一致**。

**本轮踩到并记录**：npm tarball CDN 在发布后约 14 分钟才返回 200；在 404 窗口里执行
`remove` + `add @2.45.2` 会让 profile 停在半装状态——依赖写成了 2.45.2，但 `dsh.profile.bundles`
里的条目被移除，运行时表现为插件整个消失（五个路由全部 404）。等 tarball 200 后重新
`remove` + `add` 即可恢复（`add` 会重新登记 bundle 条目）；不需要重启服务。

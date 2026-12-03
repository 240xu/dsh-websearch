# 191 — 自定义 MCP 后端：复用官方连接器 + 端点自述（2.43.0）

用户给出官方「添加 MCP 服务器」的界面截图（本地命令 / URL 两种连接方式，URL 侧支持认证 = 无 / Bearer / OAuth
与自定义请求头），要求两件事：
**①「定位到端点」**——官方连接器里已经配过的端点不该在本插件里再填一遍；
**② 一个好的逻辑优化**——让配置本身少一点需要人拍板的东西。

## 1. 旧声明的问题

`customBackends` 一条声明要 11 个字段：

```
id, label, endpoint, tool, authRef, enabled,
resultsPath, urlField, titleField, snippetField, dateField, stateless, timeoutMs
```

其中五类字段描述的是**服务器**，不是使用者：

| 字段 | 实际由谁决定 | 填错的后果 |
|---|---|---|
| `resultsPath` / 4 个 `*Field` | 服务器的响应 JSON 形状 | 搜索成功但结果为 0 条，看起来像后端挂了 |
| `stateless` | 服务器支不支持无状态 `tools/call` | 需要会话的服务器被判成失败 |
| `endpoint` | 官方连接器里已经有了 | 两处维护，改一处就漂移 |

## 2. 复用官方连接器（`server` 模式）

宿主把连接器条目放在 `mcp-manager` 的 `servers` 里，而 `config.servers` 是 **volatile** 访问器
（`dsh-settings/lib/types/schema.js`：`isVolatile(v)` 时取 `v.get()`）。所以插件可以：

```js
const accessor = ctx.get("mcpManager")?.config?.servers;
const servers = typeof accessor?.get === "function" ? accessor.get() : accessor;
```

不需要宿主新增 API，也不需要读 profile 文件。实现要点（`lib/index.js` `resolveHostMcpServer`）：

- 服务不可读 → 固定文案「not readable from this plugin」，**不把插件的注射错误甩给用户**；
- 只接受 `streamable-http`：`stdio` 是本地命令，当不了远程搜索后端，直接说明；
- URL 走与保存时同一套公网校验（`invalidEndpointReason`）；
- 请求头：字符串、非宿主模板（`{{credential:…}}` 由宿主展开，插件原样转发等于发字面量）。

继承到静态请求头后，`mcpCall` / `mcpListTools` 都用合并头，凭据（`authRef`）优先于同名继承头。

## 3. 端点自述：`mcp-inspect`

`POST /api/unified-search/mcp-inspect`，与其它路由同一道围栏，体 ≤ 8 KB：

```
{ endpoint | server, authRef?, tool?, sampleQuery?, timeoutMs? }
-> 200 { ok, endpoint, tools[], truncated, stateless, tool?, mapping{5}, count?, note?, error?, stage? }
-> 400 请求体问题（畸形 / 缺端点 / server 解析失败）
```

**握手不再靠猜**：先试 `skipInitialize: true`（无状态单次 `tools/call`），失败再试 `initialize` 会话，
哪种通就把 `stateless` 写回草稿。这正是官方连接器界面里没有、但我们的后端必须知道的一件事。

**结果数组定位**：遍历 payload（深度 ≤ 4），收集「至少一项含 http(s) URL 的对象数组」，
按 `长度 × 10 − 深度` 择优；再对每个角色按常见键名命中（title/name/headline…、snippet/description/text…、
date/published/pdate…）。没有可信数组就返回 `note` 而不是编一个映射。

**工具选择**：显式 > `search|query|find` > 唯一候选 > 让人选。不猜多个候选里的某一个。

## 4. 探测不写配置

按钮只把结果并进**待保存草稿**（`card.edit("customBackends", JSON.stringify(next, null, 2))`），
`enabled` 不动，仍然要点「保存」。理由：探测是可撤销的探索，写配置会绕过宿主的 revision 校验与用户确认。
行为测试断言了这一点：点击后**没有任何** `/settings` POST，只有一次 `mcp-inspect`。

## 5. 安全与成本

- 端点校验与保存同源，私有主机 / IP 字面量 / URL 内凭据 / 片段全部拒绝；
- 凭据在服务端解析，**响应里从不回显**（只有端点、工具名、字段路径）；
- 一次探测 = 最多一次列表 + 一次调用，各自受超时预算（默认 12s，上限 30s）；路由体 8 KB 上限。

## 6. 测试

新增 `tests/custom-mcp-discovery.test.js`（22 条）：

- 连接器解析：成功、stdio、非 HTTPS、私有主机、模板头、缺 URL、名字不存在、服务不可读、服务缺失；
- 声明归一：`server` 继承端点与头、`server`+`endpoint` 互斥、既有直写端点不变；
- 头合并：继承头送达、凭据覆盖同名头；
- 推导：五种响应形状的数组定位、非 http URL 不算结果、字段命中与回退、`payloadOf` 先 structuredContent；
- 探测：无状态优先、会话回退并记 `stateless: false`、多候选提示、请求的坏工具不调用、坏端点/缺凭据不联网；
- 路由：200 结果、400 畸形体、405、403 结构围栏、`server` 解析路径。

卡片侧另有 2 条行为测试：按钮把探测结果写进草稿且**不**保存；条目完整时按钮禁用。

用例 497 → 521。

---

## 7. 真实端点验证发现的缺口：文本块服务器（2.43.1）

2.43.0 的探测在合成的 JSON 形状上全绿，但**第一次打真实端点就暴露了设计缺口**。

### 实测

```
POST /api/unified-search/mcp-inspect  {"endpoint":"https://mcp.exa.ai/mcp"}
-> {"ok":true,"tools":["web_search_exa","web_fetch_exa"],"stateless":true,
    "tool":"web_search_exa",
    "note":"tool \"web_search_exa\" returned no array of objects with an http(s) URL"}
```

工具列表与握手模式都推导对了，**结果映射不行**。直接看原始响应：

```
result keys: [ 'content' ]            <- 没有 structuredContent
content types: [ 'text' ]
mcpText head: "Title: DeepSeek Harness | Explore the limits of intelligence\nURL: https://..."
not JSON: Unexpected token 'T'
```

Exa 的 `web_search_exa` 返回 **markdown 文本块**，不是 JSON：

```
Title: …
URL: https://…
Published: N/A
Author: N/A
Highlights:
  - 要点

---
```

内置 `lib/backends/exa.js` 的 `parseExaResult` 早就处理这个形状，但：
**自定义后端只能读 JSON，探测也只认 JSON**——所以「最可能被配置成自定义后端的服务器」恰好是探测帮不上的那类。

### 修法：把文本块也当成一等公民

新增 `lib/custom/text.js`，通用解析（不绑定 Exa）：

- 标签行 `Name: value`（名字 ≤ 40 字符、不以 `-` 开头，避免把要点当成标签）；
- 续行并入上一个值；`---` 独占一行即记录分隔（`\n\n---\n\n` 与 `\n---\n` 都覆盖）；
- 自动找「值形如 http(s) URL」的标签 → `urlField`；没有就判为散文，**不编映射**；
- 五个映射字段复用为**行标签**，并返回 `format: "text"`；
- `Published: N/A` 不写进 `publishedAt`；摘选取第一个非空要点。

声明新增 `format: "text" | "json"`（默认 json），`customSourcesFromResult` 按它分派。
`payloadOf` 在 JSON 解析失败时返回原文而不是 `undefined`，让文本检测有机会读到。

### 端到端复验（真实端点）

探测 → 生成声明 → 真实搜索：

```
inspectEndpoint("https://mcp.exa.ai/mcp")
  -> tool web_search_exa, stateless true, format text, urlField URL, count 5

search("deepseek harness") -> 3 sources
  - DeepSeek Harness | Explore the limits of intelligence  deepseek.com/en/harness/   (无日期)
  - deepseek-ai/deepseek-harness                           github.com/deepseek-ai/…  (无日期)
  - DeepSeek Harness Tutorial: …                           datacamp.com/…            2026-08-20T13:15:00.000Z
```

### 教训

- **合成形状全绿不等于能用**：2.43.0 的 22 条测试都基于我以为的形状；第一次打真端点就返回 `note`。
  发布前对**真实第三方端点**跑一次探测，比再加十条合成用例有效。
- 内置后端已有的解析器是一份**关于真实形状的文档**：写通用能力时应先对照它，而不是照着想象设计。
- 探测返回 `note` 而不是报错的设计是对的——它让「推导不出来」变成可见的事实，而不是伪装成成功。

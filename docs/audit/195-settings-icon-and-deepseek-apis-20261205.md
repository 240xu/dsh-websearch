# 195 — 设置图标，以及把 DeepSeek 官方 search/fetch 接回聚合（2.45.0）

用户提问两条：设置里的图标太千篇一律（想要放大镜样式的 SVG）；插件替换掉官方 DeepSeek 搜索后，
想用官方 search/fetch 的人没法把它聚合进来。

## 1. 图标：官方有槽位，之前没注册

宿主渲染设置导航：

```js
renderSlot('settings.section.icon', {size:16, active:row.id===active},
           {only: row.id, fallback: navIcon(row.id)})
```

`navIcon` 对未知 id 一律返回 `IconSettingsOutlineMedium`（齿轮）。`settings.section.icon` 的约定写得很清楚：
"addressed by the matching settings.section id … unmatched ids never render"，所以**注册 id 必须等于 section id**，
否则等于没注册。这是最容易踩的坑，已写成测试。

设计（16×16，`currentColor`）：镜片 + 手柄 + 镜片内三条结果条。为什么加条：纯放大镜与宿主已有的搜索图标区分度不够，
而"镜片里装着结果列表"正好是这个插件的语义（搜索 + 聚合）。选中态靠描边 1.35 → 1.7 与条透明度区分。

不用宿主 `IconSearchOutlineMedium`：私有导出，跨版本会移走；bundle 保持只依赖 react。测试里有一条
"client bundle 不得 require primitives"。

失败过一次的细节：32px 以下三条 bar 的高度是 0.9（≈1px），必须靠 `rx` 与透明度撑住，纯细线会糊成一团。
用 Chromium 渲染 16/20/32/128 逐一核对后才定稿。

## 2. DeepSeek 官方 API：缺口比"被替换"更具体

安装即接管两条 seam 是设计（bundle patch 钉 `searchProvider: unified` / `fetchProvider: unified-fetch`）。
但真正的缺口是：

| 宿主 provider | 端点 | 插件原先 |
|---|---|---|
| `deepseek-official` | `/anthropic/v1/messages` + `web_search_20250305` | 有 `deepseek` 后端，但**只认 `DEEPSEEK_API_KEY`**，账号登录态用不上 |
| `deepseek-search-api` | `POST /v1/tools/search` `{query,count}` | **完全没有** |
| `deepseek-fetch-api` | `POST /v1/tools/fetch` `{url}` | **完全没有** |

凭证是这件事的关键：宿主用 `ctx.deepseekAuth.authorize({accepts:['account','api-key'], billing:'auto', destination})`
把"账号登录态"和"API Key"统一授权。插件的 `lib/util/deepseek-auth.js` 直接复用：
**账号登录态优先**，无服务/抛错时退回 Key。这条降级是 audit 190 的直接应用——宿主的异常不是"请求被拒绝"。

两处刻意的设计取舍：

1. **不新增第二个 Key 字段**。`deepseek`（Messages）与 `deepseekApi`（直连）用的是同一个 DeepSeek 凭证，
   所以 `deepseekApi` 读现有的 `deepseekApiKeyEnv`。代价是 `resolveOptions` 里多一行 id→字段映射，
   收益是少一个同值字段、少一处会让用户困惑的"两个 Key 输入框"。
2. **开关叫 `deepseekApiEnabled` 而不是 `enableDeepseekApi`**。后者会被会计脚本当成"每后端开关"
   （`enable<Id>` 家族），而它并不是后端矩阵里的一行——它同时管搜索后端与抓取抽取源。改名后语义与记账都正确。

限流：官方写明每账号 5 请求/秒。实现是滑动窗口**排队**，不把 429 变成后端错误——扇出时一个付费后端
不该因为共享配额而把整次搜索拖成失败。

## 3. 实测

```
POST https://api.deepseek.com/v1/tools/search   （无 Key，直连）
-> HTTP 401, 117 ms
   {"error":{"message":"Authentication Fails (missing key) (request_id: …)",
             "type":"authentication_error","code":"authentication_error"}}
```

据此断言：可达 + 401 被分类成 `WEB_PROVIDER_CREDENTIAL_MISSING`，并提示"登录账号或配置 Key"。

**未验证**：真实 200 响应。本机没有 `DEEPSEEK_API_KEY`，也没有账号登录记录，任何"端到端跑通"的说法都会是编的。
fake 契约覆盖了请求体、`summary`/`snippet`/`date:null` 映射、401 + `reject()`、限流排队、凭证降级。

## 4. 教训

- **"没有图标"往往不是设计问题而是没注册**。先查宿主有没有对应槽位，再决定要不要自绘。
- **替换 vs 聚合是两种产品姿态**。接管 seam 是对的（零配置），但必须给"我想把官方也算进来"留一条路，
  否则用户只能在"聚合"和"官方"之间二选一。
- **凭证解析要跟着宿主走**。账号登录态存在别的服务里，插件自己读 Key 永远读不到它。
- **字段命名会影响记账脚本**。`enable<Id>` 是保留形状，不是任意布尔开关的命名空间。

# 193 — search / fetch 分离，以及 MCP 抓取工具接入（2.44.0）

用户问：「search 和 fetch，是不是可以分开来，这样也能兼顾那些只能搜索不能 fetch 的」。

## 1. 先回答：本来就是分开的

| provider | 注册入口 | 依赖搜索后端 |
|---|---|---|
| `unified` | `ctx.web.registerSearchProvider` | — |
| `unified-fetch` | `ctx.web.registerFetchProvider` | **否** |

`lib/web-fetch.js` 只用 `egressFetch`（代理 / TLS 转发器）+ 可选 reader 兜底，
**不 import 任何 backend**。所以「只能搜索不能抓取」的服务器（Brave/Tavily/Serper、纯搜索 MCP）
在 fetch 侧从来没有存在感——它们不会被要求提供抓取。

真正焊在一起的是三处：

1. **安装层**：`dsh.bundle.patch` 一次性钉两条 seam，想只装一半得自己再覆盖；
2. **无注册开关**：有 seam 就注册，没有 `enableFetchProvider`；
3. **fetch 用不上 MCP**：这条才是实质缺口。

## 2. 缺口是实的（实测工具列表）

```
exa        web_search_exa, web_fetch_exa
firecrawl  firecrawl_scrape, firecrawl_search, firecrawl_parse
```

本插件的 fetch 只会裸 HTTP（不执行 JS、不处理登录），PDF 靠 Jina reader。**有抓取工具的服务器反而闲置。**

## 3. 方案：`fetchTool` 作为 opt-in 开关

一个字段决定参与与否：

- 写了 `fetchTool` → 该服务器可作为 `web_fetch` 的抽取源；
- 不写 → 完全不参与，搜索链路一字不变。

这正是「兼顾」的落点：**能力是声明的，不是推断的**。没有抓取工具的服务器不会被判为"不合格"，
只是不参与另一条链路。

配套字段（都因为真实 schema 差异才存在）：

| 字段 | 为什么需要 |
|---|---|
| `fetchUrlArg` | Exa 是 `urls`，Firecrawl 是 `url` |
| `fetchUrlArray` | Exa 要 `urls: [url]` |
| `fetchArgs` | Firecrawl 的 `firecrawl_scrape` **必填 `objective`** |
| `fetchTextPath` | 输出形状不同（Exa 纯 markdown、Firecrawl `{markdown}`） |

真实 schema 是实测拿到的，不是猜的：

```
web_fetch_exa:      args=[urls, maxCharacters]  required=[urls]
firecrawl_scrape:   args=[url, formats, …]      required=[url, objective]
```

## 4. 只在两条路径求助

1. `WEB_UNSUPPORTED_CONTENT_TYPE`（PDF / 二进制）；
2. HTML 但可见文本 < 500 且 markup/文字比 ≥ 8（JS 空壳）。

普通 HTML 一律不问 MCP——否则每次抓取都会把 URL 交给第三方，代价太大。

**不拿残句换正文**：JS 空壳分支要求 MCP 给出 ≥ 400 字符（沿用 reader 的 READER_MIN_CHARS）。
实测 `excalidraw.com` 只抽出 252 字符 → 正确保留原空壳。

## 5. 隐私边界（本轮最重要的一条）

走 MCP = **把目标 URL 交给那台服务器**。所以：

- 内网 / 回环 / 地址字面量 / 单段主机名 **永不外发**：`localhost`、`127/8`、`10/8`、`172.16/12`、
  `192.168/16`、`169.254/16`、`::1`、`fd00::/8`、`fe80::/10`、`*.local|internal|lan|home|corp`、
  以及任何无点主机名。
- 这条规则放在 `lib/util/public-host.js`，**provider 自己也再判一次**（`extractThroughMcp` 入口）。
  理由：只靠 fetcher 工厂判，将来换个 fetcher 来源就绕过了。测试里专门有一条「手工传入 fetcher +
  内网 URL，必须不被调用」。
- 原始 fetcher 仍可访问内网（picker 描述里承诺过），只是不经第三方。

## 6. 真实验证（不是桩）

```
PDF  w3.org/.../dummy.pdf
  无 -> WEB_UNSUPPORTED_CONTENT_TYPE
  有 -> text 260 chars，前缀 "[extracted by MCP tool \"Exa web_fetch_exa\"; the response was application/pdf…]"

JS 空壳 app.diagrams.net
  无 -> html 4134 bytes / 411 可见字符
  有 -> text 589 chars，前缀 "[extracted by MCP tool \"Exa web_fetch_exa\"; the raw HTML carried 411 characters…]"

反例 excalidraw.com（MCP 252 chars）
  -> 保留原空壳
```

## 7. 教训

- **「分开」不等于重写**：先确认两个 provider 是否已经独立，否则会把已有能力当缺陷重做。
- **能力应当是声明的**：`fetchTool` 存在即参与、缺失即不参与，比"探测所有服务器然后选一个"更好排障。
- **第三方交出去的 URL 是隐私事件**，和 reader 兜底同级；规则要放在 provider 而不是工厂，
  因为工厂是可替换的。
- 真实端点的 schema 与输出形状必须实测：`urls` vs `url`、必填 `objective`、markdown vs JSON，
  三个差异都不是设计时能猜到的。

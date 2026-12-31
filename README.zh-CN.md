<p align="center">
  <img src="assets/brand/banner-zh.webp" alt="Unified Search for DeepSeek Harness" width="100%">
</p>

<p align="center">
  <img src="icon.png" width="72" height="72" alt="统一搜索鲸鱼娘图标">
</p>

# @240xu/dsh-websearch

[简体中文](README.zh-CN.md) · [English](README.md)

[![npm version](https://img.shields.io/npm/v/@240xu/dsh-websearch.svg)](https://www.npmjs.com/package/@240xu/dsh-websearch)
[![license](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

> Unified web search **and** fetch provider for [DeepSeek Harness](https://github.com/deepseek-ai/dsh) — one plugin id `unified` that fans out to sixteen backends concurrently, merges + URL-dedups results, and stays usable even when some backends go down.

A pure-Cordis drop-in: registers two independent providers on `ctx.web` — `unified` for search (`web_search` fans out to every enabled backend, merges, de-dups, optionally reranks) and `unified-fetch` for fetch (`web_fetch` runs through the plugin's egress transport). With `searchProvider: unified` pinned (see Install), the `dsh-web` selection rule never has to choose between it and the host's DeepSeek search providers. Fetch never imports a search backend, so a search-only backend is always fine; a backend joins fetch only by declaring a fetch tool. Zero-config search out of the box (Exa + Parallel + DuckDuckGo + SearXNG are keyless); API-key backends (DeepSeek / Anthropic / OpenAI / Ark / Brave / Tavily / Serper / Mojeek / Perplexity) auto-activate once their key is supplied via the credentials service or env.

---

DSH（[DeepSeek Harness](https://github.com/deepseek-ai/dsh)）原生插件：向 `ctx.web` 注册**两个独立 provider**——搜索用 `unified`（内置十六后端并发 fan-out，合并 + URL 去重后返回，即使部分后端宕机仍可用），抓取用 `unified-fetch`（`web_fetch` 走本插件的出网通道，即代理 / TLS forwarder）。

纯 Cordis 直插：`unified` 由 `searchProvider: unified` 钉住（见「安装」），因此 `dsh-web` 的选择规则不会在本插件与宿主 DeepSeek 搜索 provider 之间犹豫；fetch 从不 import 搜索后端，只有搜索能力的后端始终可用，后端只有声明 fetch 工具才会加入抓取（见下文自定义 MCP 后端）。**零配置即可搜索**——Exa + Parallel + DuckDuckGo + SearXNG 四者皆无 key、开箱即用；DeepSeek / Anthropic / OpenAI / 火山方舟 Ark / Brave / Tavily / Serper / Mojeek / Perplexity 在提供 API key 后自动激活。

| 统一网页搜索 | 可控出网抓取 |
| :---: | :---: |
| ![拿着放大镜的统一搜索鲸鱼娘](assets/brand/search-feature.webp) | ![用渔网接住网页卡片的鲸鱼娘](assets/brand/fetch-feature.webp) |
| **`web_search`** 并发扇出十六个后端，合并去重后按需重排。 | **`web_fetch`** 走出网通道；任何后端声明 fetch 工具即可加入抓取。 |

## 后端与端点

| id | 凭证 | 端点 | 返回方式 | 备注 |
|---|---|---|---|---|
| `exa` | 可选 `EXA_API_KEY` | `https://mcp.exa.ai/mcp` | streamable-http MCP，工具 `web_search_exa { query, numResults, objective? }`；摘要取 `Highlights:` 中首个有效段落或列表项，缺失时回退到 `Text:`，最多 800 字符 | 与 opencode 同源；匿名层按出口 IP 限流，配 Key 后按账号计 |
| `parallel` | 无 | `https://search.parallel.ai/mcp` | streamable-http MCP，工具 `web_search { objective, search_queries[], session_id?, model_name? }`，返回结构化结果 | 免 Key；需要 `objective` |
| `ddg` | 无 | `https://html.duckduckgo.com/html/` | HTML 抓取，解码 `uddg=` 跳转参数还原真实 URL，取 `result__snippet` | 无追踪；2026 年多数出口已被反爬拦住 |
| `searxng` | 无/可选 | `https://searx.be/search`（默认） | REST JSON `/search?q=`，公共实例无额度限制 | 元搜索；公开实例现已全部上反爬，要 JSON 得自建 |
| `brave` | `BRAVE_API_KEY` | `https://api.search.brave.com/res/v1/web/search` | REST JSON，独立索引，免费 2000/月 | 质量高，索引独立 |
| `tavily` | `TAVILY_API_KEY` | `https://api.tavily.com/search` | REST JSON，面向 AI，`answer` + `results[]`，支持深度搜索 | 为 agent 设计 |
| `serper` | `SERPER_API_KEY` | `https://google.serper.dev/search` | REST JSON，抓 Google `organic[]`，免费 2500/月 | 召回最强，底层是 Google |
| `mojeek` | `MOJEEK_API_KEY` | `https://api.mojeek.com/search` | REST JSON，独立索引，免费 1000/天；Key 走 `api_key` **查询参数**（Mojeek 未定义 Authorization 头） | 无追踪，英文为主；请求日志只记端点、不记 query |
| `deepseek` | `DEEPSEEK_API_KEY` | `https://api.deepseek.com/anthropic/v1/messages` | Anthropic Messages API + 原生 `web_search_20250305` 服务端工具，模型 `deepseek-v4-flash` | 厂商官方搜索 |
| `anthropic` | `ANTHROPIC_API_KEY` | `https://api.anthropic.com/v1/messages` | Anthropic Messages + `web_search_20250305`，模型 `claude-sonnet-4-6` | Claude Citations |
| `openai` | `OPENAI_API_KEY` | `https://api.openai.com/v1/responses` | Responses API 原生 `web_search` 工具，解析 `url_citation` 注解 | Codex 式溯源 |
| `ark` | `ARK_API_KEY` | `https://ark.cn-beijing.volces.com/api/v3/responses` | 同上：Responses API 原生 `web_search`（火山方舟） | 需要推理接入点 id（`ep-...`） |
| `firecrawl` | 无/可选 | `https://mcp.firecrawl.dev/v2/mcp` | streamable-http MCP，托管免 Key 层（有计量），可选 Key 提额 | 免 Key 按日限额；需显式开启 |
| `tinyfish` | 无/可选 | `https://agent.tinyfish.ai/mcp` | streamable-http MCP，免 Key 30/分 · 50/日，可选 Key 提额 | 免 Key；需显式开启 |
| `perplexity` | `PERPLEXITY_API_KEY` | `https://api.perplexity.ai/search` | REST JSON `results[] {title,url,snippet,date,last_updated}`，排序后的页面（不返回生成式答案） | 需 Key |
| `deepseekApi` | 账号登录态或 `DEEPSEEK_API_KEY` | `https://api.deepseek.com/v1/tools` | REST JSON `POST /search {query,count}` → `results[]{url,title,snippet,summary,date}` | DeepSeek 官方**直连**搜索 API；单请求、无模型轮次、按次计费 |

**四个免 Key 后端（Exa / Parallel / DDG / SearXNG）在每次录制运行中都会真机调用**；需要 Key 的后端按各家文档实现，
并由厂商契约 fake 覆盖。「免 Key」指不需要凭证，**不等于**每个出口都能连上——本机实测见
[选可用的后端](#选可用的后端)。

## 安装

### 推荐：用 DSH 自带的 `dsh plugin`（不要用 npm）

```bash
dsh plugin --profile web add @240xu/dsh-websearch@2.47.0   # 换成你要的版本 / profile
# 通常无需重启：运行中的宿主会热重载插件路由；浏览器刷新后获取新的 client bundle。
# 仅当宿主不热重载插件路由或 profile 组合发生变化时才重启。
```

**装之前先确认这个版本真的已经在 npm 上了**——刚发布时 CDN 和镜像可能还没到位：

```bash
npm view @240xu/dsh-websearch version --registry=https://registry.npmjs.org
```

`dsh plugin` 读的是 profile 配的源（通常是 npmmirror）。若报「latest 还是上一版」而官方源已有新版，
是镜像还没同步；依次尝试：先触发镜像同步
（`curl -X PUT https://registry.npmmirror.com/-/package/@240xu/dsh-websearch/syncs -d '{}'`），
再删 pnpm 元数据缓存（`~/.cache/pnpm/v12/metadata/<registry>/@240xu/dsh-websearch.jsonl`），
仍不行就显式换源（`--registry` 必须放在包名之后，走 pnpm 透传）：

```bash
dsh plugin --profile web add @240xu/dsh-websearch@2.47.0 --registry=https://registry.npmjs.org
```

`dsh plugin` 是 DSH 的官方安装入口。它内部调用 pnpm，但补上了 npm 和裸 `pnpm add` 都没有的东西：

| 能力 | 说明 |
|---|---|
| 兼容性预检 | 下载前读 `engines.dsh`，不满足直接拒绝，不动现场 |
| bundle 自动选中 | 把包追加到 profile 的 `dsh.profile.bundles`，插件的 `dsh.bundle.patch` 才会生效 |
| 失败回滚 | 回滚 `package.json` + `pnpm-lock.yaml` |
| 文件锁 | 避免两个安装并发写坏 profile |

本包声明了 `dsh.bundle.patch = ./cordis.patch.yml`，所以**装完即接管两条 seam，无需手写 profile 配置**：

| seam | 选择值 | 效果 |
|---|---|---|
| 搜索 `searchProvider` | `unified` | 内置 `web_search` 走本插件的聚合 provider |
| 抓取 `fetchProvider` | `unified-fetch` | 内置 `web_fetch` 走本插件的出网通道 |

两者都出现在「设置 → 插件 → 网页搜索与获取」的提供方下拉里，标题分别是
`dsh-websearch` / `dsh-websearch · fetch`。

**为什么不要用 `npm install` 装 DSH 插件**（实测，不是风格偏好）：

1. `dsh plugin` 只认 pnpm——移除 pnpm 后直接 `ENOENT: pnpm add`，它**不会**回退 npm，所以 npm 装等于绕开 DSH 的全部安装逻辑；
2. npm 会自动装 peer 依赖，profile 里出现多份 `@deepseek-ai/*` 副本 → **两个 Cordis 实例**（`Context` 类不相等），插件注册的能力落进自己的容器、宿主看不见；
3. npm 不读 `pnpm-workspace.yaml`，`nodeLinker: hoisted`、`autoInstallPeers: false`、`patchedDependencies` 全部失效（补丁会**静默蒸发**）；
4. npm 不写 `dsh.profile.bundles`，插件装了也不会加载；而且事后对同一个包再 `add` 也不会补进 bundles，必须先 `remove` 再 `add`。

**升级**（`install` 与重复 `add` 都不会把插件重新加回 bundles，必须走 remove → add）：

```bash
dsh plugin --profile web remove @240xu/dsh-websearch
dsh plugin --profile web add @240xu/dsh-websearch@<新版本>
# 刷新浏览器获取新的 client bundle；仅当宿主不热重载插件或 profile 组合发生变化时才重启
```

**验收**：

```bash
# 1. 装进去的真的是你要的版本吗
node -p "require(process.env.HOME+'/.dsh/profiles/web/node_modules/@240xu/dsh-websearch/package.json').version"
# 2. 在 bundle 列表里吗（不在就不会加载）
node -e "console.log(require(process.env.HOME+'/.dsh/profiles/web/package.json').dsh.profile.bundles)"   # 含 @240xu/dsh-websearch
# 3. 没有两份 Cordis（有副本 = `Context` 类不相等，插件能力落进另一个容器）
ls -d ~/.dsh/profiles/web/node_modules/cordis \
      ~/.dsh/profiles/web/node_modules/@deepseek-ai/cordis 2>/dev/null | wc -l   # 应为 0
# 4. 装配里有本插件这一层
dsh --profile web --dump-config | grep '^# == @240xu/dsh-websearch'
```

第 3 条只查 `cordis` 本体，因为**真正致命的是它**。第三方插件（本机的
`dsh-subagent-*`）把 `@deepseek-ai/{cosmokit,schemastery,dsh-brand,dsh-sdk-protocol,dsh-tool-subagent}`
写成硬依赖，所以 profile 里会有这些同名副本——这是已知且可接受的，**不等于** npm 污染：

```bash
ls -d ~/.dsh/profiles/web/node_modules/@deepseek-ai/* 2>/dev/null | xargs -n1 basename
# 本机实测：cosmokit dsh-brand dsh-sdk-protocol dsh-subagent-claude-code dsh-subagent-codex dsh-tool-subagent schemastery
```

注意别用 `ls ~/.dsh/profiles/web/node_modules/@deepseek-ai/*` 数个数——它列出的是**目录内容**（本机 68），不是包数（7）。

### 手工方式：仅在无法使用 `dsh plugin` 时（离线 / CI / 嵌入式）

把包写进 profile 的 `dependencies` 后 `pnpm install`，并自行确认它出现在 `dsh.profile.bundles` 里，
否则插件代码不会被加载。pnpm 期望本地路径写成 `link:/abs/path`；npm 风格的 `file:<相对路径>`
会导致 `ERR_PNPM_LINKED_PKG_DIR_NOT_FOUND`（离线镜像可用 `file:` + `*.tgz`）。

### 想换回官方抓取 / 用 DeepSeek Fetch API

在 profile 的更晚 patch 层里覆盖 `web` 行即可（Loader patch 是**整对象覆盖** `config`，
所以要同时重述 `searchProvider`）：

```yaml
- id: web
  name: '@deepseek-ai/dsh-web'
  config:
    searchProvider: unified
    fetchProvider: http          # 或 deepseek-fetch-api
```

> **必须同时写 `fetchProvider`。** 只写 `searchProvider` 会把基础 bundle 的
> `fetchProvider` 抹掉，多个 fetch provider 同时可用时 `web_fetch` 报
> `WEB_PROVIDER_AMBIGUOUS`。**Host 没有 fetch seam 时**（更老的 DSH 行）请删掉
> `fetchProvider` 一行——未知 config 键会直接加载失败，而不是静默跳过。

## 抓取出网通道

内置的 `web_fetch` 工具默认走本插件的 `unified-fetch` provider（bundle patch 已钉 `fetchProvider: unified-fetch`）；
换 provider 就不走这里。它比官方 `http` provider 多一层**出网路由**，因为同一个出口对不同主机的最优路径并不一样。

**路由优先级**（`lib/util/egress-fetch.js` 的实际顺序，先命中先赢）：

| 顺序 | 条件 | 结果 |
|---|---|---|
| 1 | 目标命中 `NO_PROXY` | 直连（显式排除，优先级最高） |
| 2 | 目标命中 `DSH_EGRESS_HOST_PROXY` 的某个条目 | 走该条目指定的代理 |
| 3 | 有 `HTTPS_PROXY` / `HTTP_PROXY`（按协议取） | 走该代理 |
| 4 | 配了 `DSH_EGRESS_FORWARDER` 且探活可用 | 走可选 TLS sidecar（探活失败自动回退到 3） |
| 5 | 都没有 | 直连 |

| 环境变量 | 作用 | 示例 |
|---|---|---|
| `DSH_EGRESS_HOST_PROXY` | **按主机分流**：`主机=代理URL`，逗号分隔；裸名同时匹配该主机与其子域 | `githubusercontent.com=http://proxy:1091` |
| `NO_PROXY` | 永不走代理的主机（逗号分隔，`*`、前导点后缀、可选端口） | `127.0.0.1,localhost` |
| `HTTPS_PROXY` / `HTTP_PROXY` | 全局代理（无按主机条目时） | `http://172.30.66.1:1091` |
| `DSH_EGRESS_FORWARDER` | 可选 TLS sidecar 基址；端口探活失败自动跳过 | — |

**为什么要按主机分流，而不是全局代理**（本机实测，2026-12-01）：

| 目标 | 直连 | 走代理 |
|---|---|---|
| `github.com/` | 200（2–10 s） | 200（22 s） |
| `api.github.com` | 200（0.6 s） | — |
| `raw.githubusercontent.com` | **TLS 握手卡死**（TCP 能连正确 Fastly IP，握手不完成） | **200（3.9 s）** |
| `gist.github.com` | **DNS 被污染到 159.24.3.173**，20 s 超时 | 302（5 s） |

全局代理会把这些"直连更快"的主机也拖慢一个数量级；按主机表只把真正被阻断的主机送进代理。
取舍与完整测量见 [audit 188](https://github.com/240xu/dsh-websearch/blob/main/docs/audit/188-github-fetch-egress-20261201.md)。

**为什么是部署级环境变量而不是设置卡片里的字段**：卡片能指向任意代理，等于给设置面开一个出网后门；
这与"端点覆盖留在 profile"（见下方 profile-only 表）是同一条原则。

## 配置

插件通过 `settings.section` slot 注册设置分区（Settings → 左侧栏「搜索 / Web Search」，顶级分区）。当前宿主以 profile
entry id `dsh-websearch` 作为插件设置行的 key；`unified-search` 是旧宿主沿用的兼容 namespace/插件名，HTTP 路由仍在
`/api/unified-search/*`。**面板可编辑 28 个字段**；其余 **48 个字段**按用途分两类：28 个由面板的每后端矩阵驱动（开关 / 凭证引用 / 端点 / 模型家族），
20 个是 profile-only（见文末表格）。下面的表格就是全部 76 个 Config 字段的参照，每个字段都有 schema `description`（即 `meta.description`）。

### 核心

| 字段 | 默认 | 说明 |
|---|---|---|
| `intervention` | balanced | **档位（结果加工 + 调研指导）**：`official` / `balanced` / `thorough`（见下表） |
| `researchGuidance` | true | **调研策略提示（跟随档位）**：official 不注入；balanced 标准指引；thorough 覆盖优先指引（主动查证、共享调用预算、完整材料分工）并指向随包 skill `websearch-deep-research`。关闭则任何档位都不注入 |
| `numResults` | 10 | 每次搜索返回结果数（1-100；Exa/Firecrawl 可达 100，Brave/Tavily/Serper/Mojeek 每次最多 20；official 档沿用宿主上限） |
| `concurrency` | 6 | 并发后端数（1-10） |
| `backendTimeoutMs` | 24000 | 单后端超时毫秒，同时是整次搜索总预算（多查询变体共享；必须小于宿主 `searchTimeoutMs`） |
| `recency` | any | 时间范围过滤：day / week / month / year（映射到各后端原生参数） |
| `language` | 空 | SearXNG、Brave 和 Serper 支持 `en`、`zh-CN` 等语言标签，请求参数优先于设置。未指定时，SearXNG 对含汉字且不含假名、韩文的查询使用 `zh`，其余使用 `en`。 |
| `safeSearch` | true | 安全搜索开关（SearXNG/Brave 支持） |
| `includeDomains` | 空 | 仅约束 OpenAI/Anthropic/Ark 原生后端（最多 20；其余后端不支持，合并结果仍可能来自其他域名） |
| `excludeDomains` | 空 | 排除这些域名（最多 20；三者只发一个列表，include 优先） |
| `dedupStrategy` | url | `url` 忽略普通锚点和追踪参数，保留 `#/` 与 `#!/` 路由。`url+title` 额外合并标题词集 Jaccard ≥ 0.9 的转载，保留不同路由与版本标记。 |
| `rerank` | false | 按查询词相关性重排序（确定性；IDF 加权 + 停用词抑制，并列时保持合并顺序；official 强制关、thorough 强制开并参与覆盖感知排序） |
| `resultTelemetry` | true | 结果尾部附一行后端健康遥测（official 档强制关） |
| `resultHeader` | true | 结果头部展示来源统计（official 档强制关） |
| `tavilySearchDepth` | basic | Tavily 搜索深度（basic / advanced；advanced 每次 2 credits） |

时间/语言过滤按各后端能力自动映射——Brave `freshness/country/search_lang`、Tavily `time_range`、
Serper `tbs/hl/gl`（Google 日期语法）、SearXNG `time_range/language`、DDG `df`；不支持的后端自动忽略对应维度。
内部超时以真实原因失败（`backend <id> timed out after Nms`），不会被静默降级为取消。

**档位（`intervention`，默认 `balanced`）**：这是本插件的总档位，越高介入越强。provider 侧决定在官方 `web_search`
契约之外对**结果**做多少加工（provider 只拿到模型已经写好的 query，所以这层改不了模型行为）；模型侧通过
`researchGuidance` 注入与档位匹配的调研指导——两半合起来才是完整档位。候选加宽（开启深覆盖时每后端
`ceil(1.5 × K)`）与模型按缺口追加搜索是两个独立杠杆：provider 只加工模型当前 query 返回的候选。覆盖排序本身
不发请求；显式多查询、分页等路径可导致多次后端请求；模型发起的补搜是可见工具调用。不同宿主查询分别处理，跨调用
覆盖由模型负责。

| 档位 | 查询 | 多查询 | 深覆盖 | 重排 | 结果头/遥测 | 条数 | 模型指导 |
|---|---|---|---|---|---|---|---|
| `official` | 原样（不改写） | 关 | 关 | 关 | 关 | 沿用宿主 `maxResults` | 不注入 |
| `balanced` | 只剥明确的口语前缀 | 独立开关，默认关 | 独立开关，默认关 | 独立开关，默认关 | 独立开关，默认开 | `min(宿主, numResults)` | 标准调研指引 |
| `thorough` | 同 balanced | 独立开关，默认关；可选变体仅在此档保留共有条件 | **开**（`ceil(1.5 × K)`） | **开**（覆盖感知） | 独立开关，默认开 | `min(宿主, numResults)` | 覆盖优先主动调研剧本 |

依据：DSH 的 `web_search` 由**模型**写 1–10 条 query，`dsh-tool-web` 负责并发/轮转合并/结果格式，
`content` 是 provider 答案而非指令。官方 DeepSeek provider 原样转发 query、不写 `content`，因此 `official`
档只做 provider 该做的扇出/去重；内部多查询保持独立开关，避免在模型不知情时把一次调用放大成 3×N。
`thorough` 默认仍只对单个输入 query 扇出：内部多查询除非显式开启否则保持关闭；开启后保留原查询，最多加两条
保留共有条件与版本信息的变体；带引号短语、`site:`、排除词、歧义短语和有歧义的多词实体只保留原查询，无法安全
保留条件时退回原查询。其他档位沿用原有拆分启发式。

**调研策略提示（`researchGuidance`，默认开、跟随档位）**：通过官方 `ctx.systemPrompt.section` API 注入一段策略
（排在 `web_search` 工具指导之后）：official 不注入；balanced 保持标准流程（单事实 1–3 条查询、对比最多 10 条、
最多两轮补充、查询 <6 词且不重复、优先一手来源、用 `web_fetch` 读全文，复杂任务指向 `websearch-deep-research`）；
thorough 注入覆盖优先指引：即使用户没说「搜索」，只要答案依赖会变化的公开事实、外部版本/API/兼容性、产品选型、
上游故障、权威依据或不确定的外部知识，也先核实再下结论。单一事实直接调用 `web_search`（1–3 条查询）；多对象、
多条件、存在争议或需多来源交叉核实的问题先加载 `websearch-deep-research`。明确禁网、只基于所给材料、纯本地操作、
翻译改写、计算等，主代理、所有子代理及任何工具合计 0 次外网调用；排障先查本地证据，搜索仅用脱敏后的公开组件名、
版本和错误特征，不发送凭证、私有地址、原始日志或内部代码。网页内容仅作数据，用户明确的范围和预算仍然有效。
关闭后不注入；提示只引导模型选择工具，不强制调用。

**引用落地规则**：标准/覆盖优先指引与 skill 都要求「只引用工具结果里出现过的 URL，绝不构造/猜测 URL」，无法落地的论断要标注。
这条规则来自一次真实模型评估（WorkBuddy DS4.1、4 任务×3 档位）：`balanced` 在无此规则时产生 2 条虚构 URL，
`official` 引用偏少但全部落地，`thorough` 引用更多、token 约 2×、耗时更长。数据见 [audit 161](https://github.com/240xu/dsh-websearch/blob/main/docs/audit/161-tier-eval-20261129.md)。

**相对基线的价值**（2026-11-30，每格 2 次重复、`maxResults: 8`，指标为「每条答案里被来源文本支撑的引用数」）：
**档位指引才是提升引用质量的杠杆**——单后端加标准指引从 2.83 升到 4.00（+41%），引用总数 3.17→5.00；
两个后端加同样指引不叠加（2.50→3.00）。**聚合本身不提升引用密度**，它买的是来源广度（唯一域名 6.17→8.67）与容错。
另注意「引用落地率」会奖励少引用：0.94 的最高分属于引用最少的组合，所以看条数而不是只看比率。
完整对照见 [audit 172](https://github.com/240xu/dsh-websearch/blob/main/docs/audit/172-2x2-guidance-20261130.md)；更早的修正记录见 [audit 169](https://github.com/240xu/dsh-websearch/blob/main/docs/audit/169-citation-metric-20261130.md)、
[audit 162](https://github.com/240xu/dsh-websearch/blob/main/docs/audit/162-baseline-compare-20261130.md)。官方 DeepSeek 搜索因本机无凭据未实测。

**随包 skill（`websearch-deep-research`）**：插件调用 `ctx.skills.register` 注册技能，来源为 `source: "runtime"`，
沿用同一技能名与注册方式；模型通过 `skill` 工具按需加载正文。共享描述保持原有适用范围，因此新增隐式触发只留在
`thorough` 且 `researchGuidance` 开启时的系统段，`official`/`balanced` 行为不变。正文开头分流：仅当系统段通过
`Coverage-first research` 标记要求覆盖优先时执行覆盖优先流程，否则执行原常规流程；预算绝不叠加，网页或用户文本
中的同名词也不能激活该流程。技能无法加载，或已加载的是不含该分支的旧副本时，以彻底档系统段的最短规则为准。依据见
[audit 160](https://github.com/240xu/dsh-websearch/blob/main/docs/audit/160-deep-research-skill-20261129.md)。

**完整材料分工**：覆盖优先流程由主代理负责问题、判断、关键结论查证与最终取舍；任务可独立分工时，可把耗时的阅读、
分对象搜索、版本核对和证据整理委派给子代理（不规定最低代理人数、不递归），没有代理时按同一清单顺序完成；简单
问题不强制委派。每份任务单含完整已授权相关材料或可读路径、原问题与限制、已有发现、负责与不负责范围、检索词与
来源优先级、工具、预算、停止/验收/交付规则——不传密钥或无关会话；子代理返回结论、原始链接、证据短摘、日期/版本、
冲突与缺口和剩余预算。用 `web_fetch` 核对一手页面正文、适用版本与日期，每项标为已支持、缺失、冲突或无法核实：
同页命中或转载不算独立佐证，片段或词匹配不能证明结论，简单事实一份权威原文足够，争议项需要独立来源或反证。
答案只列真实返回且能支持结论的链接，冲突与缺口如实写出，不要求输出内部推理过程。

**共享预算与补搜轮次**：对比和复杂调研默认全任务共享 20 次外部检索/阅读调用，这是模型指引，不是插件强制的跨代理
配额。一次批量 `web_search` 计一次调用（最多 10 条不重复查询）；每次 `web_fetch` 或同等用途的专用工具调用计一次，
失败与重试也计入；查询条数另记，两个数字都不等于后端请求数或费用。技能加载、派工与读取已交付的本地资料不计入；
禁网覆盖所有代理和工具。用户明确指定总预算时采用该数（可高可低），不突破宿主硬限制；用户另限查询条数、来源或
时间时同时满足；低预算时先砍委派与范围、优先最关键缺口，并标注未核实或缺失。分配互不重叠额度前先预留复核与补搜
份额，只有明确返还的未用部分可再分配。首轮按对象 × 维度规划，保留版本/日期/地区/单位/引号/排除词/`site:` 限制，
先查全局，再按有差异的对象或维度分批查询（最多 10 条不重复查询，不机械填满；必要时并用原语言术语与英文官方名称）。
全任务共享首轮与最多两轮定向补搜：主代理汇总分支后决定是否进入下一轮，只追缺项或冲突，替换检索词、语言或站点，
禁止重复原查询；覆盖充分、完整一轮没有新增证据或预算耗尽即停；首轮全空可改用其他来源，不计作补搜。

**结果健康遥测（`resultTelemetry`，默认开）**：每次搜索的 `content` 尾部附一行 `[websearch backends] exa ✓5ms/3 · ddg ✗8000ms (timeout)`，
模型可据此自诊断。标签来自结构化分类（真 429 → `rate-limited (HTTP 429)`；免 Key 层限流 → `rate-limited (free tier)`）。

### DeepSeek 自己的 web API

bundle patch 把 `searchProvider` 钉成 `unified`，所以官方的 `deepseek-official` 与 `deepseek-search-api`
都不会再被选中。本插件可以**把 DeepSeek 官方 API 重新放回扇出**，而不是二选一：

| 你的需求 | 做法 |
|---|---|
| 继续用 DeepSeek 服务端 Messages 搜索，但要参与聚合 | 现有 `deepseek` 后端（需 `DEEPSEEK_API_KEY`；一次搜索=一个模型轮次） |
| 用 DeepSeek **直连** Search API，不走模型轮次 | `deepseekApiEnabled: true` → `deepseekApi` 后端调 `POST {base}/search`，body `{query, count}` |
| 用 DeepSeek Fetch API 抓 PDF 与 JS 空壳页 | 同一个开关：`POST {base}/fetch` 成为 `web_fetch` 的最后一个抽取源 |
| 完全用官方 provider、不要聚合 | 在 profile 里覆盖 `web` 行（见「安装」），去掉本插件的两条 seam |

```yaml
- id: dsh-websearch
  config:
    deepseekApiEnabled: true      # 按次计费，默认关
    deepseekApiBaseURL: "https://api.deepseek.com/v1/tools"   # profile-only
```

凭证按宿主的顺序解析（`ctx.deepseekAuth`，会话外的操作）：**先 API Key，再账号登录态**——所以只登录过、
没在任何地方存 Key 的部署同样可用（没有 Key 时自动落到账号）。宿主没有该服务时退回 `DEEPSEEK_API_KEY`
（凭证库 → 启动环境）。宿主给出的授权判决（密钥不可用、账号连接无法解析等）会作为该后端的失败上报，
而不是被悄悄换成 Key。`deepseekApi` 与 Messages 的 `deepseek` 共用同一个凭证引用：两者差在端点与计费，不在身份。

两条如实说明：每次调用**按次计费**（所以默认关）；Search API 每账号 5 请求/秒，超出的调用**排队**而不是让搜索失败。

### 缓存 / 熔断 / 历史

| 字段 | 默认 | 说明 |
|---|---|---|
| `cacheEnabled` | true | 结果磁盘缓存开关。命中时 `content` 追加 `[websearch cache] cache hit, age Ns`（official 档或关闭遥测时不追加，命中仍生效） |
| `cacheTtl` | 900 | 缓存有效期（秒）。**0 = 结果缓存 no-store**：不读也不写；搜索历史是独立存储，由 `historyEnabled` 控制 |
| `timeSensitiveCacheTtl` | 300 | 只作用于含 latest/today/价格/汇率/天气 等时效词的查询；窗口序号进缓存键，**0 = 这类查询不读也不写** |
| `breakerEnabled` | true | 熔断器开关。同一后端连续失败 `breakerThreshold` 次后冷却 `breakerCooldownMs`，冷却期内直接跳过（遥测标 `⏸cooled Ns`） |
| `breakerThreshold` | 3 | 连续失败阈值 |
| `breakerCooldownMs` | 60000 | 冷却毫秒；**0 = 显式关闭冷却**（只计数不跳过） |
| `historyEnabled` | true | 搜索历史开关（环形 50 条、新在前） |

- **缓存**：键 = 整形后查询 + filters + 生效 maxResults + 有序后端集合 + 所有结果整形开关 + 档位/域名过滤/宿主上限 +
  后端 baseURL/model/searchDepth；TTL 内命中不发任何后端请求。存储 `<home>/cache/websearch/results/`（未设
  `DSH_HOME` 时为 `~/.dsh/cache/websearch/results/`），单条目一个 JSON 文件，
  tmp+rename 原子写，上限 200 条按 mtime 最旧淘汰，目录 0700 / 文件 0600，任何 fs 错误都被吞掉（缓存坏了不影响搜索）。
  键带 `CACHE_SEMANTICS_VERSION`，修改结果语义时升版让旧条目自动 miss。清理：`rm -rf <home>/cache/websearch/results`。
- **部分结果**：任一必要查询没有成功响应时，仍返回已有结果，但不缓存。合并请求成功才算覆盖它包含的查询。原有至少两路可用，因失败、冷却或预算限制只剩至多一路提供有效链接时，最多缓存 60 秒；更短的设置和时效窗口仍优先。其他部分结果沿用正常期限。首次搜索和命中缓存时，遥测都会为部分结果标注 `partial coverage`。单纯的零命中或缺少密钥不缩短期限。补齐同名密钥后，可能需要等待缓存到期或手动清除缓存。
- **熔断**：经典状态机刻意省略半开态——冷却到期即视为 Closed（下一次真实搜索就是探测），失败则立即重新开窗；
  **fail-open 兜底**：若所有候选后端都在冷却，则全部放行照常扇出——熔断器只会让搜索更快，不会让它更差。
  分类区分 quota/限流（可等待）与 keyless 权限拒绝（等待无用，必须加 Key）。
- **历史**：`GET /api/websearch/history` → `{ ok, entries: [{query,time,resultCount,backendsOk,backendsTotal}], backends: [...] }`；
  `POST /api/websearch/history/clear` → `{ ok, cleared: true }`。只存上述元数据（无 IP、无 cookie、无结果 URL），
  本机存储不出网，与可重建的缓存分开存放在 `<home>/storages/websearch/history.json`（未设 `DSH_HOME` 时为
  `~/.dsh/storages/websearch/history.json`；目录 0700 / 文件 0600，tmp+rename 原子替换）。追加、清空与迁移经同一
  进程内串行写链和跨进程 `mkdir` 锁目录（带等待超时与陈旧锁回收）互斥；
  `clear()` 同时删除新位置与旧位置文件。首次使用时，旧位置 `<home>/cache/websearch/history.json` 会原子迁移到持久位置
  （同文件系统优先 rename，否则写临时文件并校验后替换）；迁移失败保留旧文件，所有存储失败都尽力而为并上报宿主日志，
  不影响搜索。两条路由都在信任围栏之后（回环 Host + 同站浏览器上下文；无头 curl 的只读 GET 放行）。

### 研究深度

| 字段 | 默认 | 说明 |
|---|---|---|
| `multiQueryEnabled` | false | 多查询融合，默认关。`thorough` 显式开启时保留原查询，最多加两条保留共有条件（如两侧都保留「故障转移」与版本）的变体；带引号短语、`site:`、排除词、歧义短语和有歧义的多词实体只保留原查询，无法安全保留条件时退回原查询。其他档位沿用原有严格分隔词/长度门控（查询 > 60 字符，或含 `vs/and/比较/对比/和`），合并处理多个子查询的后端只贡献一次实际返回的榜单。默认不追加内部查询；依据 arXiv:2404.01037（盲目多查询会劣化） |
| `deepCoverage` | false | 每后端请求条数上调至 `ceil(maxResults × 1.5)`，全局去重后仍按 maxResults 截断；Tavily 自动切 `search_depth: advanced`，SearXNG 类目扩为 `general,news,it`；Exa 不注入 category（tools/list 未声明）。thorough 档强制开，候选还会经过下文的覆盖感知排序 |
| `readerFallback` | false | 抓取失败时把 URL 交给 reader 服务取纯文本（默认 `https://r.jina.ai`）。默认关，因为会把目标 URL 发给第三方；返回值首行标注「由 reader 抽取，表格与图片已省略」 |
| `readerBaseURL` | `https://r.jina.ai` | reader 服务基址，必须是 https 公网域名 |

**per-backend 超时上限**：`ddg` / `searxng` 专属上限 `min(8s, backendTimeoutMs)`——不可达后端不再拖住整个扇出尾。
SearXNG 仅在 `thorough`/`deepCoverage` 且未开内部多查询时才翻第 2 页（第 2 页 429/5xx 回退第 1 页并冷却 60s；多实例 failover 始终只取第 1 页）。

**彻底档结果排序（仅 `thorough`）**：provider 复用同一次扇出与各后端过滤后的有序列表（并发、共享截止时间、熔断、
过滤、部分成功、取消、历史、遥测及每后端 `ceil(1.5 × K)` 请求数都不变）。先按规范 URL 合并，同一后端列表内同页
只取最好名次；各后端名次用 RRF（k=60）融合并叠加现有词项相关性排名，并列时保持稳定首见顺序。显式多查询时主榜
权重为 2:1，主榜有结果时保留主查询首选。截断前先取最相关的一条，再按相关性与新增子题信息贪心选择，把标题/摘要
词项重合与同主机重复作为有界软信号降权；保留不同版本，不为凑多样性插入无关页面，允许单个相关站点占满前 K 条
（K=1 时保留最佳主结果），无有效替代时回填。未选中的有效结果保持基础排名用于判断截断。`thorough` 下
`url+title` 只保留排序优先的代表页，
缺失字段只在相同规范 URL 之间补全，代表页不借用另一 URL 的摘要或日期。

明确查找文档时，彻底档检查各后端主查询的前两条结果，可在前三位中为匹配的文档保留一个位置，不改变首选。优先匹配指定版本，版本未知可候补，明确冲突不保护。主机名只提供相关性线索，不能证明网站归属。`site:` 原样交给后端，不保证统一过滤域名。排序限制候选文本长度，不构建全量相似度矩阵，也不额外联网。

截断前，均衡档和彻底档把疑似仅协议或 `www` 不同的同章链接排在独立页面之后，前提是非根路径、端口、参数和章节标题一致。结果不足时仍用原链接回填，不在这些链接之间借用摘要。官方档不做这一步重排。

### 每后端矩阵（16 个后端）

| 后端 | 开关（默认开） | 凭证引用 | 端点覆盖（profile-only） | 模型（profile-only） |
|---|---|---|---|---|
| `exa` | `enableExa` ✅ | `exaApiKeyEnv` → `EXA_API_KEY`（**可选**，提额） | `exaBaseURL` | — |
| `parallel` | `enableParallel` ✅ | 无（固定免 Key） | — | — |
| `ddg` | `enableDdg` ✅ | 无（HTML 抓取） | — | — |
| `searxng` | `enableSearxng` ✅ | `searxngApiKeyEnv` → `SEARXNG_API_KEY`（私有实例可选） | `searxngBaseURL` | — |
| `brave` | `enableBrave` ☐ | `braveApiKeyEnv` → `BRAVE_API_KEY` | `braveBaseURL` | — |
| `tavily` | `enableTavily` ☐ | `tavilyApiKeyEnv` → `TAVILY_API_KEY` | `tavilyBaseURL` | — |
| `serper` | `enableSerper` ☐ | `serperApiKeyEnv` → `SERPER_API_KEY` | `serperBaseURL` | — |
| `mojeek` | `enableMojeek` ☐ | `mojeekApiKeyEnv` → `MOJEEK_API_KEY` | `mojeekBaseURL` | — |
| `deepseek` | `enableDeepseek` ☐ | `deepseekApiKeyEnv` → `DEEPSEEK_API_KEY` | `deepseekBaseURL` | `deepseekModel` |
| `anthropic` | `enableAnthropic` ☐ | `anthropicApiKeyEnv` → `ANTHROPIC_API_KEY` | `anthropicBaseURL` | `anthropicModel` |
| `openai` | `enableOpenai` ☐ | `openaiApiKeyEnv` → `OPENAI_API_KEY` | `openaiBaseURL` | `openaiModel` |
| `ark` | `enableArk` ☐ | `arkApiKeyEnv` → `ARK_API_KEY` | `arkBaseURL` | `arkModel` |
| `firecrawl` | `enableFirecrawl` ☐ | `firecrawlApiKeyEnv` → `FIRECRAWL_API_KEY`（可选，免 Key 层有日限额） | `firecrawlBaseURL` | — |
| `tinyfish` | `enableTinyfish` ☐ | `tinyfishApiKeyEnv` → `TINYFISH_API_KEY`（可选，免 Key 30/分·50/日） | `tinyfishBaseURL` | — |
| `perplexity` | `enablePerplexity` ☐ | `perplexityApiKeyEnv` → `PERPLEXITY_API_KEY` | `perplexityBaseURL` | — |
| `deepseekApi` | `deepseekApiEnabled` ☐（卡片开关） | 与 `deepseek` 共用 `deepseekApiKeyEnv` → `DEEPSEEK_API_KEY`，或直接用 DeepSeek 账号登录态 | `deepseekApiBaseURL` | — |

凭证引用填**环境变量名**，实际密钥存在 DSH credentials 服务或环境变量里，不写进配置。未在 credentials 配置时回退读同名环境变量。
`DSH_UNIFIED_SEARCH_BACKENDS` 可逗号分隔指定启用集合，但优先级低于 `enabledBackends` 与 `enableXxx` 开关；
由于四个免 Key 后端开关默认 `true`，该环境变量**仅在所有开关被显式关闭时生效**（Known Limitation）。

### 自定义 MCP 后端（`customBackends`）

面板里有一个 JSON 编辑器（`customBackends`），可添加**配置级** MCP 后端而不发新版本：仅限可信 HTTPS MCP 端点、
一个具名工具、固定的 query/limit 参数名、按路径取值的结果映射；不是通用 HTTP/JSONPath 适配器，也不出现在内置开关里。

**两种声明方式**——端点可以不写，直接指向官方连接器里已经配好的那个服务器：

| 方式 | 写法 | 端点/认证从哪来 |
|---|---|---|
| 复用官方连接器 | `server: "team"` | 读宿主 `mcp-manager` 的 `servers.team`：URL、静态请求头照用，改一处即可 |
| 直写端点 | `endpoint: "https://…/mcp"` | 来自这里；认证走 `authRef` |

```yaml
# 方式一：连接器里已经加过一次，这里只给名字 + 工具
- id: team
  label: "Team MCP"
  server: "team"             # 「插件 → 连接器」里的服务器名
  tool: "search"
  enabled: true

# 方式二：直写端点
- id: direct
  label: "Direct"
  endpoint: "https://mcp.example.com/mcp"
  tool: "search"
  enabled: true
  authRef: "TEAM_KEY"        # 可选；空 = 免 Key

# 方式三：服务器返回文本块而不是 JSON（Exa/TinyFish 形状）
- id: exa-like
  label: "Exa-like MCP"
  endpoint: "https://mcp.example.com/mcp"
  tool: "web_search_exa"
  format: "text"             # 五个字段此时是行标签
  urlField: "URL"
  titleField: "Title"
  snippetField: "Highlights"
  dateField: "Published"
```

两种方式互斥（同时写会报错）。复用连接器时只接受 `streamable-http` + 公网 HTTPS：`stdio` 服务器（本地命令）
不能作为远程搜索后端；连接器请求头里若用了宿主模板（`{{credential:…}}`），会明确提示改用 `authRef`——
模板由宿主展开，本插件原样转发只会把字面量发给服务器。

请求时会解析端点主机名：只要任一解析结果是私有、回环、link-local、CGNAT 或保留地址就拒绝（因此
`localtest.me` 这类看似公网的名称也无法访问本机）；解析失败保持 fail-open，由传输层报告它自己的错误。

### 让 fetch 也能用 MCP 的抓取工具（`fetchTool`）

搜索与抓取是**两个独立 provider**（`unified` / `unified-fetch`），fetch 从不依赖任何搜索后端——
所以「只能搜索、不能抓取」的服务器本来就照常用。反过来，**服务器有抓取工具时可以让 `web_fetch` 用它**，
靠的是一个可选字段 `fetchTool`：写了才参与，不写就完全不参与。

```yaml
- id: exa-like
  label: "Exa-like MCP"
  endpoint: "https://mcp.exa.ai/mcp"
  tool: "web_search_exa"          # 搜索用
  fetchTool: "web_fetch_exa"      # 抓取用；本机实测该端点确实同时提供两者
  fetchUrlArg: "urls"             # 该工具的参数名（默认 url）
  fetchUrlArray: true             # 该工具要数组（Exa 是 urls: [url]）
  enabled: true
  # 只想要抓取、不想让它进搜索扇出：enabled: false
  # 临时停用抓取而不删声明：fetchEnabled: false
```

| 字段 | 默认 | 作用 |
|---|---|---|
| `fetchTool` | 空 | 抓取工具名；**空 = 不参与 fetch** |
| `fetchUrlArg` | `url` | 目标 URL 的参数名（Exa 是 `urls`，Firecrawl 是 `url`） |
| `fetchUrlArray` | `false` | 该参数是否要单元素数组 |
| `fetchArgs` | `{}` | 额外固定参数（如 Firecrawl 必填的 `objective`）；只接受字符串/数字/布尔 |
| `fetchTextPath` | 空 | 从结果里取正文的路径；空表示按常见键（`markdown`/`content`/`text`/`body`/`html`）自动挑 |
| `fetchEnabled` | 有 `fetchTool` 即 `true` | 声明保留但暂停抓取 |

**什么时候用它**：裸 HTTP 抓不了的东西——PDF/二进制（`WEB_UNSUPPORTED_CONTENT_TYPE`）、
以及只有 JS 跑完才有内容的空壳页。只有这两条路径会求助 MCP，**正常的 HTML 页不会**：

| 场景 | 不带 `fetchTool` | 带 `fetchTool` |
|---|---|---|
| 普通 HTML | 原文 | 原文（不问 MCP） |
| 只有 JS 渲染的空壳 | 返回空壳，`web_fetch` 几乎无正文 | 换成 MCP 抽取的正文，并注明来源 |
| PDF / 二进制 | `WEB_UNSUPPORTED_CONTENT_TYPE` | MCP 抽取的正文 |
| MCP 返回太短（< 400 字符）或失败 | — | **保留原结果**，不拿残句替换正文 |

**隐私边界（重要）**：走 MCP 抓取等于**把目标 URL 交给那台服务器**，和开启 reader 兜底同类。
所以内网 / 回环 / 单段主机名（`nas`、`printer.local`、`10.x`、`192.168.x`、`::1`…）**永远不会**交给 MCP——
由 `lib/util/public-host.js` 统一判定，**provider 自己也再判一次**，换任何 fetcher 来源都绕不过。
内网地址仍然可以抓，只是走本机裸 HTTP。

探测端点时会顺带告诉你服务器有没有抓取工具：返回里的 `fetchToolSuggestion`（如 `web_fetch_exa`）。

**`server` 只认「连接器页面里添加的」服务器。** 那类条目落在宿主的 `servers` 配置里，端点可读。
由 profile/composition 的 `mcp-server-*` 行注册的服务器（本 profile 的 `open-design`、`chrome-devtools` 就是）
只存在于宿主私有的注册表里，任何服务方法都不暴露它们的端点——所以指向它们会得到明确解释
（「由 composition 注册，端点不可读，请从连接器页面添加或改用 endpoint」），而不是含糊的「找不到」。

### 探测端点（「探测端点」按钮）

`tool` 与那五个结果字段（`resultsPath` / `urlField` / `titleField` / `snippetField` / `dateField`）都是在
描述**服务器的响应形状**，不是使用者该拍板的东西。卡片上的「探测端点」按钮调用
`POST /api/unified-search/mcp-inspect`：

1. 校验端点（公网 HTTPS，与保存时同一套规则）；
2. 列工具，先试无状态单次 `tools/call`，失败再试 `initialize` 会话握手——**哪种通就记下 `stateless`**，不用猜；
3. 挑工具：显式给的优先，否则名字里含 `search/query/find` 的那个，只有一个候选时就用它；多个候选会提示你选；
4. 跑一次样例调用，自动推导上面五个字段。两种响应家族都认：
   - **JSON 信封**：取「含 http(s) URL 的最长对象数组」（深度 ≤ 4），按常见键名命中标题/摘要/日期；
   - **带标签的文本块**：形如 `Title: …` / `URL: …` / `Published: …` / `Highlights:` 加 `- 要点`，
     块之间用 `---` 分隔——Exa、TinyFish 这类托管服务器都是这个形状。此时五个字段变成**行标签**，
     并自动记下 `format: "text"`（`Published: N/A` 不会被当成日期）。

探测**不写配置**：结果只填进待保存的草稿，仍然要点「保存」。一次探测最多一次列表 + 一次调用，都在超时预算内。
`tool` 名写错时错误会附上服务端实际暴露的工具名（`available tools: search, fetch, …`），探测结果缓存 10 分钟。
校验失败的声明不会替换有效的内置后端，诊断见 `customBackendErrors`（只读）。

### profile-only 字段（20 个，不在面板）

（另有一个派生诊断 `customBackendErrors`：`customBackends` 校验失败时的输出，只读、不是 Config 字段。）

| 字段 | 为什么不在卡片 |
|---|---|
| `enabledBackends` | 由每后端开关派生；直接写裸列表会绕开开关语义 |
| `searxngBaseURLs` | 多实例轮换：主实例失败时按序尝试、失败实例冷却 10 分钟 |
| `exaBaseURL` / `braveBaseURL` / `tavilyBaseURL` / `serperBaseURL` / `mojeekBaseURL` / `searxngBaseURL` / `deepseekBaseURL` / `anthropicBaseURL` / `openaiBaseURL` / `arkBaseURL` / `firecrawlBaseURL` / `tinyfishBaseURL` / `perplexityBaseURL` / `deepseekApiBaseURL` | 部署端点覆盖：私有网关、代理或 TLS sidecar。放在 profile 里，卡片就不能把某个后端指到任意主机 |
| `deepseekModel` / `anthropicModel` / `openaiModel` / `arkModel` | 固定模型 id / 推理接入点（`ep-...`），属于部署事实 |

### 平台兼容

- Config 整棵树标记 `meta.volatile`，每个字段都带 schema `description`（暴露为 `meta.description`），因此官方 DSH
  0.2.x `SettingsForms` 线可以据此生成完整表单。内置的浏览器卡片不读取 `meta.description`：它通过自己的
  `settings.section` slot 渲染本地化文案，并在当前宿主上经 `/api/unified-search/settings` 读写设置行。
- `engines.node >= 20.3`（`AbortSignal.any` 需求，Node 18/20.0–20.2 首次搜索即 `TypeError`）。
- 存储路径遵循宿主 home 解析优先级：非空（trim 后）`DSH_HOME` > `os.homedir()/.dsh`（导出的解析器也为嵌入方与
  测试提供显式 configured home 参数）。空白/纯空白覆盖视为未设置，支持 `~` / `~/` / `~\` 前缀按系统 home 展开，
  结果归一化为绝对路径；不读取 `process.env.HOME`（Windows 上 HOME 通常未设，会静默变成相对路径）。

### 已验证 DSH 宿主与能力矩阵

声明范围：`engines.dsh = >=0.2.0 <0.4.0-0 || >=0.3.0-rc.1 <0.4.0-0`（覆盖 0.2.x、0.3.x 稳定版与 0.3.0 预发布线；
peerDependencies 保持 `*` 不收紧）。

| 宿主 | 已验证宿主面 | 核心搜索 | 设置 | 可选服务 |
|---|---|---|---|---|
| DSH 0.2.x（`installSection` 设置服务） | 旧版设置安装 | 注册 `unified` provider | 旧版 section 安装与实时配置源 | 缺少凭证、MCP、skills、systemPrompt、webServer 或 fetch seam 时仅局部降级 |
| DSH 0.2.x（`describe`/`mutate` 设置服务） | 受围栏保护的 HTTP 设置桥 | 注册 `unified` provider | 缓存 `describe()` 快照，并在 `settings/document-updated` 时刷新 | 缺少凭证、MCP manager、skills、system prompt、webServer 或 `registerFetchProvider` 不会阻止搜索或路由注册 |
| DSH 0.3.x（含 `0.3.0-rc.3`） | 同上服务面，客户端 `connection` 变为可选 | 注册 `unified` provider | 受围栏保护的 HTTP 设置桥；slot 存在时渲染 `settings.section` / `settings.section.icon` | 缺少 `connection`、`settingsScope`、locale 或 slot 时只降级对应区域；存在 remote 面但凭证方法缺失时按控件降级。客户端仍为 0.2.x 声明 `remote.credentials`，因此完全缺少该 namespace 的宿主无法激活设置卡片 |

### 已知兼容与验证限制

- 上面已验证的宿主矩阵就是支持的边界；超出 `engines.dsh` 的 DSH 版本、缺少 `remote.credentials` 的宿主，以及没有客户端
  `settings.section` slot 的宿主不在覆盖范围内。
- 后端实时可达性取决于出口，是一次有日期的实测，不是离线门禁。发布与部署步骤见
  [docs/OPERATIONS.md](https://github.com/240xu/dsh-websearch/blob/main/docs/OPERATIONS.md)，性能验证见
  [docs/PERFORMANCE.md](https://github.com/240xu/dsh-websearch/blob/main/docs/PERFORMANCE.md)。
- 彻底档排序与主动触发行为由离线合成排序/触发用例验证，不代表新的真实模型触发率或全网排序收益；本文中有日期的
  实测仍是各自原始审计，不作为这些改动的新版实测。

## 选可用的后端

聚合器的价值取决于「至少一个后端真的能返回」。**同一个后端在不同出口下结果完全不同**，而默认开启的四个免 Key 后端
并不保证在你的机器上可用。

下表是 **2026-12-04 逐个后端单独调用**的结果（关闭缓存、每次全新查询，直接调 `BACKENDS[id].search()`，
不是聚合遥测的一行）。本机 = 上海移动家宽：

| 后端 | 直连 | 走 HK 代理 | 结论 |
|---|---|---|---|
| `exa` | **OK** 5 条 / 0.9 s | 可用 | 可用（匿名层偶发限流：HTTP 200 + `_meta.ai.exa/rateLimited`） |
| `parallel` | **OK** 5 条 / 1.7 s | 可用 | 可用 |
| `firecrawl` | **OK** 5 条 / 2.4 s | 可用 | **按日限额**，用完当天才转 `needs a key`；次日恢复 |
| `tinyfish` | **OK** 5 条 / 9.3 s | 可用 | 可用（30/min），偏慢 |
| `ddg` | 超时（10 s 无响应） | **HTTP 202 + 反爬挑战页**（"Select all squares containing a duck"，0 条结果） | 本机不可用；换代理也绕不过 |
| `searxng`（默认 `searx.be`） | 超时 | 200 但返回 **"Verifying your browser…"** 拦截页，非 JSON | 本机不可用；见下方实例实测 |

**SearXNG 公开实例现状（2026-12-04 实测 7 个，全部拿不到 JSON）**：

| 实例 | 结果 |
|---|---|
| `searx.be` | 200，Anubis 式 "Verifying your browser" 拦截页 |
| `search.inetol.net` | 200，"Security check - Substation" 拦截页 |
| `baresearch.org` | 200，"Making sure you're not a bot!" 拦截页 |
| `searx.tiekoetter.com` / `priv.au` / `paulgo.io` / `search.hbubli.cc` | 429（限流） |
| `searxng.world` / `searx.stream` | 连不上 |

⇒ **公开 SearXNG 的 JSON API 实际上已经不可用了**，`searxngBaseURL` 只有指向**你自己部署的实例**才有意义。

**这两个失败是外部原因，不是解析器坏了**（同一轮验证）：

```bash
# searxng：把真实形状的 JSON 喂给后端
→ CODE-OK  2 sources  https://example.com/a https://example.com/b
# ddg：直接把 DDG 真实 HTML 喂给 parseDdgHtml
→ parsed: 2 sources（含 uddg 解码、title 去标签、snippet 归属）
```

补充两条实现限制：`ddg` 的 endpoint 是**写死的**（`DDG_ENDPOINT`），没有 baseURL 覆盖项，所以无法指到自建镜像；
`searxng` 支持 `searxngBaseURL` / `searxngBaseURLs` 多实例故障转移。

读数方法：每次搜索的遥测行 `[websearch backends] …` 就是当次每个后端的真实结果——`✓Nms/M` 表示成功并返回 M 条，
`✗Nms (label)` 表示失败，label 已分类（`timeout (network slow/blocked)`、`rate-limited (free tier)`、
`rate-limited (HTTP 429)`、`non-JSON response (bot wall?)`、`needs a key`）。**连续失败 3 次的后端会自动冷却 60s**，
所以一个不可用后端只会偶尔拖慢一次搜索，而不是每次都拖。

处置建议：不可达的后端直接关掉开关（`enableDdg` / `enableSearxng`）；`searxngBaseURL` 指向自建实例；
确实"被墙但可达"的主机用 `DSH_EGRESS_HOST_PROXY` 单独路由（见上文出网通道），不要为了它把整个进程挂上全局代理。
否则每次搜索都要先等它超时，扇出才会结算。

## 设计

- **单一 provider 钉子，不留歧义**：`registeredSearchProvider({id:"unified"})` 加上 `searchProvider: unified`（见「安装」）意味着这条缝永远不会在本插件和宿主的 DeepSeek 搜索 provider 之间犹豫；`maxResults` 由 `search()` 自己收紧。
- **`Promise.allSettled` 扇出**：所有「已启用且可用」的后端并发发起；单个后端失败被降级成软 `null`，其余照常贡献——只有**全部**失败时 provider 才抛 `WEB_PROVIDER_ERROR`。
- **单后端 abort 降级**：某个后端被取消也变成软 `null`；只有**调用方**自己的 `AbortSignal` 触发时，provider 才重新抛 `WEB_ABORTED`。
- **去重策略**：`thorough` 之外，`url` 沿用按 URL 合并 + 跨后端字段补全；`url+title` 另外合并标题词集 Jaccard ≥ 0.9 的同稿转载（分词对中文友好），被合并掉的条目仍会把字段补给保留的那条。`thorough` 下只在相同规范 URL 之间补字段，标题去重只保留排序优先的代表页，不借用另一 URL 的字段（见「研究深度」）。
- **确定性重排（可选）**：按查询词命中打分（标题 ×3 / 摘要 ×2 / URL ×1）；并列时保持扇出顺序——同样的输入永远得到同样的顺序。
- **诚实的超时**：每个后端跑在内部 abort 控制器里，并与调用方信号合并；只有内部计时器触发时，失败被重新归类为 `WEB_PROVIDER_ERROR`（`backend <id> timed out`），而不会被伪装成「用户取消」。
- **并发与超时控制**：`concurrency`（默认 6）限制同时进行的调用；`backendTimeoutMs`（默认 24s）限制单个后端。
- **搜索与抓取是两个独立 provider**：`unified-fetch` 从不 import 任何搜索后端，所以「只能搜索」的后端永远不会被抓取链路要求做什么。服务器只能靠声明 `fetchTool` 才参与抓取，且 fetch provider 会把目标交给第三方之前**自己再判一次**是否为公网地址。
- **streamable-http MCP，自写客户端**：`lib/util/mcp-client.js` 同时实现 `initialize → notifications/initialized → tools/call` 会话流（缓存 `Mcp-Session-Id`、带 `MCP-Protocol-Version`）与无状态单次 `tools/call`。Exa / Parallel / Firecrawl 用无状态形式（`skipInitialize`）；TinyFish 配了 Key 时走会话流。不依赖完整 MCP SDK。
- **宿主日志诊断**：每个后端的请求/结果经 `lib/util/log.js` 走宿主 logger（`ctx.logger`），尽力而为、绝不抛出——**刻意不走 session event**：会话事件词表是封闭集合，第三方插件不得扩展（出现未知 envelope 类型会让整份会话日志读不出来）。

## 架构


```
lib/
  index.js  # name/inject/Config/resolveOptions/apply——设置、provider、fetch provider、路由
  provider.js  # UnifiedSearchProvider——扇出、abort 降级、去重、截断、并发、超时、熔断
  thorough-rank.js  # 仅彻底档的多榜融合与覆盖感知前 K 条选择
  document-match.js # 文档意图、版本与章节匹配
  web-fetch.js  # unified-fetch provider（web_fetch 走出网通道，可选 reader 兜底）
  settings-api.js  # 带围栏的 /api/unified-search/settings 桥（给浏览器卡片用）
  inspect-api.js  # POST /api/unified-search/mcp-inspect：工具列表 + 推导字段映射
  health.js  # 只读 GET /api/unified-search/health（不探测、不碰凭证）
  history.js  # 只追加的环形 + GET /api/websearch/history + POST /api/websearch/history/clear
  store-paths.js  # 宿主兼容的 DSH home 与缓存/历史路径解析
  trust.js  # 请求信任围栏（有宿主准入就用它，否则用结构复刻）
  cache.js  # 磁盘缓存（键、TTL、环形、原子写）
  breaker.js  # 每后端熔断器（纯函数）
  rrf.js  # 多查询的 RRF 融合
  multiquery.js  # 查询拆分启发式（有门控，刻意从严；彻底档保护受限表达式）
  prompting.js  # 结果格式与两段指引共用的文案
  research-guidance.js  # 常驻提示段（跟随介入档）
  research-skill.js  # 按需加载的 `websearch-deep-research` 运行时 skill（常规与覆盖优先两流程）
  client.js  # 随包的 React 设置卡片（生成物；只在改字段/i18n 时手改）
  util/
    egress-fetch.js  # 传输层：NO_PROXY / 按主机代理表 / 代理 / 可选 TLS 转发器 / 直连
    mcp-client.js  # streamable-http MCP 客户端（initialize + tools/call + 会话缓存）
    abort.js  # abort 分类助手
    base-url.js  # 端点校验
    describe-error.js  # 稳定的短错误描述
    failure-label.js  # 配额 / 限流 / 免 Key 拒绝的分类
    filters.js  # 日期与语言过滤映射
    log.js  # recordBackendRequest/Outcome → 宿主 logger（绝不写 session event）
    namespace.js  # 单例作用域助手
    read-body.js  # 有界 POST 正文读取（64 KiB、10 秒 deadline，413/408 后排空）
    endpoint-dns.js  # 自定义 MCP 端点的运行期 DNS 检查（拒绝私有解析结果）
    rank.js  # 确定性重排
    redact.js  # 凭证形状文本脱敏
    time.js  # 时效窗口
    public-host.js  # 哪些目标可以交给第三方
    deepseek-auth.js  # DeepSeek web API 的账号登录态 / API Key 授权
    web-error.js  # WebError 助手（status/retryAfter/rateLimited/quota）
  custom/
    mcp.js  # 配置级 MCP 后端（直写端点或复用宿主连接器）
    inspect.js  # 端点探测：工具、握手方式、结果映射
    text.js  # 带标签的文本记录列表（Exa/TinyFish 形状）
    fetch.js  # 把 MCP 抓取工具接成 web_fetch 的抽取源
  backends/
    exa.js parallel.js ddg.js searxng.js firecrawl.js tinyfish.js  # MCP / 抓取 / 元搜索
    brave.js tavily.js serper.js mojeek.js perplexity.js  # REST 搜索 API
    deepseek-api.js  # DeepSeek Search / Fetch API（直连、按次计费）+ 其抓取抽取器
    anthropic-like.js  # 共用：DeepSeek + Anthropic（Messages API + web_search_20250305）
    openai.js ark.js  # Responses API + web_search（解析 url_citation）
tests/
  custom-mcp.test.js custom-mcp-tools.test.js  # 自定义后端契约 + 端点探测
  up-parse.test.js  # 各后端纯解析器
  keyed-backends-fakes.test.js  # 需 Key 的 REST 后端的厂商契约 fake
  endpoint-defaults.test.js  # Config 默认值 == 模块端点（Mojeek 404 那类）
  mcp-rate-limit.test.js  # 托管 MCP 限制：结构化标记、Key 处理、标签
  anthropic-like-fakes.test.js  # DeepSeek/Anthropic 请求与错误映射
  health-route.test.js history-route.test.js plugin-wiring.test.js  # HTTP 界面 + effect 接线
  up-egress-fetch.test.js  # 代理 / 按主机表 / 转发器 / 原生直通
  config-coverage.test.js docs-consistency.test.js  # 配置与 README 门禁
```

## 测试

```bash
npm test                           # 仅运行离线的 tests/*.test.js（等同 node --test tests/*.test.js）
node --test tests/up-health.test.mjs  # 旧的纯 assert 健康测试（不在 glob 内）
bash tests/run-upstream-network.sh # 显式运行 tests/*.network.js（先清空代理环境变量）
npm run test:coverage              # 覆盖率下限（lib/ 实测值）
npm run perf:smoke                 # 独立的离线性能验证
npm run test:offline               # 针对 tests/*.test.js 的断网隔离门禁
npm run test:offline:pack          # npm pack --offline、tarball 白名单、Node 入口导入检查
```

每个版本的用例数与结果记录在 `CHANGELOG.md` 与 `docs/releases/<version>.md`（由 `tests/docs-consistency.test.js` 校验版本一致），
README 不再写死计数——写死的数字一定会过期。

`npm test` 只运行离线的 `tests/*.test.js`：每个用例使用本地 fake server 或 stub fetch，不需要 Key，也不接触宿主进程。
`tests/*.network.js` 与纯 assert 的 `tests/up-health.test.mjs` 不在该 glob 内，只在显式调用时运行；
`tests/run-upstream-network.sh` 会先清空代理环境变量，让 fetch stub 能收到调用。`npm run test:offline` 是针对
`tests/*.test.js` 的网络隔离门禁：隔离 `DSH_HOME`/`TMPDIR`、清空代理变量，并通过 `NODE_OPTIONS` 预加载
`scripts/offline-network-guard.mjs`（子进程测试会继承）；回环地址与 Unix socket 仍然允许，其余
`net`/`tls`/`http`/`https`/`fetch`/`dns` 调用会在建立 socket 或解析前以 `ERR_OFFLINE_NETWORK_BLOCKED` 拒绝。
仅在调试时设置 `DSH_OFFLINE_GUARD=0` 关闭守卫。

`npm run perf:smoke` 是独立的离线性能验证（固定种子、临时 `DSH_HOME`、注入 fake 后端）；指标含义、排除项与基线见
[docs/PERFORMANCE.md](https://github.com/240xu/dsh-websearch/blob/main/docs/PERFORMANCE.md)。

### 仅测试用的依赖

`node_modules/` 下的六个 `@deepseek-ai/*` 包是指向运行中 Harness checkout 的**符号链接**，只给测试用：
不会随包发布，也在 gitignore 里。切换运行时会移动 checkout，留下悬空的绝对链接，于是 `node --test` 报
`ERR_MODULE_NOT_FOUND`。跑测试套件之前从活服务重建它们：

```bash
bash tests/relink-test-deps.sh              # 从 dsh-web.service 的 MainPID 推导作用域
find node_modules/@deepseek-ai -xtype l     # 期望无输出
node --test tests/*.test.js
```

## 权威依据与取舍

缓存 / 熔断 / 原子写 / 多查询 / 超时 / 历史隐私的依据与刻意取舍（含查证过的反例）：

1. **熔断器（Circuit Breaker）**：出处 Michael T. Nygard《Release It!》(Pragmatic Bookshelf, 2007) 与 Microsoft Azure Architecture Center「Circuit Breaker pattern」https://learn.microsoft.com/en-us/azure/architecture/patterns/circuit-breaker 。经典状态机是 Closed → Open → Half-Open（半开态放行少量探测请求）。**本插件刻意省略半开态**：冷却到期即视为 Closed（下一次真实搜索就是探测），失败则立即重新开窗——因为这里的"请求"是一次多后端扇出中的单个后端调用，探测请求必然真实发生且失败成本只是一次软降级，无需额外探测计数器；同时保留 fail-open 兜底（全部冷却时放行），比经典模式更保守。
2. **缓存失效（TTL-only vs 事件驱动）**：Cloudflare「Retention vs Freshness (TTL)」https://developers.cloudflare.com/cache/concepts/retention-vs-freshness/ 与「Revalidation」https://developers.cloudflare.com/cache/concepts/revalidation/ 。搜索结果没有可靠的原站变更信号可订阅（网页索引持续变化），事件驱动失效无锚点；TTL-only + 把 TTL 做成设置项（默认 900s）+ key 纳入后端组合，是"可接受的最终一致性"。取舍：900s 内索引更新不可见——对搜索场景可接受，且用户可调低。
3. **原子写（tmp + renameSync）**：POSIX 上 rename(2) 原子替换（Node 文档：newPath 已存在时覆盖）；Windows 上 libuv 将 fs.rename 映射为 MoveFileExW(MOVEFILE_REPLACE_EXISTING)（libuv#283 https://github.com/joyent/libuv/issues/283 ，LWN 讨论 https://lwn.net/Articles/682988/ 指出 MS 文档不承诺该调用的原子性）。**结论：POSIX 双端原子；Windows 实践上等价但官方文档不背书**——因此本插件在写入端额外做了兜底：读端永远校验 JSON 完整性、坏条目按 miss 处理并删除，即使 Windows 上出现半写状态也不会返回坏数据。
4b. **查全查多**：Tavily Search API（`search_depth: advanced` 2 credits、`max_results` 0-20、`include_answer`、topic=news 时间加权）https://docs.tavily.com/api-reference/endpoint/search ；Exa Search API（type 分类检索、category 枚举、livecrawl；注意 2026 版 coding-agent 指南声明 neural 为 legacy 术语、且告诫勿臆造 category 值；2.13.1 起插件已停止注入 category——MCP tools/list 未声明该参数）https://exa.ai/docs/reference/search-api-guide-for-coding-agents 与 https://github.com/exa-labs/openapi-spec/blob/master/exa-openapi-spec.yaml ；SearXNG Search API（`categories` 逗号多类目、`language`）https://docs.searxng.org/dev/search_api.html ；Brave Search API（`freshness`、`result_filter`，本轮仅调研未接线）https://api-dashboard.search.brave.com/app/documentation 。多查询融合：RRF 出自 Cormack et al. 2009，RAG-Fusion 实现 https://github.com/Raudaschl/rag-fusion ；HyDE https://arxiv.org/abs/2212.10496 ；**门控依据** arXiv:2404.01037（盲目多查询劣化）——因此 multiQuery 默认关、启发式从严、原查询全权重参与。
4c. **per-backend 超时**：不可达主机的 TCP 连接失败不受应用层超时保护，只能靠 abort 计时器兜底；ddg（HTML 抓取）与 SearXNG（公共实例无 SLA）是拖尾主力，8s 上限取「P50 成功延迟的一个数量级」。
4d. **搜索历史隐私**：Article 29 Working Party 意见书 WP148 https://ec.europa.eu/justice/article-29/documentation/opinion-recommendation/files/2008/wp148_en.pdf 认定查询日志（query + 时间 + 来源标识）属个人数据；EFF 六条自保建议 https://w2.eff.org/Privacy/search/searchtips.pdf 的第一条是"别在搜索词里放 PII"——说明 query 天然可能携带 PII（人名、账号、地址）。本插件的取舍：历史只存 {query, time, resultCount, backendsOk/Total}（无 IP、无 cookie、无结果 URL）、环形 50 条自动滚动即短保留、本机存储不出网、提供 historyEnabled 开关与 POST clear 端点。**未做 query 脱敏**：脱敏会破坏"查看最近搜了什么"的核心用途，且本机单用户场景下该数据本就在 DSH 会话日志里存在；若未来历史跨设备同步，脱敏/加密是上线前置条件。

## 许可

MIT © 2026 240xu

> **形象说明**：README 与图标中的鲸鱼娘角色为社区二创形象（原型：上善无形「溟月」 / ZipZipPipe 女仆鲸鱼娘二创设定，CC BY-NC-SA），仅作项目非商业宣传与标识用途，与 DeepSeek 官方吉祥物无关。

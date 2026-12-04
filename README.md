# @240xu/dsh-websearch

[![npm version](https://img.shields.io/npm/v/@240xu/dsh-websearch.svg)](https://www.npmjs.com/package/@240xu/dsh-websearch)
[![license](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

> Aggregated web search provider for [DeepSeek Harness](https://github.com/deepseek-ai/dsh) — one plugin id `unified` that fans out to fifteen backends concurrently, merges + URL-dedups results, and stays usable even when some backends go down.

A pure-Cordis drop-in: registers one provider id at `ctx.web`; with `searchProvider: unified` pinned (see Install), the `dsh-web` selection rule never has to choose between it and the host's DeepSeek search providers. Zero-config search out of the box (Exa + Parallel + DuckDuckGo + SearXNG are keyless); API-key backends (DeepSeek / Anthropic / OpenAI / Ark / Brave / Tavily / Serper / Mojeek / Perplexity) auto-activate once their key is supplied via the credentials service or env.

---

DSH（[DeepSeek Harness](https://github.com/deepseek-ai/dsh)）原生插件：向 `ctx.web` 注册**唯一**的聚合搜索 provider `unified`，内置十五后端并发 fan-out，合并 + URL 去重后返回——即使部分后端宕机仍可用。

纯 Cordis 直插：只注册一个 provider，所以 `dsh-web` 的选择规则永远不会触发 `WEB_PROVIDER_AMBIGUOUS`。**零配置即可搜索**——Exa + Parallel + DuckDuckGo + SearXNG 四者皆无 key、开箱即用；DeepSeek / Anthropic / OpenAI / 火山方舟 Ark / Brave / Tavily / Serper / Mojeek / Perplexity 在提供 API key 后自动激活。

## Backends | 后端

| id | key | endpoint | how it returns | notes |
|---|---|---|---|---|

**Keyless backends (Exa / Parallel / DDG / SearXNG) are exercised live on every recording run**; the keyed ones are implemented against their documented response shapes and covered by a local fake-server test, but have not been called against the live services from this host (no keys are present). Treat their first real use as unverified. 免 Key 的四个后端每次录制都在真实网络里跑；需 Key 的后端按文档响应形状实现、并有本地假服务器测试覆盖，但本机没有对应 Key，**从未真正调用过**——首次真机使用应视为未验证。键控后端是否可用还取决于你的出口网络：见下方「选可用的后端」。
| `exa` | optional `EXA_API_KEY` | `https://mcp.exa.ai/mcp` | streamable-http MCP, tool `web_search_exa { query, numResults, objective? }`, text blocks "Title:/URL:/Published:/Highlights:|Text:"; snippet = first highlight | opencode 同源；匿名层按出口 IP 限流，填 Key 后按账号计 |
| `parallel` | none | `https://search.parallel.ai/mcp` | streamable-http MCP, tool `web_search { objective, search_queries[], session_id?, model_name? }` returns JSON-string `{ search_id, results: [{ url, title, publish_date, excerpts[] }] }` | opencode 同源,无 key |
| `ddg` | none | `https://html.duckduckgo.com/html/` | HTML scrape, decode `uddg=` redirect param for real URL + `result__snippet` | 兜底,零依赖 |
| `searxng` | none/optional | `https://searx.be/search` (default) | REST JSON `/search?q=`, public instances unlimited | 元搜索,隐私友好 |
| `brave` | `BRAVE_API_KEY` | `https://api.search.brave.com/res/v1/web/search` | REST JSON, independent index, 2000/mo free | 高质量,无 Google 偏见 |
| `tavily` | `TAVILY_API_KEY` | `https://api.tavily.com/search` | REST JSON, AI-focused, `answer` + `results[]`, deep search | AI 专用,含答案摘要 |
| `serper` | `SERPER_API_KEY` | `https://google.serper.dev/search` | REST JSON, scrapes Google `organic[]`, 2500/mo free | 极速,结构化 |
| `mojeek` | `MOJEEK_API_KEY` | `https://api.mojeek.com/search` | REST JSON, independent index, 1000/day free; key rides in the `api_key` query parameter (Mojeek documents no Authorization header) | 无追踪,英文为主；请求日志只记 endpoint 不记 query |
| `deepseek` | `DEEPSEEK_API_KEY` | `https://api.deepseek.com/anthropic/v1/messages` | Anthropic Messages API + native `web_search_20250305` server tool, model `deepseek-v4-flash` | 与 dav web-search-deepseek 同机制 |
| `anthropic` | `ANTHROPIC_API_KEY` | `https://api.anthropic.com/v1/messages` | Anthropic Messages + `web_search_20250305`, model `claude-sonnet-4-6` | Claude Code 同机制 |
| `openai` | `OPENAI_API_KEY` | `https://api.openai.com/v1/responses` | Responses API native `web_search` tool, parse `url_citation` annotations | Codex 同机制 |
| `ark` | `ARK_API_KEY` | `https://ark.cn-beijing.volces.com/api/v3/responses` | 同上：Responses API native `web_search`（火山方舟兼容同一请求/响应子集），委托 `openai.js` 解析 `url_citation` | Agent Plan Key 把 base URL 换成 `/api/plan/v3` |
| `firecrawl` | none/optional | `https://mcp.firecrawl.dev/v2/mcp` | streamable-http MCP, hosted keyless tier (metered), optional key raises limits | 默认关,计量型 |
| `tinyfish` | none/optional | `https://agent.tinyfish.ai/mcp` | streamable-http MCP, keyless 30/min · 50/day, optional key raises limits | 默认关,计量型 |
| `perplexity` | `PERPLEXITY_API_KEY` | `https://api.perplexity.ai/search` | REST JSON `results[] {title,url,snippet,date,last_updated}`, ranked pages (no generated answer), 1-20 web results | 默认关;官方 Search API |

## Install | 安装

### 推荐：用 DSH 自带的 `dsh plugin`（不要用 npm）

```bash
dsh plugin --profile web add @240xu/dsh-websearch@2.44.0   # 换成你要的版本 / profile
# 然后重启 DSH 进程（JS 模块与 client bundle 都不会被热替换）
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
dsh plugin --profile web add @240xu/dsh-websearch@2.44.0 --registry=https://registry.npmjs.org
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
# 重启 DSH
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

## 抓取出网通道 | Fetch transport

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
取舍与完整测量见 [audit 188](docs/audit/188-github-fetch-egress-20261201.md)。

**为什么是部署级环境变量而不是设置卡片里的字段**：卡片能指向任意代理，等于给设置面开一个出网后门；
这与"端点覆盖留在 profile"（见下方 profile-only 表）是同一条原则。

## Settings | 配置

插件向 DSH 设置面板注册 `unified-search` namespace（Settings → 左侧栏「搜索 / Web Search」，顶级分区）。
**面板可编辑 27 个字段**；其余 **47 个字段**按用途分两类：28 个由面板的每后端矩阵驱动（开关 / 凭证引用 / 端点 / 模型家族），
19 个是 profile-only（见文末表格）。下面的表格就是全部 74 个 Config 字段的参照，每个字段都有 `description`。

### 核心

| 字段 | 默认 | 说明 |
|---|---|---|
| `intervention` | balanced | **档位（结果加工 + 调研指导）**：`official` / `balanced` / `thorough`（见下表） |
| `researchGuidance` | true | **调研策略提示（跟随档位）**：official 不注入；balanced 标准指引；thorough 深度指引并指向随包 skill `websearch-deep-research`。关闭则任何档位都不注入 |
| `numResults` | 10 | 每次搜索返回结果数（1-100；Exa/Firecrawl 可达 100，Brave/Tavily/Serper/Mojeek 每次最多 20；official 档沿用宿主上限） |
| `concurrency` | 6 | 并发后端数（1-10） |
| `backendTimeoutMs` | 24000 | 单后端超时毫秒，同时是整次搜索总预算（多查询变体共享；必须小于宿主 `searchTimeoutMs`） |
| `recency` | any | 时间范围过滤：day / week / month / year（映射到各后端原生参数） |
| `language` | 空 | 搜索语言，如 en、zh-CN（SearXNG/Brave/Serper 支持） |
| `safeSearch` | true | 安全搜索开关（SearXNG/Brave 支持） |
| `includeDomains` | 空 | 仅约束 OpenAI/Anthropic/Ark 原生后端（最多 20；其余后端不支持，合并结果仍可能来自其他域名） |
| `excludeDomains` | 空 | 排除这些域名（最多 20；三者只发一个列表，include 优先） |
| `dedupStrategy` | url | url 仅按链接去重；url+title 额外合并标题词集 Jaccard ≥ 0.9 的转载镜像 |
| `rerank` | false | 按查询词相关性重排序（确定性；IDF 加权 + 停用词抑制，并列时保持合并顺序；official 强制关、thorough 强制开） |
| `resultTelemetry` | true | 结果尾部附一行后端健康遥测（official 档强制关） |
| `resultHeader` | true | 结果头部展示来源统计（official 档强制关） |
| `tavilySearchDepth` | basic | Tavily 搜索深度（basic / advanced；advanced 每次 2 credits） |

时间/语言过滤按各后端能力自动映射——Brave `freshness/country/search_lang`、Tavily `time_range`、
Serper `tbs/hl/gl`（Google 日期语法）、SearXNG `time_range/language`、DDG `df`；不支持的后端自动忽略对应维度。
内部超时以真实原因失败（`backend <id> timed out after Nms`），不会被静默降级为取消。

**档位（`intervention`，默认 `balanced`）**：这是本插件的总档位，越高介入越强。provider 侧决定在官方 `web_search`
契约之外对**结果**做多少加工（provider 只拿到模型已经写好的 query，所以这层改不了模型行为）；模型侧通过
`researchGuidance` 注入与档位匹配的调研指导——两半合起来才是完整档位。

| 档位 | 查询 | 多查询 | 深覆盖 | 重排 | 结果头/遥测 | 条数 | 模型指导 |
|---|---|---|---|---|---|---|---|
| `official` | 原样（不改写） | 关 | 关 | 关 | 关 | 沿用宿主 `maxResults` | 不注入 |
| `balanced` | 只剥明确的口语前缀 | 独立开关，默认关 | 独立开关，默认关 | 独立开关，默认关 | 独立开关，默认开 | `min(宿主, numResults)` | 标准调研指引 |
| `thorough` | 同 balanced | 独立开关，默认关 | **开** | **开** | 独立开关，默认开 | `min(宿主, numResults)` | 深度调研剧本 |

依据：DSH 的 `web_search` 由**模型**写 1–10 条 query，`dsh-tool-web` 负责并发/轮转合并/结果格式，
`content` 是 provider 答案而非指令。官方 DeepSeek provider 原样转发 query、不写 `content`，因此 `official`
档只做 provider 该做的扇出/去重；内部多查询保持独立开关，避免在模型不知情时把一次调用放大成 3×N。

**调研策略提示（`researchGuidance`，默认开、跟随档位）**：通过官方 `ctx.systemPrompt.section` API 注入一段策略
（排在 `web_search` 工具指导之后）：official 不注入；balanced 单事实 1–3 条查询、对比/多实体一次最多 10 条、
最多两轮补充、查询 <6 词且不重复、优先一手来源、先用 `web_fetch` 读全文；thorough 先判定
straight/depth-first/breadth-first，拆 3–5 子问题（或按实体），在工具可用时并行派 `subagent`/`subagent_fork`、
用 `web_fetch` 读一手全文、域内 MCP 工具/资源与 `web_search` 并用。关闭后任何档位都不注入，section 文本为空不占上下文。

**引用落地规则**：标准/深度指引与 skill 都要求「只引用工具结果里出现过的 URL，绝不构造/猜测 URL」，无法落地的论断要标注。
这条规则来自一次真实模型评估（WorkBuddy DS4.1、4 任务×3 档位）：`balanced` 在无此规则时产生 2 条虚构 URL，
`official` 引用偏少但全部落地，`thorough` 引用更多、token 约 2×、耗时更长。数据见 [audit 161](docs/audit/161-tier-eval-20261129.md)。

**相对基线的价值**（2026-11-30，每格 2 次重复、`maxResults: 8`，指标为「每条答案里被来源文本支撑的引用数」）：
**档位指引才是提升引用质量的杠杆**——单后端加标准指引从 2.83 升到 4.00（+41%），引用总数 3.17→5.00；
两个后端加同样指引不叠加（2.50→3.00）。**聚合本身不提升引用密度**，它买的是来源广度（唯一域名 6.17→8.67）与容错。
另注意「引用落地率」会奖励少引用：0.94 的最高分属于引用最少的组合，所以看条数而不是只看比率。
完整对照见 [audit 172](docs/audit/172-2x2-guidance-20261130.md)；更早的修正记录见 [audit 169](docs/audit/169-citation-metric-20261130.md)、
[audit 162](docs/audit/162-baseline-compare-20261130.md)。官方 DeepSeek 搜索因本机无凭据未实测。

**随包 skill（`websearch-deep-research`）**：插件加载时通过官方 `ctx.skills.register` 注册，模型只在需要时用
`skill` 工具加载正文，平时不占 token。正文含 effort 分级（单事实 1 个 worker 3–10 次调用；直接对比 2–4 个 worker、
每个 10–15 次；复杂研究 5–10 个 worker、上限 20）、子代理 brief 模板、工具路由（优先专门化 MCP 工具）、
查询战术、证据纪律、引用 pass 与 confidence/gaps。依据见 [audit 160](docs/audit/160-deep-research-skill-20261129.md)。

**结果健康遥测（`resultTelemetry`，默认开）**：每次搜索的 `content` 尾部附一行 `[websearch backends] exa ✓5ms/3 · ddg ✗8000ms (timeout)`，
模型可据此自诊断。标签来自结构化分类（真 429 → `rate-limited (HTTP 429)`；免 Key 层限流 → `rate-limited (free tier)`）。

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
  后端 baseURL/model/searchDepth；TTL 内命中不发任何后端请求。存储 `$DSH_HOME/cache/websearch/results/`，单条目一个 JSON 文件，
  tmp+rename 原子写，上限 200 条按 mtime 最旧淘汰，目录 0700 / 文件 0600，任何 fs 错误都被吞掉（缓存坏了不影响搜索）。
  键带 `CACHE_SEMANTICS_VERSION`，修改结果语义时升版让旧条目自动 miss。清理：`rm -rf $DSH_HOME/cache/websearch/results`。
- **熔断**：经典状态机刻意省略半开态——冷却到期即视为 Closed（下一次真实搜索就是探测），失败则立即重新开窗；
  **fail-open 兜底**：若所有候选后端都在冷却，则全部放行照常扇出——熔断器只会让搜索更快，不会让它更差。
  分类区分 quota/限流（可等待）与 keyless 权限拒绝（等待无用，必须加 Key）。
- **历史**：`GET /api/websearch/history` → `{ ok, entries: [{query,time,resultCount,backendsOk,backendsTotal}], backends: [...] }`；
  `POST /api/websearch/history/clear` → `{ ok, cleared: true }`。只存上述元数据（无 IP、无 cookie、无结果 URL），
  本机存储不出网，写前 tmp+rename 原子替换，`clear()` 与 append 共用同一条串行写链。两条路由都在信任围栏之后
  （回环 Host + 同站浏览器上下文；无头 curl 的只读 GET 放行）。

### 研究深度

| 字段 | 默认 | 说明 |
|---|---|---|
| `multiQueryEnabled` | false | 多查询 RRF 融合：门控启发式**刻意从严**（查询 > 60 字符，或含 `vs/and/比较/对比/和` 分隔词）才触发，派生 ≤3 子查询，各自走完整扇出后按 RRF（k=60）融合；原查询永远参与且保持全权重。依据 arXiv:2404.01037（盲目多查询会劣化） |
| `deepCoverage` | false | 每后端请求条数上调至 `ceil(maxResults × 1.5)`，全局去重后仍按 maxResults 截断；Tavily 自动切 `search_depth: advanced`，SearXNG 类目扩为 `general,news,it`；Exa 不注入 category（tools/list 未声明）。thorough 档强制开 |
| `readerFallback` | false | 抓取失败时把 URL 交给 reader 服务取纯文本（默认 `https://r.jina.ai`）。默认关，因为会把目标 URL 发给第三方；返回值首行标注「由 reader 抽取，表格与图片已省略」 |
| `readerBaseURL` | `https://r.jina.ai` | reader 服务基址，必须是 https 公网域名 |

**per-backend 超时上限**：`ddg` / `searxng` 专属上限 `min(8s, backendTimeoutMs)`——不可达后端不再拖住整个扇出尾。
SearXNG 仅在 `thorough`/`deepCoverage` 且未开内部多查询时才翻第 2 页（第 2 页 429/5xx 回退第 1 页并冷却 60s；多实例 failover 始终只取第 1 页）。

### 每后端矩阵（15 个后端）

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

### profile-only 字段（19 个，不在面板）

（另有一个派生诊断 `customBackendErrors`：`customBackends` 校验失败时的输出，只读、不是 Config 字段。）

| 字段 | 为什么不在卡片 |
|---|---|
| `enabledBackends` | 由每后端开关派生；直接写裸列表会绕开开关语义 |
| `searxngBaseURLs` | 多实例轮换：主实例失败时按序尝试、失败实例冷却 10 分钟 |
| `exaBaseURL` / `braveBaseURL` / `tavilyBaseURL` / `serperBaseURL` / `mojeekBaseURL` / `searxngBaseURL` / `deepseekBaseURL` / `anthropicBaseURL` / `openaiBaseURL` / `arkBaseURL` / `firecrawlBaseURL` / `tinyfishBaseURL` / `perplexityBaseURL` | 部署端点覆盖：私有网关、代理或 TLS sidecar。放在 profile 里，卡片就不能把某个后端指到任意主机 |
| `deepseekModel` / `anthropicModel` / `openaiModel` / `arkModel` | 固定模型 id / 推理接入点（`ep-...`），属于部署事实 |

### 平台兼容

- Config 整棵树标记 `meta.volatile`，0.2.0 SettingsForms 才能生成完整表单；表单文案来自每个字段的 `meta.description`。
- `engines.node >= 20.3`（`AbortSignal.any` 需求，Node 18/20.0–20.2 首次搜索即 `TypeError`）。
- 缓存/历史目录用 `os.homedir()` 兜底而非 `process.env.HOME`（Windows 上 HOME 通常未设，会静默变成相对路径）。

## 选可用的后端 | Choosing backends that work from your egress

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

## Design | 设计

- **One provider pin, no ambiguity**: `registeredSearchProvider({id:"unified"})` plus `searchProvider: unified` (Install) means the seam never chooses between this provider and the host's DeepSeek search providers; `search()` caps `maxResults` itself.
- **`Promise.allSettled` fan-out**: every enabled + available backend fires concurrently; a single backend failure is demoted to a soft `null` so the rest still contribute — only when ALL fail does the provider throw `WEB_PROVIDER_ERROR`.
- **Per-backend abort demotion**: a single backend aborting becomes soft-null; the provider only rethrows `WEB_ABORTED` when the caller's own `AbortSignal` fires.
- **Dedup strategies**: `url` keeps the historical URL-key merge with cross-backend field fill-in; `url+title` additionally collapses same-story syndicated mirrors (title Jaccard >= 0.9, CJK-aware tokenizer) while still enriching the kept entry.
- **Deterministic rerank (optional)**: query-term overlap scoring (title x3 / snippet x2 / URL x1); stable ties preserve fan-out priority — same input always yields the same order.
- **Honest timeouts**: each backend runs under an internal abort controller merged into the caller signal; when only the internal timer fires, the failure is reclassified as WEB_PROVIDER_ERROR ("backend <id> timed out") instead of being masked as a user cancellation.
- **Concurrency & Timeout Control**: `concurrency` (default 6) limits simultaneous calls; `backendTimeoutMs` (default 24s) caps each backend.
- **Streamable-http MCP, custom client**: `lib/util/mcp-client.js` implements both an `initialize → notifications/initialized → tools/call` session flow (`Mcp-Session-Id` header caching, `MCP-Protocol-Version`) and a stateless single `tools/call`. Exa, Parallel and Firecrawl use the stateless form (`skipInitialize`); TinyFish uses the session flow when a key is configured. No dependency on the full MCP SDK.
- **Host-logger diagnostics**: each backend routes request/outcome through lib/util/log.js to the host logger (ctx.logger), best-effort and never thrown - deliberately NOT session events: the session event vocabulary is a closed set third-party plugins must not extend (an unknown envelope type makes the whole session log unreadable).

## Architecture | 架构

```
lib/
  index.js                 # name/inject/Config/resolveOptions/apply — settings, provider, fetch provider, routes
  provider.js              # UnifiedSearchProvider — fan-out, abort demotion, dedup, truncate, concurrency, timeout, breaker
  web-fetch.js             # unified-fetch provider (web_fetch through the egress transport, optional reader fallback)
  settings-api.js          # fenced /api/unified-search/settings bridge for the browser card
  inspect-api.js           # POST /api/unified-search/mcp-inspect: tool list + derived field mapping
  health.js                # read-only GET /api/unified-search/health (no probing, no credentials)
  history.js               # append-only ring + GET /api/websearch/history + POST /api/websearch/history/clear
  trust.js                 # request trust fence (host admission when present, structural replica otherwise)
  cache.js                 # disk cache (keying, TTL, ring, atomic write)
  breaker.js               # per-backend circuit breaker (pure functions)
  rrf.js                   # reciprocal-rank fusion for multi-query
  multiquery.js            # query-splitting heuristics (gated, deliberately conservative)
  prompting.js             # result formatting / guidance text shared by the two guidance sections
  research-guidance.js     # always-on prompt section (follows the intervention tier)
  research-skill.js        # on-demand `websearch-deep-research` runtime skill
  client.js                # bundled React settings card (generated artifact; edited only for card fields/i18n)
  util/
    egress-fetch.js        # transport: NO_PROXY / host-proxy map / proxy / optional TLS forwarder / direct
    mcp-client.js          # streamable-http MCP client (initialize + tools/call + session cache)
    abort.js               # abort classification helpers
    base-url.js            # endpoint validation
    describe-error.js      # stable short error descriptions
    failure-label.js       # quota / rate-limit / keyless-rejection classification
    filters.js             # date & language filter mapping
    log.js                 # recordBackendRequest/Outcome → host logger (never session events)
    namespace.js           # singleton scoping helpers
    rank.js                # deterministic rerank
    redact.js              # credential-shaped text redaction
    time.js                # recency windows
    public-host.js         # which destinations may be handed to a third party
    web-error.js           # WebError helpers (status/retryAfter/rateLimited/quota)
  custom/
    mcp.js                 # config-declared MCP backends (explicit endpoint or host connector)
    inspect.js             # endpoint discovery: tools, handshake mode, result mapping
    text.js                # labeled-text record lists (Exa/TinyFish-shaped servers)
    fetch.js               # an MCP fetch tool as a web_fetch extraction source
  backends/
    exa.js parallel.js ddg.js searxng.js firecrawl.js tinyfish.js   # MCP / scrape / meta
    brave.js tavily.js serper.js mojeek.js perplexity.js            # REST search APIs
    anthropic-like.js      # shared: DeepSeek + Anthropic (Messages API + web_search_20250305)
    openai.js ark.js       # Responses API + web_search (url_citation parsing)
tests/
  custom-mcp.test.js custom-mcp-tools.test.js   # custom backend contract + endpoint discovery
  up-parse.test.js                    # per-backend pure parsers
  keyed-backends-fakes.test.js        # vendor-contract fakes for keyed REST backends
  endpoint-defaults.test.js           # Config default == module endpoint (Mojeek 404 class)
  mcp-rate-limit.test.js              # hosted-MCP limits: structured flags, key handling, labels
  anthropic-like-fakes.test.js        # DeepSeek/Anthropic request + error mapping
  health-route.test.js history-route.test.js plugin-wiring.test.js  # HTTP surfaces + effect wiring
  up-egress-fetch.test.js             # proxy / host map / forwarder / native passthrough
  config-coverage.test.js docs-consistency.test.js    # config and README gates
```

## Test | 测试

```bash
node --test tests/*.test.js        # 单元 + 契约 + 路由 + 门禁
node --test tests/up-health.test.mjs
npm run test:coverage              # 覆盖率下限（lib/ 实测值）
```

每个版本的用例数与结果记录在 `CHANGELOG.md` 与 `docs/releases/<version>.md`（由 `tests/docs-consistency.test.js` 校验版本一致），
README 不再写死计数——写死的数字一定会过期。

所有测试都是**离线**的：本地 fake server / stub fetch，不需要 Key、不需要网络、不接触宿主进程。

### Test-only dependencies

The six `@deepseek-ai/*` packages under `node_modules/` are test-only symlinks
into the running Harness checkout. They are not shipped and are gitignored. A
runtime switch moves the checkout and leaves absolute links dangling, which
makes `node --test` fail with `ERR_MODULE_NOT_FOUND`. Rebuild them from the
live service before running the suite:

```bash
bash tests/relink-test-deps.sh              # derives the scope from dsh-web.service MainPID
find node_modules/@deepseek-ai -xtype l     # expect no output
node --test tests/*.test.js
```

## 权威依据与取舍 | Authoritative sources & design trade-offs

缓存 / 熔断 / 原子写 / 多查询 / 超时 / 历史隐私的依据与刻意取舍（含查证过的反例）：

1. **熔断器（Circuit Breaker）**：出处 Michael T. Nygard《Release It!》(Pragmatic Bookshelf, 2007) 与 Microsoft Azure Architecture Center「Circuit Breaker pattern」https://learn.microsoft.com/en-us/azure/architecture/patterns/circuit-breaker 。经典状态机是 Closed → Open → Half-Open（半开态放行少量探测请求）。**本插件刻意省略半开态**：冷却到期即视为 Closed（下一次真实搜索就是探测），失败则立即重新开窗——因为这里的"请求"是一次多后端扇出中的单个后端调用，探测请求必然真实发生且失败成本只是一次软降级，无需额外探测计数器；同时保留 fail-open 兜底（全部冷却时放行），比经典模式更保守。
2. **缓存失效（TTL-only vs 事件驱动）**：Cloudflare「Retention vs Freshness (TTL)」https://developers.cloudflare.com/cache/concepts/retention-vs-freshness/ 与「Revalidation」https://developers.cloudflare.com/cache/concepts/revalidation/ 。搜索结果没有可靠的原站变更信号可订阅（网页索引持续变化），事件驱动失效无锚点；TTL-only + 把 TTL 做成设置项（默认 900s）+ key 纳入后端组合，是"可接受的最终一致性"。取舍：900s 内索引更新不可见——对搜索场景可接受，且用户可调低。
3. **原子写（tmp + renameSync）**：POSIX 上 rename(2) 原子替换（Node 文档：newPath 已存在时覆盖）；Windows 上 libuv 将 fs.rename 映射为 MoveFileExW(MOVEFILE_REPLACE_EXISTING)（libuv#283 https://github.com/joyent/libuv/issues/283 ，LWN 讨论 https://lwn.net/Articles/682988/ 指出 MS 文档不承诺该调用的原子性）。**结论：POSIX 双端原子；Windows 实践上等价但官方文档不背书**——因此本插件在写入端额外做了兜底：读端永远校验 JSON 完整性、坏条目按 miss 处理并删除，即使 Windows 上出现半写状态也不会返回坏数据。
4b. **查全查多**：Tavily Search API（`search_depth: advanced` 2 credits、`max_results` 0-20、`include_answer`、topic=news 时间加权）https://docs.tavily.com/api-reference/endpoint/search ；Exa Search API（type 分类检索、category 枚举、livecrawl；注意 2026 版 coding-agent 指南声明 neural 为 legacy 术语、且告诫勿臆造 category 值；2.13.1 起插件已停止注入 category——MCP tools/list 未声明该参数）https://exa.ai/docs/reference/search-api-guide-for-coding-agents 与 https://github.com/exa-labs/openapi-spec/blob/master/exa-openapi-spec.yaml ；SearXNG Search API（`categories` 逗号多类目、`language`）https://docs.searxng.org/dev/search_api.html ；Brave Search API（`freshness`、`result_filter`，本轮仅调研未接线）https://api-dashboard.search.brave.com/app/documentation 。多查询融合：RRF 出自 Cormack et al. 2009，RAG-Fusion 实现 https://github.com/Raudaschl/rag-fusion ；HyDE https://arxiv.org/abs/2212.10496 ；**门控依据** arXiv:2404.01037（盲目多查询劣化）——因此 multiQuery 默认关、启发式从严、原查询全权重参与。
4c. **per-backend 超时**：不可达主机的 TCP 连接失败不受应用层超时保护，只能靠 abort 计时器兜底；ddg（HTML 抓取）与 SearXNG（公共实例无 SLA）是拖尾主力，8s 上限取「P50 成功延迟的一个数量级」。
4d. **搜索历史隐私**：Article 29 Working Party 意见书 WP148 https://ec.europa.eu/justice/article-29/documentation/opinion-recommendation/files/2008/wp148_en.pdf 认定查询日志（query + 时间 + 来源标识）属个人数据；EFF 六条自保建议 https://w2.eff.org/Privacy/search/searchtips.pdf 的第一条是"别在搜索词里放 PII"——说明 query 天然可能携带 PII（人名、账号、地址）。本插件的取舍：历史只存 {query, time, resultCount, backendsOk/Total}（无 IP、无 cookie、无结果 URL）、环形 50 条自动滚动即短保留、本机存储不出网、提供 historyEnabled 开关与 POST clear 端点。**未做 query 脱敏**：脱敏会破坏"查看最近搜了什么"的核心用途，且本机单用户场景下该数据本就在 DSH 会话日志里存在；若未来历史跨设备同步，脱敏/加密是上线前置条件。

## License | 许可

MIT © 2026 240xu

# 189 — Exa 的"429"从哪来、Mojeek 的 404 为什么没被测到，以及 README 的十处漂移（2.42.0）

起因是一个看似简单的问题：遥测行一直是 `exa ✗1030ms (rate-limited (HTTP 429))`。
追下去发现三件事：状态码是**编造**的、Mojeek 的修复被 Config 默认值**抵消**、README 有十处与代码矛盾。

## 1. Exa：不是 HTTP 429，也不是"一直"

### 实测

| 探测（直连，与线上服务同一出口） | 结果 |
|---|---|
| 第 1 次 `POST https://mcp.exa.ai/mcp` `tools/call web_search_exa` | **HTTP 200**；body `result._meta["ai.exa/rateLimited"]=true`、`result.isError=true` |
| 之后 4 次（间隔 3s） | 全部 200，返回真实结果 |
| 之后 8 次连发 | 全部 200，返回真实结果 |
| 走 `172.30.66.1:1091` 的那次（当时直连被限） | 200，返回真实结果 |
| 线上两次 `web_search` 遥测 | `exa ✓830ms/8`、`exa ✓929ms/8` |

被限时的原文：

```json
{"result":{"_meta":{"ai.exa/rateLimited":true},
 "content":[{"type":"text","text":"You've hit Exa's free MCP rate limit …"}],
 "isError":true}}
```

上游 `exa-labs/exa-mcp-server/api/mcp.ts`：

- 限额按**客户端 IP** 计（`x-vercel-forwarded-for` / 对端地址）；
- 认证优先级 `x-api-key` > OAuth JWT > `Authorization: Bearer` > `?exaApiKey=` > `EXA_API_KEY` 环境变量。

⇒ 间歇、按出口 IP 计；换出口或加 Key 都能缓解。

### 错误出在哪

1. `lib/backends/exa.js` 只看 `result.isError`，把 `_meta` 的结构化信号丢掉，抛成通用 `WEB_PROVIDER_ERROR`；
2. `lib/util/failure-label.js` 的兜底正则把文案里的 `rate limit` 猜成 `rate-limited (HTTP 429)`。

结果：一个从未发送过 429 的响应，在遥测里带着 429；且用户无法区分"等一会"与"必须配 Key"。

### 修法

- `exaRateLimited(result)` 读 `_meta["ai.exa/rateLimited"] === true`（严格布尔），命中即抛
  `WebError(message, RATE_LIMIT_CODE)` 并挂 `err.rateLimited = true`（HarnessError 只接受 `cause`，其余字段构造后挂）；
- `failureLabel(id, raw, diag)` 增加第三个参数：真 429（消息里 `HTTP 429`/`Too Many Requests`，或记录到的
  `status === 429`）→ `rate-limited (HTTP 429)`；只有结构化 `rateLimited` → `rate-limited (free tier)`；
  纯文案兜底不再打印状态码；
- 新增 `exaApiKeyEnv`（默认 `EXA_API_KEY`，**optional**）+ `exaBaseURL`；有 Key 时以 `x-api-key` 头发送
  （不进 URL、不进 `recordRequest`）；无 Key 行为不变。

## 2. Mojeek：模块常量对了，但运行时永远拿不到

`lib/index.js`：

```js
DEFAULT_BASE_URLS.mojeek = "https://api.mojeek.com/v1/search";   // ← 旧
resolveOptions(): backends[id].baseURL = config[`${id}BaseURL`] ?? DEFAULT_BASE_URLS[id];
```

`lib/backends/mojeek.js` 里 2.40.0 已改成 `https://api.mojeek.com/search`，但它只在
`options.baseURL === undefined` 时才用——而 `resolveOptions()` 永远给 baseURL 赋值。于是正确常量成了死代码。

端点存在性实测（无 Key）：

```
https://api.mojeek.com/search?q=test&fmt=json     → 403   （端点存在，需要 Key）
https://api.mojeek.com/v1/search?q=test&fmt=json  → 404
```

⇒ 任何配了 Mojeek Key 的用户都会 404。

### 为什么老测试没抓到

`tests/keyed-backends-fakes.test.js` 的 `options()` 显式传 `baseURL: <fake server>`；"默认端点"那条只断言模块常量。
两条路径都不经过 Config 默认值。

### 修法

- `DEFAULT_BASE_URLS.mojeek` → `/search`；
- 新增 `tests/endpoint-defaults.test.js`：Config 默认值 == `DEFAULT_BASE_URLS` == 模块端点常量
  （固定端点 10 个要求相等；`anthropic-like`/`openai`/`ark` 要求前缀 + 模块拼 `/messages`/`/responses`），
  并加一条 stub-fetch 行为断言：不带显式 baseURL 时请求打到文档端点、Key 只在查询参数里、记录中无 Key。

## 3. Firecrawl：免 Key 墙换了文案

线上实测（`enableFirecrawl: true`，无 Key）：

```
HTTP 200 + isError: true
"You've reached Firecrawl's daily limit without an account. Sign up free for 1,000 credits a month: …"
```

`keylessRejected()` 只认旧文案 `Anonymous keyless access is unavailable` → 每次搜索都被当成普通故障计入熔断，
聚合失败分支也不会给出"加 Key"的提示。修法：并入 `daily limit without an account`（仍是确定性短语，不用宽泛的 quota/anonymous）。

## 4. README 的十处漂移

| # | 原来写的 | 实际 |
|---|---|---|
| 1 | Mojeek "改走 Authorization 头，不再出现在 URL 中" | 2.40.0 已按厂商契约：`api_key` 查询参数，**不发送** Authorization |
| 2 | "26 个开关/参数（共 60 个配置字段）" | 74 个字段（卡片 27 + 每后端家族 28 + profile-only 19） |
| 3 | "当前 329/329 pass" | 494 |
| 4 | "241/241"、"v2.7.0 起共 76+ tests" | 与 3 互相矛盾 |
| 5 | 架构树列 `tests/parse.test.js`、`tests/provider.test.js` | 两个文件都不存在 |
| 6 | 架构树缺 `web-fetch.js`/`settings-api.js`/`health.js`/`history.js`/`trust.js`/`cache.js`/`breaker.js`/`util/egress-fetch.js` 等 | 磁盘上有 |
| 7 | 无出网通道章节 | 2.41.0 的 `DSH_EGRESS_HOST_PROXY` 在 README 中 0 次提及 |
| 8 | API Key 表 9 行 | Config 有 13 个 `*ApiKeyEnv`（缺 Exa/Firecrawl/TinyFish/Perplexity） |
| 9 | 引用 `docs/real-call-2.8.0.md` | 文件不存在 |
| 10 | 8 个 "What's new in v2.x" 段落 + 两段 2.8.2/2.8.3 发布记录 | 项目在 2.42，历史内容与 CHANGELOG 重复 |

## 5. 门禁（防复发）

`tests/docs-consistency.test.js`（8 条）：

1. 每个 Config 字段都在 Settings 章节出现；
2. README 的"卡片 N 个 / profile-only M 个"等于 `tests/lib/config-accounting.js` 算出的值（与
   `config-coverage` 共用同一份算术，避免两套逻辑漂移）；
3. 版本三处一致：`package.json` == README 安装示例 == CHANGELOG 最新标题 == `docs/releases/<v>.md` 存在；
4. 架构树与 `lib/**/*.js` 双向一致，且不再引用不存在的测试文件；
5. README 不得出现硬编码测试计数；
6. 不得声称 Mojeek 用 Authorization 头（同时断言模块源码里是 `api_key` 查询参数）；
7. 后端数量词（fifteen/十五）== `Object.keys(BACKENDS).length`；
8. `examples/cordis.patch.yml` 两条 seam 都在、无 `github:` 安装提示、无 v2.0.3 标记。

## 6. 覆盖率与用例

| 文件 | 之前（2.41.1） | 现在（2.42.0） |
|---|---|---|
| `lib/backends/anthropic-like.js` | 54.89 % 行 | 96.24 % |
| `lib/health.js` | 73.72 % | 100.00 % |
| `lib/history.js` | 77.95 % | 96.92 % |
| `lib/index.js` | 90.35 % | 96.65 % |
| 全部（排除 scripts/webcheck/eval/tests/client） | 85.24 / 76.94 / 77.25 | 91.75 / 77.98 / 83.33 |

用例 434 → 494（+60），`npm run test:coverage` 落地下限 90/77/82（行/分支/函数）。

## 7. 可复现命令

```bash
node --test tests/endpoint-defaults.test.js   # Mojeek 默认端点
node --test tests/mcp-rate-limit.test.js      # Exa 结构化限流 + Key + 标签矩阵
node --test tests/anthropic-like-fakes.test.js # deepseek/anthropic 请求与错误映射
node --test tests/health-route.test.js tests/history-route.test.js tests/plugin-wiring.test.js
node --test tests/docs-consistency.test.js    # README 门禁
npm run test:coverage                         # 覆盖率下限
curl -s -o /dev/null -w '%{http_code}\n' https://api.mojeek.com/search?q=test&fmt=json   # 403
curl -s -o /dev/null -w '%{http_code}\n' https://api.mojeek.com/v1/search?q=test&fmt=json # 404
```

---

## 8. 独立复核（第二个 DSH 实例）与 2.42.1 修正

2.42.0 发布后，用另一个 `dsh --profile headless` 实例（独立上下文、只读约束）对工作树做了复核。
它跑了全套测试、覆盖率、门禁可证伪性实验与发布一致性检查，报告 1×P1、4×P2、3×P3，全部已修：

| 严重度 | 发现 | 复现 | 修法 |
|---|---|---|---|
| P1 | 发布说明头部写 494/494，正文两处写 485，CHANGELOG 也写 485 | `grep -n "485\|494" CHANGELOG.md docs/releases/2.42.0.md` | 统一为 494；新增门禁"发布说明与 CHANGELOG 的当前计数必须一致" |
| P2 | README profile-only 表说 19 个、实际列 20 个，且 `customBackendErrors` 不是 Config 字段 | `node --input-type=module -e "import {accounting,KEYS} from './tests/lib/config-accounting.js'; …"` | 移出表格改脚注；门禁加反向检查 |
| P2 | 门禁只能证伪 27/19 两个数字；`47/28/74` 改成任意值都通过；架构树"多列"方向失效 | 在 `/tmp` 副本改 `47→46`、加裸 `ghost.js` → 均 exit 0 | 五个数字全部解析断言；架构树双向比对 |
| P2 | `package.json.description` 写 13 个后端（漏 Ark/Perplexity），与注册表 15 个矛盾 | `node -p "require('./package.json').description"` | 改为 15 并补齐枚举；门禁同时校验 npm 描述 |
| P2 | git 跟踪了 `node_modules` 符号链接，fresh clone 悬空 | `git ls-tree HEAD node_modules` → `120000 blob` | `git rm --cached node_modules` + `.gitignore` 加无尾斜杠条目 |
| P3 | `exaApiKeyEnv` 描述说"留空"，但 `.min(1)` 拒绝空值 | `Config({exaApiKeyEnv:''})` 报错 | 改为"不配置该凭证即走匿名层" |
| P3 | Exa 限流提示硬编码 `EXA_API_KEY` | 自定义 `apiKeyEnv` 后提示仍指旧名 | 提示使用 `resolveOptions` 传入的实际凭据名 |
| P3 | README 声称对 Exa/Parallel/Firecrawl/TinyFish 都走 initialize 握手 | `grep -n skipInitialize lib/backends/*.js` | 改为分别说明两种模式 |

复核者明确未验证的三项（本文如实保留）：10 次连续全绿、`g5/refresh.sh` 字节一致、Exa 上游
`x-api-key` 优先级（厂商契约）与真实 Key 端到端（本机无 Key）。

修完后的数字：496/496（+2 条门禁断言）、覆盖率 91.76/77.99/83.33（下限 90/77/82）。

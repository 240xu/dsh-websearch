/**
 * dsh-websearch: unified web search provider for the DSH web seam (ctx.web).
 * Registers ONE provider under id "unified" that fans out to multiple backends
 * concurrently and merges (URL-deduped) results. Keyless backends (Exa, Parallel,
 * DuckDuckGo, SearXNG) give zero-config search; key-gated backends (DeepSeek/
 * Anthropic/OpenAI/Ark/Brave/Tavily/Serper/Mojeek) activate when their API key
 * is stored via the credentials service or the launching environment.
 *
 * @module dsh-websearch
 */
import z from "@deepseek-ai/schemastery";
import { credentialRef } from "@deepseek-ai/dsh-credentials";
// NOTE (2026-09-12, dsh 0.1.5 compat): installSettingsSection +
// settingsNamespace were removed from @deepseek-ai/dsh-settings in the 0.1.5
// line (only SettingsProvider/SettingsConflictError/redactSecrets remain).
// Settings sections are now installed through the `settings` service, as the
// stock plugins do (see dsh-permission-presets). NAMESPACE was always the
// plain string "unified-search". No import needed anymore.
import { launchEnvironmentOf } from "@deepseek-ai/dsh-launch-environment";
import { WebError } from "@deepseek-ai/dsh-web";
import { findPluginRow } from "./util/namespace.js";


// Import all backends
import { exaBackend } from "./backends/exa.js";
import { parallelBackend } from "./backends/parallel.js";
import { ddgBackend } from "./backends/ddg.js";
import {
  deepseekBackend,
  anthropicBackend,
} from "./backends/anthropic-like.js";
import { openaiBackend } from "./backends/openai.js";
import { arkBackend } from "./backends/ark.js";
import { braveBackend } from "./backends/brave.js";
import { tavilyBackend } from "./backends/tavily.js";
import { serperBackend } from "./backends/serper.js";
import { searxngBackend } from "./backends/searxng.js";
import { mojeekBackend } from "./backends/mojeek.js";
// OpenCode v2 keyless MCP backends.
import { firecrawlBackend } from "./backends/firecrawl.js";
import { tinyfishBackend } from "./backends/tinyfish.js";
import { perplexityBackend } from "./backends/perplexity.js";
import { deepseekApiBackend, createDeepseekFetchExtractor, DEEPSEEK_API_SEARCH_PATH } from "./backends/deepseek-api.js";
import { authorizeDeepSeek } from "./util/deepseek-auth.js";
import { normalizeCustomBackends, createCustomMcpBackend, invalidEndpointReason, staticHeaders } from "./custom/mcp.js";
import { buildMcpFetchers } from "./custom/fetch.js";
import { endpointDnsReason } from "./util/endpoint-dns.js";
import { createEgressFetchProvider } from "./web-fetch.js";
import { createResearchGuidanceSection } from "./research-guidance.js";
import { registerResearchSkill } from "./research-skill.js";
import { createUnifiedSearchProvider, getLatestBackendHealth } from "./provider.js";
import { registerHealthRoute } from "./health.js";
import { createSearchCache, CACHE_DEFAULTS } from "./cache.js";
import { createHistoryStore, registerHistoryRoutes, HISTORY_MAX_ENTRIES } from "./history.js";
import { resolveStorePaths } from "./store-paths.js";
import { registerSettingsRoutes } from "./settings-api.js";
import { registerInspectRoute } from "./inspect-api.js";
import { BREAKER_DEFAULTS } from "./breaker.js";
import os from "node:os";
import path from "node:path";

/** Cordis plugin name used by loader diagnostics. */
export const name = "unified-search";
/** The web seam this provider registers into. */
export const inject = ["web"];

/** Settings namespace key. */
const NAMESPACE = "unified-search";

/** Full backend registry. Order = default fan-out priority. */
/** Backend registry keyed by id. Exported for `tests/docs-consistency.test.js`, which
 *  checks that the README's backend count matches what the plugin actually registers. */
export const BACKENDS = {
  exa: exaBackend,
  parallel: parallelBackend,
  ddg: ddgBackend,
  searxng: searxngBackend,
  brave: braveBackend,
  tavily: tavilyBackend,
  serper: serperBackend,
  mojeek: mojeekBackend,
  deepseek: deepseekBackend,
  anthropic: anthropicBackend,
  openai: openaiBackend,
  ark: arkBackend,
  // Appended last so default fan-out order is unchanged.
  // Both are opt-in (not in DEFAULT_ENABLED): their keyless tiers are metered
  // and Firecrawl's exact daily ceiling is not published by the vendor.
  firecrawl: firecrawlBackend,
  tinyfish: tinyfishBackend,
  perplexity: perplexityBackend,
  // DeepSeek's own direct Search API. Appended last for the same reason as the
  // two above: default fan-out order must not shift.
  deepseekApi: deepseekApiBackend,
};

/** All backend ids in registry order. */
const ALL_BACKENDS = Object.keys(BACKENDS);

/** Backends enabled by default (keyless only). */
// Firecrawl/TinyFish are intentionally absent here — enable them
// explicitly via the Settings toggles once their keyless quotas are reviewed.
const DEFAULT_ENABLED = ["exa", "parallel", "ddg", "searxng"];

/**
 * Environment-variable names each key-gated backend reads.
 * Exported for `tests/endpoint-defaults.test.js`, which keeps this table and
 * the Config field defaults from drifting apart.
 */
export const DEFAULT_KEY_ENV = {
  deepseek: "DEEPSEEK_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  ark: "ARK_API_KEY",
  brave: "BRAVE_API_KEY",
  tavily: "TAVILY_API_KEY",
  serper: "SERPER_API_KEY",
  mojeek: "MOJEEK_API_KEY",
  // Optional keys; keyless works without them.
  // Exa's anonymous MCP tier is limited per client IP; a key raises the ceiling.
  exa: "EXA_API_KEY",
  firecrawl: "FIRECRAWL_API_KEY",
  tinyfish: "TINYFISH_API_KEY",
  perplexity: "PERPLEXITY_API_KEY",
  // Optional: only sent to self-hosted instances that require a token.
  searxng: "SEARXNG_API_KEY",
};

/** Backends whose key only raises the hosted tier's limits, not a prerequisite. */
const OPTIONAL_KEY_IDS = new Set(["searxng", "exa", "firecrawl", "tinyfish"]);
/** Metered, opt-in backends surfaced separately in the card. */
const METERED_IDS = new Set(["firecrawl", "tinyfish", "deepseekApi"]);
/**
 * Toggles whose Config field is not `enable<Capitalized id>`.
 *
 * `deepseekApiEnabled` governs two capabilities — the billed Search API backend
 * and the Fetch API extraction source — so naming it after the backend would
 * describe only half of what it does. The fan-out still has to read it, or the
 * switch silently enables nothing.
 */
const ENABLE_FIELD_OVERRIDES = { deepseekApi: "deepseekApiEnabled" };

/**
 * Default base URLs. Exported for `tests/endpoint-defaults.test.js`: the
 * provider feeds this table to backends that have no `${id}BaseURL` field, so
 * a stale entry here wins over a backend module's own endpoint constant.
 */
export const DEFAULT_BASE_URLS = {
  exa: "https://mcp.exa.ai/mcp",
  parallel: "https://search.parallel.ai/mcp",
  ddg: "https://html.duckduckgo.com/html/",
  searxng: "https://searx.be",
  brave: "https://api.search.brave.com/res/v1/web/search",
  tavily: "https://api.tavily.com/search",
  serper: "https://google.serper.dev/search",
  // Mojeek documents `GET /search`; `/v1/search` answers 404.
  mojeek: "https://api.mojeek.com/search",
  deepseek: "https://api.deepseek.com/anthropic/v1",
  anthropic: "https://api.anthropic.com/v1",
  openai: "https://api.openai.com/v1",
  ark: "https://ark.cn-beijing.volces.com/api/v3",
  // OpenCode v2 source endpoints; overridable via the
  // matching *BaseURL settings so a TLS-fingerprint sidecar can be pointed at.
  firecrawl: "https://mcp.firecrawl.dev/v2/mcp",
  tinyfish: "https://agent.tinyfish.ai/mcp",
  perplexity: "https://api.perplexity.ai/search",
  deepseekApi: "https://api.deepseek.com/v1/tools",
};

/** Env var that overrides the default backend sweep order / enabled set. */
const ENABLED_ENV = "DSH_UNIFIED_SEARCH_BACKENDS";

/** Default models for model-carrying backends. */
const DEFAULT_MODELS = {
  deepseek: "deepseek-v4-flash",
  anthropic: "claude-sonnet-4-6",
  openai: "gpt-4o",
  ark: "doubao-seed-2.1-pro",
};

/**
 * GUI-friendly labels for each backend (shown in the Settings panel).
 */
const DEFAULT_LABELS = {
  exa: "Exa (MCP, 免费无 Key)",
  parallel: "Parallel (MCP, 免费无 Key)",
  ddg: "DuckDuckGo (HTML 抓取, 兜底)",
  searxng: "SearXNG (元搜索, 免费无 Key)",
  brave: "Brave Search (独立索引, 2000/月免费)",
  tavily: "Tavily (AI 专用, 含答案摘要)",
  serper: "Serper.dev (Google 抓取, 2500/月免费)",
  mojeek: "Mojeek (独立索引, 1000/天免费)",
  deepseek: "DeepSeek (原生 web_search, 需 Key)",
  anthropic: "Anthropic (Claude 原生 web_search, 需 Key)",
  openai: "OpenAI (Responses API web_search, 需 Key)",
  ark: "火山方舟 Ark (Responses API web_search, 需 Key)",
  // Labels surfaced in the Settings panel; the keyless tier is rate limited,
  // which is why both toggles default to off.
  firecrawl: "Firecrawl (MCP, keyless with quota, off by default)",
  tinyfish: "TinyFish (MCP, keyless 30/min and 50/day, off by default)",
  perplexity: "Perplexity Search (ranked pages, API key required)",
  deepseekApi: "DeepSeek Search API (直连聚合, 按次计费, 需账号或 Key)",
};

/**
 * Settings schema — flat, GUI-friendly. Every object property is optional by
 * default in schemastery; defaults are supplied via .default(). API keys are
 * credential-refs (env-var names), which the Settings UI renders as a
 * credential selector / secret field.
 */
export const Config = z.object({
  // Global
  intervention: z.union(["official", "balanced", "thorough"]).default("balanced")
    .description("搜索介入程度【策略】：official=只做官方 provider 该做的（原样查询、不加结果头/遥测、沿用工具的条数上限）；balanced=确定性去噪 + 去重/遥测（默认）；thorough=额外启用相关性重排与深度覆盖（内部多查询仍是独立开关，默认关）"),
  numResults: z.number().step(1).min(1).max(100).default(10)
    .description("每次搜索返回的最大结果数（1-100；Exa/Firecrawl 可达 100，Brave/Tavily/Serper/Mojeek 每次最多 20；official 沿用宿主上限）"),
  concurrency: z.number().step(1).min(1).max(10).default(6)
    .description("同时并发的后端数量"),
  backendTimeoutMs: z.number().step(1000).min(1000).max(120000).default(24000)
    .description("单后端最大等待时间（毫秒），同时是整次搜索的总预算（多查询变体共享）；ddg/searxng 另受 8s 专属上限约束"),

  // Model-facing strategy guidance (prompt section), not result shaping:
  // see lib/research-guidance.js. Off by default so installing the plugin never
  // adds prompt text on its own.
  researchGuidance: z.boolean().default(true)
    .description("调研策略提示（跟随档位）：official 档不注入；balanced 档注入标准调研指引（查询预算、后续轮次、web_fetch 全文）；thorough 档注入深度调研剧本（拆子问题、并行子代理、MCP 工具、引用校验与置信度/缺口）。关闭则完全不注入"),
  // v2.1 result shaping
  recency: z.union(["any", "day", "week", "month", "year"]).default("any")
    .description("时间范围过滤（映射到各后端原生参数；any=不过滤）"),
  language: z.string().default("")
    .description("搜索语言（如 en、zh-CN；留空用各后端默认）"),
  safeSearch: z.boolean().default(true)
    .description("安全搜索（SearXNG / Brave 支持开关，其余后端忽略）"),
  includeDomains: z.string().default("")
    .description("只约束 OpenAI/Anthropic/Ark 原生后端的允许域名（逗号/空格分隔，最多 20 个）；其余后端不支持，合并结果仍可能来自其他域名"),
  excludeDomains: z.string().default("")
    .description("排除这些域名（逗号/空格分隔，最多 20 个）；OpenAI/Anthropic/Ark 均只发一个列表（include 优先）"),
  dedupStrategy: z.union(["url", "url+title"]).default("url")
    .description("去重策略：url 仅按链接；url+title 额外合并同标题的转载镜像"),
  rerank: z.boolean().default(false)
    .description("按查询词相关性重排序（确定性、并列时保持合并顺序）；official 档强制关，thorough 档强制开"),
  resultTelemetry: z.boolean().default(true)
    .description("在搜索结果尾部附一行后端健康遥测（状态+耗时），模型可据此自诊断；official 档强制关"),
  resultHeader: z.boolean().default(true)
    .description("在结果 answer 前附引用/来源提示；官方 tool 已自带同类提示，official 档始终关闭"),

  // v2.7.0 disk cache / circuit breaker / search history
  // W1 (fe-ui review): labels speak user language with a group prefix
  // (【缓存】/【熔断】/【历史】) instead of camelCase keys; units are
  // spelled out (秒 / 毫秒) and grouping follows the field order below.
  cacheEnabled: z.boolean().default(true)
    .description("启用搜索结果缓存【缓存】：相同查询+过滤+条数在有效期内直接命中，不再请求后端"),
  cacheTtl: z.number().step(30).min(0).max(86400).default(900)
    .description("结果缓存有效期【缓存】（单位：秒）：默认 900；0 = 不读不写结果缓存（no-store）。搜索历史是独立存储，由 historyEnabled 控制"),
  // Optional text extraction for formats web_fetch cannot decode (PDF and other
  // binaries). Off by default: enabling it sends the target URL to a third-party
  // reader service.
  readerFallback: z.boolean().default(false)
    .description("PDF/二进制页面与 JS 空壳页的文本兜底【抓取】：开启后 web_fetch 遇到无法解码的格式、或 HTML 解码后正文不足 200 字符（整页由 JavaScript 渲染）时，会把 URL 交给 reader 服务取纯文本；默认关（会把目标 URL 发给第三方）"),
  readerBaseURL: z.string().default("https://r.jina.ai")
    .description("reader 服务地址【抓取】：reader 兜底使用的基础地址，默认 https://r.jina.ai；必须是 https 公网域名"),
  // Time-sensitive queries ("latest X", "price", "today") must not replay a
  // result from the previous cache window; 0 disables caching for them.
  timeSensitiveCacheTtl: z.number().step(30).min(0).max(86400).default(300)
    .description("时间敏感查询（latest/newest/today/价格/汇率/天气 等）的缓存有效期（秒，步长 30）；到期后重新搜索。0 = 这类查询完全不缓存。普通查询仍用 cacheTtl"),
  breakerEnabled: z.boolean().default(true)
    .description("后端熔断器【熔断】：连续失败达阈值后暂停该后端一段时间；全部暂停时自动放行，不会让搜索更差"),
  breakerThreshold: z.number().step(1).min(1).max(20).default(BREAKER_DEFAULTS.threshold)
    .description("熔断阈值【熔断】：连续失败多少次后触发（默认 3 次）"),
  breakerCooldownMs: z.number().step(1000).min(0).max(3600000).default(BREAKER_DEFAULTS.cooldownMs)
    .description("熔断冷却时长【熔断】（单位：毫秒）：默认 60000；0 关闭按阈值的冷却，带 Retry-After 的 429 仍按该窗口冷却"),
  historyEnabled: z.boolean().default(true)
    .description("记录搜索历史【历史】：只追加，最多 50 条；可在设置 → 搜索 中查看与清空"),

  // v2.8.0 查全查多
  multiQueryEnabled: z.boolean().default(false)
    .description("多查询融合【查全】：复杂查询（长度>60 或含 vs/and/比较/对比/和）自动派生 2-3 个子查询（无分隔符时仅原查询），各扇出后用加权 RRF(k=60) 融合；official 档强制关；默认关"),
  deepCoverage: z.boolean().default(false)
    .description("深度覆盖【查全】：每后端请求条数上调 50% 再全局去重截断，牺牲带宽换覆盖面；Tavily 自动切 advanced 深度，SearXNG 扩展多类目；official 档强制关，thorough 档强制开；默认关"),

  // Enable toggles (one per backend)
  enableExa: z.boolean().default(true).description(DEFAULT_LABELS.exa),
  enableParallel: z.boolean().default(true).description(DEFAULT_LABELS.parallel),
  enableDdg: z.boolean().default(true).description(DEFAULT_LABELS.ddg),
  enableSearxng: z.boolean().default(true).description(DEFAULT_LABELS.searxng),
  enableBrave: z.boolean().default(false).description(DEFAULT_LABELS.brave),
  enableTavily: z.boolean().default(false).description(DEFAULT_LABELS.tavily),
  enableSerper: z.boolean().default(false).description(DEFAULT_LABELS.serper),
  enableMojeek: z.boolean().default(false).description(DEFAULT_LABELS.mojeek),
  enableDeepseek: z.boolean().default(false).description(DEFAULT_LABELS.deepseek),
  enableAnthropic: z.boolean().default(false).description(DEFAULT_LABELS.anthropic),
  enableOpenai: z.boolean().default(false).description(DEFAULT_LABELS.openai),
  enableArk: z.boolean().default(false).description(DEFAULT_LABELS.ark),
  // Opt-in by default; see DEFAULT_ENABLED comment.
  enableFirecrawl: z.boolean().default(false).description(DEFAULT_LABELS.firecrawl),
  enableTinyfish: z.boolean().default(false).description(DEFAULT_LABELS.tinyfish),
  enablePerplexity: z.boolean().default(false).description(DEFAULT_LABELS.perplexity),
  // Off by default: every call is billed, and a deployment that never opted in
  // must not start paying because it upgraded.
  deepseekApiEnabled: z.boolean().default(false).description(DEFAULT_LABELS.deepseekApi),

  // Credential refs (env-var names; secrets live in the credentials service)
  braveApiKeyEnv: z.string().role("credential-ref").pattern(/^[A-Za-z_][A-Za-z0-9_]*$/).min(1).default(DEFAULT_KEY_ENV.brave)
    .description("Brave API Key 的凭证引用（填环境变量名，实际密钥存凭证库）"),
  tavilyApiKeyEnv: z.string().role("credential-ref").pattern(/^[A-Za-z_][A-Za-z0-9_]*$/).min(1).default(DEFAULT_KEY_ENV.tavily)
    .description("Tavily API Key 的凭证引用（填环境变量名，实际密钥存凭证库）"),
  serperApiKeyEnv: z.string().role("credential-ref").pattern(/^[A-Za-z_][A-Za-z0-9_]*$/).min(1).default(DEFAULT_KEY_ENV.serper)
    .description("Serper API Key 的凭证引用（填环境变量名，实际密钥存凭证库）"),
  mojeekApiKeyEnv: z.string().role("credential-ref").pattern(/^[A-Za-z_][A-Za-z0-9_]*$/).min(1).default(DEFAULT_KEY_ENV.mojeek)
    .description("Mojeek API Key 的凭证引用（填环境变量名，实际密钥存凭证库）"),
  deepseekApiKeyEnv: z.string().role("credential-ref").pattern(/^[A-Za-z_][A-Za-z0-9_]*$/).min(1).default(DEFAULT_KEY_ENV.deepseek)
    .description("Deepseek API Key 的凭证引用（填环境变量名，实际密钥存凭证库）"),
  anthropicApiKeyEnv: z.string().role("credential-ref").pattern(/^[A-Za-z_][A-Za-z0-9_]*$/).min(1).default(DEFAULT_KEY_ENV.anthropic)
    .description("Anthropic API Key 的凭证引用（填环境变量名，实际密钥存凭证库）"),
  openaiApiKeyEnv: z.string().role("credential-ref").pattern(/^[A-Za-z_][A-Za-z0-9_]*$/).min(1).default(DEFAULT_KEY_ENV.openai)
    .description("Openai API Key 的凭证引用（填环境变量名，实际密钥存凭证库）"),
  arkApiKeyEnv: z.string().role("credential-ref").pattern(/^[A-Za-z_][A-Za-z0-9_]*$/).min(1).default(DEFAULT_KEY_ENV.ark)
    .description("火山方舟 API Key 的凭证引用（填环境变量名，实际密钥存凭证库）"),
  searxngApiKeyEnv: z.string().role("credential-ref").pattern(/^[A-Za-z_][A-Za-z0-9_]*$/).min(1).default("SEARXNG_API_KEY")
    .description("SearXNG 私有实例的 API Key 凭证引用（公共实例留空）"),
  // Optional: both backends work keyless. Supplying a key only raises the
  // hosted tier's limits (and for TinyFish activates the session handshake).
  exaApiKeyEnv: z.string().role("credential-ref").pattern(/^[A-Za-z_][A-Za-z0-9_]*$/).min(1).default(DEFAULT_KEY_ENV.exa)
    .description("Exa 可选的凭证引用（不配置该凭证即走匿名免费层，受共享出口 IP 限额；配置后限流按你的账号计）"),
  firecrawlApiKeyEnv: z.string().role("credential-ref").pattern(/^[A-Za-z_][A-Za-z0-9_]*$/).min(1).default(DEFAULT_KEY_ENV.firecrawl)
    .description("Firecrawl API key credential reference (optional; blank uses the hosted keyless tier)"),
  tinyfishApiKeyEnv: z.string().role("credential-ref").pattern(/^[A-Za-z_][A-Za-z0-9_]*$/).min(1).default(DEFAULT_KEY_ENV.tinyfish)
    .description("TinyFish API key credential reference (optional; blank uses keyless mode)"),
  perplexityApiKeyEnv: z.string().role("credential-ref").pattern(/^[A-Za-z_][A-Za-z0-9_]*$/).min(1).default(DEFAULT_KEY_ENV.perplexity)
    .description("Perplexity Search API key credential reference"),

  // Base URLs (defaults from built-in registry)
  exaBaseURL: z.string().default(DEFAULT_BASE_URLS.exa)
    .description("Exa MCP 端点（默认官方；指向自建/代理实例时改此项）"),
  braveBaseURL: z.string().default(DEFAULT_BASE_URLS.brave)
    .description("Brave API 端点（默认官方；自托管/代理实例改此项）"),
  tavilyBaseURL: z.string().default(DEFAULT_BASE_URLS.tavily)
    .description("Tavily API 端点（默认官方；自托管/代理实例改此项）"),
  serperBaseURL: z.string().default(DEFAULT_BASE_URLS.serper)
    .description("Serper.dev API 端点（默认官方；自托管/代理实例改此项）"),
  mojeekBaseURL: z.string().default(DEFAULT_BASE_URLS.mojeek)
    .description("Mojeek API 端点（默认官方；自托管/代理实例改此项）"),
  searxngBaseURL: z.string().default(DEFAULT_BASE_URLS.searxng)
    .description("SearXNG API 端点（默认官方；自托管/代理实例改此项）"),
  searxngBaseURLs: z.array(z.string()).default([])
    .description("SearXNG 备用实例列表（可选；主实例失败时按序尝试，失败实例冷却 10 分钟）"),
  deepseekBaseURL: z.string().default(DEFAULT_BASE_URLS.deepseek)
    .description("DeepSeek API 端点（默认官方；自托管/代理实例改此项）"),
  anthropicBaseURL: z.string().default(DEFAULT_BASE_URLS.anthropic)
    .description("Anthropic API 端点（默认官方；自托管/代理实例改此项）"),
  openaiBaseURL: z.string().default(DEFAULT_BASE_URLS.openai)
    .description("OpenAI API 端点（默认官方；自托管/代理实例改此项）"),
  arkBaseURL: z.string().default(DEFAULT_BASE_URLS.ark)
    .description("火山方舟 API 端点（平台 Key 用 /api/v3，Agent Plan Key 用 /api/plan/v3）"),
  // resolveOptions() derives `${id}BaseURL` for every id, so these two fields
  // are required for the sidecar/proxy path.
  firecrawlBaseURL: z.string().default(DEFAULT_BASE_URLS.firecrawl)
    .description("Firecrawl MCP endpoint (official v2 by default; may point at a TLS sidecar)"),
  tinyfishBaseURL: z.string().default(DEFAULT_BASE_URLS.tinyfish)
    .description("TinyFish MCP endpoint (official by default; may point at a TLS sidecar)"),
  perplexityBaseURL: z.string().default(DEFAULT_BASE_URLS.perplexity)
    .description("Perplexity Search API 端点（默认官方）"),
  deepseekApiBaseURL: z.string().default(DEFAULT_BASE_URLS.deepseekApi)
    .description("DeepSeek Search / Fetch API 基址（默认 https://api.deepseek.com/v1/tools；路径 /search 与 /fetch 自动拼接）"),

  // Models
  deepseekModel: z.string().default(DEFAULT_MODELS.deepseek)
    .description("DeepSeek 后端使用的模型名"),
  anthropicModel: z.string().default(DEFAULT_MODELS.anthropic)
    .description("Anthropic 后端使用的模型名"),
  openaiModel: z.string().default(DEFAULT_MODELS.openai)
    .description("OpenAI 后端使用的模型名"),
  arkModel: z.string().default(DEFAULT_MODELS.ark)
    .description("火山方舟后端使用的模型名或推理接入点 ID（ep-...）"),
  tavilySearchDepth: z.union(["basic", "advanced"]).default("basic")
    .description("Tavily 搜索深度"),

  // Config-only custom MCP backends. They do not appear among the built-in
  // toggles; `enabled: true` includes one in the fan-out.
  customBackends: z.array(z.object({
    id: z.string().default(""),
    label: z.string().default(""),
    endpoint: z.string().default(""),
    tool: z.string().default(""),
    authRef: z.string().default(""),
    enabled: z.boolean().default(false),
    stateless: z.boolean().default(false),
    queryArg: z.string().default("query"),
    limitArg: z.string().default("max_results"),
    resultsPath: z.string().default("results"),
    urlField: z.string().default("url"),
    titleField: z.string().default("title"),
    snippetField: z.string().default("snippet"),
    dateField: z.string().default("date"),
    timeoutMs: z.number().default(15000),
  })).default([])
    .description("自定义 MCP 搜索后端（HTTPS + 指定 tool；仅配置启用，不出现在内置开关中）"),

  // Legacy compatibility: explicit enabled-backend list overrides toggles
  enabledBackends: z.array(z.string())
    .description("显式启用后端列表（优先于上方开关；留空则用开关）"),
});

// 0.2.0 SettingsForms adapter (cross-settings-forms.md ruling): the 0.2.0
// settings service auto-generates its form from entry.fiber.runtime.Config —
// but volatileForm (RT dsh-settings lib/index.js:122-138) keeps ONLY fields
// with meta.volatile; a Config without any yields an empty form. Marking the
// top object makes the whole Config the form. Direct meta assignment (not
// .volatile(), which returns a NEW schema and throws on re-wrap) is
// equivalent and idempotent on both the 0.1.5 and 0.2.0 schemastery lines.
Config.meta = { ...Config.meta, volatile: true };

/**
 * Per-field user-language labels (fe-ui W1 remainder): the settings renderer
 * falls back to camelCase keys when no label is present, so attach one to
 * each v2.7 descriptor (meta.label, plus a plain .label for renderers that
 * read the top level). Units live in the label tail (秒 / 毫秒). Whether the
 * host actually renders them is visual-check V5; the schema layer now
 * provides the field regardless.
 */
const FIELD_LABELS = {
  intervention: "搜索介入程度",
  cacheEnabled: "启用搜索结果缓存",
  cacheTtl: "缓存有效期（秒）；0 = 不缓存（no-store）",
  breakerEnabled: "后端熔断器",
  breakerThreshold: "熔断阈值（连续失败次数）",
  breakerCooldownMs: "熔断冷却时长（毫秒）",
  historyEnabled: "记录搜索历史",
};
for (const [key, label] of Object.entries(FIELD_LABELS)) {
  const sch = Config.dict?.[key];
  if (sch) {
    sch.meta = { ...sch.meta, label };
    sch.label = label;
  }
}

/**
 * Project one resolved settings section into the options snapshot the provider
 * serves its NEXT search with. Key resolution: credentialRef -> credentials
 * service -> env.
 */
/** Normalize a comma/space-domain setting into lowercase bare hostnames. */
function normalizeDomainList(raw) {
  if (typeof raw !== "string" || raw.trim() === "") return [];
  const out = [];
  for (const piece of raw.split(/[,，、;；\s]+/)) {
    const item = piece.trim().toLowerCase();
    if (item === "") continue;
    let host = item;
    // A leading wildcard is the natural way to say "this domain and its
    // subdomains"; both providers' filters already match subdomains.
    if (host.startsWith("*.")) host = host.slice(2);
    try {
      const u = new URL(item.includes("://") ? item : "https://" + host);
      host = u.hostname;
    } catch { /* keep the raw token and validate below */ }
    host = host.replace(/^\[|\]$/g, "").replace(/^\*\./, "").replace(/\.$/, "");
    // Hostname only: at least one dot, no empty labels, no bare IPv4/IPv6
    // literals (OpenAI/Anthropic domain filters expect DNS names).
    if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/.test(host)) continue;
    if (!out.includes(host)) out.push(host);
    if (out.length >= 20) break;
  }
  return out;
}

/**
 * Resolve a `customBackends` entry that names a host MCP connector server.
 *
 * The MCP manager publishes its configured `servers` map on its service config
 * (`config.servers` is a volatile accessor, hence `.get()`). Entries created in
 * the host's connector page land exactly there, so a search backend can reuse
 * the endpoint, transport and static headers the operator configured once
 * instead of retyping them.
 *
 * @param {object} ctx - plugin context.
 * @param {string} name - connector server name.
 * @returns {{ ok: true, url: string, headers?: Record<string,string> } | { ok: false, error: string }}
 */
export function resolveHostMcpServer(ctx, name) {
  let servers;
  try {
    const manager = typeof ctx?.get === "function" ? ctx.get("mcpManager") : undefined;
    const accessor = manager?.config?.servers;
    servers = typeof accessor?.get === "function" ? accessor.get() : accessor;
  } catch (err) {
    warnOptional(ctx, "mcpManager lookup", err);
    // Service isolation reports "cannot get property … without inject"; that is
    // this plugin's own wiring fault, not the operator's mistake.
    return { ok: false, error: "the host MCP connector list is not readable from this plugin" };
  }
  if (servers === undefined || servers === null || typeof servers !== "object") {
    return { ok: false, error: "this host exposes no MCP connectors" };
  }
  const entry = servers[name];
  if (entry === undefined || entry === null || typeof entry !== "object") {
    // `config.servers` holds the connectors added from the connector page — the
    // ones an operator can edit and whose URL is therefore readable here. A
    // server contributed by a composition row (this profile registers two that
    // way) exists only in the manager's private registration map, which no
    // service method exposes with its endpoint. Naming that difference beats
    // "not found", because the operator can see the server in the connector
    // list and would otherwise think the name is wrong.
    let registered = false;
    try {
      const manager = typeof ctx?.get === "function" ? ctx.get("mcpManager") : undefined;
      const listed = typeof manager?.list === "function" ? manager.list() : [];
      registered = Array.isArray(listed) && listed.some((view) => view?.name === name);
    } catch (err) {
      warnOptional(ctx, "mcpManager list hint", err);
      // The hint is advisory; failing to read it must not change the error.
    }
    if (registered) {
      return {
        ok: false,
        error: `connector "${name}" is registered by a composition row, and its endpoint is not readable through the connector config — add it from the connector page, or declare an endpoint instead`,
      };
    }
    const known = Object.keys(servers);
    return {
      ok: false,
      error: known.length === 0
        ? `no connector named "${name}": no connector has been added from the connector page yet`
        : `no host MCP connector named "${name}" (configured: ${known.slice(0, 8).join(", ")})`,
    };
  }
  if (entry.transport !== "streamable-http") {
    return { ok: false, error: `connector "${name}" is ${String(entry.transport)}, and a stdio server cannot serve a remote search backend` };
  }
  const url = typeof entry.url === "string" ? entry.url.trim() : "";
  if (url === "") return { ok: false, error: `connector "${name}" has no URL` };
  const reason = invalidEndpointReason(url);
  if (reason !== undefined) return { ok: false, error: `connector "${name}": ${reason}` };
  const checked = staticHeaders(entry.headers);
  if (checked.error !== undefined) return { ok: false, error: `connector "${name}": ${checked.error}` };
  return { ok: true, url, ...(checked.headers === undefined ? {} : { headers: checked.headers }) };
}

/** Standard error names safe to put in a host diagnostic (never the message). */
const SAFE_ERROR_NAMES = new Set([
  "Error", "TypeError", "RangeError", "SyntaxError", "ReferenceError",
  "URIError", "EvalError", "AggregateError",
]);

/** Classify a thrown value without exposing its message or payload. */
function optionalErrorKind(err) {
  if (err !== null && typeof err === "object" && typeof err.name === "string" && SAFE_ERROR_NAMES.has(err.name)) {
    return err.name;
  }
  return typeof err;
}

/**
 * Report one degraded optional host capability to the host logger (or console
 * when no logger is available). The diagnostic carries only the fixed phase
 * and an error classification: host error text and credential values never
 * reach it, and a missing or throwing logger cannot affect the main flow.
 */
function warnOptional(ctx, phase, err) {
  const line = `[websearch:dsh-compat] ${phase} degraded (${optionalErrorKind(err)})`;
  let delivered = false;
  const tryLogger = (logger) => {
    try {
      if (logger !== undefined && logger !== null && typeof logger.warn === "function") {
        logger.warn(line);
        delivered = true;
      }
    } catch {
      delivered = false;
    }
  };
  try {
    tryLogger(ctx?.logger);
  } catch {
    // Accessing ctx.logger can throw on isolated fibers.
  }
  if (!delivered) {
    try {
      if (typeof ctx?.get === "function") tryLogger(ctx.get("logger"));
    } catch {
      // A service-isolated logger lookup is advisory only.
    }
  }
  if (delivered) return;
  try {
    if (typeof console !== "undefined" && typeof console.warn === "function") console.warn(line);
  } catch {
    // Diagnostics must never break the main flow.
  }
}

/** Read one optional host service; a missing or isolated lookup reads as absent. */
function safeGet(ctx, name) {
  try {
    return typeof ctx?.get === "function" ? ctx.get(name) : undefined;
  } catch (err) {
    warnOptional(ctx, `${name} lookup`, err);
    return undefined;
  }
}

/**
 * Resolve one launch-environment value, falling back to process.env only when
 * the launch-environment lookup itself fails (old hosts or isolated fibers).
 */
function ambientValue(ctx, name) {
  try {
    const entry = launchEnvironmentOf(ctx).get(name);
    return entry === undefined ? undefined : entry.value;
  } catch (err) {
    warnOptional(ctx, "launchEnvironment lookup", err);
    return process.env[name];
  }
}

/**
 * Resolve a credential reference: credentials service first, launching
 * environment second. A missing or failing service degrades to the
 * environment instead of aborting the caller.
 */
async function resolveCredentialValue(ctx, ref) {
  const credentials = safeGet(ctx, "credentials");
  if (credentials !== undefined && credentials !== null && typeof credentials.resolve === "function") {
    try {
      return (await credentials.resolve(credentialRef(ref)))?.value;
    } catch (err) {
      warnOptional(ctx, "credentials resolve", err);
      // Fall through to the launching environment.
    }
  }
  const ambient = ambientValue(ctx, ref);
  return ambient !== undefined && ambient.length > 0 ? ambient : undefined;
}

export function resolveOptions(ctx, config) {
  // 1. Determine enabled backends: explicit list > toggles > env > defaults.
  // The four keyless toggles default to true, so the env fallback is reachable
  // only when all toggles are explicitly disabled; see README Known Limitation.
  let enabledBackends = [];

  if (config?.enabledBackends && config.enabledBackends.length > 0) {
    enabledBackends = config.enabledBackends.filter((id) => ALL_BACKENDS.includes(id));
  }

  if (enabledBackends.length === 0) {
    // The Config schema names each backend's toggle `enable<Capitalized id>`,
    // except for the few listed in ENABLE_FIELD_OVERRIDES; deriving the key
    // keeps this in sync with BACKENDS automatically.
    enabledBackends = ALL_BACKENDS.filter((id) => {
      const field = ENABLE_FIELD_OVERRIDES[id] ?? `enable${id.charAt(0).toUpperCase()}${id.slice(1)}`;
      return config?.[field] === true;
    });
  }

  if (enabledBackends.length === 0) {
    const envList = ambientValue(ctx, ENABLED_ENV);
    if (envList && envList.length > 0) {
      enabledBackends = envList
        .split(/[,\s]+/)
        .map((s) => s.trim())
        .filter((s) => ALL_BACKENDS.includes(s));
    }
  }

  if (enabledBackends.length === 0) {
    enabledBackends = [...DEFAULT_ENABLED];
  }
  // Duplicate ids would fan out twice and double quota/latency; dedupe after
  // every selection source (explicit list, toggles, env, defaults).
  enabledBackends = [...new Set(enabledBackends)];

  // 2. Resolve each backend option
  const includeDomains = normalizeDomainList(config?.includeDomains);
  const excludeDomains = normalizeDomainList(config?.excludeDomains);
  // A non-empty setting that normalizes to nothing must not silently disable
  // the restriction; the provider turns this into a clear search error.
  // Ark delegates to the same Responses transport, so its request carries the
  // same domain filters: a malformed setting must fail loudly for it too.
  const domainConsumers = enabledBackends.some((id) => id === "openai" || id === "anthropic" || id === "ark");
  const domainFilterError = domainConsumers && (
    (typeof config?.includeDomains === "string" && config.includeDomains.trim() !== "" && includeDomains.length === 0)
    || (typeof config?.excludeDomains === "string" && config.excludeDomains.trim() !== "" && excludeDomains.length === 0)
  ) ? "domain filter contains no valid hostname" : undefined;
  const backends = {};
  for (const id of ALL_BACKENDS) {
    // One DeepSeek key serves both DeepSeek backends: the Messages search and
    // the direct Search API differ in endpoint and cost, not in credential, so
    // `deepseekApi` reads `deepseekApiKeyEnv` (named after the `deepseek` id)
    // instead of owning a second field with the same value.
    const keyEnvField = id === "deepseekApi" ? "deepseekApiKeyEnv" : `${id}ApiKeyEnv`;
    const keyEnvName = config?.[keyEnvField] ?? DEFAULT_KEY_ENV[id] ?? DEFAULT_KEY_ENV.deepseek;
    const ref = credentialRef(keyEnvName);
    const baseURL = config?.[`${id}BaseURL`] ?? DEFAULT_BASE_URLS[id];

    backends[id] = {
      apiKeyEnv: keyEnvName,
      baseURL,
      model: config?.[`${id}Model`] ?? DEFAULT_MODELS[id],
      ...(id === "tavily" ? { searchDepth: config?.tavilySearchDepth ?? "basic" } : {}),
      ...(id === "searxng" ? {
        baseURLs: Array.isArray(config?.searxngBaseURLs)
          ? config.searxngBaseURLs.filter((u) => typeof u === "string" && u.trim() !== "")
          : [],
      } : {}),
      safeSearch: config?.safeSearch !== false,
      includeDomains,
      excludeDomains,
      label: DEFAULT_LABELS[id] ?? id,
      // `deepseekApi` accepts the signed-in account as well as a key, so it owns
      // no `DEEPSEEK_API_KEY`-shaped table entry; it still never works without
      // some DeepSeek credential.
      requiresKey: id === "deepseekApi" ? true : (DEFAULT_KEY_ENV[id] !== undefined && !OPTIONAL_KEY_IDS.has(id)),
      optionalKey: OPTIONAL_KEY_IDS.has(id),
      metered: METERED_IDS.has(id),
      // DeepSeek's APIs accept an account sign-in as well as a key, and only the
      // host's auth service knows which is present. A callback rather than the
      // whole context: this object is also the cache-key input, and a captured
      // context there would be both unclassifiable and a leak risk.
      deepseekAuthorize: (authorizeRequest) => authorizeDeepSeek(ctx, authorizeRequest),
      resolveApiKey: () => resolveCredentialValue(ctx, ref),
      // Readiness asks the authorization layer, not the credential store:
      // `deepseekApi` is usable with either the account sign-in or a key, and
      // only the host knows which of the two is configured. No network happens
      // here, so this stays the cheap check `ready()` promises.
      ...(id === "deepseekApi" ? {
        credentialAvailable: async () => {
          const auth = await authorizeDeepSeek(ctx, {
            url: `${String(baseURL).replace(/\/+$/, "")}${DEEPSEEK_API_SEARCH_PATH}`,
            apiKeyEnv: keyEnvName,
          });
          return auth !== undefined && auth.missing !== true;
        },
      } : {}),
    };
  }

  // Config-declared MCP backends. A declaration is inert unless enabled; an
  // invalid declaration never replaces a valid built-in backend.
  const customSpec = normalizeCustomBackends(config?.customBackends, {
    resolveServer: (name) => resolveHostMcpServer(ctx, name),
  });
  const customEnabled = [];
  const customBackendFields = {};
  for (const def of customSpec.defs) {
    const ref = def.authRef === "" ? undefined : credentialRef(def.authRef);
    const backend = createCustomMcpBackend(def, {
      checkEndpoint: endpointDnsReason,
      resolveApiKey: () => (ref === undefined ? undefined : resolveCredentialValue(ctx, ref)),
    });
    backends[backend.id] = backend;
    customBackendFields[backend.id] = {
      endpoint: def.endpoint, server: def.server, tool: def.tool, authRef: def.authRef,
      headers: def.headers,
      // These change what web_fetch returns, so they must change its cache key
      // as well; leaving them out would serve a stale body after an edit.
      fetchTool: def.fetchTool, fetchUrlArg: def.fetchUrlArg, fetchUrlArray: def.fetchUrlArray,
      fetchTextPath: def.fetchTextPath, fetchArgs: def.fetchArgs, fetchEnabled: def.fetchEnabled,
      queryArg: def.queryArg, limitArg: def.limitArg, resultsPath: def.resultsPath, format: def.format,
      urlField: def.urlField, titleField: def.titleField,
      snippetField: def.snippetField, dateField: def.dateField,
      timeoutMs: def.timeoutMs, stateless: def.stateless,
    };
    if (def.enabled) customEnabled.push(backend.id);
  }
  if (customEnabled.length > 0) enabledBackends = [...new Set([...enabledBackends, ...customEnabled])];

  const language = typeof config?.language === "string" ? config.language.trim() : "";
  // Coarse intervention preset. `balanced` is the historical default and keeps
  // every field independently configurable; `official` removes provider-level
  // rewriting/presentation so the consumer (dsh-tool-web) owns them; `thorough`
  // opts into the expensive stages. Explicit non-default flags still win under
  // `balanced` only — the presets are authoritative by design.
  const intervention = ["official", "balanced", "thorough"].includes(config?.intervention)
    ? config.intervention
    : "balanced";
  const official = intervention === "official";
  const thorough = intervention === "thorough";
  const filters = {
    recency: typeof config?.recency === "string" && config.recency !== "any" ? config.recency : undefined,
    lang: language.length > 0 ? language : undefined,
  };
  // The one list of values that affect cached results. provider.js flattens
  // this object instead of maintaining a second regex/list of field names.
  const cacheKeyFields = {
    intervention,
    queryShaping: !official,
    // official follows the consumer's maxResults bound; the other tiers keep
    // the user's explicit count (and still never exceed the host cap).
    numResults: official ? undefined : (config?.numResults ?? 10),
    // concurrency changes which backends start before the shared deadline,
    // so two concurrency settings can produce different result sets.
    concurrency: config?.concurrency ?? 6,
    backendTimeoutMs: config?.backendTimeoutMs ?? 24000,
    dedupStrategy: config?.dedupStrategy === "url+title" ? "url+title" : "url",
    rerank: thorough || (!official && config?.rerank === true),
    resultHeader: official ? false : config?.resultHeader !== false,
    resultTelemetry: official ? false : config?.resultTelemetry !== false,
    // v2.8.0 coverage / multiQuery. Internal multi-query stays an explicit
    // opt-in in every tier: the official consumer already lets the model send
    // 1-10 queries per call and merges them round-robin, so a "thorough"
    // preset must not multiply calls invisibly.
    multiQueryEnabled: !official && config?.multiQueryEnabled === true,
    deepCoverage: thorough || (!official && config?.deepCoverage === true),
    includeDomains,
    excludeDomains,
  };
  // Per-backend result-affecting values. Keep this beside backends[] so a new
  // backend option is added once, not in provider.js as well.
  const backendCacheKeyFields = {};
  for (const id of ALL_BACKENDS) {
    const be = backends[id];
    backendCacheKeyFields[id] = {
      apiKeyEnv: be.apiKeyEnv,
      baseURL: be.baseURL,
      model: be.model,
      ...(be.baseURLs !== undefined ? { baseURLs: be.baseURLs } : {}),
      ...(be.searchDepth !== undefined ? { searchDepth: be.searchDepth } : {}),
      safeSearch: be.safeSearch,
      includeDomains: be.includeDomains,
      excludeDomains: be.excludeDomains,
    };
  }
  Object.assign(backendCacheKeyFields, customBackendFields);
  return {
    ...cacheKeyFields,
    // Model-facing prompt text, not a result-shaping value: a toggle must not
    // invalidate the disk cache. Enabled by default, so an omitted value is on
    // and only an explicit `false` silences it.
    researchGuidance: config?.researchGuidance !== false,
    enabledBackends,
    customBackends: customSpec.defs,
    customBackendErrors: customSpec.errors,
    // DeepSeek's billed web APIs are one switch across two capabilities: the
    // Search API is a backend in `backends`, while the Fetch API is an
    // extraction source owned by the fetch provider. That provider resolves
    // these three fields, so they cannot live only in the backend options.
    deepseekApiEnabled: config?.deepseekApiEnabled === true,
    deepseekApiBaseURL: config?.deepseekApiBaseURL ?? DEFAULT_BASE_URLS.deepseekApi,
    deepseekApiKeyEnv: config?.deepseekApiKeyEnv ?? DEFAULT_KEY_ENV.deepseek,
    // v2.7.0 cache / breaker / history
    cacheEnabled: config?.cacheEnabled !== false,
    cacheTtlS: config?.cacheTtl == null ? CACHE_DEFAULTS.ttlMs / 1000 : Math.max(0, Math.floor(Number(config.cacheTtl))),
    readerFallback: config?.readerFallback === true,
    readerBaseURL: typeof config?.readerBaseURL === "string" && config.readerBaseURL.trim() !== ""
      ? config.readerBaseURL.trim()
      : "https://r.jina.ai",
    timeSensitiveCacheTtlS: config?.timeSensitiveCacheTtl == null
      ? 300
      : Math.max(0, Math.floor(Number(config.timeSensitiveCacheTtl) || 0)),
    breakerEnabled: config?.breakerEnabled !== false,
    breakerThreshold: Math.max(1, Math.floor(Number(config?.breakerThreshold) || BREAKER_DEFAULTS.threshold)),
    breakerCooldownMs: config?.breakerCooldownMs != null
      ? Math.max(0, Math.floor(Number(config?.breakerCooldownMs) || 0))  // 0 = disabled
      : BREAKER_DEFAULTS.cooldownMs,
    historyEnabled: config?.historyEnabled !== false,
    domainFilterError,
    filters,
    cacheKeyFields,
    backendCacheKeyFields,
    backends,
    ctx,
  };
}

/**
 * Resolve the plugin's legacy cache root directory (`<home>/cache/websearch`).
 * Pure and exported for compatibility with existing callers/tests; path
 * resolution follows the host home precedence (explicit configured home >
 * non-blank DSH_HOME > os.homedir()/.dsh) through resolveStorePaths.
 * @param {{DSH_HOME?: string, HOME?: string}} env
 * @param {string} [fallbackHome] injected os.homedir() for tests
 */
export function resolveStoreDir(env = process.env, fallbackHome = os.homedir()) {
  return resolveStorePaths(env, fallbackHome).cacheRoot;
}

/**
 * Run an optional capability callback once the requested service exists.
 * A host without inject() or a rejected service lookup is ignored; callback
 * failures are isolated unless the caller asks to propagate them.
 */
function injectOptional(ctx, deps, callback, propagate = false) {
  if (typeof ctx?.inject !== "function") return;
  let entered = false;
  const run = (subCtx) => {
    entered = true;
    if (propagate) return callback(subCtx);
    try {
      return callback(subCtx);
    } catch (err) {
      warnOptional(ctx, `optional ${deps.join("+")}`, err);
      return undefined;
    }
  };
  try {
    ctx.inject(deps, run);
  } catch (err) {
    if (entered && propagate) throw err;
    warnOptional(ctx, `optional ${deps.join("+")} inject`, err);
  }
}

/**
 * Register the unified search provider with ctx.web. Installs a settings
 * section so users can configure enabled backends / numResults / base URLs /
 * model names / credential references in the DSH Settings panel.
 */
export function apply(ctx, config) {
  let current = () => config;
  /** 0.2.x SettingsForms instance, captured for the browser settings bridge. */
  let settingsForms;

  injectOptional(ctx, ["settings"], (settingsCtx) => {
    const settings = settingsCtx?.settings;
    if (typeof settings?.installSection === "function") {
      // 0.1.5 SettingsProvider line: explicit section install (unchanged).
      try {
        settings.installSection(ctx, NAMESPACE, Config, config, {
          setSource: (source) => {
            current = source;
          },
          onChange: () => {},
        });
        return;
      } catch (err) {
        warnOptional(ctx, "settings.installSection", err);
        // The legacy hook exists but rejected its arguments; try the
        // describe/mutate generation below.
      }
    }
    // 0.2.x SettingsForms line: no installSection. The entry-level `config`
    // passed to apply() carries only schema defaults on DSH 0.2.x; the live
    // profile-patch / user values live in the settings service's effective
    // config. Cache that snapshot: settings.describe() rebuilds every profile
    // bundle, so calling it from every readiness/search probe stalls the Host.
    // Refresh when this plugin's settings document changes; keep the old
    // per-call read when the host context cannot emit change events.
    if (typeof settings?.describe === "function" && typeof settings?.mutate === "function") {
      settingsForms = settings;
      const readRow = () => {
        try {
          const row = findPluginRow(settings.describe());
          return (row && row.value) ?? config;
        } catch (err) {
          warnOptional(ctx, "settings.describe", err);
          return config;
        }
      };
      if (typeof ctx?.on === "function") {
        try {
          let cachedValue = config;
          let dirty = true;
          let refreshing = false;
          ctx.on("settings/document-updated", (ns) => {
            if (ns === "dsh-websearch" || ns === "unified-search") dirty = true;
          });
          current = () => {
            if (dirty && !refreshing) {
              refreshing = true;
              try {
                cachedValue = readRow();
              } finally {
                dirty = false;
                refreshing = false;
              }
            }
            return cachedValue;
          };
          return;
        } catch (err) {
          warnOptional(ctx, "settings/document-updated", err);
          // Event subscription unavailable: use the per-call read below.
        }
      }
      current = readRow;
    }
  });

  // The provider's available() and ready() both resolve the same live config
  // snapshot during one readiness check. Reuse the resolved option closures
  // until current() returns a new settings object; credential lookups happen
  // inside those closures when called, so credential changes stay live.
  let lastLiveConfig;
  let lastLiveOptions;
  const liveOptions = () => {
    const liveConfig = current();
    if (liveConfig !== lastLiveConfig || lastLiveOptions === undefined) {
      lastLiveConfig = liveConfig;
      lastLiveOptions = resolveOptions(ctx, liveConfig);
    }
    return lastLiveOptions;
  };

  // Rebuildable disk cache under <home>/cache/websearch/results and durable
  // search history under <home>/storages/websearch. Dirs are created lazily;
  // store failures are reported to the host logger and swallowed so a broken
  // store never breaks a search. DSH_HOME wins when non-blank; otherwise
  // os.homedir()/.dsh (not process.env.HOME, usually unset on Windows).
  const storePaths = resolveStorePaths();
  const searchCache = createSearchCache({
    dir: storePaths.cacheDir,
    ttlMs: () => liveOptions().cacheTtlS * 1000,
    maxEntries: CACHE_DEFAULTS.maxEntries,
  });
  const historyStore = createHistoryStore({
    dir: storePaths.historyDir,
    legacyFile: path.join(storePaths.cacheRoot, "history.json"),
    maxEntries: HISTORY_MAX_ENTRIES,
    onError: (phase, err) => {
      try {
        const logger = ctx?.logger;
        if (typeof logger?.warn !== "function") return;
        const detail = err instanceof Error ? err.message : String(err ?? "");
        logger.warn(`[websearch:history] ${phase} failed: ${detail}`);
      } catch {
        // diagnostics must never break search
      }
    },
  });

  const provider = createUnifiedSearchProvider({
    ctx,
    resolveOptions: liveOptions,
    backends: BACKENDS,
    // The provider only reads and writes through get/set, both of which the
    // store already exposes; wrapping them added nothing but indirection.
    cache: searchCache,
    history: {
      record: (entry) => {
        if (liveOptions().historyEnabled !== true) return;
        historyStore.record(entry);
      },
    },
  });

  ctx.web.registerSearchProvider(provider);

  // The on-demand deep-research playbook ships as a runtime skill, so the
  // always-on prompt section can stay short and the model pays for the full
  // rules only when it loads them.
  injectOptional(ctx, ["skills"], (skillCtx) => {
    registerResearchSkill(skillCtx?.skills);
  });

  // Optional model-facing playbook. `ctx.inject` keeps the plugin loadable on
  // Hosts without the systemPrompt service; the section text is empty while
  // the `researchGuidance` setting is off.
  injectOptional(ctx, ["systemPrompt"], (promptCtx) => {
    const prompt = promptCtx?.systemPrompt;
    if (typeof prompt?.section !== "function") return;
    const orderOf = (name) => {
      try {
        const order = typeof prompt.getSectionOrder === "function" ? prompt.getSectionOrder(name) : undefined;
        return Number.isFinite(order) ? order : 2000;
      } catch (err) {
        warnOptional(ctx, "systemPrompt.getSectionOrder", err);
        return 2000;
      }
    };
    prompt.section(createResearchGuidanceSection(
      () => current()?.researchGuidance === true,
      () => {
        const tier = current()?.intervention;
        return tier === "official" || tier === "thorough" ? tier : "balanced";
      },
      orderOf,
    ));
  });

  // The same plugin also registers a fetch provider through the official
  // `ctx.web.registerFetchProvider` seam. Installing the bundle pins
  // `fetchProvider: unified-fetch` (cordis.patch.yml), so the entry is not
  // just listed: web_fetch runs through this plugin's egress transport.
  // Hosts older than the fetch seam simply skip the registration.
  let registerFetchProvider;
  try {
    registerFetchProvider = typeof ctx.web?.registerFetchProvider === "function" ? ctx.web.registerFetchProvider : undefined;
  } catch (err) {
    warnOptional(ctx, "registerFetchProvider probe", err);
    registerFetchProvider = undefined;
  }
  if (registerFetchProvider !== undefined) {
    try {
      // Reader settings are read per request so a settings change applies without
      // a restart; the provider itself is stateless.
      registerFetchProvider.call(ctx.web, createEgressFetchProvider({
        resolveReader: () => {
          const live = liveOptions();
          return { enabled: live.readerFallback === true, baseURL: live.readerBaseURL };
        },
        // Extraction sources for documents the raw fetch cannot read: PDFs, and
        // pages that only exist after JavaScript runs. Only servers whose
        // declaration names a fetchTool are consulted, so a search-only server
        // keeps working without ever being asked to fetch.
        resolveExtractors: () => {
          const live = liveOptions();
          // Declared MCP fetch tools first (they are the operator's explicit
          // choice), the billed DeepSeek Fetch API last so a free source always
          // gets the first attempt.
          const extractors = buildMcpFetchers(live.customBackends ?? [], {
            checkEndpoint: endpointDnsReason,
            resolveApiKey: (def) => {
              if (typeof def.authRef !== "string" || def.authRef === "") return Promise.resolve(undefined);
              return resolveCredentialValue(ctx, def.authRef);
            },
          });
          if (live.deepseekApiEnabled === true) {
            extractors.push(createDeepseekFetchExtractor(ctx, {
              baseURL: live.deepseekApiBaseURL,
              apiKeyEnv: live.deepseekApiKeyEnv,
            }));
          }
          return extractors;
        },
      }));
    } catch (err) {
      warnOptional(ctx, "registerFetchProvider", err);
      // A host that rejects the optional fetch seam still keeps search + settings.
    }
  }

  // Read-only health route: webServer is an optional, late-mounted host
  // service (same pattern as dsh-chat-import's panel routes). Headless / CI
  // profiles never mount it and the callback simply never runs. The route
  // only reads the settings snapshot + last per-search telemetry — it never
  // probes backends and never touches credential values.
  injectOptional(ctx, ["webServer"], (webCtx) => {
    const ws = webCtx?.webServer;
    if (!ws || typeof ws.register !== "function") return;
    let connectionWarned = false;
    const getConnection = () => {
      try {
        return ctx.get("connection");
      } catch (err) {
        if (!connectionWarned) {
          connectionWarned = true;
          warnOptional(ctx, "connection lookup", err);
        }
        return undefined;
      }
    };
    // Registrations are effects: WebServer.register() returns the disposer
    // removing the route, so hand all of them to the injection fiber. Without
    // this, a plugin reload leaves the old routes registered and the next
    // load throws on duplicate (kind, path).
    const registerAll = () => {
      const disposers = [];
      // Register incrementally: WebServer.register throws on a duplicate
      // (kind, path). If one throws mid-way, roll back the routes already
      // acquired, otherwise the effect exits without a disposer and those
      // routes leak permanently (a later reload then conflicts with them).
      const registers = [
        () => registerHealthRoute(ws, {
          resolveOptions: liveOptions,
          backends: BACKENDS,
          getBackendHealth: getLatestBackendHealth,
          getConnection,
        }),
        // v2.7.0 search history: read-only GET + explicit clear POST.
        // v2.8.0: GET also carries per-backend last-outcome observability.
        () => registerHistoryRoutes(ws, {
          getStore: () => historyStore,
          getBackendHealth: getLatestBackendHealth,
          getConnection,
        }),
        // Endpoint discovery for custom MCP backends: list tools and derive the
        // result mapping before the operator saves a declaration.
        () => registerInspectRoute(ws, {
          getConnection,
          resolveServer: (name) => resolveHostMcpServer(ctx, name),
          checkEndpoint: endpointDnsReason,
          resolveApiKey: (ref) => resolveCredentialValue(ctx, ref),
        }),
        // Settings bridge for the browser card on 0.2.x builds (no legacy
        // settingsScope service). Fenced by the host connection admission;
        // writes land in the volatile config entry above.
        () => registerSettingsRoutes(ws, {
          getSettings: () => settingsForms,
          getConfig: () => Config,
          getConnection,
          // Per-entry validation for values the schema accepts but the provider
          // may still reject (custom backend endpoint rules, domain filters).
          // Without this the card saves successfully and the backend silently
          // never runs.
          getDiagnostics: () => {
            const live = liveOptions();
            return {
              customBackends: live.customBackendErrors ?? [],
              domains: live.domainFilterError ?? null,
            };
          },
        }),
      ];
      try {
        for (const register of registers) disposers.push(...register());
      } catch (err) {
        for (const dispose of disposers.reverse()) {
          try { dispose(); } catch { /* best-effort rollback */ }
        }
        throw err;
      }
      return () => disposers.forEach((dispose) => dispose());
    };
    if (typeof webCtx?.effect === "function") {
      webCtx.effect(registerAll, "unified-search: web routes");
    } else {
      registerAll();
    }
  }, true);
}

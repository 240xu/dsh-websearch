window.__ModuleLoader__.load({
	id: "@240xu/dsh-websearch",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react_jsx_runtime = require("react/jsx-runtime");
		let react = require("react");

		const NS = "websearch.settings";

		const PLUGIN_NS = "unified-search";

		/** Read an optional host service; missing or isolated lookups read as absent. */
		function optionalService(ctx, name) {
			try {
				const direct = ctx?.[name];
				if (direct !== undefined) return direct;
			} catch { /* direct access needs an inject declaration on some hosts */ }
			try {
				return typeof ctx?.get === "function" ? ctx.get(name) : undefined;
			} catch {
				return undefined;
			}
		}

		/** Backend metadata: id, default credential env ref, and localized note key. */
		const BACKENDS = [
			{ id: "exa", keyEnv: "EXA_API_KEY", optionalKey: true, note: "backendExaNote" },
			{ id: "parallel", keyEnv: null, note: "backendParallelNote" },
			{ id: "ddg", keyEnv: null, note: "backendDdgNote" },
			{ id: "searxng", keyEnv: "SEARXNG_API_KEY", optionalKey: true, note: "backendSearxngNote" },
			{ id: "brave", keyEnv: "BRAVE_API_KEY" },
			{ id: "tavily", keyEnv: "TAVILY_API_KEY", note: "backendTavilyNote" },
			{ id: "serper", keyEnv: "SERPER_API_KEY" },
			{ id: "mojeek", keyEnv: "MOJEEK_API_KEY" },
			{ id: "deepseek", keyEnv: "DEEPSEEK_API_KEY" },
			{ id: "anthropic", keyEnv: "ANTHROPIC_API_KEY" },
			{ id: "openai", keyEnv: "OPENAI_API_KEY" },
			{ id: "ark", keyEnv: "ARK_API_KEY" },
			// these two are metered, opt-in backends. They are
			// deliberately NOT in KEYLESS: listing them under "keyless, ready to
			// use" would imply zero cost / zero limits, while the hosted keyless
			// tier is rate limited and its exact ceiling is not published. They
			// still accept an optional key (OPTIONAL_KEYS) to raise limits.
			{ id: "firecrawl", keyEnv: "FIRECRAWL_API_KEY", optionalKey: true, metered: true, note: "backendFirecrawlNote" },
			{ id: "tinyfish", keyEnv: "TINYFISH_API_KEY", optionalKey: true, metered: true, note: "backendTinyfishNote" },
			{ id: "perplexity", keyEnv: "PERPLEXITY_API_KEY" },
		];
		/**
		 * Backends that expose one switch instead of a row of their own.
		 *
		 * `deepseekApi` covers two capabilities (Search API fan-out and Fetch API
		 * extraction) and shares the DeepSeek credential, so it has no separate
		 * key input. It still participates in selection and status counts.
		 */
		const SWITCH_BACKENDS = [{ id: "deepseekApi", field: "deepseekApiEnabled", metered: true }];
		/** Built-in backends the card knows how to count and pin. */
		const KNOWN_IDS = [...BACKENDS.map((b) => b.id), ...SWITCH_BACKENDS.map((b) => b.id)];
		/** Credential references this card owns; foreign invalidation events are ignored. */
		const OWN_KEY_REFS = new Set(BACKENDS.map((b) => b.keyEnv).filter(Boolean));
		// Numeric settings staged as text and coerced on save. Breaker fields
		// belong here too: posting them as strings made the schema reject the
		// whole batch, so the two advanced controls could never be saved.
		const GLOBAL_FIELDS = ["numResults", "concurrency", "backendTimeoutMs", "cacheTtl", "timeSensitiveCacheTtl", "breakerThreshold", "breakerCooldownMs"];
		/** Enum-valued settings (validated client-side, saved as strings). */
		const SELECT_FIELDS = {
			intervention: ["official", "balanced", "thorough"],
			recency: ["any", "day", "week", "month", "year"],
			dedupStrategy: ["url", "url+title"],
			tavilySearchDepth: ["basic", "advanced"],
		};
		/**
		 * Advanced booleans rendered in the advanced grid. `forcedOff` marks the
		 * two the official gear overrides, so the checkbox disables instead of
		 * staging a value the provider would ignore.
		 */
		/** Boolean settings staged as "true"/"false" strings by the selects. */
		const BOOLEAN_FIELDS = ["rerank", "safeSearch", "resultTelemetry", "resultHeader", "cacheEnabled", "researchGuidance", "breakerEnabled", "historyEnabled", "multiQueryEnabled", "deepCoverage", "readerFallback", "deepseekApiEnabled"];
		// resolveOptions forces these under official; a draft left behind would
		// be saved while having no runtime effect, and could block Save with an
		// invalid value the disabled control cannot correct.
		const OFFICIAL_IGNORED_FIELDS = ["numResults", "rerank", "resultTelemetry", "resultHeader"];
		// thorough forces these in lib/index.js resolveOptions; their card
		// controls must not offer a value the provider will ignore.
		const THOROUGH_IGNORED_FIELDS = ["rerank"];
		// split metered, opt-in backends out of the
		// "keyless / ready to use" group. They work without a key but are rate
		// limited and default OFF, so a separate section with an explicit hint
		// prevents the misleading impression of a free unlimited backend.
		const METERED = BACKENDS.filter((b) => b.metered);
		const METERED_TOTAL = METERED.length + SWITCH_BACKENDS.filter((b) => b.metered === true).length;
		const KEYLESS = BACKENDS.filter((b) => (!b.keyEnv || b.optionalKey) && !b.metered);
		const KEYED = BACKENDS.filter((b) => b.keyEnv && !b.optionalKey);
		const OPTIONAL_KEYS = BACKENDS.filter((b) => b.keyEnv && b.optionalKey);

		/** Where the user goes to get/rotate each key. */
		const KEY_URLS = {
			exa: "https://dashboard.exa.ai/api-keys",
			brave: "https://api-dashboard.search.brave.com/app/keys",
			tavily: "https://app.tavily.com/home",
			serper: "https://serper.dev/api-key",
			mojeek: "https://www.mojeek.com/services/search/web-search-api/",
			deepseek: "https://platform.deepseek.com/api_keys",
			anthropic: "https://console.anthropic.com/settings/keys",
			openai: "https://platform.openai.com/api-keys",
			ark: "https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey",
			perplexity: "https://www.perplexity.ai/settings/api",
		};

		const zh = {
			backendExa: "Exa",
			backendExaNote: "MCP · 免费",
			backendParallel: "Parallel",
			backendParallelNote: "MCP · 免费",
			backendDdg: "DDG",
			backendDdgNote: "DuckDuckGo · HTML",
			backendSearxng: "SearXNG",
			backendSearxngNote: "元搜索",
			backendBrave: "Brave Search",
			backendTavily: "Tavily",
			backendTavilyNote: "AI",
			backendSerper: "Serper.dev",
			backendMojeek: "Mojeek",
			backendDeepseek: "DeepSeek",
			backendAnthropic: "Anthropic",
			backendOpenai: "OpenAI",
			backendArk: "火山方舟 Ark",
			backendFirecrawl: "Firecrawl",
			backendFirecrawlNote: "免 Key · 有额度 · 默认关",
			backendTinyfish: "TinyFish",
			backendTinyfishNote: "免 Key · 30/分 · 50/日 · 默认关",
			backendPerplexity: "Perplexity Search",
			nav: "搜索",
			groupFree: "免密钥",
			groupFreeNote: "开箱即用",
			groupKeyed: "需要 API Key",
			// metered/opt-in section copy (zh).
			groupMetered: "计量型",
			groupMeteredNote: "免 Key · 默认关",
			meteredHint: "官方 hosted keyless tier 按 IP/日限额并可能返回 429；启用前请确认额度。填可选 Key 可提升限额。",
			statusEnabled: "已启用后端",
			statusKeys: "已配置密钥",
			// status bar labels for the metered section.
			statusMetered: "计量型",
			statusOffByDefault: "默认关",
			keyMissing: "缺密钥",
			unsavedHint: "有未保存的修改", savedOk: "已保存 ✓",
			title: "统一搜索 (Unified Search)",
			description: "聚合网络搜索：多后端并发 fan-out、URL 去重合并（含默认关的计量型后端）。开关后端、填 API Key、调参数，保存即生效。",
			save: "保存",
			discard: "放弃修改",
			dirty: "有未保存修改",
			saved: "已保存",
			saving: "保存中…",
			failed: "保存失败",
			reset: "重置",
			overridden: "已自定义",
			keyLabel: "{id} API Key",
			getKey: "获取 Key ↗",
			// the switch is immediate, the key needs Save.
			saveModelHint: "后端开关即时生效；密钥与其余字段点「保存」后生效",
			customTitle: "自定义 MCP 后端",
			customHint: "高级配置：JSON 数组，每项包含 id、label、endpoint、tool，可选 authRef、enabled 等。保存后按 config 生效。",
			customInvalid: "自定义后端不是有效的 JSON 数组",
			customDiscover: "探测端点",
			customDiscovering: "探测中…",
			customDiscoverNone: "没有可探测的条目：每项需要 endpoint 或 server",
			customDiscoverInvalid: "请先修正 JSON 再探测",
			customDiscoverDone: "探测结果",
			customDiscoverChanged: "探测期间配置已修改，结果未覆盖你的编辑",
			customDiscoverSkip: "已完整配置",
			customSchemaHint: "仅支持公开 HTTPS MCP 端点；字段说明见 README。此处编辑的是 unified-search 的 customBackends 配置。",
			customEntryInvalid: "自建后端条目无效",
			domainsInvalid: "域名过滤无效",
			keySet: "已配置",
			keyUnset: "未配置",
			keyChecking: "检查中…",
			togglesTitle: "启用后端",
			globalsTitle: "全局参数",
			numResultsLabel: "结果条数",
			concurrencyLabel: "并发数",
			timeoutLabel: "后端超时 (ms)",
			saveFailed: "保存失败",
			conflictHint: "其他端已修改，已重新载入；请再次保存",
			shapingTitle: "结果策略",
			recencyLabel: "时间范围",
			langLabel: "搜索语言",
			safeSearchLabel: "安全搜索",
			dedupLabel: "去重策略",
			rerankLabel: "相关性重排",
			on: "开",
			off: "关",
			recencyAny: "不限",
			recencyDay: "一天内",
			recencyWeek: "一周内",
			recencyMonth: "一月内",
			recencyYear: "一年内",
			dedupUrl: "按链接",
			dedupTitle: "链接 + 标题（合并转载）",
			langPlaceholder: "如 en、zh-CN，留空为默认",
						envProvided: "环境变量提供",			readOnly: "只读，无需填写",			conflict: "设置已在其他端被修改，请重试",			keyFailed: "该 Key 保存失败",
			keyReadFailed: "密钥状态读取失败，请稍后重试",
			keyReadFailedBadge: "读取失败",
			keyWriteRejected: "写入被拒绝",
			keyServiceUnavailable: "凭据服务暂不可用",
			keyEnvShadowed: "该 Key 由环境变量提供，无法在此修改",
			keyPermissionDenied: "没有写入权限",
			keyRateLimited: "请求过于频繁，请稍后重试",
			openSettingsHint: "统一搜索设置位于：设置 → 左侧栏「搜索 / Web Search」",
			telemetryLabel: "结果健康遥测",
			resultHeaderLabel: "结果引用提示头",
			cacheLabel: "结果缓存",
			cacheTtlLabel: "缓存有效期（秒）",
			timeSensitiveCacheTtlLabel: "时效查询缓存（秒）",
			deepseekApiLabel: "DeepSeek 官方搜索 / 抓取 API",
			deepseekApiHint: "把 DeepSeek 的 Search API（/v1/tools/search）并入搜索扇出，并把 Fetch API（/v1/tools/fetch）作为抓取抽取源；需要 DeepSeek 账号登录态或 DEEPSEEK_API_KEY。按次计费，默认关。",
			readerFallbackLabel: "PDF/二进制页面兜底",
			readerFallbackHint: "开启后 web_fetch 遇到无法解码的格式（PDF 等），或 HTML 解码后正文不足 200 字符（整页由 JavaScript 渲染的空壳）时，会把 URL 交给 reader 服务取纯文本；默认关，因为会把目标 URL 发给第三方。",
			readerBaseURLLabel: "reader 服务地址",
			readerBaseURLHint: "默认 https://r.jina.ai；必须是 https 公网域名。",
			advancedTitle: "高级（一般不用改）",
			advancedHint: "这些开关默认已按档位调好；只有排查问题或自建后端时才需要动。",
			breakerEnabledLabel: "熔断器",
			breakerThresholdLabel: "熔断阈值（次）",
			breakerCooldownLabel: "熔断冷却（毫秒）",
			historyEnabledLabel: "搜索历史（诊断用）",
			multiQueryEnabledLabel: "多查询融合（实验）",
			multiQueryHint: "把对比/并列类查询拆成 2-3 个变体再融合；档位 official 会强制关。",
			deepCoverageLabel: "深度覆盖（实验）",
			deepCoverageHint: "对复杂查询追加后台补充查询；档位 official 会强制关。",
			includeDomainsLabel: "只包含这些域名",
			includeDomainsHint: "逗号或空格分隔，最多 20 个；仅 OpenAI/Anthropic/Ark 原生后端生效。",
			excludeDomainsLabel: "排除这些域名",
			excludeDomainsHint: "逗号或空格分隔，最多 20 个；include 优先。",
			tavilySearchDepthLabel: "Tavily 搜索深度",
			tavilyBasic: "basic（快）",
			tavilyAdvanced: "advanced（更全）",
			timeSensitiveCacheTtlHint: "含 latest/newest/today/价格/汇率/天气 等时效词的查询单独用这个有效期（默认 300 秒）；到期即重新搜索，0 = 这类查询完全不缓存。",
			cacheTtlHint: "30 秒的整数倍；0 = 不缓存（no-store）",
			cacheOffHint: "结果缓存关闭时此项不生效。",
			fallbackHint: "全部后端已关闭：搜索将回退到默认免 Key 后端（计量型仍保持关闭）",
			overrideHint: "后端选择由显式 enabledBackends 列表固定，下方开关不生效。",
			overrideBaseHint: "后端选择由 profile 的 enabledBackends 固定；请在原生配置或补丁中修改。",
			clearOverride: "清除覆盖",
			overrideClearing: "清除中…",
			overrideFailed: "清除覆盖失败",
			draftsDropped: "已丢弃 {n} 项在当前档位不生效的修改",
			credentialsReadFailed: "{n} 个密钥状态读取失败",
			refreshFailed: "刷新失败，显示的是上次成功加载的设置",
			retryCredentials: "重新读取",
			legacyBatchHint: "此 Host 不支持批量保存：字段逐个写入，中途失败时前面的字段可能已生效。",
			savePartial: "已保存 {n} 个字段，其余失败",
			invalidFields: "以下字段未通过校验：",
			readOnlyScope: "当前配置只读（可能由宿主锁定）",
			interventionLabel: "结果加工强度",
			interventionOfficial: "官方原样（不加工；也不注入调研指导）",
			interventionBalanced: "平衡（确定性去噪 + 标准调研指引，默认）",
			interventionThorough: "深度（相关性重排 + 更广抓取 + 深度调研剧本：子问题分解/并行子代理）",
			interventionScopeHint: "结果加工影响 provider；调研指导影响模型（official 档不注入）。",
			researchGuidanceLabel: "调研策略提示（跟随档位）",
			researchGuidanceHint: "official 档不注入；balanced 档注入标准调研指引（查询预算、后续轮次、web_fetch 读全文），复杂问题会指向随包 skill；thorough 档注入深度指引并指向 websearch-deep-research skill（按需加载完整剧本：工作量分级、子代理 brief、MCP 路由、引用校验、置信度/缺口）。关闭则完全不注入。",
			interventionOfficialShort: "官方",
			interventionBalancedShort: "平衡",
			interventionThoroughShort: "彻底",
			tierControlled: "受当前介入档控制",
			officialHint: "官方档会覆盖：结果条数、相关性重排、结果健康遥测、引用提示头；同时关闭内部多查询与深度覆盖。这些在你离开 official 前不生效。",
			thoroughHint: "彻底档会强制开启相关性重排与深度覆盖；这里的“相关性重排”控件不生效。",
			unavailable: "设置暂不可用：宿主没有返回配置快照（服务未就绪或路由未挂载）。",
			retry: "重试",
			loading: "载入中…",
			toggleFailed: "开关未生效",
			optionalTitle: "可选 Key（私有实例 / 提升计量型额度）",
		};
		const en = {
			backendExa: "Exa",
			backendExaNote: "MCP · free",
			backendParallel: "Parallel",
			backendParallelNote: "MCP · free",
			backendDdg: "DDG",
			backendDdgNote: "DuckDuckGo · HTML",
			backendSearxng: "SearXNG",
			backendSearxngNote: "meta-search",
			backendBrave: "Brave Search",
			backendTavily: "Tavily",
			backendTavilyNote: "AI",
			backendSerper: "Serper.dev",
			backendMojeek: "Mojeek",
			backendDeepseek: "DeepSeek",
			backendAnthropic: "Anthropic",
			backendOpenai: "OpenAI",
			backendArk: "Volcengine Ark",
			backendFirecrawl: "Firecrawl",
			backendFirecrawlNote: "keyless, metered, off by default",
			backendTinyfish: "TinyFish",
			backendTinyfishNote: "keyless, 30/min · 50/day, off by default",
			nav: "Web Search",
			groupFree: "Keyless",
			groupFreeNote: "ready to use",
			groupKeyed: "Requires API key",
			// metered/opt-in section copy (en).
			groupMetered: "Metered",
			groupMeteredNote: "keyless · off by default",
			meteredHint: "The hosted keyless tier is limited per IP/day and may return 429; check quotas before enabling. An optional API key raises the limits.",
			statusEnabled: "Backends enabled",
			statusKeys: "Keys configured",
			// status bar labels for the metered section.
			statusMetered: "Metered",
			statusOffByDefault: "off by default",
			keyMissing: "key missing",
			unsavedHint: "You have unsaved changes", savedOk: "Saved ✓",
			title: "Unified Search",
			description: "Aggregated web search: multiple backends fan out concurrently, URL-deduped (incl. metered backends that are off by default). Toggle backends, set API keys, tune globals — saves apply immediately.",
			save: "Save",
			discard: "Discard",
			dirty: "Unsaved changes",
			saved: "Saved",
			saving: "Saving…",
			failed: "Save failed",
			reset: "Reset",
			overridden: "customized",
			keyLabel: "{id} API Key",
			getKey: "Get key ↗",
			// the switch is immediate, the key needs Save.
			saveModelHint: "Backend switches apply immediately; keys and every other field apply on Save",
			customTitle: "Custom MCP backends",
			customHint: "Advanced: a JSON array; each item needs id, label, endpoint and tool, with optional authRef, enabled and mappings.",
			customInvalid: "Custom backends must be a valid JSON array",
			customDiscover: "Discover endpoint",
			customDiscovering: "Discovering…",
			customDiscoverNone: "Nothing to discover: each entry needs an endpoint or a server",
			customDiscoverInvalid: "Fix the JSON before discovering",
			customDiscoverDone: "Discovery",
			customDiscoverChanged: "The draft changed during discovery; your edit was kept",
			customDiscoverSkip: "already configured",
			customSchemaHint: "Public HTTPS MCP endpoints only; see README for fields. This edits unified-search customBackends.",
			customEntryInvalid: "Invalid custom backend entry",
			domainsInvalid: "Invalid domain filter",
			backendPerplexity: "Perplexity Search",
			keySet: "configured",
			keyUnset: "not set",
			keyChecking: "Checking…",
			togglesTitle: "Enabled backends",
			globalsTitle: "Global parameters",
			numResultsLabel: "Results",
			concurrencyLabel: "Concurrency",
			timeoutLabel: "Backend timeout (ms)",
			saveFailed: "Save failed",
			conflictHint: "Changed elsewhere — reloaded; press Save again",
			shapingTitle: "Result shaping",
			recencyLabel: "Recency",
			langLabel: "Language",
			safeSearchLabel: "Safe search",
			dedupLabel: "Dedup strategy",
			rerankLabel: "Relevance rerank",
			on: "On",
			off: "Off",
			recencyAny: "Any time",
			recencyDay: "Past day",
			recencyWeek: "Past week",
			recencyMonth: "Past month",
			recencyYear: "Past year",
			dedupUrl: "By URL",
			dedupTitle: "URL + title (merge syndication)",
			langPlaceholder: "e.g. en, zh-CN; blank = backend default",
			envProvided: "provided by env",
			readOnly: "read-only, nothing to fill",
			conflict: "Changed elsewhere - please retry",
			keyFailed: "failed to save this key",
			keyReadFailed: "could not read key status, please retry later",
			keyReadFailedBadge: "read failed",
			keyWriteRejected: "write rejected",
			keyServiceUnavailable: "credentials service unavailable",
			keyEnvShadowed: "this key is provided by the environment and cannot be changed here",
			keyPermissionDenied: "permission denied",
			keyRateLimited: "rate limited, try again later",
			openSettingsHint: "Unified Search settings are in Settings → sidebar \"Web Search\"",
			telemetryLabel: "Result health telemetry",
			resultHeaderLabel: "Citation header",
			cacheLabel: "Result cache",
			cacheTtlLabel: "Cache TTL (s)",
			timeSensitiveCacheTtlLabel: "Fresh-query cache (s)",
			deepseekApiLabel: "DeepSeek official Search / Fetch API",
			deepseekApiHint: "Adds DeepSeek's Search API (/v1/tools/search) to the search fan-out and uses its Fetch API (/v1/tools/fetch) as an extraction source. Needs a DeepSeek account sign-in or DEEPSEEK_API_KEY. Billed per call, off by default.",
			readerFallbackLabel: "PDF/binary fallback",
			readerFallbackHint: "When a page cannot be decoded (PDF and other binaries) or decodes to almost no text (a shell rendered by JavaScript), web_fetch asks a reader service for plain text. Off by default because it sends the target URL to that service.",
			readerBaseURLLabel: "Reader base URL",
			readerBaseURLHint: "Defaults to https://r.jina.ai; must be a public https host.",
			advancedTitle: "Advanced (rarely needed)",
			advancedHint: "The gear already sets these; touch them when diagnosing or wiring your own backends.",
			breakerEnabledLabel: "Circuit breaker",
			breakerThresholdLabel: "Breaker threshold (failures)",
			breakerCooldownLabel: "Breaker cooldown (ms)",
			historyEnabledLabel: "Search history (diagnostics)",
			multiQueryEnabledLabel: "Multi-query fusion (experimental)",
			multiQueryHint: "Splits comparison/list queries into 2-3 variants before fusing; the official gear forces it off.",
			deepCoverageLabel: "Deep coverage (experimental)",
			deepCoverageHint: "Adds background follow-up queries for complex queries; the official gear forces it off.",
			includeDomainsLabel: "Only these domains",
			includeDomainsHint: "Comma or space separated, up to 20; only the OpenAI/Anthropic/Ark native backends honour it.",
			excludeDomainsLabel: "Exclude these domains",
			excludeDomainsHint: "Comma or space separated, up to 20; include wins.",
			tavilySearchDepthLabel: "Tavily search depth",
			tavilyBasic: "basic (fast)",
			tavilyAdvanced: "advanced (broader)",
			timeSensitiveCacheTtlHint: "Queries with recency intent (latest/newest/today/price/exchange rate/weather…) use this shorter TTL (default 300s) so they never replay an older answer; 0 disables caching for them.",
			cacheTtlHint: "Multiple of 30 s; 0 disables the cache (no-store).",
			cacheOffHint: "Ignored while the result cache is off.",
			fallbackHint: "All backends off: search falls back to the default keyless four (metered backends stay off).",
			overrideHint: "Backend selection is pinned by an explicit enabledBackends list; the switches below have no effect.",
			overrideBaseHint: "Backend selection is pinned by enabledBackends in the profile; edit it in the native config or patch.",
			clearOverride: "Clear override",
			overrideClearing: "Clearing…",
			overrideFailed: "Could not clear override",
			draftsDropped: "Discarded {n} edit(s) that do not apply in the current tier",
			credentialsReadFailed: "{n} key status read(s) failed",
			refreshFailed: "Refresh failed; showing the last successfully loaded settings",
			retryCredentials: "Read again",
			legacyBatchHint: "This host has no batch save: fields are written one by one, so earlier fields may apply if a later write fails.",
			savePartial: "{n} field(s) saved before the failure",
			invalidFields: "Fields failed validation:",
			readOnlyScope: "Configuration is read-only (locked by host?)",
			interventionLabel: "Result processing strength",
			interventionOfficial: "Official (no shaping; no research guidance injected)",
			interventionBalanced: "Balanced (deterministic cleanup + standard research guidance, default)",
			interventionThorough: "Thorough (relevance rerank + wider fetch + deep research playbook: sub-questions, parallel subagents)",
			interventionScopeHint: "Result processing affects the provider; research guidance affects the model (silent on official).",
			researchGuidanceLabel: "Research guidance (follows tier)",
			researchGuidanceHint: "Official injects nothing. Balanced injects standard search strategy (query budget, follow-up rounds, web_fetch full text) and points complex questions at the bundled skill. Thorough injects a short pointer to the websearch-deep-research skill (loaded on demand: effort scaling, subagent briefs, MCP routing, citation pass, confidence/gaps). Turn off to inject nothing at any tier.",
			interventionOfficialShort: "Official",
			interventionBalancedShort: "Balanced",
			interventionThoroughShort: "Thorough",
			tierControlled: "Controlled by the current intervention tier",
			officialHint: "Official also overrides Results, Relevance rerank, Result health telemetry and Citation header, and turns off internal multi-query and deep coverage; none of them take effect until you leave official.",
			thoroughHint: "Thorough forces relevance rerank and deep coverage; the Relevance rerank control has no effect in this tier.",
			unavailable: "Settings are unavailable: the host returned no configuration snapshot (service not ready or route not mounted).",
			retry: "Retry",
			loading: "Loading…",
			toggleFailed: "Toggle failed",
			optionalTitle: "Optional keys (private instance / higher metered limits)",
		};

		// The client bundle is the shared Web client surface: DSH Web and DSH
		// Desktop load the same stylesheet, so it stays platform-neutral and
		// relies only on standard media/container queries.
		//#region styles
		const css = `
.wsc-card{display:flex;flex-direction:column;gap:8px;min-width:0;max-width:100%;box-sizing:border-box;container-type:inline-size;container-name:wsc-card;overflow-wrap:anywhere;word-break:break-word}
.wsc-group{display:flex;flex-direction:column;gap:8px;min-width:0}
.wsc-sectionTitle{margin:20px 0 0;font-size:14px;font-weight:500;line-height:20px;color:var(--dsw-alias-label-primary)}
.wsc-sectionHead{display:flex;align-items:baseline;gap:6px;flex-wrap:wrap;margin-top:20px}
.wsc-sectionHead .wsc-sectionTitle{margin-top:0}
.wsc-headingNote{font-size:12px;line-height:20px;font-weight:400;color:var(--dsw-alias-label-secondary)}
.wsc-fieldset{display:flex;flex-direction:column;gap:8px;min-width:0;border:0;margin:0;padding:0}
.wsc-field{display:flex;flex-direction:column;gap:4px;min-width:0}
.wsc-toggleWrap{display:flex;flex-direction:column;gap:4px}
.wsc-toggles{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));grid-template-columns:repeat(auto-fill,minmax(min(100%,210px),1fr));gap:6px;min-width:0}
.wsc-togglesFree,.wsc-togglesMetered{gap:4px}
.wsc-togglesFree{grid-template-columns:repeat(4,minmax(0,1fr))}
.wsc-togglesMetered{grid-template-columns:repeat(2,minmax(0,1fr))}
.wsc-toggle{display:flex;align-items:center;gap:8px;padding:7px 10px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md);cursor:pointer;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);background:0 0;min-width:0;transition:background-color .16s,border-color .16s}
.wsc-toggleBare{padding:0;border:0;border-radius:var(--dsw-radius-sm)}
.wsc-togglesFree .wsc-toggle,.wsc-togglesMetered .wsc-toggle{padding:6px 6px;gap:4px;font-size:12px;line-height:18px;border-radius:var(--dsw-radius-sm)}
.wsc-togglesFree .wsc-toggle input,.wsc-togglesMetered .wsc-toggle input{flex:0 0 auto;margin:0;width:14px;height:14px}
.wsc-togglesFree .wsc-dot,.wsc-togglesMetered .wsc-dot{display:none}
.wsc-togglesFree .wsc-toggle > span,.wsc-togglesMetered .wsc-toggle > span{min-width:0;overflow-wrap:anywhere;word-break:break-word}
@media (hover:hover){.wsc-toggle:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.wsc-toggle input{accent-color:var(--dsw-alias-brand-primary)}
.wsc-toggle:has(input:focus-visible){outline:none;box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary))}
.wsc-toggle input:focus-visible{outline:none}
.wsc-toggle:has(input:disabled){cursor:default;opacity:.6}
@media (hover:hover){.wsc-toggle:has(input:disabled):hover{background:transparent}}
.wsc-json{height:auto;min-height:140px;padding:8px 10px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;line-height:1.5;resize:vertical;white-space:pre;min-width:0;max-width:100%;overflow-wrap:anywhere;word-break:break-word}
.wsc-input,.wsc-keyInput{box-sizing:border-box;height:32px;width:100%;min-width:0;max-width:100%;padding:0 10px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:14px;line-height:22px;font-family:inherit}
select.wsc-input{cursor:pointer;max-width:240px;max-width:min(100%,240px)}
.wsc-input[aria-invalid='true']{border-color:var(--dsw-alias-state-error-primary)}
.wsc-input:focus,.wsc-keyInput:focus{outline:none;border-color:var(--dsw-alias-state-business-primary)}
.wsc-input:focus-visible,.wsc-keyInput:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.wsc-input:disabled,.wsc-keyInput:disabled{opacity:.6;cursor:default}
.wsc-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));grid-template-columns:repeat(auto-fill,minmax(min(100%,240px),1fr));gap:10px;align-items:start;min-width:0}
.wsc-fieldHead{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.wsc-label{font-size:13px;line-height:20px;font-weight:500;color:var(--dsw-alias-label-primary);min-width:0}
.wsc-badge{font-size:11px;line-height:16px;padding:1px 8px;border-radius:var(--dsw-radius-xs);border:.5px solid var(--dsw-alias-border-l3);color:var(--dsw-alias-label-secondary);white-space:nowrap}
.wsc-badgeOn{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-state-success-primary)}
.wsc-hint{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary);margin:0;min-width:0;overflow-wrap:anywhere;word-break:break-word}
.wsc-error{color:var(--dsw-alias-state-error-primary);color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 85%,var(--dsw-alias-label-primary));font-size:12px;line-height:1.5;margin:0;min-width:0;overflow-wrap:anywhere;word-break:break-word}
.wsc-warn{color:var(--dsw-alias-state-warn-label);color:color-mix(in srgb,var(--dsw-alias-state-warn-label) 65%,var(--dsw-alias-label-primary));font-size:12px;line-height:1.5;margin:0;min-width:0;overflow-wrap:anywhere;word-break:break-word}
.wsc-notice{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.wsc-description{font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary);margin:0;min-width:0;overflow-wrap:anywhere;word-break:break-word}
.wsc-stateText{font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary);margin:0;min-width:0;overflow-wrap:anywhere;word-break:break-word}
.wsc-muted{color:var(--dsw-alias-label-secondary)}
.wsc-srOnly{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);clip-path:inset(50%);white-space:nowrap;border:0}
.wsc-keyMissing{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);min-width:0;overflow-wrap:anywhere;word-break:break-word}
.wsc-strip{display:flex;flex-wrap:wrap;align-items:center;row-gap:6px;column-gap:14px;padding:10px 12px;border:0;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-module-platform);box-shadow:var(--dsw-elevation-soft,0 0 0 0.5px var(--dsw-alias-border-l3));font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);min-width:0;max-width:100%;box-sizing:border-box;overflow-wrap:anywhere;word-break:break-word}
.wsc-strip b{font-weight:500}
.wsc-keyCard{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border:0;border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill);box-shadow:var(--dsw-elevation-soft,0 0 0 0.5px var(--dsw-alias-border-l3));min-width:0;max-width:100%;box-sizing:border-box;overflow-wrap:anywhere;word-break:break-word}
.wsc-customSurface{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border:0;border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-bg-module-platform);box-shadow:var(--dsw-elevation-soft,0 0 0 0.5px var(--dsw-alias-border-l3));min-width:0;max-width:100%;box-sizing:border-box;overflow-wrap:anywhere;word-break:break-word}
.wsc-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;min-width:0}
.wsc-live{display:flex;gap:8px;align-items:center;flex-wrap:wrap;min-height:16px;flex:1 1 200px;min-width:0}
.wsc-actions{position:sticky;bottom:0;z-index:1;display:flex;flex-wrap:wrap;row-gap:8px;gap:8px;align-items:center;min-width:0;max-width:100%;box-sizing:border-box;padding:10px 12px calc(10px + env(safe-area-inset-bottom,0px));background:var(--dsw-alias-bg-layer-2);border:0;border-radius:var(--dsw-radius-md);box-shadow:var(--dsw-elevation-panel,0 0 0 0.5px var(--dsw-alias-border-l3));overflow-wrap:anywhere}
.wsc-actions.wsc-actionsStatic{position:static;padding:0;background:transparent;border-radius:0;box-shadow:none}
.wsc-btn{box-sizing:border-box;cursor:pointer;border:none;border-radius:var(--dsw-radius-md);height:36px;padding:0 14px;font-size:14px;line-height:22px;font-family:inherit;background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground);min-width:0;max-width:100%;overflow-wrap:anywhere}
@media (hover:hover){.wsc-btn:hover:not(.wsc-btnGhost):not(:disabled):not([aria-disabled='true']){background:var(--dsw-alias-button-primary-hover)}}
.wsc-btn:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary))}
.wsc-btnGhost{background:0 0;color:var(--dsw-alias-label-primary);border:.5px solid var(--dsw-alias-border-l3)}
@media (hover:hover){.wsc-btnGhost:hover:not(:disabled):not([aria-disabled='true']){background:var(--dsw-alias-interactive-bg-hover-solid);color:var(--dsw-alias-label-primary)}}
.wsc-btnCompact{height:26px;padding:0 8px;font-size:11px;line-height:16px;border-radius:var(--dsw-radius-sm)}
.wsc-btn:disabled,.wsc-btn[aria-disabled='true']{opacity:.4;cursor:default}
.wsc-status{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary);min-width:0;overflow-wrap:anywhere;word-break:break-word}
.wsc-status.wsc-error{color:var(--dsw-alias-state-error-primary);color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 85%,var(--dsw-alias-label-primary))}
.wsc-status.wsc-warn{color:var(--dsw-alias-state-warn-label);color:color-mix(in srgb,var(--dsw-alias-state-warn-label) 65%,var(--dsw-alias-label-primary))}
.wsc-dot{width:8px;height:8px;border-radius:50%;display:inline-block}
.wsc-dotOn{background:var(--dsw-alias-state-success-primary)}
.wsc-dotWarn{background:var(--dsw-alias-state-warn-primary)}
.wsc-dotOff{background:var(--dsw-alias-label-tertiary)}
.wsc-link{color:var(--dsw-alias-link);color:color-mix(in srgb,var(--dsw-alias-link) 90%,var(--dsw-alias-label-primary));text-decoration:none;border-radius:var(--dsw-radius-xs);overflow-wrap:anywhere}
@media (hover:hover){.wsc-link:hover{text-decoration:underline}}
.wsc-link:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.wsc-linkCompact{font-size:11px;line-height:16px}
.wsc-card fieldset[disabled] .wsc-toggle{opacity:.6;cursor:default}
@media (hover:hover){.wsc-card fieldset[disabled] .wsc-toggle:hover{background:transparent}}
.wsc-slider{position:relative;grid-column:1/-1;display:flex;flex-direction:column;gap:2px;padding:4px 0 2px;min-width:0;max-width:100%;--wsc-progress:50%}
.wsc-sliderTrack{position:relative;height:8px;border-radius:999px;corner-shape:round;background:var(--dsw-alias-border-l3)}
.wsc-sliderFill{position:absolute;inset:0 auto 0 0;width:var(--wsc-progress);border-radius:inherit;background:var(--dsw-alias-state-business-primary);transition:width .12s}
.wsc-sliderThumb{position:absolute;top:50%;left:clamp(9px,var(--wsc-progress),calc(100% - 9px));width:18px;height:18px;border:1px solid var(--dsw-alias-state-business-primary);border-radius:50%;corner-shape:round;background:var(--dsw-alias-switch-thumb);transform:translate(-50%,-50%);pointer-events:none;box-shadow:0 0 0 2px var(--dsw-alias-bg-layer-2);transition:left .12s}
.wsc-sliderTicks{position:relative;height:4px;margin-top:3px}
.wsc-sliderTick{position:absolute;top:0;left:var(--wsc-tick-left);width:4px;height:4px;border-radius:50%;corner-shape:round;background:var(--dsw-alias-label-tertiary);transform:translateX(-50%)}
.wsc-slider[data-index="1"] .wsc-sliderTick:nth-child(1),.wsc-slider[data-index="1"] .wsc-sliderTick:nth-child(2),.wsc-slider[data-index="2"] .wsc-sliderTick:nth-child(1),.wsc-slider[data-index="2"] .wsc-sliderTick:nth-child(2),.wsc-slider[data-index="2"] .wsc-sliderTick:nth-child(3){background:var(--dsw-alias-state-business-primary)}
.wsc-slider[data-index="0"] .wsc-sliderTick:nth-child(1){background:var(--dsw-alias-state-business-primary)}
.wsc-sliderLabels{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px;margin-top:3px;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary)}
.wsc-sliderLabel{border:0;background:0 0;padding:0;font:inherit;color:inherit;cursor:pointer;overflow-wrap:anywhere;word-break:break-word;min-width:0}
.wsc-slider:has(.wsc-sliderInput:disabled) .wsc-sliderLabel{cursor:default}
@media (hover:hover){.wsc-sliderLabel:not(:disabled):hover{color:var(--dsw-alias-label-primary)}}
.wsc-sliderLabel:nth-child(2){text-align:center}
.wsc-sliderLabel:nth-child(3){text-align:end}
.wsc-slider[data-index="0"] .wsc-sliderLabel:nth-child(1),.wsc-slider[data-index="1"] .wsc-sliderLabel:nth-child(2),.wsc-slider[data-index="2"] .wsc-sliderLabel:nth-child(3){color:var(--dsw-alias-label-primary);font-weight:500}
.wsc-sliderInput{position:absolute;z-index:2;inset:0 0 auto;width:100%;height:24px;margin:0;opacity:0;cursor:pointer}
.wsc-sliderInput:disabled{cursor:default}
.wsc-slider:has(.wsc-sliderInput:focus-visible){outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px;border-radius:var(--dsw-radius-md)}
.wsc-slider:has(.wsc-sliderInput:disabled){opacity:.5}
@container wsc-card (max-width: 420px){.wsc-grid{grid-template-columns:minmax(0,1fr)}.wsc-togglesFree .wsc-toggle,.wsc-togglesMetered .wsc-toggle{padding:5px 4px;gap:3px;font-size:11px}.wsc-togglesFree .wsc-toggle input,.wsc-togglesMetered .wsc-toggle input{width:13px;height:13px}}
@container wsc-card (max-width: 340px){.wsc-togglesFree{grid-template-columns:repeat(2,minmax(0,1fr))}.wsc-togglesFree .wsc-toggle,.wsc-togglesMetered .wsc-toggle{padding:6px 6px;gap:4px;font-size:12px}}
@media (pointer: coarse){
.wsc-toggle{box-sizing:border-box;min-height:44px}
.wsc-btn{height:auto;min-height:44px;padding:0 16px}
.wsc-btnCompact{height:auto;min-height:40px;padding:0 12px}
.wsc-input{height:44px}
.wsc-keyInput{height:44px}
.wsc-sliderLabel{position:relative;z-index:3;min-height:44px;padding:10px 0}
.wsc-sliderInput{height:44px}
}
@media (prefers-reduced-motion: reduce){
.wsc-toggle,.wsc-btn,.wsc-sliderFill,.wsc-sliderThumb,.wsc-card *,.wsc-card *::before,.wsc-card *::after{transition:none!important;animation:none!important;scroll-behavior:auto!important}
}
@media (prefers-contrast: more){
.wsc-toggle:not(.wsc-toggleBare),.wsc-btnGhost,.wsc-badge{border-color:var(--dsw-alias-label-primary)}
.wsc-input:not(:disabled),.wsc-keyInput:not(:disabled){border-color:var(--dsw-alias-label-primary)}
}
@supports not selector(:has(*)){
.wsc-toggle input:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.wsc-toggle input:disabled{opacity:.6;cursor:default}
.wsc-toggle input:disabled~span{opacity:.6}
.wsc-slider:focus-within{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px;border-radius:var(--dsw-radius-md)}
.wsc-card fieldset[disabled] .wsc-slider{opacity:.5}
.wsc-card fieldset[disabled] .wsc-sliderLabel{cursor:default}
}
@media (forced-colors: active){
.wsc-toggle:not(.wsc-toggleBare),.wsc-btn,.wsc-btnGhost,.wsc-input,.wsc-keyInput,.wsc-badge{border:1px solid ButtonText}
.wsc-toggle:focus-within,.wsc-toggle input:focus-visible,.wsc-slider:focus-within,.wsc-btn:focus,.wsc-btn:focus-visible,.wsc-link:focus,.wsc-link:focus-visible,.wsc-input:focus,.wsc-input:focus-visible,.wsc-keyInput:focus,.wsc-keyInput:focus-visible,.wsc-sliderLabel:focus-visible{outline:2px solid Highlight;outline-offset:2px}
.wsc-toggle:has(input:focus-visible),.wsc-slider:has(.wsc-sliderInput:focus-visible){outline:2px solid Highlight;outline-offset:2px}
}
		`;
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=\"dsh-websearch/card\"]") === null) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "@240xu/dsh-websearch";
			tag.dataset.pluginCss = "dsh-websearch/card";
			tag.textContent = css;
			document.head.appendChild(tag);
		}
		//#endregion

		/** Build a snapshot store (same shape as client-runtime's createSnapshotStore). */
		function createStore(initial) {
			let snap = initial;
			const listeners = new Set();
			return {
				getSnapshot: () => snap,
				subscribe: (l) => (listeners.add(l), () => listeners.delete(l)),
				set: (next) => { snap = next; listeners.forEach((l) => l()); },
			};
		}

		// Host errors can carry internal paths and reference names. Only stable,
		// shape-checked codes and field names may cross into card state or UI.
		const SAFE_CODE = /^[a-z][a-z0-9/_-]{0,60}$/i;
		const SAFE_FIELD = /^[A-Za-z][A-Za-z0-9_]{0,60}$/;
		const CONFLICT_CODES = new Set(["SETTINGS_CONFLICT", "settings/conflict", "settings-conflict", "conflict"]);

		/** Keep only a safe, short stable code from a host error envelope. */
		function safeCode(value) {
			return typeof value === "string" && SAFE_CODE.test(value) ? value : undefined;
		}

		/** Keep only a safe settings field name from a host error envelope. */
		function safeFieldName(value) {
			return typeof value === "string" && SAFE_FIELD.test(value) ? value : undefined;
		}

		/** Extract a stable code from a RemoteResult error or a plain response payload. */
		function failureCodeFrom(source, fallback) {
			if (source !== null && typeof source === "object") {
				const error = source.error !== null && typeof source.error === "object" ? source.error : undefined;
				const nested = safeCode(error?.code) ?? safeCode(error?.details?.code);
				if (nested !== undefined) return nested;
				const direct = safeCode(source.code) ?? safeCode(source.details?.code);
				if (direct !== undefined) return direct;
				const reason = safeCode(source.reason);
				if (reason !== undefined) return reason;
			}
			return fallback;
		}

		/** Extract a safe field name from a RemoteResult error or a plain response payload. */
		function failureField(source) {
			if (source === null || typeof source !== "object") return undefined;
			const error = source.error !== null && typeof source.error === "object" ? source.error : undefined;
			return safeFieldName(error?.field)
				?? safeFieldName(error?.details?.field)
				?? safeFieldName(source.field)
				?? safeFieldName(source.details?.field);
		}

		/** Build an Error that keeps safe structured metadata and never host message text. */
		function structuredFailure(source, fallbackCode, status) {
			const code = failureCodeFrom(source, fallbackCode);
			const field = failureField(source);
			const err = new Error(code);
			err.code = code;
			if (field !== undefined) err.field = field;
			if (Number.isInteger(status)) err.status = status;
			return err;
		}

		/** Classify a conflict from its structured code; message matching is legacy fallback only. */
		function isConflictFailure(err) {
			const code = err !== null && typeof err === "object" ? safeCode(err.code) : undefined;
			if (code !== undefined) return CONFLICT_CODES.has(code);
			const message = err !== null && typeof err === "object" && typeof err.message === "string"
				? err.message
				: String(err ?? "");
			return message.includes("SETTINGS_CONFLICT");
		}

		function failureEntry(entry) {
			return typeof entry === "string" ? { reason: entry } : entry;
		}

		/**
		 * Settings bridge for 0.2.x builds where the legacy `settingsScope`
		 * client service is gone: the same snapshot/subscribe/set/unset surface
		 * the card controller expects, backed by this plugin's fenced settings
		 * route. Writes land in the volatile profile entry the host provider
		 * resolves from on the next call -- no second settings store.
		 */
		class SettingsRoutesBridge {
			constructor() {
				this.store = createStore({
					status: "loading",
					writable: false,
					value: undefined,
					base: undefined,
					user: undefined,
					revision: undefined,
					mode: "routes",
					unavailable: false,
					refreshFailed: false,
					reason: undefined,
				});
				// Serialise writes: a queued write must read the revision only
				// when its turn comes, otherwise two concurrent toggles both
				// send revision=0 and the second is rejected as a conflict.
				this.writeQueue = Promise.resolve();
				// A load starts before a write but can land after it; applying
				// that snapshot would roll the UI back and restore a stale
				// revision (the next write is then rejected as a conflict).
				this.loadSeq = 0;
			}

			getSnapshot() { return this.store.getSnapshot(); }
			subscribe(listener) { return this.store.subscribe(listener); }

			accept(payload) {
				if (payload === null || typeof payload !== "object" || payload.ok !== true) {
					// A failed refresh after a good snapshot must not blank the
					// form and hide the user's drafts. Only the first load has no
					// data to keep, so only it becomes the unavailable state.
					const reason = failureCodeFrom(payload, undefined);
					const prev = this.store.getSnapshot();
					const hadSnapshot = prev.status === "ready" && prev.unavailable !== true;
					if (hadSnapshot) {
						this.store.set({
							...prev,
							refreshFailed: true,
							reason: reason ?? "settings-refresh-failed",
						});
						return;
					}
					this.store.set({
						status: "ready",
						writable: false,
						value: {},
						base: undefined,
						user: undefined,
						revision: undefined,
						mode: "routes",
						unavailable: true,
						refreshFailed: false,
						reason: reason ?? "settings-unavailable",
					});
					return;
				}
				if (payload.writable === false) {
					// The host answered with a real snapshot but marked it read-only.
					this.store.set({
						status: "ready",
						writable: false,
						value: payload.value ?? {},
						base: payload.base,
						user: payload.user,
						revision: payload.revision,
						diagnostics: payload.diagnostics,
						mode: "routes",
						unavailable: false,
						refreshFailed: false,
						reason: payload.reason,
					});
					return;
				}
				this.store.set({
					status: "ready",
					writable: true,
					value: payload.value,
					base: payload.base,
					user: payload.user,
					revision: payload.revision,
					diagnostics: payload.diagnostics,
					mode: "routes",
					unavailable: false,
					refreshFailed: false,
					reason: undefined,
				});
			}

			async load() {
				const seq = ++this.loadSeq;
				try {
					const response = await fetch("/api/unified-search/settings", { credentials: "same-origin", headers: { accept: "application/json" } });
					const payload = await response.json().catch(() => undefined);
					if (seq !== this.loadSeq) return;
					this.accept(response.status === 404 ? undefined : payload);
				} catch (_noRoutes) {
					if (seq === this.loadSeq) this.accept(undefined);
				}
			}

			write(ops) {
				const run = () => this.writeNow(ops);
				const result = this.writeQueue.then(run, run);
				this.writeQueue = result.then(() => undefined, () => undefined);
				return result;
			}

			async writeNow(ops) {
				const expectedRevision = this.store.getSnapshot().revision;
				const response = await fetch("/api/unified-search/settings", {
					method: "POST",
					credentials: "same-origin",
					headers: { "content-type": "application/json", accept: "application/json" },
					// eslint-disable-next-line object-shorthand
					body: JSON.stringify(expectedRevision === undefined ? { ops } : { ops, expectedRevision }),
				});
				const payload = await response.json().catch(() => undefined);
				const structuredCode = payload !== null && typeof payload === "object" ? failureCodeFrom(payload, undefined) : undefined;
				const field = payload !== null && typeof payload === "object" ? failureField(payload) : undefined;
				if (response.status === 409 || (structuredCode !== undefined && CONFLICT_CODES.has(structuredCode))) {
					const err = new Error("SETTINGS_CONFLICT");
					err.code = "SETTINGS_CONFLICT";
					if (field !== undefined) err.field = field;
					err.status = response.status;
					throw err;
				}
				if (!response.ok || payload === undefined || payload.ok !== true) {
					const legacyMessage = payload !== null && typeof payload === "object"
						? (typeof payload.error === "string"
							? payload.error
							: typeof payload.error?.message === "string"
								? payload.error.message
								: typeof payload.message === "string" ? payload.message : undefined)
						: undefined;
					const err = new Error(legacyMessage ?? ("settings request failed (" + response.status + ")"));
					if (structuredCode !== undefined) err.code = structuredCode;
					if (field !== undefined) err.field = field;
					err.status = response.status;
					throw err;
				}
				this.loadSeq += 1;
				this.accept(payload);
			}

			set(field, value) { return this.write([{ op: "set", path: [field], value }]); }
			unset(field) { return this.write([{ op: "unset", path: [field] }]); }
			/** One POST for all staged field ops; the route accepts up to 64. */
			setMany(ops) { return this.write(ops); }
		}

		/**
		 * Card state machine: reads the bound settings scope snapshot, stages edits,
		 * writes section fields through scope.set/unset and secrets via credentials.
		 */
		function safeFailureReason(err, fallback = "write-rejected") {
			const code = err !== null && typeof err === "object" && typeof err.code === "string" ? err.code : "";
			return SAFE_CODE.test(code) ? code : fallback;
		}

		class UnifiedSearchCardController {
			constructor(scope, connection, remote) {
				this.scope = scope;
				this.connection = connection;
				this.remote = remote;
				this.staged = new Map();      // field -> { text } | { clear: true }
				this.stagedKeys = new Map();  // envRef -> text
				this.keyState = new Map();    // envRef -> {configured}
				this.saving = false;
				this.failed = false;
				this.conflict = false;
				// A toggle write is independent of Save; its failure must not be
				// cleared only by a later Save, nor persist after a retry succeeds.
				this.toggleFailed = false;
				this.toggleConflict = false;
				this.toggleErrorId = null;
				this.overrideClearing = false;
				this.overrideFailed = false;
				this.legacyBatch = typeof scope.setMany !== "function";
				this.partialApplied = 0;
				this.droppedDrafts = 0;
				this.focusRequest = 0;
				// Per-backend write sequence: a slow failure must not overwrite
				// the result of a newer click for the same toggle.
				this.toggleSeq = new Map();
				// Toggles write immediately. Paint the clicked state while the
				// POST is in flight so the controlled input does not snap back
				// to the old host snapshot; clear it when the newest click settles.
				this.toggleOverrides = new Map();
				this.failedKeys = new Map(); // envRef -> failure reason
				// Credential READ failures, distinct from SAVE failures above.
				// Only a fixed code is stored; raw host errors are never kept.
				this.readErrors = new Map();
				this.failedFields = new Set();
				this.savedAt = 0;
				// Per-ref read sequence: a describe() started before a successful
				// write must not repaint that key as "not configured".
				this.credSeq = new Map();
				this.disposed = false;
				this.store = createStore(this.projection());
				this.unsubscribe = this.scope.subscribe(() => this.republish());
			}

			sectionValue(field) {
				return this.scope.getSnapshot().value?.[field];
			}

			fieldState(field) {
				const staged = this.staged.get(field);
				const current = this.sectionValue(field);
				if (staged === undefined) return { text: current === undefined ? "" : String(current), overridden: false };
				return { text: staged.clear ? "" : staged.text, overridden: !staged.clear };
			}

			/**
			 * Project the controller state into the snapshot the card renders from.
			 * Everything the render layer needs is derived here, so the store never
			 * exposes the raw staging maps.
			 */
			projection() {
				const snap = this.scope.getSnapshot();
				const hasOverride = (layer) => layer !== undefined && layer !== null
					&& Object.hasOwn(layer, "enabledBackends");
				const value = this.toggleOverrides.size === 0
					? (snap.value ?? {})
					: { ...(snap.value ?? {}), ...Object.fromEntries(this.toggleOverrides) };
				return {
					ready: snap.status === "ready",
					writable: snap.writable,
					unavailable: snap.unavailable === true,
					refreshFailed: snap.refreshFailed === true,
					reason: snap.reason,
					revision: snap.revision,
					value,
					// Provider-side validation for values the schema accepts but the
					// backend rules reject; absent on older hosts.
					diagnostics: snap.diagnostics,
					overrideSource: hasOverride(snap.user) ? "user" : hasOverride(snap.base) ? "base" : undefined,
					overrideClearing: this.overrideClearing,
					overrideFailed: this.overrideFailed,
					legacyBatch: this.legacyBatch,
					partialApplied: this.partialApplied,
					droppedDrafts: this.droppedDrafts,
					focusRequest: this.focusRequest,
					keyState: Object.fromEntries(this.keyState),
					stagedKeys: Object.fromEntries([...this.stagedKeys].map(([k, v]) => [k, v.text])),
					stagedCount: this.staged.size + this.stagedKeys.size,
					stagedFieldCount: this.staged.size,
					savedAt: this.savedAt,
					stagedText: (field) => {
						const s = this.staged.get(field);
						return s ? (s.clear ? "" : s.text) : undefined;
					},
					conflict: this.conflict,
					failedKeys: [...this.failedKeys].map(([ref, entry]) => {
						const info = failureEntry(entry);
						return { ref, reason: info.reason, ...(info.field === undefined ? {} : { field: info.field }) };
					}),
					readErrors: [...this.readErrors].map(([ref, entry]) => {
						const info = failureEntry(entry);
						return { ref, reason: info.reason, ...(info.field === undefined ? {} : { field: info.field }) };
					}),
					failedFields: [...this.failedFields],
					saving: this.saving,
					failed: this.failed,
					toggleFailed: this.toggleFailed,
					toggleConflict: this.toggleConflict,
					toggleErrorId: this.toggleErrorId,
					version: (this.staged.size + ":" + [...this.staged.keys()].join(",")),
				};
			}

			/** Push the current projection to the store and notify subscribers. */
			republish() {
				if (this.disposed) return;
				// Reconcile against the staged-effective tier: staging
				// balanced away from a committed official must keep the
				// numResults edit the user is making, while a reload to
				// official (no staged tier) still drops it.
				const stagedTier = this.staged.get("intervention");
				const tier = stagedTier === undefined
					? this.scope.getSnapshot().value?.intervention
					: (stagedTier.clear ? "" : stagedTier.text);
				this.dropTierDrafts({ intervention: tier });
				this.store.set(this.projection());
			}

			/** Detach from the host scope; late responses must not publish. */
			dispose() {
				this.disposed = true;
				if (typeof this.unsubscribe === "function") this.unsubscribe();
			}

			/** Re-read the settings snapshot (used by the unavailable-state retry). */
			reload() {
				return typeof this.scope.load === "function" ? this.scope.load() : undefined;
			}

			/**
			 * Drop drafts for fields the selected tier overrides, and their
			 * stale validation errors. Returns whether anything changed.
			 * @param {object} value settings snapshot
			 * @returns {boolean}
			 */
			dropTierDrafts(value) {
				const tier = String(value?.intervention);
				const ignoredFields = tier === "official"
					? OFFICIAL_IGNORED_FIELDS
					: tier === "thorough" ? THOROUGH_IGNORED_FIELDS : [];
				if (ignoredFields.length === 0) return false;
				let changed = false;
				let dropped = 0;
				for (const ignored of ignoredFields) {
					if (this.staged.delete(ignored)) { changed = true; dropped += 1; }
					if (this.failedFields.delete(ignored)) changed = true;
				}
				if (dropped > 0) this.droppedDrafts = dropped;
				// The status strip must not keep saying "invalid fields" when
				// the only invalid drafts were the ones just dropped.
				if (changed && this.failedFields.size === 0) this.failed = false;
				return changed;
			}
			/** Clear one field's validation error and drop `failed` when nothing else failed. */
			clearFieldFailure(field) {
				const had = this.failedFields.delete(field);
				if (had && this.failedFields.size === 0 && this.failedKeys.size === 0) this.failed = false;
				return had;
			}
			/** Clear one credential's save error and drop `failed` when nothing else failed. */
			clearKeyFailure(ref) {
				const had = this.failedKeys.delete(ref);
				if (had && this.failedFields.size === 0 && this.failedKeys.size === 0) this.failed = false;
				return had;
			}
			/** Stage a field edit (clears the saved marker so the card shows "unsaved"). */
			edit(field, text) {
				// A revert to a saved official/thorough value must still drop
				// the drafts that tier overrides.
				if (field !== "intervention") this.droppedDrafts = 0;
				const dropped = field === "intervention"
					? this.dropTierDrafts({ intervention: String(text) })
					: false;
				const clearedFailure = this.clearFieldFailure(field);
				const committed = field === "customBackends"
					? JSON.stringify(this.sectionValue(field) ?? [], null, 2)
					: String(this.sectionValue(field) ?? "");
				if (String(text) === committed) {
					// While a save is in flight the committed value is still the OLD
					// one. Typing that old value back is a new intent, not a revert;
					// dropping it made the keystroke vanish when the write landed.
					if (this.saving && this.staged.has(field)) {
						this.savedAt = 0;
						this.staged.set(field, { text });
						this.republish();
						return;
					}
					// Reverting to the stored value is not a pending write.
					const changed = this.staged.delete(field) || dropped || clearedFailure;
					if (this.staged.size === 0 && this.stagedKeys.size === 0 && this.conflict) {
						this.conflict = false;
						this.republish();
						return;
					}
					if (changed) this.republish();
					return;
				}
				this.savedAt = 0;
				this.staged.set(field, { text });
				this.republish();
			}
			/** Drop a staged field edit; the stored value is untouched. */
			reset(field) {
				const changed = this.staged.delete(field);
				const cleared = this.clearFieldFailure(field);
				if (changed || cleared) this.republish();
			}
			/** Current custom-backend JSON draft, including an uncommitted edit. */
			currentCustomBackendsText() {
				const staged = this.staged.get("customBackends");
				if (staged !== undefined) return staged.clear === true ? "" : staged.text;
				const value = this.sectionValue("customBackends");
				return JSON.stringify(value ?? [], null, 2);
			}
			/** Stage a credential draft; a blank draft is never staged so Save can drain. */
			editKey(envRef, text) {
				this.savedAt = 0;
				this.clearKeyFailure(envRef);
				// A blank draft is not a pending change; staging it would keep
				// the Save button enabled with nothing to write.
				if (String(text).trim() === "") this.stagedKeys.delete(envRef);
				else this.stagedKeys.set(envRef, { text });
				this.republish();
			}

			/** Toggles write immediately (no staging); globals/keys stage + save. */
			async setToggle(id, checked) {
				const field = "enable" + id.charAt(0).toUpperCase() + id.slice(1);
				const seq = (this.toggleSeq.get(id) ?? 0) + 1;
				this.toggleSeq.set(id, seq);
				// A retry supersedes the previous toggle error. Keep the message
				// while the new write is in flight so the card does not flicker.
				this.toggleFailed = false;
				this.toggleConflict = false;
				this.toggleErrorId = null;
				this.toggleOverrides.set(field, checked);
				this.republish();
				try {
					await this.scope.set(field, checked);
				} catch (err) {
					// A newer click already owns this toggle; its result wins.
					if (seq !== this.toggleSeq.get(id)) return;
					this.toggleFailed = true;
					this.toggleErrorId = id;
					this.toggleConflict = isConflictFailure(err);
					// Revert the optimistic value while the host resync runs.
					this.toggleOverrides.delete(field);
					this.republish();
					// Do not erase a Save failure: two independent writes must
					// keep their own error state.
					// The host may have committed the write even when the
					// response failed. Resync instead of leaving the stale
					// pre-write value on screen. Report only the conflict
					// classification, never the raw error text.
					if (typeof console !== "undefined" && typeof console.warn === "function") {
						console.warn("websearch: toggle write failed", { conflict: this.toggleConflict });
					}
					if (typeof this.scope.load === "function") {
						try { await this.scope.load(); } catch { /* keep current snapshot */ }
					}
				}
				// An older response must not erase a newer click's optimistic value.
				if (seq === this.toggleSeq.get(id)) {
					this.toggleOverrides.delete(field);
					this.republish();
				}
			}

			async readCredential(ref) {
				if (!OWN_KEY_REFS.has(ref)) return;
				const seq = (this.credSeq.get(ref) ?? 0) + 1;
				this.credSeq.set(ref, seq);
				let readFailed = false;
				let reason;
				let field;
				// A badge must not claim "not set" before the first read lands.
				this.keyState.set(ref, { ...(this.keyState.get(ref) ?? {}), pending: true });
				try {
					let view;
					// Guard the namespace access: an undeclared remote service throws on
					// access, and a swallowed error would leave the configured badge dark.
					let api;
					try { api = this.remote === undefined ? undefined : this.remote.credentials; } catch { api = undefined; }
					const remoteDescribe = api !== undefined && api !== null && typeof api.describe === "function";
					if (remoteDescribe) {
						// 0.2.x remote face: RemoteResult<Record<ref, CredentialInfo>>.
						const res = await api.describe([ref]);
						// Judge the RemoteResult envelope before unwrapping: `ok:false` is a
						// read failure, not an unconfigured credential. Do not fall
						// through to the legacy connection branch, which could surface
						// a stale value. failedKeys is reserved for save failures.
						if (res !== null && typeof res === "object" && res.ok === false) {
							readFailed = true;
							reason = failureCodeFrom(res, "credential/read-failed");
							field = failureField(res);
						} else {
							const record = res !== null && typeof res === "object" && res.value !== undefined ? res.value : res;
							const byRef = record !== null && typeof record === "object" && record.credentials !== undefined ? record.credentials : record;
							view = byRef !== null && typeof byRef === "object" ? byRef[ref] : undefined;
						}
					}
					const connectionApi = this.connectionCredentials();
					const legacyDescribe = connectionApi !== undefined && typeof connectionApi.describe === "function";
					if (!readFailed && view === undefined && this.connection !== undefined && legacyDescribe) {
						// Older line: the connection controller's credentials API.
						const res = await connectionApi.describe({ refs: [ref] });
						if (res?.result?.ok) view = res.result.value.credentials[ref];
						else if (res?.result?.ok === false) {
							readFailed = true;
							reason = failureCodeFrom(res.result, "credential/read-failed");
							field = failureField(res.result);
						}
					}
					if (!readFailed && view !== undefined && seq === this.credSeq.get(ref)) {
						this.keyState.set(ref, { configured: view.configured === true, writable: view.writable !== false, pending: false });
						this.readErrors.delete(ref);
					} else if (!readFailed && view === undefined && !remoteDescribe && !legacyDescribe) {
						// No credentials face at all: report unavailable instead of
						// silently painting every badge "not set".
						reason = "credential/service-unavailable";
					}
				} catch (err) {
					reason = failureCodeFrom(err, "credential/read-failed");
					field = failureField(err);
				} finally {
					// Only a whitelisted stable code is stored; host error text
					// may contain internal paths or credential reference names.
					if (reason !== undefined && seq === this.credSeq.get(ref)) {
						const entry = { reason: safeFailureReason({ code: reason }, "credential/read-failed") };
						if (field !== undefined) entry.field = field;
						this.readErrors.set(ref, entry);
					}
					if (seq === this.credSeq.get(ref)) {
						const prev = this.keyState.get(ref) ?? {};
						const next = { ...prev, pending: false };
						// A failed read leaves the configured state unknown;
						// painting it "not set" contradicts the read-error hint.
						if (reason !== undefined) delete next.configured;
						else if (prev.configured === undefined) next.configured = false;
						this.keyState.set(ref, next);
					}
					this.republish();
				}
			}

			async writeCredential(ref, value) {
				// The namespace access may throw on hosts that do not register
				// `remote.credentials`; guard it so the older connection API can
				// still serve as fallback. `set()` resolves with a RemoteResult
				// envelope instead of throwing on rejection, so `ok === false`
				// must be treated as a failure.
				let api;
				try { api = this.remote === undefined ? undefined : this.remote.credentials; } catch { api = undefined; }
				if (api !== undefined && typeof api.set === "function") {
					const res = await api.set(ref, value);
					const rejected = res !== null && typeof res === "object" && res.ok === false;
					if (rejected) throw structuredFailure(res, "write-rejected");
					this.credSeq.set(ref, (this.credSeq.get(ref) ?? 0) + 1);
					await this.readCredential(ref);
					return;
				}
				const connectionApi = this.connectionCredentials();
				if (connectionApi !== undefined && typeof connectionApi.set === "function") {
					const res = await connectionApi.set({ ref, value });
					const rejected = res !== null && typeof res === "object" && (res.ok === false || res.result?.ok === false);
					if (rejected) {
						const nested = res.result !== null && typeof res.result === "object" ? res.result : undefined;
						const failure = nested?.ok === false
							? { error: nested.error ?? res.error, code: nested.code ?? res.code, field: nested.field ?? res.field }
							: res;
						throw structuredFailure(failure, "write-rejected");
					}
					this.credSeq.set(ref, (this.credSeq.get(ref) ?? 0) + 1);
					await this.readCredential(ref);
					return;
				}
				throw structuredFailure({ code: "credentials/unavailable" }, "write-rejected");
			}

			refreshAllCredentials() {
				for (const b of BACKENDS) if (b.keyEnv) this.readCredential(b.keyEnv);
			}

			/** The legacy `connection.api.credentials` face; a throwing getter is no face. */
			connectionCredentials() {
				try {
					const credentials = this.connection === undefined || this.connection === null
						? undefined
						: this.connection.api?.credentials;
					return credentials !== undefined && credentials !== null ? credentials : undefined;
				} catch {
					return undefined;
				}
			}

			/**
			 * Commit every staged field and credential draft.
			 *
			 * Entries are snapshotted before each await so an edit that arrives while a
			 * write is in flight keeps its own unsaved state instead of being deleted
			 * as if it had been saved. A second call while one is running is a no-op.
			 */
			async save() {
				if (this.saving) return;
				if (this.staged.size === 0 && this.stagedKeys.size === 0) {
					// There is nothing to write, but a click on Save must not look
					// like a dead control. Keep the action bar focusable and show
					// the same saved acknowledgement.
					this.savedAt = Date.now();
					this.conflict = false;
					if (this.failedFields.size === 0 && this.failedKeys.size === 0) this.failed = false;
					this.republish();
					return;
				}
				this.saving = true; this.failed = false;
				this.partialApplied = 0; this.droppedDrafts = 0;
			this.conflict = false; this.failedFields.clear(); this.republish();
				const doneFields = [];
				const doneKeys = [];
				// Snapshot the staged entry object for each field/key we save.
				// edit()/editKey() replace the entry with a NEW object, so comparing
				// by identity tells us whether the user typed again while the
				// awaits were in flight. Those newer edits must not be discarded
				// or reported as saved.
				const savedFieldRefs = new Map();
				const savedKeyRefs = new Map();
				try {
					// Validate every staged field first, then commit the whole set in
					// one POST (the route applies up to 64 ops atomically). Falling
					// back to the per-field API keeps older hosts working.
					const fieldOps = [];
					const fieldOpNames = [];
					for (const [field, staged] of this.staged) {
						// Snapshot the entry BEFORE any await. edit() replaces the staged
						// entry with a new object, so identity comparison later detects an edit
						// that arrived while the awaits were in flight. Recording after the
						// await would capture the NEW edit and delete it as if saved.
						savedFieldRefs.set(field, staged);
						// Empty draft clears the override so the schema default applies again.
						if (staged.clear || staged.text === "") { fieldOps.push({ op: "unset", path: [field] }); fieldOpNames.push(field); continue; }
						if (field === "customBackends") {
							let parsed;
							try { parsed = JSON.parse(staged.text); } catch { parsed = undefined; }
							if (!Array.isArray(parsed)) { this.failed = true; this.failedFields.add(field); continue; }
							fieldOps.push({ op: "set", path: [field], value: parsed }); fieldOpNames.push(field); continue;
						}
						if (SELECT_FIELDS[field]) {
							if (!SELECT_FIELDS[field].includes(staged.text)) { this.failed = true; this.failedFields.add(field); continue; }
							fieldOps.push({ op: "set", path: [field], value: staged.text }); fieldOpNames.push(field); continue;
						}
						if (BOOLEAN_FIELDS.includes(field)) {
							if (staged.text !== "true" && staged.text !== "false") { this.failed = true; this.failedFields.add(field); continue; }
							fieldOps.push({ op: "set", path: [field], value: staged.text === "true" }); fieldOpNames.push(field); continue;
						}
						if (GLOBAL_FIELDS.includes(field)) {
							const num = Number(staged.text);
							// Mirror the server schema bounds client-side so bad input is
							// caught in the UI instead of a failed Host round-trip.
							const BOUNDS = {
								numResults: [1, 100],
								concurrency: [1, 10],
								backendTimeoutMs: [1000, 120000],
								cacheTtl: [0, 86400],
								timeSensitiveCacheTtl: [0, 86400],
								breakerThreshold: [1, 20],
								breakerCooldownMs: [0, 3600000],
							};
							const STEP = { numResults: 1, concurrency: 1, backendTimeoutMs: 1000, cacheTtl: 30, timeSensitiveCacheTtl: 30, breakerThreshold: 1, breakerCooldownMs: 1000 };
							const [lo, hi] = BOUNDS[field] ?? [-Infinity, Infinity];
							if (!Number.isInteger(num) || num < lo || num > hi || num % (STEP[field] ?? 1) !== 0) { this.failed = true; this.failedFields.add(field); continue; }
							fieldOps.push({ op: "set", path: [field], value: num }); fieldOpNames.push(field);
						} else {
							fieldOps.push({ op: "set", path: [field], value: staged.text }); fieldOpNames.push(field);
						}
					}
					if (this.failedFields.size > 0) {
						// All-or-nothing: never half-commit a Save the card reports as failed.
						this.focusRequest += 1;
						this.saving = false; this.republish(); return;
					}
					if (fieldOps.length > 0) {
						if (typeof this.scope.setMany === "function") {
							await this.scope.setMany(fieldOps);
						} else {
							let applied = 0;
							try {
								for (const op of fieldOps) {
									if (op.op === "unset") await this.scope.unset(op.path[0]);
									else await this.scope.set(op.path[0], op.value);
									applied += 1;
								}
							} catch (err) {
								// A legacy scope has no atomic batch API. Report how
								// many writes landed and resync instead of claiming
								// the whole Save failed; retrying is idempotent.
								this.partialApplied = applied;
								if (typeof this.scope.load === "function") {
									try { await this.scope.load(); } catch { /* keep the partial count */ }
								}
								throw err;
							}
						}
						doneFields.push(...fieldOpNames);
					}
					for (const [ref, staged] of this.stagedKeys) {
						// Snapshot before any await, same reason as the field loop.
						savedKeyRefs.set(ref, staged);
						const value = staged.text.trim();
						if (value !== "") {
							try {
								await this.writeCredential(ref, value);
								doneKeys.push(ref);
								this.failedKeys.delete(ref);
							} catch (keyErr) {
								// env-shadowed reference (fail-loud doctrine): isolate so other keys still land.
								this.failed = true;
								const reason = safeFailureReason(keyErr);
								const field = failureField(keyErr);
								this.failedKeys.set(ref, field === undefined ? { reason } : { reason, field });
							}
						} else {
							// Consume a blank draft so the Save button drains.
							doneKeys.push(ref);
						}
					}
					for (const f of doneFields) {
						if (this.staged.get(f) === savedFieldRefs.get(f)) this.staged.delete(f);
					}
					for (const k of doneKeys) {
						if (this.stagedKeys.get(k) === savedKeyRefs.get(k)) this.stagedKeys.delete(k);
					}
					// Only claim "saved" when nothing is left pending. An edit
					// that arrived during the awaits keeps its own unsaved state.
					if (!this.failed && (doneFields.length > 0 || doneKeys.length > 0)
					    && this.staged.size === 0 && this.stagedKeys.size === 0) this.savedAt = Date.now();
				} catch (err) {
					this.failed = true;
					// A server-side schema 400 names the field; attribute it so
					// the card can mark the offending control. Message parsing is
					// only the compatibility fallback for errors without a code.
					const structuredCode = err !== null && typeof err === "object" ? safeCode(err.code) : undefined;
					let field = failureField(err);
					if (field === undefined && structuredCode === undefined) {
						const named = /(?:invalid value for|unknown settings field) "([^"]+)"/.exec(String(err));
						if (named !== null) field = safeFieldName(named[1]);
					}
					if (field !== undefined) { this.failedFields.add(field); this.focusRequest += 1; }
					this.conflict = isConflictFailure(err);
					// Without a reload the stale expectedRevision makes every
					// subsequent Save fail the same way. Staged edits survive, so
					// the user can inspect and retry after the refresh.
					if (this.conflict) {
						try { await this.reload(); } catch { /* keep the conflict notice */ }
					}
				}
				this.saving = false;
				this.republish();
			}

			/** Remove a user-level enabledBackends override so the toggles apply again. */
			async clearOverride() {
				if (this.overrideClearing) return;
				this.overrideClearing = true;
				this.overrideFailed = false;
				this.republish();
				try {
					await this.scope.unset("enabledBackends");
				} catch {
					this.overrideFailed = true;
					if (typeof this.scope.load === "function") {
						try { await this.scope.load(); } catch { /* keep the error notice */ }
					}
				} finally {
					this.overrideClearing = false;
					this.republish();
				}
			}

			/**
			 * Props handed to the settings section: the store as an observable hook
			 * plus the actions the card calls.
			 */
			inject() {
				// Slot contract: hooks.{name} must be an observable store; the renderer
				// converts it into props.use{Name} (observableHook). Actions go top-level.
				return {
					hooks: { unifiedSearchCard: this.store },
					edit: (f, t) => this.edit(f, t),
					setToggle: (id, checked) => this.setToggle(id, checked),
					reset: (f) => this.reset(f),
					editKey: (r, t) => this.editKey(r, t),
					save: () => this.save(),
					retry: () => this.reload(),
					retryCredentials: () => this.refreshAllCredentials(),
					clearOverride: () => this.clearOverride(),
					discard: () => { this.staged.clear(); this.stagedKeys.clear(); this.failed = false; this.conflict = false; this.failedFields.clear(); this.failedKeys.clear(); this.partialApplied = 0; this.droppedDrafts = 0; this.republish(); },
					currentCustomBackendsText: () => this.currentCustomBackendsText(),
				};
			}
		}

		/** Toggle row for one backend (keyless / metered backends). */
		function ToggleRow(props) {
			const b = props.backend;
			// The Host serves schema-resolved values, so defaults arrive materialized;
			// no client-side default list to drift against the server.
			const checked = props.value === true;
			// Status dot: green keyless-or-keyed, amber enabled-but-key-missing.
			const needsKey = !!b.keyEnv && !b.optionalKey && !props.keyConfigured;
			const dotClass = "wsc-dot " + (needsKey ? (checked ? "wsc-dotWarn" : "wsc-dotOff") : "wsc-dotOn");
			const errorId = "wsc-toggle-error-" + b.id;
			const noteId = b.note ? "wsc-backend-note-" + b.id : undefined;
			const labelText = props.t("backend" + b.id.charAt(0).toUpperCase() + b.id.slice(1));
			const describedBy = [props.describedBy, noteId, props.toggleError ? errorId : undefined].filter(Boolean).join(" ") || undefined;
			return react_jsx_runtime.jsxs("div", { className: "wsc-toggleWrap", children: [
				react_jsx_runtime.jsxs("label", { className: "wsc-toggle", title: b.note ? props.t(b.note) : undefined, children: [
					react_jsx_runtime.jsx("input", {
						id: "wsc-backendGroup-" + b.id,
						name: "enable-" + b.id,
						type: "checkbox",
						checked,
						disabled: props.disabled === true,
						"aria-label": labelText,
						"aria-describedby": describedBy,
						onChange: (e) => props.onChange(e.target.checked),
					}),
					react_jsx_runtime.jsx("span", { className: dotClass, "aria-hidden": "true" }),
					react_jsx_runtime.jsx("span", { children: labelText }),
					needsKey && checked && react_jsx_runtime.jsx("span", { className: "wsc-keyMissing", children: props.t("keyMissing") }),
				] }),
				b.note && react_jsx_runtime.jsx("span", { id: noteId, className: "wsc-srOnly", children: props.t(b.note) }),
				props.toggleError && react_jsx_runtime.jsx("span", { id: errorId, className: "wsc-hint wsc-error", children: props.t("toggleFailed") }),
			] });
		}

		const FAILURE_REASON_KEYS = {
			"write-rejected": "keyWriteRejected",
			"credentials/unavailable": "keyServiceUnavailable",
			"credential/service-unavailable": "keyServiceUnavailable",
			"SETTINGS_CONFLICT": "conflict",
			"settings/conflict": "conflict",
			"settings-conflict": "conflict",
			"conflict": "conflict",
			"gateway/internal": "keyServiceUnavailable",
			"SERVICE_UNAVAILABLE": "keyServiceUnavailable",
			"ENV_SHADOWED": "keyEnvShadowed",
			"env-shadowed": "keyEnvShadowed",
			"PERMISSION_DENIED": "keyPermissionDenied",
			"permission-denied": "keyPermissionDenied",
			"EACCES": "keyPermissionDenied",
			"RATE_LIMITED": "keyRateLimited",
			"rate-limited": "keyRateLimited",
		};

		/** Localize a safe failure code; unknown safe codes stay generic, never raw. */
		function failureReasonText(reason, t) {
			return t(FAILURE_REASON_KEYS[reason] ?? "keyWriteRejected");
		}

		/**
		 * One credential badge state for both the keyed cards and the optional
		 * key grid. A failed read is unknown, not "unset": it must not also
		 * trigger the "key missing" warning or an amber dot.
		 * @param {object} state card projection
		 * @param {string} ref credential reference
		 * @param {Function} t locale lookup
		 * @returns {{ text: string, on: boolean, unknown: boolean }}
		 */
		function keyStatus(state, ref, t) {
			const entry = state.keyState[ref];
			const readFailed = (state.readErrors ?? []).some((f) => f && f.ref === ref);
			if (entry?.configured === true) return { text: t("keySet"), on: true, unknown: false };
			if (entry?.configured === false) return { text: t("keyUnset"), on: false, unknown: false };
			return { text: readFailed ? t("keyReadFailedBadge") : t("keyChecking"), on: false, unknown: true };
		}

		/**
		 * Combined card for a key-gated backend: switch, status badge, get-key
		 * link, input, hint and per-key error in one place so the credential is
		 * matched to its toggle without scrolling.
		 *
		 * The switch writes immediately (setToggle), the key is staged until
		 * Save (editKey) — `keySaveModeHint` states this so the two behaviours
		 * are not mistaken for one atomic action.
		 */
		function KeyedBackendCard(props) {
			const b = props.backend;
			const state = props.state;
			const checked = props.value === true;
			const status = keyStatus(state, b.keyEnv, props.t);
			const configured = status.on;
			const readOnly = configured && state.keyState[b.keyEnv]?.writable === false;
			const locked = readOnly || props.locked === true;
			// failedKeys is an array of { ref, reason }, NOT an array of strings.
			const failure = (state.failedKeys ?? []).find((f) => f && f.ref === b.keyEnv);
			const needsKey = !status.unknown && !configured;
			const dotClass = "wsc-dot " + (status.unknown ? "wsc-dotOff" : needsKey ? (checked ? "wsc-dotWarn" : "wsc-dotOff") : "wsc-dotOn");
			const errorId = "wsc-toggle-error-" + b.id;
			const noteId = b.note ? "wsc-backend-note-" + b.id : undefined;
			const labelText = props.t("backend" + b.id.charAt(0).toUpperCase() + b.id.slice(1));
			return react_jsx_runtime.jsxs("div", { className: "wsc-keyCard", children: [
				react_jsx_runtime.jsxs("label", { className: "wsc-toggle wsc-toggleBare", title: b.note ? props.t(b.note) : undefined, children: [
					react_jsx_runtime.jsx("input", { id: "wsc-backend-" + b.id, name: "enable-" + b.id, type: "checkbox", checked, disabled: props.disabled === true, "aria-label": labelText, "aria-describedby": [props.describedBy, noteId, props.toggleError ? errorId : undefined].filter(Boolean).join(" ") || undefined, onChange: (e) => props.onToggle(e.target.checked) }),
					react_jsx_runtime.jsx("span", { className: dotClass, "aria-hidden": "true" }),
					react_jsx_runtime.jsx("span", { children: labelText }),
					needsKey && checked && react_jsx_runtime.jsx("span", { className: "wsc-keyMissing", children: props.t("keyMissing") }),
				] }),
				b.note && react_jsx_runtime.jsx("span", { id: noteId, className: "wsc-srOnly", children: props.t(b.note) }),
				props.toggleError && react_jsx_runtime.jsx("p", { id: errorId, className: "wsc-hint wsc-error", children: props.t("toggleFailed") }),
				react_jsx_runtime.jsxs("div", { className: "wsc-row", children: [
					react_jsx_runtime.jsx("span", { className: "wsc-badge" + (status.on ? " wsc-badgeOn" : ""), children: status.text }),
					readOnly && react_jsx_runtime.jsx("span", { className: "wsc-badge", children: props.t("envProvided") }),
					KEY_URLS[b.id] && react_jsx_runtime.jsx("a", {
						href: KEY_URLS[b.id], target: "_blank", rel: "noreferrer", className: "wsc-link wsc-linkCompact",
						children: props.t("getKey"),
					}),
				] }),
				react_jsx_runtime.jsx("input", {
					className: "wsc-keyInput", type: "password", autoComplete: "off",
					id: "wsc-key-" + b.keyEnv, name: b.keyEnv,
					"aria-label": props.t("keyLabel", { id: props.t("backend" + b.id.charAt(0).toUpperCase() + b.id.slice(1)) }),
					"aria-describedby": failure ? "wsc-key-error-" + b.keyEnv : undefined,
					"aria-invalid": failure ? true : undefined,
					disabled: locked,
					placeholder: locked ? props.t("readOnly") : b.keyEnv,
					value: state.stagedKeys[b.keyEnv] ?? "",
					onChange: (e) => props.onEditKey(b.keyEnv, e.target.value),
				}),

				failure && react_jsx_runtime.jsx("p", { className: "wsc-hint wsc-error", id: "wsc-key-error-" + b.keyEnv, role: "status", children: props.t("keyFailed") + (failure.reason ? ": " + failureReasonText(failure.reason, props.t) : "") }),
			] });
		}

		/** Labeled <select> for enum / boolean settings. */
		function SelectField(props) {
			return react_jsx_runtime.jsxs("div", { className: "wsc-field", children: [
				react_jsx_runtime.jsx("div", { className: "wsc-fieldHead", children: react_jsx_runtime.jsx("span", { className: "wsc-label", children: props.label }) }),
				react_jsx_runtime.jsx("select", {
					className: "wsc-input",
					id: props.id,
					name: props.id,
					"aria-label": props.label,
					"aria-describedby": props.describedBy,
					"aria-invalid": props.invalid ? true : undefined,
					disabled: props.disabled === true,
					value: props.value,
					onChange: (e) => props.onChange(e.target.value),
					children: props.options.map((o) =>
						react_jsx_runtime.jsx("option", { value: o.value, children: o.label }, o.value)
					),
				}),
			] });
		}

		/**
		 * Three-stop intervention slider. The native range is uncontrolled so
		 * a drag preview survives unrelated republishes; an effect re-syncs it
		 * only when the committed tier changes, without remounting the focused
		 * input. Pointer release commits immediately; keyboard commits after a
		 * short settle so passing through official does not drop the four
		 * overridden drafts between arrow presses.
		 * @param {object} props { value, tiers, labels, label, describedBy, onCommit }
		 */
		function InterventionSlider(props) {
			const tiers = props.tiers;
			const labels = props.labels;
			const span = Math.max(1, tiers.length - 1);
			const found = tiers.indexOf(props.value);
			const index = found >= 0 ? found : Math.max(0, tiers.indexOf("balanced"));
			const progress = (index / span) * 100;
			const valueText = labels[index];
			const inputRef = react.useRef(null);
			const timerRef = react.useRef(undefined);
			const clearTimer = () => {
				if (timerRef.current !== undefined) {
					clearTimeout(timerRef.current);
					timerRef.current = undefined;
				}
			};
			// Re-sync only on a committed tier change; the input itself stays
			// uncontrolled so unrelated republishes do not snap a drag preview.
			react.useEffect(() => {
				clearTimer();
				const input = inputRef.current;
				if (input === null) return;
				input.value = String(index);
				input.setAttribute("aria-valuetext", valueText);
				const wrapper = input.parentElement;
				if (wrapper === null || wrapper === undefined) return;
				wrapper.style.setProperty("--wsc-progress", progress + "%");
				wrapper.dataset.index = String(index);
			}, [index, progress, valueText]);
			react.useEffect(() => () => clearTimer(), []);
			const restore = (input) => {
				clearTimer();
				input.value = String(index);
				input.setAttribute("aria-valuetext", valueText);
				const wrapper = input.parentElement;
				if (wrapper === null || wrapper === undefined) return;
				wrapper.style.setProperty("--wsc-progress", progress + "%");
				wrapper.dataset.index = String(index);
			};
			const preview = (input) => {
				clearTimer();
				const next = Number(input.value);
				if (!Number.isInteger(next) || next < 0 || next >= tiers.length) return;
				const wrapper = input.parentElement;
				if (wrapper === null || wrapper === undefined) return;
				wrapper.style.setProperty("--wsc-progress", (next / span) * 100 + "%");
				wrapper.dataset.index = String(next);
				input.setAttribute("aria-valuetext", labels[next]);
			};
			const commit = (input) => {
				clearTimer();
				const next = Number(input.value);
				if (!Number.isInteger(next) || next < 0 || next >= tiers.length) return;
				if (tiers[next] !== props.value) props.onCommit(tiers[next]);
			};
			const settle = (input) => {
				clearTimer();
				const next = Number(input.value);
				if (!Number.isInteger(next) || next < 0 || next >= tiers.length) return;
				const tier = tiers[next];
				timerRef.current = setTimeout(() => {
					timerRef.current = undefined;
					if (Number(input.value) !== tiers.indexOf(tier)) return;
					props.onCommit(tier);
				}, 160);
			};
			return react_jsx_runtime.jsxs("div", {
				className: "wsc-slider",
				"data-index": index,
				style: { "--wsc-progress": progress + "%" },
				children: [
					react_jsx_runtime.jsxs("div", { className: "wsc-sliderTrack", "aria-hidden": "true", children: [
						react_jsx_runtime.jsx("div", { className: "wsc-sliderFill" }),
						react_jsx_runtime.jsx("span", { className: "wsc-sliderThumb" }),
					] }),
					react_jsx_runtime.jsx("input", {
						ref: inputRef,
						className: "wsc-sliderInput",
						id: "wsc-intervention", name: "intervention",
						type: "range",
						min: 0,
						max: tiers.length - 1,
						step: 1,
						defaultValue: index,
						"aria-label": props.label,
						"aria-valuetext": labels[index],
						"aria-describedby": props.describedBy,
						onChange: (e) => preview(e.currentTarget),
						onPointerDown: () => clearTimer(),
						onPointerUp: (e) => commit(e.currentTarget),
						onPointerCancel: (e) => restore(e.currentTarget),
						onKeyDown: (e) => {
							if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(e.key)) {
								clearTimer();
							}
						},
						onKeyUp: (e) => {
							if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(e.key)) {
								settle(e.currentTarget);
							}
						},
						onBlur: (e) => commit(e.currentTarget),
					}),
					react_jsx_runtime.jsx("div", { className: "wsc-sliderTicks", "aria-hidden": "true", children: tiers.map((tier, i) =>
						react_jsx_runtime.jsx("span", { className: "wsc-sliderTick", style: { "--wsc-tick-left": i === 0 ? "2px" : i === span ? "calc(100% - 2px)" : (i / span) * 100 + "%" } }, tier)
					) }),
					react_jsx_runtime.jsx("div", { className: "wsc-sliderLabels", "aria-hidden": "true", children: labels.map((label, i) =>
						react_jsx_runtime.jsx("button", {
							type: "button",
							tabIndex: -1,
							className: "wsc-sliderLabel",
							onMouseDown: (e) => e.preventDefault(),
							onClick: () => {
								const input = inputRef.current;
								if (input !== null) restore(input);
								if (tiers[i] !== props.value) props.onCommit(tiers[i]);
							},
							children: label,
						}, label)
					) }),
				],
			});
		}

		/** The card root. */
		/**
		 * Status strip above the settings form: enabled / keyed counts plus the
		 * three advisories (all-off fallback, read-only scope, metered default-off).
		 * @param {object} props { state, enabledCount, keysReady, t }
		 */
		function StatusSummary(props) {
			const { state, enabledCount, keysReady, hasOverride, overrideSource, overrideClearing, overrideFailed, onClearOverride, onRetryCredentials, onRetryLoad, t } = props;
			return react_jsx_runtime.jsxs(react_jsx_runtime.Fragment, { children: [
				react_jsx_runtime.jsx("div", { className: "wsc-strip", children: [
					react_jsx_runtime.jsxs("span", { children: [t("statusEnabled"), ": ", react_jsx_runtime.jsx("b", { children: enabledCount + "/" + KNOWN_IDS.length })] }),
					react_jsx_runtime.jsxs("span", { children: [t("statusKeys"), ": ", react_jsx_runtime.jsx("b", { children: keysReady + "/" + KEYED.length })] }),
					METERED.length > 0 && react_jsx_runtime.jsxs("span", { className: "wsc-muted", children: [
						t("statusMetered"), ": ", METERED_TOTAL, " ", t("statusOffByDefault"),
					] }),
				] }),
				state.refreshFailed && react_jsx_runtime.jsxs("div", { role: "status", "aria-live": "polite", className: "wsc-warn wsc-notice", children: [
					react_jsx_runtime.jsx("span", { children: t("refreshFailed") }),
					react_jsx_runtime.jsx("button", { type: "button", className: "wsc-btn wsc-btnGhost wsc-btnCompact", onClick: () => onRetryLoad(), children: t("retry") }),
				] }),
				react_jsx_runtime.jsx("p", { className: "wsc-description", children: t("description") }),
				react_jsx_runtime.jsx("p", { className: "wsc-hint", children: t("saveModelHint") }),
				state.readErrors.length > 0 && react_jsx_runtime.jsxs("div", { role: "status", "aria-live": "polite", className: "wsc-warn wsc-notice", children: [
					react_jsx_runtime.jsx("span", { children: t("credentialsReadFailed", { n: state.readErrors.length }) }),
					react_jsx_runtime.jsx("button", { type: "button", className: "wsc-btn wsc-btnGhost wsc-btnCompact", onClick: () => onRetryCredentials(), children: t("retryCredentials") }),
				] }),
				hasOverride && react_jsx_runtime.jsxs("div", { id: "wsc-override-hint", className: "wsc-warn wsc-notice", children: [
					react_jsx_runtime.jsx("span", { children: overrideSource === "base" ? t("overrideBaseHint") : t("overrideHint") }),
					overrideSource === "user" && react_jsx_runtime.jsx("button", {
						type: "button", className: "wsc-btn wsc-btnGhost wsc-btnCompact",
						disabled: state.writable === false || state.saving === true || overrideClearing === true,
						onClick: () => onClearOverride(),
						children: overrideClearing ? t("overrideClearing") : t("clearOverride"),
					}),
					overrideFailed && react_jsx_runtime.jsx("span", { className: "wsc-error", role: "status", "aria-live": "polite", children: t("overrideFailed") }),
				] }),
				(!hasOverride && enabledCount === 0) && react_jsx_runtime.jsx("p", { className: "wsc-warn", children: t("fallbackHint") }),
				(state.writable === false) && react_jsx_runtime.jsx("p", { id: "wsc-read-only-scope", role: "status", className: "wsc-warn", children: t("readOnlyScope") }),
			] });
		}

		/**
		 * The three backend groups: keyless toggles, keyed cards, and the metered
		 * opt-in section. The metered group keeps its own header and hint so it is
		 * never silently mixed into "keyless".
		 * @param {object} props { state, card, toggleField, t }
		 */
		function BackendToggles(props) {
			const { state, card, toggleField, overridden, overrideIds, t } = props;
			const toggleValue = (id) => overridden ? overrideIds.includes(id) : state.value[toggleField(id)];
			return react_jsx_runtime.jsxs(react_jsx_runtime.Fragment, { children: [
				react_jsx_runtime.jsxs("section", { className: "wsc-group", "aria-labelledby": "wsc-heading-free", children: [
					react_jsx_runtime.jsxs("div", { className: "wsc-sectionHead", children: [
						react_jsx_runtime.jsx("h4", { id: "wsc-heading-free", className: "wsc-sectionTitle", children: t("groupFree") }),
						react_jsx_runtime.jsx("span", { className: "wsc-headingNote", children: t("groupFreeNote") }),
					] }),
					react_jsx_runtime.jsx("div", { className: "wsc-toggles wsc-togglesFree", children: KEYLESS.map((b) =>
						react_jsx_runtime.jsx(ToggleRow, {
							backend: b,
							value: toggleValue(b.id),
							keyConfigured: true,
							disabled: overridden,
							describedBy: overridden ? "wsc-override-hint" : undefined,
							toggleError: state.toggleErrorId === b.id,
							t,
							onChange: (checked) => card.setToggle(b.id, checked),
						}, b.id)
					) }),
				] }),
				react_jsx_runtime.jsxs("section", { className: "wsc-group", "aria-labelledby": "wsc-heading-keyed", children: [
					react_jsx_runtime.jsx("h4", { id: "wsc-heading-keyed", className: "wsc-sectionTitle", children: t("groupKeyed") }),
					// The switch and the credential input are one card per backend.
					react_jsx_runtime.jsx("div", { className: "wsc-grid", children: KEYED.map((b) =>
						react_jsx_runtime.jsx(KeyedBackendCard, {
							backend: b,
							state,
							locked: state.writable === false,
							disabled: overridden,
							describedBy: overridden ? "wsc-override-hint" : undefined,
							value: toggleValue(b.id),
							toggleError: state.toggleErrorId === b.id,
							t,
							onToggle: (checked) => card.setToggle(b.id, checked),
							onEditKey: (ref, text) => card.editKey(ref, text),
						}, b.id)
					) }),
				] }),
				METERED.length > 0 && react_jsx_runtime.jsxs("section", { className: "wsc-group", "aria-labelledby": "wsc-heading-metered", children: [
					react_jsx_runtime.jsxs("div", { className: "wsc-sectionHead", children: [
						react_jsx_runtime.jsx("h4", { id: "wsc-heading-metered", className: "wsc-sectionTitle", children: t("groupMetered") }),
						react_jsx_runtime.jsx("span", { className: "wsc-headingNote", children: t("groupMeteredNote") }),
					] }),
					react_jsx_runtime.jsx("p", { className: "wsc-hint", children: t("meteredHint") }),
					react_jsx_runtime.jsx("div", { className: "wsc-toggles wsc-togglesMetered", children: METERED.map((b) =>
						react_jsx_runtime.jsx(ToggleRow, {
							backend: b,
							value: toggleValue(b.id),
							keyConfigured: true,
							disabled: overridden,
							describedBy: overridden ? "wsc-override-hint" : undefined,
							toggleError: state.toggleErrorId === b.id,
							t,
							onChange: (checked) => card.setToggle(b.id, checked),
						}, b.id)
					) }),
				] }),
			] });
		}

		/**
		 * Global limits and result-shaping fields (rendered as inputs and selects).
		 * @param {object} props { state, card, t }
		 */
		function SettingsFields(props) {
			const { state, card, t, overridden, overrideIds } = props;
			const selVal = (f, dflt) => state.stagedText(f) ?? String(state.value[f] ?? dflt);
			const deepseekApiOn = overridden === true
				? overrideIds.includes("deepseekApi")
				: selVal("deepseekApiEnabled", "false") === "true";
			const tier = selVal("intervention", "balanced");
			const cacheOn = selVal("cacheEnabled", "true") !== "false";
			const official = tier === "official";
			const thorough = tier === "thorough";
			const hasDraft = (f) => state.stagedText(f) !== undefined;
			// A gate only locks untouched fields; a field with a pending edit
			// stays editable so the user can correct or discard it.
			const officialLocked = (f) => official && !hasDraft(f); // drafts are dropped on switching to official
			const ttlLocked = !cacheOn && !hasDraft("cacheTtl");
			const recencyOptions = [
				{ value: "any", label: t("recencyAny") },
				{ value: "day", label: t("recencyDay") },
				{ value: "week", label: t("recencyWeek") },
				{ value: "month", label: t("recencyMonth") },
				{ value: "year", label: t("recencyYear") },
			];
			const dedupOptions = [
				{ value: "url", label: t("dedupUrl") },
				{ value: "url+title", label: t("dedupTitle") },
			];
			const boolOptions = [
				{ value: "true", label: t("on") },
				{ value: "false", label: t("off") },
			];
			const interventionTiers = SELECT_FIELDS.intervention;
			const activeTier = selVal("intervention", "balanced");
			const tierDescription = t("intervention" + String(activeTier).charAt(0).toUpperCase() + String(activeTier).slice(1));
			// Keep labels derived from the same ordered tier list the save
			// validator uses; reordering one must reorder the other.
			const interventionLabels = interventionTiers.map((tier) =>
				t("intervention" + tier.charAt(0).toUpperCase() + tier.slice(1) + "Short")
			);
			return react_jsx_runtime.jsxs(react_jsx_runtime.Fragment, { children: [
				react_jsx_runtime.jsxs("section", { className: "wsc-group", "aria-labelledby": "wsc-heading-intervention", children: [
					react_jsx_runtime.jsx("h4", { id: "wsc-heading-intervention", className: "wsc-sectionTitle", children: t("interventionLabel") }),
					react_jsx_runtime.jsx("div", { className: "wsc-grid", children: react_jsx_runtime.jsx(InterventionSlider, {
						label: t("interventionLabel"),
						value: selVal("intervention", "balanced"),
						tiers: interventionTiers,
						labels: interventionLabels,
						describedBy: "wsc-intervention-hint",
						onCommit: (tier) => card.edit("intervention", tier),
					}) }),
					react_jsx_runtime.jsx("p", { className: "wsc-hint", id: "wsc-intervention-hint", children: t("interventionScopeHint") + " " + tierDescription + (official ? " " + t("officialHint") : thorough ? " " + t("thoroughHint") : "") }),
					react_jsx_runtime.jsx(SelectField, { id: "wsc-researchGuidance", label: t("researchGuidanceLabel"), value: selVal("researchGuidance", "true"), options: boolOptions, invalid: state.failedFields.includes("researchGuidance"), describedBy: "wsc-research-hint", onChange: (v) => card.edit("researchGuidance", v) }),
					react_jsx_runtime.jsx("p", { className: "wsc-hint", id: "wsc-research-hint", children: t("researchGuidanceHint") }),
				] }),
				react_jsx_runtime.jsxs("section", { className: "wsc-group", "aria-labelledby": "wsc-heading-globals", children: [
					react_jsx_runtime.jsx("h4", { id: "wsc-heading-globals", className: "wsc-sectionTitle", children: t("globalsTitle") }),
					react_jsx_runtime.jsxs("div", { className: "wsc-grid", children: [
					react_jsx_runtime.jsxs("div", { className: "wsc-field", children: [
						react_jsx_runtime.jsx("div", { className: "wsc-fieldHead", children: react_jsx_runtime.jsx("span", { className: "wsc-label", children: t("numResultsLabel") }) }),
						react_jsx_runtime.jsx("input", { className: "wsc-input", "id": "wsc-numResults", "name": "numResults", "aria-label": t("numResultsLabel"), "aria-describedby": official ? "wsc-intervention-hint" : undefined, "aria-invalid": state.failedFields.includes("numResults") || undefined, disabled: officialLocked("numResults"), value: state.stagedText("numResults") ?? String(state.value.numResults ?? ""), onChange: (e) => card.edit("numResults", e.target.value), inputMode: "numeric" }),
					] }),
					react_jsx_runtime.jsxs("div", { className: "wsc-field", children: [
						react_jsx_runtime.jsx("div", { className: "wsc-fieldHead", children: react_jsx_runtime.jsx("span", { className: "wsc-label", children: t("concurrencyLabel") }) }),
						react_jsx_runtime.jsx("input", { className: "wsc-input", "id": "wsc-concurrency", "name": "concurrency", "aria-label": t("concurrencyLabel"), "aria-invalid": state.failedFields.includes("concurrency") || undefined, value: state.stagedText("concurrency") ?? String(state.value.concurrency ?? ""), onChange: (e) => card.edit("concurrency", e.target.value), inputMode: "numeric" }),
					] }),
					react_jsx_runtime.jsxs("div", { className: "wsc-field", children: [
						react_jsx_runtime.jsx("div", { className: "wsc-fieldHead", children: react_jsx_runtime.jsx("span", { className: "wsc-label", children: t("timeoutLabel") }) }),
						react_jsx_runtime.jsx("input", { className: "wsc-input", "id": "wsc-backendTimeoutMs", "name": "backendTimeoutMs", "aria-label": t("timeoutLabel"), "aria-invalid": state.failedFields.includes("backendTimeoutMs") || undefined, value: state.stagedText("backendTimeoutMs") ?? String(state.value.backendTimeoutMs ?? ""), onChange: (e) => card.edit("backendTimeoutMs", e.target.value), inputMode: "numeric" }),
					] }),
					react_jsx_runtime.jsx(SelectField, { id: "wsc-cacheEnabled", label: t("cacheLabel"), value: selVal("cacheEnabled", "true"), options: boolOptions, invalid: state.failedFields.includes("cacheEnabled"), onChange: (v) => card.edit("cacheEnabled", v) }),
					react_jsx_runtime.jsxs("div", { className: "wsc-field", children: [
						react_jsx_runtime.jsx("div", { className: "wsc-fieldHead", children: react_jsx_runtime.jsx("span", { className: "wsc-label", children: t("cacheTtlLabel") }) }),
						react_jsx_runtime.jsx("input", { className: "wsc-input", id: "wsc-cacheTtl", "aria-label": t("cacheTtlLabel"), "aria-describedby": "wsc-cacheTtl-hint", "aria-invalid": state.failedFields.includes("cacheTtl") || undefined, disabled: ttlLocked, value: state.stagedText("cacheTtl") ?? String(state.value.cacheTtl ?? ""), onChange: (e) => card.edit("cacheTtl", e.target.value), inputMode: "numeric" }),
						react_jsx_runtime.jsx("p", { className: "wsc-hint", id: "wsc-cacheTtl-hint", children: cacheOn ? t("cacheTtlHint") : t("cacheTtlHint") + " " + t("cacheOffHint") }),
					] }),
					react_jsx_runtime.jsxs("div", { className: "wsc-field", children: [
						react_jsx_runtime.jsx("div", { className: "wsc-fieldHead", children: react_jsx_runtime.jsx("span", { className: "wsc-label", children: t("timeSensitiveCacheTtlLabel") }) }),
						react_jsx_runtime.jsx("input", { className: "wsc-input", id: "wsc-timeSensitiveCacheTtl", "aria-label": t("timeSensitiveCacheTtlLabel"), "aria-describedby": "wsc-timeSensitiveCacheTtl-hint", "aria-invalid": state.failedFields.includes("timeSensitiveCacheTtl") || undefined, disabled: !cacheOn && !hasDraft("timeSensitiveCacheTtl"), value: state.stagedText("timeSensitiveCacheTtl") ?? String(state.value.timeSensitiveCacheTtl ?? ""), onChange: (e) => card.edit("timeSensitiveCacheTtl", e.target.value), inputMode: "numeric" }),
						react_jsx_runtime.jsx("p", { className: "wsc-hint", id: "wsc-timeSensitiveCacheTtl-hint", children: t("timeSensitiveCacheTtlHint") }),
					] }),
					] }),
				] }),
				react_jsx_runtime.jsxs("section", { className: "wsc-group", "aria-labelledby": "wsc-heading-shaping", children: [
					react_jsx_runtime.jsx("h4", { id: "wsc-heading-shaping", className: "wsc-sectionTitle", children: t("shapingTitle") }),
					react_jsx_runtime.jsx("p", { className: "wsc-hint", children: t("tierControlled") }),
					react_jsx_runtime.jsxs("div", { className: "wsc-grid", children: [
					// A language tag is free text ("en", "zh-CN", …), not an enum: keeping
					// it as a select with no options threw on render.
					react_jsx_runtime.jsxs("div", { className: "wsc-field", children: [
						react_jsx_runtime.jsx("div", { className: "wsc-fieldHead", children: react_jsx_runtime.jsx("span", { className: "wsc-label", children: t("langLabel") }) }),
						react_jsx_runtime.jsx("input", {
							className: "wsc-input",
							"id": "wsc-language", "name": "language", "aria-label": t("langLabel"),
							"aria-invalid": state.failedFields.includes("language") || undefined,
							placeholder: t("langPlaceholder"),
							value: state.stagedText("language") ?? String(state.value.language ?? ""),
							onChange: (e) => card.edit("language", e.target.value),
						}),
					] }),
					react_jsx_runtime.jsx(SelectField, { id: "wsc-recency", label: t("recencyLabel"), value: selVal("recency", "any"), options: recencyOptions, invalid: state.failedFields.includes("recency"), onChange: (v) => card.edit("recency", v) }),
					react_jsx_runtime.jsx(SelectField, { id: "wsc-dedupStrategy", label: t("dedupLabel"), value: selVal("dedupStrategy", "url"), options: dedupOptions, invalid: state.failedFields.includes("dedupStrategy"), onChange: (v) => card.edit("dedupStrategy", v) }),
					] }),
				] }),
				react_jsx_runtime.jsxs("section", { className: "wsc-group", "aria-labelledby": "wsc-heading-advanced", children: [
					react_jsx_runtime.jsx("h4", { id: "wsc-heading-advanced", className: "wsc-sectionTitle", children: t("advancedTitle") }),
					react_jsx_runtime.jsx("p", { className: "wsc-hint", children: t("advancedHint") }),
					react_jsx_runtime.jsxs("div", { className: "wsc-grid", children: [
					// Every Config field the provider reads is reachable from the
					// card; nothing here requires editing the config file by hand.
					react_jsx_runtime.jsxs("div", { className: "wsc-field", children: [
						react_jsx_runtime.jsx("div", { className: "wsc-fieldHead", children: react_jsx_runtime.jsx("span", { className: "wsc-label", children: t("breakerThresholdLabel") }) }),
						react_jsx_runtime.jsx("input", { className: "wsc-input", id: "wsc-breakerThreshold", "aria-label": t("breakerThresholdLabel"), "aria-invalid": state.failedFields.includes("breakerThreshold") || undefined, value: state.stagedText("breakerThreshold") ?? String(state.value.breakerThreshold ?? ""), onChange: (e) => card.edit("breakerThreshold", e.target.value), inputMode: "numeric" }),
					] }),
					react_jsx_runtime.jsxs("div", { className: "wsc-field", children: [
						react_jsx_runtime.jsx("div", { className: "wsc-fieldHead", children: react_jsx_runtime.jsx("span", { className: "wsc-label", children: t("breakerCooldownLabel") }) }),
						react_jsx_runtime.jsx("input", { className: "wsc-input", id: "wsc-breakerCooldownMs", "aria-label": t("breakerCooldownLabel"), "aria-invalid": state.failedFields.includes("breakerCooldownMs") || undefined, value: state.stagedText("breakerCooldownMs") ?? String(state.value.breakerCooldownMs ?? ""), onChange: (e) => card.edit("breakerCooldownMs", e.target.value), inputMode: "numeric" }),
					] }),
					react_jsx_runtime.jsxs("div", { className: "wsc-field", children: [
						react_jsx_runtime.jsx("div", { className: "wsc-fieldHead", children: react_jsx_runtime.jsx("span", { className: "wsc-label", children: t("includeDomainsLabel") }) }),
						react_jsx_runtime.jsx("input", { className: "wsc-input", id: "wsc-includeDomains", "aria-label": t("includeDomainsLabel"), "aria-describedby": ["wsc-includeDomains-hint", state.diagnostics?.domains ? "wsc-domains-error" : undefined].filter(Boolean).join(" "), "aria-invalid": state.failedFields.includes("includeDomains") || undefined, value: state.stagedText("includeDomains") ?? String(state.value.includeDomains ?? ""), onChange: (e) => card.edit("includeDomains", e.target.value) }),
						react_jsx_runtime.jsx("p", { className: "wsc-hint", id: "wsc-includeDomains-hint", children: t("includeDomainsHint") }),
					] }),
					react_jsx_runtime.jsxs("div", { className: "wsc-field", children: [
						react_jsx_runtime.jsx("div", { className: "wsc-fieldHead", children: react_jsx_runtime.jsx("span", { className: "wsc-label", children: t("excludeDomainsLabel") }) }),
						react_jsx_runtime.jsx("input", { className: "wsc-input", id: "wsc-excludeDomains", "aria-label": t("excludeDomainsLabel"), "aria-describedby": ["wsc-excludeDomains-hint", state.diagnostics?.domains ? "wsc-domains-error" : undefined].filter(Boolean).join(" "), "aria-invalid": state.failedFields.includes("excludeDomains") || undefined, value: state.stagedText("excludeDomains") ?? String(state.value.excludeDomains ?? ""), onChange: (e) => card.edit("excludeDomains", e.target.value) }),
						react_jsx_runtime.jsx("p", { className: "wsc-hint", id: "wsc-excludeDomains-hint", children: t("excludeDomainsHint") }),
					] }),
					react_jsx_runtime.jsx(SelectField, { id: "wsc-tavilySearchDepth", label: t("tavilySearchDepthLabel"), value: selVal("tavilySearchDepth", "basic"), options: [{ value: "basic", label: t("tavilyBasic") }, { value: "advanced", label: t("tavilyAdvanced") }], invalid: state.failedFields.includes("tavilySearchDepth"), onChange: (v) => card.edit("tavilySearchDepth", v) }),
					react_jsx_runtime.jsx(SelectField, { id: "wsc-breakerEnabled", label: t("breakerEnabledLabel"), value: selVal("breakerEnabled", "true"), options: boolOptions, invalid: state.failedFields.includes("breakerEnabled"), onChange: (v) => card.edit("breakerEnabled", v) }),
					react_jsx_runtime.jsx(SelectField, { id: "wsc-historyEnabled", label: t("historyEnabledLabel"), value: selVal("historyEnabled", "true"), options: boolOptions, invalid: state.failedFields.includes("historyEnabled"), onChange: (v) => card.edit("historyEnabled", v) }),
					react_jsx_runtime.jsxs("div", { className: "wsc-field", children: [
						react_jsx_runtime.jsx(SelectField, { id: "wsc-multiQueryEnabled", label: t("multiQueryEnabledLabel"), value: selVal("multiQueryEnabled", "false"), options: boolOptions, invalid: state.failedFields.includes("multiQueryEnabled"), disabled: officialLocked("multiQueryEnabled"), describedBy: "wsc-multiQuery-hint", onChange: (v) => card.edit("multiQueryEnabled", v) }),
						react_jsx_runtime.jsx("p", { className: "wsc-hint", id: "wsc-multiQuery-hint", children: t("multiQueryHint") }),
					] }),
					react_jsx_runtime.jsxs("div", { className: "wsc-field", children: [
						react_jsx_runtime.jsx(SelectField, { id: "wsc-deepCoverage", label: t("deepCoverageLabel"), value: thorough ? "true" : selVal("deepCoverage", "false"), options: boolOptions, invalid: state.failedFields.includes("deepCoverage"), disabled: officialLocked("deepCoverage") || thorough, describedBy: "wsc-deepCoverage-hint", onChange: (v) => card.edit("deepCoverage", v) }),
						react_jsx_runtime.jsx("p", { className: "wsc-hint", id: "wsc-deepCoverage-hint", children: t("deepCoverageHint") }),
					] }),
					react_jsx_runtime.jsxs("div", { className: "wsc-field", children: [
						react_jsx_runtime.jsx(SelectField, { id: "wsc-readerFallback", label: t("readerFallbackLabel"), value: selVal("readerFallback", "false"), options: boolOptions, invalid: state.failedFields.includes("readerFallback"), describedBy: "wsc-readerFallback-hint", onChange: (v) => card.edit("readerFallback", v) }),
						react_jsx_runtime.jsx("p", { className: "wsc-hint", id: "wsc-readerFallback-hint", children: t("readerFallbackHint") }),
					] }),
					react_jsx_runtime.jsxs("div", { className: "wsc-field", children: [
						react_jsx_runtime.jsx(SelectField, { id: "wsc-deepseekApiEnabled", label: t("deepseekApiLabel"), value: deepseekApiOn ? "true" : "false", options: boolOptions, invalid: state.failedFields.includes("deepseekApiEnabled"), disabled: overridden === true, describedBy: overridden ? "wsc-override-hint wsc-deepseekApiEnabled-hint" : "wsc-deepseekApiEnabled-hint", onChange: (v) => card.edit("deepseekApiEnabled", v) }),
						react_jsx_runtime.jsx("p", { className: "wsc-hint", id: "wsc-deepseekApiEnabled-hint", children: t("deepseekApiHint") }),
					] }),
					react_jsx_runtime.jsxs("div", { className: "wsc-field", children: [
						react_jsx_runtime.jsx("div", { className: "wsc-fieldHead", children: react_jsx_runtime.jsx("span", { className: "wsc-label", children: t("readerBaseURLLabel") }) }),
						react_jsx_runtime.jsx("input", { className: "wsc-input", id: "wsc-readerBaseURL", "aria-label": t("readerBaseURLLabel"), "aria-describedby": "wsc-readerBaseURL-hint", "aria-invalid": state.failedFields.includes("readerBaseURL") || undefined, disabled: selVal("readerFallback", "false") !== "true", value: state.stagedText("readerBaseURL") ?? String(state.value.readerBaseURL ?? ""), onChange: (e) => card.edit("readerBaseURL", e.target.value) }),
						react_jsx_runtime.jsx("p", { className: "wsc-hint", id: "wsc-readerBaseURL-hint", children: t("readerBaseURLHint") }),
					] }),
					react_jsx_runtime.jsx(SelectField, { id: "wsc-rerank", label: t("rerankLabel"), value: thorough ? "true" : selVal("rerank", "false"), options: boolOptions, invalid: state.failedFields.includes("rerank"), disabled: officialLocked("rerank") || thorough, describedBy: official || thorough ? "wsc-intervention-hint" : undefined, onChange: (v) => card.edit("rerank", v) }),
					react_jsx_runtime.jsx(SelectField, { id: "wsc-safeSearch", label: t("safeSearchLabel"), value: selVal("safeSearch", "true"), options: boolOptions, invalid: state.failedFields.includes("safeSearch"), onChange: (v) => card.edit("safeSearch", v) }),
					react_jsx_runtime.jsx(SelectField, { id: "wsc-resultTelemetry", label: t("telemetryLabel"), value: selVal("resultTelemetry", "true"), options: boolOptions, invalid: state.failedFields.includes("resultTelemetry"), disabled: officialLocked("resultTelemetry"), describedBy: official ? "wsc-intervention-hint" : undefined, onChange: (v) => card.edit("resultTelemetry", v) }),
					react_jsx_runtime.jsx(SelectField, { id: "wsc-resultHeader", label: t("resultHeaderLabel"), value: selVal("resultHeader", "true"), options: boolOptions, invalid: state.failedFields.includes("resultHeader"), disabled: officialLocked("resultHeader"), describedBy: official ? "wsc-intervention-hint" : undefined, onChange: (v) => card.edit("resultHeader", v) }),
					] }),
				] }),
			] });
		}

		/**
		 * The settings-nav glyph for this section.
		 *
		 * The shell renders `settings.section.icon` by section id and otherwise
		 * keeps its generic gear, so this component exists to say what the
		 * section is: a magnifier whose lens holds three result bars — search
		 * plus the aggregation the plugin actually performs.
		 *
		 * Drawn here rather than imported: the host's icon set is a private
		 * export that moves between versions, and this bundle depends only on
		 * `react` and `react/jsx-runtime`. `currentColor` inherits the nav row's
		 * own color, so light, dark and active states need no extra plumbing.
		 *
		 * @param {object} props `{ size, active }` — requested square edge and
		 *   whether this section is the selected one.
		 */
		function WebSearchIcon(props) {
			const size = Number.isFinite(props && props.size) && props.size > 0 ? props.size : 16;
			const active = props !== undefined && props !== null && props.active === true;
			// A selected row reads slightly heavier; the bars also come up to
			// full opacity so the glyph does not look washed out on the
			// active-cell background.
			const strokeWidth = active ? 1.7 : 1.35;
			const barOpacity = active ? 1 : 0.82;
			return react_jsx_runtime.jsxs("svg", {
				width: size, height: size, viewBox: "0 0 16 16",
				fill: "none", stroke: "none",
				"aria-hidden": "true", focusable: "false",
				children: [
					react_jsx_runtime.jsx("circle", {
						cx: 6.9, cy: 6.9, r: 4.15,
						stroke: "currentColor", strokeWidth,
					}),
					react_jsx_runtime.jsx("path", {
						d: "M10.05 10.05L13.3 13.3",
						stroke: "currentColor", strokeWidth, strokeLinecap: "round",
					}),
					react_jsx_runtime.jsx("rect", {
						x: 4.9, y: 5.1, width: 4, height: 0.9, rx: 0.45,
						fill: "currentColor", opacity: barOpacity, stroke: "none",
					}),
					react_jsx_runtime.jsx("rect", {
						x: 4.9, y: 6.6, width: 2.9, height: 0.9, rx: 0.45,
						fill: "currentColor", opacity: barOpacity, stroke: "none",
					}),
					react_jsx_runtime.jsx("rect", {
						x: 4.9, y: 8.1, width: 1.9, height: 0.9, rx: 0.45,
						fill: "currentColor", opacity: active ? 0.72 : 0.55, stroke: "none",
					}),
				],
			});
		}

		/**
		 * The optional-key grid (private instances / metered limits) and the save bar.
		 * @param {object} props { state, card, t }
		 */
		/** Advanced JSON editor for config-declared custom MCP backends. */
		function CustomBackendsEditor(props) {
			const { state, card, t } = props;
			const value = state.stagedText("customBackends") ?? JSON.stringify(state.value.customBackends ?? [], null, 2);
			const invalid = state.failedFields.includes("customBackends");
			const customDiagnostics = state.diagnostics?.customBackends ?? [];
			const editorErrorIds = [
				invalid ? "wsc-custom-invalid-error" : undefined,
				...customDiagnostics.map((_, index) => "wsc-custom-entry-error-" + index),
				state.diagnostics?.domains ? "wsc-domains-error" : undefined,
			].filter(Boolean);
			const editorDescribedBy = [...editorErrorIds, "wsc-custom-hint", "wsc-custom-schema-hint"].join(" ");
			// Discovery state is presentation only: the probe never writes
			// configuration, it fills the pending draft so the operator still
			// reviews and saves it.
			const [discovery, setDiscovery] = react.useState({ running: false, message: "" });
			const entries = (() => {
				try {
					const parsed = JSON.parse(value);
					return Array.isArray(parsed) ? parsed : [];
				} catch {
					return [];
				}
			})();
			const mappingFields = ["resultsPath", "urlField", "titleField", "snippetField", "dateField"];
			const needsDiscovery = (entry) => entry !== null && typeof entry === "object"
				&& (typeof entry.endpoint === "string" || typeof entry.server === "string")
				&& (typeof entry.tool !== "string" || entry.tool === "" || mappingFields.some((k) => typeof entry[k] !== "string"));
			const canDiscover = entries.some(needsDiscovery);
			const discover = async () => {
				const draftAtStart = value;
				setDiscovery({ running: true, message: "" });
				let draft;
				try {
					draft = JSON.parse(value);
				} catch {
					setDiscovery({ running: false, message: t("customDiscoverInvalid") });
					return;
				}
				if (!Array.isArray(draft) || draft.length === 0) {
					setDiscovery({ running: false, message: t("customDiscoverNone") });
					return;
				}
				const next = draft.map((entry) => (entry !== null && typeof entry === "object" ? { ...entry } : entry));
				const notes = [];
				for (let index = 0; index < next.length && index < 8; index++) {
					const entry = next[index];
					if (entry === null || typeof entry !== "object") continue;
					const label = typeof entry.label === "string" && entry.label !== "" ? entry.label : String(entry.id ?? index);
					if (!needsDiscovery(entry)) {
						notes.push(label + ": " + t("customDiscoverSkip"));
						continue;
					}
					const endpoint = typeof entry.endpoint === "string" ? entry.endpoint.trim() : "";
					const server = typeof entry.server === "string" ? entry.server.trim() : "";
					if (endpoint === "" && server === "") {
						notes.push(label + ": " + t("customDiscoverNone"));
						continue;
					}
					let payload;
					try {
						const response = await fetch("/api/unified-search/mcp-inspect", {
							method: "POST",
							credentials: "same-origin",
							headers: { "content-type": "application/json", accept: "application/json" },
							body: JSON.stringify({
								...(server !== "" && endpoint === "" ? { server } : { endpoint }),
								...(typeof entry.authRef === "string" && entry.authRef !== "" ? { authRef: entry.authRef } : {}),
								...(typeof entry.tool === "string" && entry.tool !== "" ? { tool: entry.tool } : {}),
							}),
						});
						payload = await response.json().catch(() => undefined);
					} catch (error) {
						notes.push(label + ": " + String(error && error.message ? error.message : error).slice(0, 120));
						continue;
					}
					if (payload === undefined || payload.ok !== true) {
						notes.push(label + ": " + String(payload && payload.error !== undefined ? payload.error : "probe failed").slice(0, 140));
						continue;
					}
					if (payload.mapping !== undefined) {
						if (typeof entry.tool !== "string" || entry.tool === "") entry.tool = payload.tool;
						if (payload.stateless === true && entry.stateless === undefined) entry.stateless = true;
						// A labeled-text server needs its format recorded, otherwise
						// the parser looks for a JSON array that never arrives.
						if (payload.mapping.format === "text" && entry.format === undefined) entry.format = "text";
						for (const key of mappingFields) {
							if (typeof entry[key] !== "string") entry[key] = payload.mapping[key];
						}
						notes.push(label + ": " + (payload.tool ?? "?") + " → " + (payload.mapping.resultsPath === "" ? "(root)" : payload.mapping.resultsPath) + " [" + payload.count + "]");
						continue;
					}
					notes.push(label + ": " + String(payload.note ?? payload.error ?? "no mapping").slice(0, 140));
				}
				// Discovery is async; an edit typed while the probe ran must win.
				if (card.currentCustomBackendsText() !== draftAtStart) {
					setDiscovery({ running: false, message: t("customDiscoverChanged") });
					return;
				}
				card.edit("customBackends", JSON.stringify(next, null, 2));
				setDiscovery({ running: false, message: t("customDiscoverDone") + " — " + notes.join(" · ") });
			};
			return react_jsx_runtime.jsxs(react_jsx_runtime.Fragment, { children: [
				react_jsx_runtime.jsxs("section", { className: "wsc-group", "aria-labelledby": "wsc-heading-custom", children: [
					react_jsx_runtime.jsx("h4", { id: "wsc-heading-custom", className: "wsc-sectionTitle", children: t("customTitle") }),
					react_jsx_runtime.jsx("p", { className: "wsc-hint", id: "wsc-custom-hint", children: t("customHint") }),
					react_jsx_runtime.jsxs("div", { className: "wsc-customSurface", children: [
						react_jsx_runtime.jsx("textarea", {
							className: "wsc-input wsc-json",
							id: "wsc-customBackends", name: "customBackends",
							"aria-label": t("customTitle"),
							"aria-describedby": editorDescribedBy,
							"aria-invalid": invalid || undefined,
							spellCheck: false,
							value,
							onChange: (e) => card.edit("customBackends", e.target.value),
						}),
						react_jsx_runtime.jsxs("div", { className: "wsc-row", children: [
							react_jsx_runtime.jsx("button", {
								type: "button",
								className: "wsc-btn wsc-btnGhost",
								id: "wsc-customDiscover",
								disabled: discovery.running || !canDiscover,
								"aria-busy": discovery.running ? "true" : undefined,
								onClick: discover,
								children: discovery.running ? t("customDiscovering") : t("customDiscover"),
							}),
							discovery.message !== "" && react_jsx_runtime.jsx("span", {
								className: "wsc-hint",
								role: "status",
								id: "wsc-customDiscoverStatus",
								children: discovery.message,
							}),
						] }),
						invalid && react_jsx_runtime.jsx("p", { id: "wsc-custom-invalid-error", className: "wsc-hint wsc-error", role: "status", children: t("customInvalid") }),
						...(customDiagnostics.map((message, index) => react_jsx_runtime.jsx("p", {
							id: "wsc-custom-entry-error-" + index,
							className: "wsc-hint wsc-error", role: "status", children: t("customEntryInvalid") + ": " + message,
						}, "customErr" + index))),
						state.diagnostics?.domains && react_jsx_runtime.jsx("p", { id: "wsc-domains-error", className: "wsc-hint wsc-error", role: "status", children: t("domainsInvalid") + ": " + state.diagnostics.domains }),
						react_jsx_runtime.jsx("p", { className: "wsc-hint", id: "wsc-custom-schema-hint", children: t("customSchemaHint") }),
					] }),
				] }),
			] });
		}

		function OptionalKeysAndActions(props) {
			const { state, card, t } = props;
			return react_jsx_runtime.jsxs(react_jsx_runtime.Fragment, { children: [
				react_jsx_runtime.jsxs("section", { className: "wsc-group", "aria-labelledby": "wsc-heading-optional", children: [
					react_jsx_runtime.jsx("h4", { id: "wsc-heading-optional", className: "wsc-sectionTitle", children: t("optionalTitle") }),
					react_jsx_runtime.jsx("div", { className: "wsc-grid", children: OPTIONAL_KEYS.map((b) => {
					// failedKeys is [{ref, reason}], not a string array: the old
					// `.includes(b.keyEnv)` never matched, so failures stayed silent.
					const failure = (state.failedKeys ?? []).find((f) => f && f.ref === b.keyEnv);
					return react_jsx_runtime.jsxs("div", { className: "wsc-field", children: [
						react_jsx_runtime.jsxs("div", { className: "wsc-fieldHead", children: [
							react_jsx_runtime.jsx("span", { className: "wsc-label", children: t("keyLabel", { id: t("backend" + b.id.charAt(0).toUpperCase() + b.id.slice(1)) }) }),
							react_jsx_runtime.jsx("span", { className: "wsc-badge" + (keyStatus(state, b.keyEnv, t).on ? " wsc-badgeOn" : ""), children: keyStatus(state, b.keyEnv, t).text }),
						] }),
						react_jsx_runtime.jsx("input", {
							className: "wsc-keyInput", type: "password", autoComplete: "off",
					id: "wsc-key-" + b.keyEnv, name: b.keyEnv,
							"aria-describedby": [failure ? "wsc-key-error-" + b.keyEnv : undefined, state.writable === false ? "wsc-read-only-scope" : undefined].filter(Boolean).join(" ") || undefined,
							"aria-invalid": failure ? true : undefined,
							"aria-label": t("keyLabel", { id: t("backend" + b.id.charAt(0).toUpperCase() + b.id.slice(1)) }),
							disabled: state.writable === false || (state.keyState[b.keyEnv]?.configured && state.keyState[b.keyEnv]?.writable === false),
							placeholder: state.writable === false ? t("readOnly") : b.keyEnv,
							value: state.stagedKeys[b.keyEnv] ?? "",
							onChange: (e) => card.editKey(b.keyEnv, e.target.value),
						}),

						failure && react_jsx_runtime.jsx("p", { className: "wsc-hint wsc-error", id: "wsc-key-error-" + b.keyEnv, role: "status", "aria-live": "polite", children: t("keyFailed") + (failure.reason ? ": " + failureReasonText(failure.reason, t) : "") }),
					] }, b.id);
					}) }),
				] }),
				state.stagedCount > 0 && react_jsx_runtime.jsx("p", { className: "wsc-hint", role: "status", children: t("unsavedHint") }),
				state.legacyBatch && state.stagedFieldCount > 1 && react_jsx_runtime.jsx("p", { className: "wsc-hint wsc-warn", children: t("legacyBatchHint") }),
				react_jsx_runtime.jsxs("div", { className: "wsc-actions", children: [
					react_jsx_runtime.jsx("button", { type: "button", className: "wsc-btn", disabled: state.writable === false, "aria-disabled": state.saving ? "true" : undefined, onClick: () => { if (!state.saving) card.save(); }, children: state.saving ? t("saving") : t("save") }),
					(state.stagedCount > 0) && react_jsx_runtime.jsx("button", { type: "button", className: "wsc-btn wsc-btnGhost", disabled: state.saving, onClick: () => card.discard(), children: t("discard") }),
					react_jsx_runtime.jsxs("span", { className: "wsc-live", role: "status", "aria-live": "polite", children: [
						state.failed && !state.conflict && state.partialApplied === 0 && react_jsx_runtime.jsx("span", { className: "wsc-status wsc-error", children: t("saveFailed") }),
						state.partialApplied > 0 && react_jsx_runtime.jsx("span", { className: "wsc-status wsc-error", children: t("savePartial", { n: state.partialApplied }) }),
						state.droppedDrafts > 0 && react_jsx_runtime.jsx("span", { className: "wsc-status wsc-warn", children: t("draftsDropped", { n: state.droppedDrafts }) }),
						state.toggleFailed && react_jsx_runtime.jsx("span", { className: "wsc-status wsc-error", children: t("toggleFailed") + (state.toggleConflict ? " — " + t("conflict") : "") }),
						(state.failedFields.length > 0) && react_jsx_runtime.jsx("span", { className: "wsc-status wsc-warn", children: t("invalidFields") + " " + state.failedFields.map((f) => t({ cacheTtl: "cacheTtlLabel", timeSensitiveCacheTtl: "timeSensitiveCacheTtlLabel", breakerThreshold: "breakerThresholdLabel", breakerCooldownMs: "breakerCooldownLabel", backendTimeoutMs: "timeoutLabel", numResults: "numResultsLabel", concurrency: "concurrencyLabel" }[f] ?? f)).join(", ") }),
						state.conflict && react_jsx_runtime.jsx("span", { className: "wsc-status wsc-warn", children: t("conflictHint") }),
						!state.failed && !state.saving && state.savedAt > 0 && react_jsx_runtime.jsx("span", { className: "wsc-status", children: t("savedOk") }),
					] }),
					state.conflict && react_jsx_runtime.jsx("button", { type: "button", className: "wsc-btn wsc-btnGhost", disabled: state.saving, onClick: () => card.retry(), children: t("retry") }),
				] }),
			] });
		}

		function UnifiedSearchSection(props) {
			const state = props.useUnifiedSearchCard((snapshot) => snapshot);
			const card = { edit: props.edit, setToggle: props.setToggle, reset: props.reset, editKey: props.editKey, save: props.save, discard: props.discard, retry: props.retry, clearOverride: props.clearOverride, retryCredentials: props.retryCredentials, currentCustomBackendsText: props.currentCustomBackendsText };
			react.useEffect(() => {
				if (state.focusRequest <= 0) return;
				if (!(state.failedFields?.length > 0)) return;
				if (typeof document === "undefined") return;
				document.querySelector('.wsc-input[aria-invalid="true"]')?.focus();
			}, [state.focusRequest]);
			// Occupants of settings.plugin.item render inside the tab's <ul>; use <li>.
			if (!state.ready) {
				return react_jsx_runtime.jsx("div", { className: "wsc-card wsc-stateText", role: "status", "aria-live": "polite", "aria-busy": "true", children: props.t("loading") });
			}
			// No snapshot at all (404/503): showing "0/13 enabled" plus live
			// controls would be a fabricated state. Explain it and offer a retry.
			if (state.unavailable) {
				return react_jsx_runtime.jsxs("div", { className: "wsc-card", children: [
					react_jsx_runtime.jsx("p", { role: "status", "aria-live": "polite", className: "wsc-stateText", children: props.t("unavailable") }),
					react_jsx_runtime.jsxs("div", { className: "wsc-actions wsc-actionsStatic", children: [
						react_jsx_runtime.jsx("button", { type: "button", className: "wsc-btn", onClick: () => props.retry(), children: props.t("retry") }),
						state.stagedCount > 0 && react_jsx_runtime.jsx("button", { type: "button", className: "wsc-btn wsc-btnGhost", onClick: () => props.discard(), children: props.t("discard") }),
					] }),
				] });
			}

			const toggleField = (id) => "enable" + id.charAt(0).toUpperCase() + id.slice(1);

			// Status summary: enabled backends + configured keys at a glance.
			const override = Array.isArray(state.value.enabledBackends)
				? state.value.enabledBackends.filter((id) => KNOWN_IDS.includes(id))
				: [];
			// An explicit enabledBackends list wins over the toggles in the engine,
			// so the status strip and the all-off hint must describe that list, not
			// the toggle positions the engine ignores.
			const enabledCount = override.length > 0
				? override.length
				: BACKENDS.filter((b) => state.value[toggleField(b.id)] === true).length
					+ SWITCH_BACKENDS.filter((b) => state.value[b.field] === true).length;
			const keysReady = KEYED.filter((b) => state.keyState[b.keyEnv]?.configured).length;

			// Only a non-empty known list overrides the per-backend switches.
			// `override` is already filtered to known backend ids above.
			const overrideIds = override;
			const overridden = overrideIds.length > 0;
			// A legacy snapshot may expose the effective list without the
			// user/base layers; treat that as a fixed base override, not as a
			// user-clearable one.
			const overrideSource = overridden ? (state.overrideSource ?? "base") : undefined;
			return react_jsx_runtime.jsxs("div", { className: "wsc-card", "aria-busy": state.saving ? "true" : undefined, children: [
				react_jsx_runtime.jsx(StatusSummary, {
					state, enabledCount, hasOverride: overridden, keysReady,
					overrideSource, overrideClearing: state.overrideClearing,
					overrideFailed: state.overrideFailed, onClearOverride: () => card.clearOverride(),
					onRetryCredentials: () => card.retryCredentials(), onRetryLoad: () => card.retry(), t: props.t,
				}),
				// A read-only snapshot (scope locked by the host) must not render
				// live toggles: fieldset disabled disables every descendant input,
				// select and button without relying on each call site.
				react_jsx_runtime.jsxs("fieldset", {
					disabled: state.writable === false,
					className: "wsc-fieldset",
					"aria-label": props.t("title"),
					"aria-describedby": state.writable === false ? "wsc-read-only-scope" : undefined,
					children: [
					react_jsx_runtime.jsx(BackendToggles, { state, card, toggleField, overridden, overrideIds, t: props.t }),
					react_jsx_runtime.jsx(CustomBackendsEditor, { state, card, t: props.t }),
					react_jsx_runtime.jsx(SettingsFields, { state, card, t: props.t, overridden, overrideIds }),
					],
				}),
				react_jsx_runtime.jsx(OptionalKeysAndActions, { state, card, t: props.t }),
			] });
		}

		/**
		 * Plugin entry: register the card into the settings plugins page.
		 * Compatibility: the legacy `settingsScope` client service was removed on
		 * the 0.2.x line; the card binds whichever data source the build offers
		 * (see selectBridge) and registers the section unconditionally.
		 */
		// DSH 0.2.x registers each remote namespace as its own service key
		// (`remote.<namespace>`). Undeclared access throws instead of returning
		// undefined, so the namespace must be declared in inject for key saves
		// and credential reads. The official settings models plugin declares
		// the same key.
		const inject = ["slots", "locale", "remote", "remote.credentials"];
		/**
		 * Resolve the settings data source for this build, in order:
		 *  1. the legacy `settingsScope` service (DSH <= 0.1.6 line, or a shim);
		 *  2. this plugin's own fenced settings routes (0.2.x line, where the
		 *     client service was removed and the settings shell renders client
		 *     slot sections only);
		 *  3. an unavailable bridge -- the section still registers and the card
		 *     explains itself through its read-only banner.
		 */
		function selectBridge(ctx) {
			try {
				const scope = optionalService(ctx, "settingsScope");
				if (scope !== undefined && scope !== null && typeof scope.bind === "function") {
					const bound = scope.bind({ namespace: PLUGIN_NS });
					if (bound !== undefined && bound !== null
						&& typeof bound.getSnapshot === "function" && typeof bound.subscribe === "function") {
						return bound;
					}
				}
			} catch (_noSettingsScope) { /* fall through to the routes bridge */ }
			return new SettingsRoutesBridge();
		}
		function apply(ctx) {
			try {
				if (typeof ctx?.locale?.register === "function") {
					if (typeof ctx.effect === "function") ctx.effect(() => ctx.locale.register(NS, { zh, en }), "websearch: copy dictionaries");
					else ctx.locale.register(NS, { zh, en });
				}
			} catch (_noLocale) { /* the label fallback below covers a missing locale */ }
			const bridge = selectBridge(ctx);
			if (typeof bridge.load === "function") void bridge.load();
			const connection = optionalService(ctx, "connection");
			const remote = optionalService(ctx, "remote");
			const controller = new UnifiedSearchCardController(bridge, connection, remote);
			// The store subscription and late fetch responses outlive the section
			// unless the controller is detached with the plugin.
			try {
				if (typeof ctx.effect === "function") ctx.effect(() => () => controller.dispose(), "websearch: card controller");
			} catch (_noEffect) { /* the host owns disposal */ }
			// Credential invalidations: 0.2.x forwards `credentials/reference-updated`;
			// older lines forwarded `credentials/updated`. Subscribe to whichever
			// event face this build exposes; a missing face must not abort apply().
			const subscribeRemote = (event, listener, label) => {
				try {
					if (remote === undefined || remote === null || typeof remote.$on !== "function") return;
					const subscribe = () => remote.$on(event, listener);
					if (typeof ctx.effect === "function") ctx.effect(subscribe, label);
					else subscribe();
				} catch (_noEventFace) { /* this build does not forward that event */ }
			};
			const onCredentialEvent = (ref) => (typeof ref === "string" ? controller.readCredential(ref) : controller.refreshAllCredentials());
			subscribeRemote("credentials/reference-updated", onCredentialEvent, "websearch: credential invalidations");
			subscribeRemote("credentials/updated", onCredentialEvent, "websearch: credential invalidations");
			// Re-read when another client saves this namespace (settings document
			// revisions travel through the remote event face on 0.2.x).
			subscribeRemote("settings/document-updated", () => { if (typeof bridge.load === "function") void bridge.load(); }, "websearch: settings document invalidations");
			const slots = optionalService(ctx, "slots");
			const translate = (key) => {
				try {
					return typeof ctx?.locale?.bind === "function" ? ctx.locale.bind(NS)(key) : key;
				} catch {
					return key;
				}
			};
			const registerSlot = (name, options, component) => {
				if (slots === undefined || slots === null || typeof slots.inject !== "function" || typeof slots.register !== "function") return;
				try {
					slots.inject(name, () => {
						try {
							return slots.register({ name, ...options }, component);
						} catch {
							return undefined;
						}
					});
				} catch (_noSlot) { /* the host does not declare this slot */ }
			};
			registerSlot("settings.section", {
				id: "websearch",
				order: 16,
				label: () => translate("nav"),
				locale: NS,
				inject: () => controller.inject(),
			}, UnifiedSearchSection);
			// The settings shell paints each nav row's glyph through
			// `settings.section.icon`, addressed by the section id; without a
			// registration for "websearch" it falls back to the generic gear.
			registerSlot("settings.section.icon", {
				id: "websearch",
				order: 16,
				inject: () => ({}),
			}, WebSearchIcon);
			controller.refreshAllCredentials();

			// Interop: devkit (and any third-party plugin) dispatches the window
			// event "dsh-websearch:open-settings" to surface this plugin's
			// settings. The host exposes no section-jump API, so show the path
			// through devkit's toast when available and log it otherwise.
			const onOpenSettings = () => {
				const localized = translate("openSettingsHint");
				const hint = localized !== undefined && localized !== "" && localized !== "openSettingsHint"
					? localized
					: en.openSettingsHint;
				try {
					if (window.__dshDevkit && typeof window.__dshDevkit.toast === "function") {
						window.__dshDevkit.toast(hint, { kind: "info" });
					} else {
						console.info("[dsh-websearch] " + hint);
					}
				} catch (e) { /* best-effort notification */ }
				try {
					window.dispatchEvent(new CustomEvent("dsh-websearch:open-settings:ack"));
				} catch (e) { /* CustomEvent unavailable */ }
			};
			// Probe contract (devkit 0.1.1): ready flag + ack event, so the
			// palette can tell "listener present" from "gracefully absent".
			try {
				window.__dshWebsearchSettingsReady = true;
				// Remove the exact function that was added: an anonymous listener
				// cannot be removed and would stack on every reload.
				window.addEventListener("dsh-websearch:open-settings", onOpenSettings);
				ctx.effect(() => () => {
					window.removeEventListener("dsh-websearch:open-settings", onOpenSettings);
					window.__dshWebsearchSettingsReady = false;
				}, "websearch: open-settings listener");
			} catch (e) { /* non-window env */ }
		}

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});

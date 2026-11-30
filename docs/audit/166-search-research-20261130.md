# 166 — 搜索质量深挖：查询构造 / 融合截断 / 引用落地 / 缓存新鲜度

| 项 | 值 |
| --- | --- |
| 日期 | 2026-11-30 |
| 基线 | `@240xu/dsh-websearch` 2.21.1（`ebf8284`） |
| 性质 | 只读调研。**本文件是唯一改动**：未改 `lib/`、`tests/`、`package.json`，未 commit / push |
| 宿主 | DSH 0.2.3（`/opt/dsh-0233/node_modules/@deepseek-ai/`）；本地 checkout `/home/ova/dsh` 仅 1 个 commit，未查历史 |
| 方法 | 一手优先（官方文档 / 官方 SDK 类型 / 论文 / 规范 / 本机宿主源码）；本机唯一出口 `http://172.30.66.1:1091`；无法验证的条目标 **E** |
| 备注 | 写作期间工作区出现过他人的改动（`scripts/research-eval.mjs`、`eval/*.json`）；本文件未触碰它们，最终 `git status` 里只有本文件 |

---

## 0. 结论摘要（TL;DR）

**四条现状发现**（不是猜测，均有本机可复现证据）：

1. **`rerankSources` 的打分被停用词主导（bug）**：查询 `what is the latest stable version of pnpm` 时，当前实现把
   “What is the best package manager in 2026” 排在 `pnpm.io/installation` 之前——`what/is/the` 在几乎每个候选里命中，
   各记 3/2/1 分，压过了 `pnpm`、`latest` 这两个真正有区分度的词（实测见 §1.2）。
2. **多查询门控把普通短语当多面查询（bug）**：`research and development spending at Apple` 被判为复杂查询并派生
   子查询 `research`；`cats and dogs care tips` 派生 `cats`（实测见 §1.3）。一旦用户开启 `multiQueryEnabled`，
   单事实查询会白白扇出 3 倍，正面撞上 ARAGOG 的“multi-query 反而更差”结论。
3. **我们引用的 “arXiv:2404.01037 (Wang et al.)” 归属错了**：该编号是 **ARAGOG**（Eibich, Nagpal, Fred-Ojala），
   不是 Wang 等；“multi-query 劣于 baseline”这个结论确实成立，但语境是**固定语料 RAG**，不是开放 web（见 §1.4）。
4. **宿主的多查询语义决定了所有“配额”类建议的天花板**：一次 `web_search` 最多 10 条查询、每条查询单独调用一次
   `ctx.web.search`、合并时按 rank **round-robin 交错**并截到 `maxResults`（默认 10）。即在多查询 tool call 里，
   每条查询的有效预算 ≈ `maxResults / 查询数`——宿主已经实现了“按查询配额”（见 §1.5）。

**最值得做的三件事**（详见 §6）：R1 重排 IDF 修正（P0）、Q1 查询策略“先宽后窄”（P1）、T1 时间敏感查询的新鲜度桶（P1）。
**明确不抄**：把 cross-encoder / Cohere / LLM reranker 塞进插件（§7.1）。
**如果只做一件事**：R1（§10）。

---

## 1. 现状核对（先确认我们已有什么）

### 1.1 能力清单

| 能力 | 文件:行 | 现状 | 本报告判断 |
| --- | --- | --- | --- |
| 查询整形 | `lib/prompting.js:50` `shapeQuery` | 剥中英口语前缀（循环 6 次）、压空白、>1500 字符截断；**不做** NFKC、不剥尾标点、不剥包裹引号 | 基本够用，补 Q3（P2） |
| 查询构造指引 | `lib/prompting.js:90` `QUERY_GUIDANCE_*` | 有 EN/ZH 常量，但**本仓库无任何引用**（导出给宿主/代理层用） | 与实际生效的 `research-guidance.js` 重复，需收敛（Q3） |
| 多查询门控 | `lib/multiquery.js:31` `isComplexQuery` | `>60 字符` 或 含 `vs/and/比较/对比/和`；机械切分，`MAX_SUB_QUERIES=3` | 误判率高（F2），需修正（Q2） |
| RRF 融合 | `lib/rrf.js:35` `rrfFuse` | k=60；支持 `weights`（原查询 2、派生 1，`provider.js:871`）；URL 规范化去重；首次出现者保留元数据 | 与 Elastic 现行语义一致，机制不改（§3） |
| 重排 | `lib/util/rank.js:136` `rerankSources` | token 命中：title×3 / snippet×2 / url×1；稳定排序 | 停用词污染（F1），需修（R1） |
| 磁盘缓存 | `lib/cache.js:39` `cacheKeyFor`；`:64` `CACHE_SEMANTICS_VERSION=3` | 键 = 查询/过滤/条数/后端顺序/mode/resultOptions；TTL 全局，默认 900s，上限 86400s（`index.js:218`） | 语义因子没漏，**漏的是时间**（F5 → T1） |
| publishedAt 归一 | `lib/util/time.js:10` `isoPublishedAt` | 只接受 ISO 形状，相对日期（“2 days ago”）直接丢弃 | 与 seam 契约一致；可选增强（T3） |
| 结果呈现头 | `lib/prompting.js:70` `RESULT_HEADER_*` | 已含“每条事实注明来源 URL / 先官方来源 / 新近优先” | 引用提示已经到位，**不要重复加提示词**（§4） |
| 调研指引 | `lib/research-guidance.js:33` `STANDARD_GUIDANCE_TEXT` | balanced 档默认注入；文案是 “Keep queries short and **specific**” | 与 Anthropic 的“先宽后窄”冲突（Q1） |

关键开关默认值（`lib/index.js`）：`rerank=false`（thorough 强制开）、`multiQueryEnabled=false`、`deepCoverage=false`、
`cacheEnabled=true`、`cacheTtl=900`、`numResults=10`、`intervention=balanced`。

### 1.2 发现 F1：重排被停用词主导（实测）

```text
$ node --input-type=module -e '... rerankSources(candidates, "what is the latest stable version of pnpm")'
query tokens: [what, is, the, latest, stable, version, of, pnpm]
1. What is the best package manager in 2026   ← 17 分：命中 what/is/the/latest/stable（**无 pnpm**）
2. pnpm installation                          ← 14 分：命中 pnpm/latest/version/the/is
3. The history of version control             ← 13 分：命中 the/of/version/stable
```

`tokenize`（`rank.js:15`）保留所有长度 ≥2 的 ASCII 词，**没有停用词概念，也没有 IDF**；中文侧按单字切分，
“的/一/下”这类高频字同样会给每个候选加分。重排在 `thorough` 档强制开启，正好是深度研究最需要排序质量的档位。

### 1.3 发现 F2：多查询门控误判（实测）

```text
$ node --input-type=module -e '... isComplexQuery / deriveSubQueries'
"research and development spending at Apple" → complex=true, subs=["research and development spending at Apple","research","development spending at Apple"]
"cats and dogs care tips"                    → complex=true, subs=["cats and dogs care tips","cats","dogs care tips"]
"柔和光线和自然光的区别"                        → complex=true, subs=[原查询]        ← 无空格边界，未切（正确）
"请帮我查一下 Node.js LTS 版本"                 → shape="Node.js LTS 版本", complex=false
"Please help me find the latest pnpm version?" → shape 保留尾 "?"；全角引号 ＂…＂ 未归一
```

问题有两层：① `and` 是英语里最常见的连词之一，把它当分隔符 → 普通短语被判多面；② CJK 用 60 字符阈值，
一个 60 字的中文查询信息量远大于 60 字符英文，实际几乎只能靠分隔词触发。

### 1.4 发现 F3：引用归属错误（`lib/multiquery.js:4`）

`arXiv:2404.01037` 实际是 **ARAGOG: Advanced RAG Output Grading**（Matouš Eibich, Shivay Nagpal, Alexander Fred-Ojala；
摘要见 <https://arxiv.org/abs/2404.01037>）。其结论对我们**有利且更精确**：

> “HyDE and LLM reranking significantly enhance retrieval precision … MMR and Cohere rerank did not exhibit notable
> advantages … **Multi-query approaches underperformed**.”

即：① “多查询劣化”成立，但证据来自**固定语料 RAG 的检索精度**，推广到开放 web 搜索属于外推（标 **E**）；
② 同一篇还给了我们两条“不该抄”的证据（Cohere/MMR rerank 无增益，见 §7）。注释应改为
“ARAGOG (Eibich et al., 2024)”，并在 README 的“权威依据”里同步。

### 1.5 发现 F4：宿主的 maxResults / 多查询语义（一手·源码）

证据：本机 0.2.3 `@deepseek-ai/dsh-web/lib/index.js:313`（`capSources` 在 seam 层再截一次）与
`@deepseek-ai/dsh-tool-web/lib/index.js:284-334`（`runSearchQueries` / `mergeSearchResults`）；
公开仓库同一逻辑：<https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/web/tool-web/src/search.ts>。

| 事实 | 含义 |
| --- | --- |
| `queries` 参数 1–10（`searchMaxQueries` 默认 10） | 模型本来就能一次发多条查询并并行 |
| 每条查询**单独**调用 `ctx.web.search({query, maxResults})` | 插件永远只看到一条查询，无法跨查询协调 |
| 合并：按 rank 轮转（round-robin）交错、URL 去重、截到 `maxResults`（默认 10） | 多查询时每条查询的有效预算 ≈ `10 / N` |
| `maxResults` 每次调用都发（部署上限） | 我们 `min(hostCap, numResults)` 的取值逻辑（`provider.js:350-360`）是对的 |
| seam 再调 `capSources` 并置 `truncated` | 我们 `truncated = maxResults===seamBound && ordered.length>maxResults`（`provider.js:884` 切片、`:899` 置位）语义正确 |

### 1.6 发现 F5：缓存键审计（哪些因子进了键，缺什么）

| 因子 | 是否进键 | 说明 |
| --- | --- | --- |
| 整形后查询 `q` / filters / 条数 / 后端顺序 / mode | ✅ | `cache.js:47-55` |
| intervention、queryShaping、numResults、concurrency、backendTimeoutMs、dedupStrategy、rerank、resultHeader、resultTelemetry、multiQueryEnabled、deepCoverage、include/excludeDomains、queryLanguage、hostMaxResults | ✅ | `index.js:534-552` → `provider.js:419-429` |
| 每后端 apiKeyEnv/baseURL/baseURLs/model/searchDepth/safeSearch/domains | ✅ | `backendCacheKeyFields`（`index.js:559-573`） |
| **时间（日期桶 / 查询新鲜度）** | ❌ | 全局 TTL；`cacheTtl` 可到 24h → “latest X” 会回放旧结果 |
| 熔断/冷却状态 | ❌（设计上） | 2.13.19 已记录为“刻意不进键”，属瞬时健康态 |
| cacheTtl / researchGuidance / historyEnabled / cacheEnabled | ❌（设计上） | 不影响结果内容；researchGuidance 只影响提示词 |

结论：**语义因子没有遗漏**；缺的是“时间语义”。不要为了“看起来更全”往键里塞 cacheTtl 或研究指引——那只会碎片化缓存。

---

## 2. 主题一：查询构造

### 2.1 证据

| # | 机制 / 结论 | 来源 | 类型 | 对我们的含义 |
| --- | --- | --- | --- | --- |
| Q-a | RAG 里 multi-query **劣于** baseline；HyDE 与 LLM rerank 提升检索精度；MMR、Cohere rerank 无显著优势 | <https://arxiv.org/abs/2404.01037> | 一手（论文） | 支持我们“多查询默认关 + 从严门控”；同时提供 §7 的反例 |
| Q-b | 研究 agent “常默认发**又长又具体**的查询，召回很少”；有效做法是**先短而宽 → 评估 → 逐步收窄**；按复杂度分配 effort（单事实 3–10 次工具调用，直接比较 2–4 个子代理，复杂 >10）；多代理约 15× token | <https://www.anthropic.com/engineering/multi-agent-research-system> | 一手（厂商工程博客） | 我们默认档指引写的是“short and specific”，缺“先宽后窄”半句 → Q1 |
| Q-c | 查询 <1500 字符；复杂/多主题查询**拆成多条独立请求**；advanced 深度才“覆盖更多来源/更多面” | <https://docs.tavily.com/documentation/best-practices/best-practices-search> | 一手（厂商文档） | 我们 `QUERY_MAX_CHARS=1500` 与之一致；拆查询应由模型/宿主做，而不是插件机械切 |
| Q-d | Exa 的 `additionalQueries`（1–10 条）**只在 deep 系列**可用；默认 auto/lite 不接受 | <https://docs.exa.ai/reference/search>、<https://github.com/exa-labs/openapi-spec/blob/master/exa-openapi-spec.yaml> | 一手（文档 + OpenAPI） | 厂商自己也把“多查询”当深度模式的开关 → 我们默认关是对的 |
| Q-e | HyDE：用 LLM 生成假想文档，再交给**无监督稠密检索器**编码 | <https://arxiv.org/abs/2212.10496> | 一手（论文） | 机制依赖 embedding 管线；我们是关键词型搜索 API，迁移性 **E** |
| Q-f | Step-Back：抽象出高层概念再推理，评测集中在 STEM / 知识 QA / 多跳**推理** | <https://arxiv.org/abs/2310.06117> | 一手（论文） | 面向推理而非检索召回；对 web 查询构造的收益 **E** |
| Q-g | Rewrite-Retrieve-Read：查询改写桥接“输入文本 vs 检索需求”的鸿沟，但完整方案需要可训练的 rewriter（小模型） | <https://arxiv.org/abs/2305.14283> | 一手（论文） | 证明“改写有用”，但落地需要模型；插件内无模型访问（§7.2） |
| Q-h | Search-R1 / DeepResearcher：让模型**学会**在推理中多次发查询，靠 RL/环境交互训练 | <https://arxiv.org/abs/2503.09516>、<https://arxiv.org/abs/2504.03160> | 一手（论文） | “多轮查询”是训练出来的能力，不是插件能注入的；插件只能给提示词 |

### 2.2 建议卡

#### Q1（P1）查询策略改为“先宽后窄”，并明确多面才拆

- **机制**：首轮用短、宽的查询摸清术语/来源，再逐步收窄；单事实 1–3 条、对比/多实体才拆多条；保留专名/版本/日期；不重复查询
  （工作量分级沿用我们已有预算，只是把“先宽后窄”补进策略）。
- **来源**：<https://www.anthropic.com/engineering/multi-agent-research-system>（“start with short, broad queries, evaluate
  what’s available, then progressively narrow”）；<https://docs.tavily.com/documentation/best-practices/best-practices-search>。
- **为什么适合我们**：`researchGuidance` 默认 true、默认档 balanced 会注入 `STANDARD_GUIDANCE_TEXT`，
  现文案 “Keep queries short and **specific**”（`research-guidance.js:33-35`）只说了“窄”，与 Q-b 的实证相反；
  这是插件在 provider 契约之外**唯一能影响搜索行为的杠杆**（模块注释自述）。
- **最小落地**：`lib/research-guidance.js:33` 改写 1–2 句（+2 行）；`lib/prompting.js:90-103` 的 `QUERY_GUIDANCE_*`
  同步（或直接删除重复、由 `research-guidance.js` 单一持有）；`README.md:186` 档位说明改 1 行；
  `tests/research-guidance.test.js` 断言新短语存在。
- **风险与代价**：模型可能对单事实任务多跑一轮（token ↑）；提示词遵循度不可保证。用现有 `scripts/research-eval.mjs`
  的 161 套件跑 official/balanced A/B，看 `queries/call`、`sources`、`groundedRate`、tokens 四个指标即可判定。
- **优先级**：P1（零依赖、改动 <20 行、覆盖默认档）。

#### Q2（P1）多查询门控修正：只在“明确比较/列表”上派生

- **机制**：① 分隔符收紧为比较/列表标记（`vs/versus/compare/比较/对比`，以及 `、；;。` 等标点）；
  ② `and/和` 仅当两侧都是“像实体的片段”（≥2 个 ASCII token，或 ≥2 个 CJK 字）时才切
  （代价：`sftp 和面板` 这类“单 token + 单词”的中英混排不再自动切，模型仍可自己拆）；
  ③ CJK 长查询阈值按信息量折算（60 ASCII ≈ 24 CJK 字）；④ 变体仍最多 3 条、原查询仍全权重。
- **来源**：<https://arxiv.org/abs/2404.01037>（多查询劣化）；<https://www.anthropic.com/engineering/multi-agent-research-system>
  （按复杂度分配 effort）；<https://docs.exa.ai/reference/search>（多查询只在 deep 模式开放）；实测 F2。
- **为什么适合我们**：默认关（`index.js:230`）所以爆炸半径小；但一旦用户开启，单事实查询会被 “and” 误判成 3 倍扇出，
  正好制造 ARAGOG 描述的劣化条件。修完不影响默认行为，也不需要改 provider 流程。
- **最小落地**：`lib/multiquery.js:19-20`（分隔符/标记正则）、`:31-37`（阈值）、`:45-54`（切分后逐段校验，+18/−6）；
  新建 `tests/multiquery.test.js`（+10 例：上面 F2 的 6 个案例 + 真比较案例 + 长中文）；
  **`lib/cache.js:64` 版本 3→4**（派生规则变了但键字段没变，不 bump 会回放旧派生结果）。
- **风险与代价**：“A and B” 这类**真**双实体请求不再自动派生；补偿是宿主本来就支持一次 1–10 条查询，
  模型可以自己拆。版本 bump 会让缓存冷一次（约 15 分钟），可接受。
- **优先级**：P1。

#### Q3（P2）`shapeQuery` 归一 + 查询指引单一来源

- **机制**：NFKC（全角→半角）、剥尾部 `?？。.` 与首尾空白、剥“整条查询被一对引号包裹”的引号（保留查询内部引号操作符）、
  去零宽字符；把 `QUERY_GUIDANCE_EN/ZH` 与 `research-guidance.js` 的重复收敛到一处。
- **来源**：<https://docs.tavily.com/documentation/best-practices/best-practices-search>（agent 风格查询）；
  实测 F2 第一行（尾 `?` 保留、`＂…＂` 未归一）。
- **为什么适合我们**：`shapeQuery` 是所有非 official 档的入口（`provider.js:364`），残留噪声会同时进入缓存键和所有后端；
  NFKC 不触碰实体字符，风险低。
- **最小落地**：`lib/prompting.js:50-63`（+8/−2）；`tests/up-v281-form.test.js`（+4 断言）。
- **风险与代价**：过度剥引号会改变短语搜索语义 → 只剥“包裹整条查询”的成对引号；NFKC 只在结果变化时应用。
- **优先级**：P2。

---

## 3. 主题二：结果融合、重排与截断

### 3.1 证据

| # | 机制 / 结论 | 来源 | 类型 | 对我们的含义 |
| --- | --- | --- | --- | --- |
| F-a | RRF 论文标题即结论：**优于 Condorcet 与个体 rank learning 方法**；rank-only 无需跨系统分数校准 | <https://cormack.uwaterloo.ca/cormacksigir09-rrf.pdf> | 一手（论文 PDF） | 我们选 RRF 正确；Borda/Condorcet 不必再试（§7.3） |
| F-b | Elastic RRF：`rank_constant` 默认 **60**（越大低排名文档影响越大）；`rank_window_size` 默认 10，**提高可提升相关性但增加开销**，最终结果再裁到 `size`；当前文档支持**每个子检索 weight**（非负，默认 1.0） | <https://www.elastic.co/docs/reference/elasticsearch/rest-apis/retrievers/rrf-retriever> | 一手（厂商文档） | 我们的 k=60、`weights: [2,1]`、`deepCoverage` 的 1.5× 窗口都落在成熟语义内，**机制不需要改** |
| F-c | 宿主多查询合并 = 按 rank round-robin + 去重 + 截断 | §1.5 / <https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/web/tool-web/src/search.ts> | 一手（源码） | “按子问题配额”宿主已经做了；我们内部多查询可以复用同一模式 |
| F-d | ALCE 的后处理实验：**“Rerank boosts citation quality”**（重排不仅影响相关性，也影响引用质量） | <https://arxiv.org/abs/2305.14627> | 一手（论文） | 排序质量值得投入；也支持 R1 的优先级 |
| F-e | Cohere rerank 与 MMR 在受控对比中没有优于 naive baseline | <https://arxiv.org/abs/2404.01037> | 一手（论文） | 反对引入外部 reranker（§7.1） |

### 3.2 交互：一次 tool call 里到底能拿到多少条

| 场景 | 路径 | 最终条数 |
| --- | --- | --- |
| 单查询，balanced | 插件返回 ≤10（`numResults` 与宿主上限取小） | ≤min(host, user) |
| 单查询 + 内部多查询（默认关） | 每变体各自扇出 → RRF → 截到 `maxResults` | ≤maxResults（含可能被融合挤掉的面） |
| 多查询（N 条），宿主合并 | 每条查询各自返回 ≤maxResults → round-robin 交错 → 截到 maxResults | ≤maxResults，**每条查询约 maxResults/N** |
| deepCoverage（thorough 强制开） | 每后端请求 1.5× maxResults → 去重/融合后再截 | 同上，但候选池更大 |

**结论**：`maxResults`/`numResults` 的取值逻辑（`provider.js:350-360`）与 seam 契约一致，没有 bug 可修；
融合/截断层面可改进的只有“内部多查询融合后的截断策略”（F1 卡，P2，因为默认关）；重排层面则有 §3.3 的 R1（P0）。

### 3.3 建议卡

#### F1（P2）按变体配额截断（stratified cut），复用宿主的 round-robin

- **机制**：RRF 融合后，先按“轮次”轮流从每个变体列表各取一条未出现过的来源，直到 `maxResults`；选中集合再按融合分排序。
- **来源**：<https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/web/tool-web/src/search.ts>（宿主实现）；
  <https://www.elastic.co/docs/reference/elasticsearch/rest-apis/retrievers/rrf-retriever>（窗口 + 最终裁剪语义）；
  <https://www.anthropic.com/engineering/multi-agent-research-system>（按子任务划分，避免某个子任务被完全挤掉）。
- **为什么适合我们**：RRF 是 rank-only，一个出现在 3 个变体首页的页面会占满 top-k，而只在某个 facet 出现的来源可能永远进不了
  最终 10 条；宿主在多查询合并上已经用 round-robin 并长期运行，模式被验证过。
- **最小落地**：`lib/rrf.js` 新增 `selectWithQuota(lists, fusedScores, n)`（+28）；`lib/provider.js:871-884` 接入（+8）；
  `tests/up-rrf.test.js`（+6）。
- **风险与代价**：牺牲“跨变体共识”排序，可能降低相关性；只建议在 multiQuery 模式启用，并用 161 eval 的
  `sources`/`groundedRate` 做 A/B。收益未实测 → **E**。
- **优先级**：P2（默认关；等 Q2 修完再评估）。

#### R1（P0）重排打分改 IDF 加权 + 停用词抑制

- **机制**：把“命中一个 query token 就按 title×3 / snippet×2 / url×1 加分”改为 IDF 加权
  `score = Σ idf(t) × fieldWeight(t)`，`idf(t)=log(1+(N+1)/(df(t)+1))`（N=候选集大小，df=含该 token 的候选数）；
  `df/N > 0.5` 的 token 视为停用词（权重 0）；候选集 `N<5` 时回退现有计数（IDF 不稳定）。
- **来源**：<https://www.staff.city.ac.uk/~sbrp622/papers/foundations_bm25_review.pdf>（BM25 综述：IDF 与词频饱和）、
  <https://lucene.apache.org/core/9_12_0/core/org/apache/lucene/search/similarities/BM25Similarity.html>（工业实现
  `idf(docFreq, docCount)`）、<https://arxiv.org/abs/2305.14627>（ALCE：rerank 同时提升引用质量）。
- **为什么适合我们**：§1.2 的实测复现——`what/is/the` 在几乎所有候选里命中，把 `pnpm.io/installation` 压到第二；
  排序直接决定 `ordered.slice(0, maxResults)`（`provider.js:884`）后模型看到哪 10 条，所以这是**正确性**修复，不是调优。
- **最小落地**：`lib/util/rank.js:118-142`（`scoreSource`/`rerankSources`，+45/−10，新增 `idfFromCandidates`）；
  `tests/up-rank.test.js`（+60：F1 复现、单候选回退、全停用词查询、CJK 单字 df 抑制、确定性）；
  `lib/cache.js:64` `CACHE_SEMANTICS_VERSION` 3→4（rerank 键字段不变但语义变了）。
- **风险与代价**：小候选集 IDF 噪声（回退兜底）；短查询/全停用词查询的排序会变化（有测试覆盖）；只影响
  `rerank=true`（thorough 强制开 / 用户显式开），default balanced 完全不变；需 161 eval A/B 确认 `groundedRate`/`sources` 不降。
- **优先级**：P0。

---

## 4. 主题三：引用落地（citation grounding）

### 4.1 业界怎么做（证据）

| # | 机制 | 来源 | 类型 |
| --- | --- | --- | --- |
| C-a | Anthropic Citations：模型对**源文档的句子/片段**给出精确引用；`CitationsWebSearchResultLocation { cited_text, url, title, encrypted_index }`、`CitationsSearchResultLocation { cited_text, search_result_index, start_block_index, end_block_index, source }`；公告称内置引用比多数自建实现 recall 高最多 15%，客户案例把“来源幻觉与格式问题”从 10% 降到 0% | <https://www.anthropic.com/news/introducing-citations-api>、<https://github.com/anthropics/anthropic-sdk-typescript/blob/main/src/resources/messages/messages.ts> | 一手（公告 + 官方 SDK 类型） |
| C-b | OpenAI web search：返回 `url_citation` 注解（`url`/`title`/`start_index`/`end_index`）；`search_context_size: low\|medium\|high`（默认 medium，控制上下文预算） | <https://github.com/openai/openai-node/blob/master/src/resources/responses/responses.ts> | 一手（官方 SDK 类型） |
| C-c | Bing Grounding：模型回复内嵌**指向网站的引用链接 + Bing 查询链接**；原文要求“ references 必须按微软给定的原样展示” | <https://learn.microsoft.com/en-us/azure/ai-foundry/agents/how-to/tools-classic/bing-grounding> | 一手（官方文档） |
| C-d | Gemini Grounding：`groundingMetadata.groundingSupports[] = { segment, groundingChunkIndices[], confidenceScores[] }`，把**答案片段**映射到**来源 chunk 索引**，并可给每条 support 打 0–1 置信度 | <https://generativelanguage.googleapis.com/$discovery/rest?version=v1beta> | 一手（API discovery spec） |
| C-e | Anthropic 的 Research 系统把引用做成**独立后处理代理**：CitationAgent 处理文档+报告，定位每条 claim 的具体出处 | <https://www.anthropic.com/engineering/multi-agent-research-system> | 一手（工程博客） |
| C-f | ALCE 的评测口径：**citation recall**（有引用且被引段落**蕴含**该陈述）与 **citation precision**（引用是否相关），用 NLI 模型判定 | <https://arxiv.org/abs/2305.14627> | 一手（论文） |
| C-g | DeepResearch Bench 把“**有效引用数 + 引用准确率**”作为 DRA 的核心评测维度 | <https://arxiv.org/abs/2506.11763> | 一手（论文） |
| C-h | 我们自己的现状：eval 只按 **URL 前缀**判 grounded（`scripts/research-eval.mjs:235-243`）；161/162 已给出 groundedRate 基线（0.67–1.00） | `docs/audit/161-tier-eval-20261129.md`、`162-baseline-compare-20261130.md` | 二手（本项目自测） |

### 4.2 关键判断：provider seam 是单向的，插件内**做不了**答案级校验

DSH 的 `ctx.web` 契约是 **provider 返回 sources（+可选 content 摘要），模型自己写答案**；`WebSearchResult` 没有
citation 结构，`content` 也只是结果块/摘要，**不是模型最终答案**。插件永远看不到模型最后的引用。因此：

- **可以**在插件内做的：把“可引用集合”做得稳定、明确（C2），以及在**评测脚本**里做落地检查（C1）。
- **不可以**在插件内做的：句子级 claim verification。任何“在插件内校验模型最终引用”的方案，都需要宿主 agent-loop / 会话事件面
  的新接口 → 属于“改宿主”的方案，本报告明确不建议（§7.5）。
- **不要**再加“请引用来源”之类的提示词：`RESULT_HEADER_*`（`prompting.js:70-82`）、`research-guidance.js` 的
  “cite only URLs that appeared in your tool results”、以及宿主 `tool:web_search` 的系统提示（`dsh-tool-web`）
  已经覆盖三层。Anthropic 的公告原文也说：以前靠复杂提示词，效果不稳定——所以他们才做了 API 级 citations。

### 4.3 建议卡

#### C1（P1）把 eval 的引用检查从“URL 集合”升级为“URL + 句子-来源支撑”

- **机制**：答案按句切分 → 句内 URL 取其来源的 `title+snippet`（或已 fetch 全文）→ token 重叠（Jaccard 或 IDF 加权）→
  低于阈值且该 URL 未被 fetch 过的句子标 `unsupported suspect`；输出两类指标：`ungrounded`（URL 不在工具结果，已有）
  与 `unsupported`（URL 在结果但句子找不到支撑，新增）。
- **来源**：<https://arxiv.org/abs/2305.14627>（citation recall/precision + NLI 判定）、
  <https://arxiv.org/abs/2506.11763>（citation accuracy）、<https://www.anthropic.com/engineering/multi-agent-research-system>（引用独立后处理）。
- **为什么适合我们**：现有实现只能抓“凭空造 URL”，抓不到“引用了结果里的 URL 但张冠李戴”——后者在 161 的 thorough 档
  已经出现过 1 次 ungrounded，但“错配”根本没被测量；而且这层完全在 `scripts/` 里，不进 npm 包、不影响用户。
- **最小落地**：`scripts/research-eval.mjs:210-217` 记录 `toolSources: Map<url,{title,snippet}>`、fetch 时记录全文；
  `:235-244` `runMetrics` 增加 `sentenceSupport` 与 `unsupportedCitations`（+45）；`:318-322` `summarise` 增加
  `unsupportedTotal`；可选 `EVAL_REQUIRE_GROUNDED=1` 时 `ungroundedTotal>0` 直接 exit 1。
- **风险与代价**：误报清单见 §4.4；只做“告警”不做“硬门”，硬门前必须先标定；阈值本身 **E**（需用 161 的 4 个任务 +
  人工抽查标定，建议初始 0.25 并只看相对变化）。
- **优先级**：P1（评测能力，不改变产品行为）。

#### C2（P2）产品侧：输出 URL 规范化 + 结果头一句话

- **机制**：输出 `sources[]` 时统一成 canonical URL（去 fragment、去 `utm_*`/`fbclid` 等追踪参数、host 小写），
  与 `rrfFuse` 去重键一致；`RESULT_HEADER_*` 补一句“只引用下面 sources 列表里的 URL”。
- **来源**：<https://github.com/openai/openai-node/blob/master/src/resources/responses/responses.ts>（引用以精确 URL/字符区间为锚）、
  <https://learn.microsoft.com/en-us/azure/ai-foundry/agents/how-to/tools-classic/bing-grounding>（引用需原样保留）、
  <https://www.elastic.co/docs/reference/elasticsearch/rest-apis/retrievers/rrf-retriever>（canonical 化是检索侧常规）。
- **为什么适合我们**：`canonicalUrlKey` 现在**只用于去重键**（`rrf.js:20`、`rank.js:57`），`firstSeen` 保留带 utm 的原始
  URL；同一页面不同追踪参数会让模型/评估看到两个“不同”URL，也会让引用看起来不匹配。
- **最小落地**：`canonicalUrlKey` 已导出（`lib/util/rank.js:57`），在 `rrf.js:52-55` 用它保存 canonical 版本用于输出（+8）；
  `lib/prompting.js:70-82` 头部 +1 句；`tests/up-rrf.test.js`（+3）。
- **风险与代价**：少数站点用 query 参数区分内容（如 `?id=`）→ 只删已知追踪参数（沿用现有白名单）；改变用户看到的链接；
  缓存键不变（去重键本来就是 canonical）。
- **优先级**：P2。

### 4.4 句子级校验的误报风险（写进实现前先认账）

| 风险 | 例子 | 缓解 |
| --- | --- | --- |
| 释义/改写 | 答案改写了 snippet 的措辞 | 阈值放宽；同时用 title 命中兜底 |
| snippet 太短 | 后端只给 120 字符摘要 | 优先用 `web_fetch` 全文；无全文时不判“不支持”，只标“无法判定” |
| 重定向/镜像 | 引用 `http`、评测里存的是 `https`，或站点换了域名 | 复用 eval 现有的双向 `startsWith` 匹配（`research-eval.mjs:237`） |
| PDF/富文本 | URL 指向 PDF | 跳过句子级判定（抓不到正文），只做 URL 集合检查 |
| 多语言 | 中文答案引英文来源 | 不用跨语言字符集做 Jaccard；按语言分别处理 |
| 聚合站/转载 | 引用聚合页，正文在原始来源 | 与 `url+title` 去重策略联动；或用 host 判同源 |
| 一句话多个引用 | 多个 URL 支撑同一句 | 取并集（任一来源达标即通过） |

---

## 5. 主题四：缓存与新鲜度

### 5.1 证据

| # | 机制 / 结论 | 来源 | 类型 | 对我们的含义 |
| --- | --- | --- | --- | --- |
| T-a | Tavily 把“**内容新鲜度**”做成请求参数：`max_age_hours` 取值 `1–720`（只回该小时数内抓取的副本）、`0` 强制实时抓、`-1` 只用缓存；并警告“日期过滤匹配的是**发布日**，不是更新时间，天气/价格/汇率类页面会被日期过滤误伤” | <https://docs.tavily.com/documentation/best-practices/best-practices-search> | 一手（厂商文档） | 行业把“新鲜度”放在**请求级**，而不是全局 TTL；发布日 ≠ 内容新鲜度 |
| T-b | Exa 同样有 `maxAgeHours`（-1…720，`0` 总是新抓，`-1` 总是缓存）与 `startPublishedDate`/`endPublishedDate`（**必须 ISO 8601**） | <https://docs.exa.ai/reference/search>、<https://github.com/exa-labs/openapi-spec/blob/master/exa-openapi-spec.yaml> | 一手（文档 + OpenAPI） | 我们的 `publishedAt` 归一方向正确（seam 也要求 ISO） |
| T-c | Brave 的 `freshness` 是请求参数：`pd`（24h）/`pw`（7d）/`pm`（31d）/`py`（1 年）/自定义区间 | <https://api-dashboard.search.brave.com/documentation/services/web-search> | 一手（厂商文档） | 时间过滤是用户/请求显式选择的，不是全局策略 |
| T-d | `datePublished` 的定义是“首次发布或播出的日期”，类型为 `Date` | <https://schema.org/datePublished> | 一手（规范） | 我们只做 ISO 归一、不解释语义，符合契约；相对日期换算属于增强（T3） |
| T-e | HTTP 缓存把“新鲜期（freshness lifetime）/ 年龄（Age）/ 过期后如何处理”分开建模 | <https://www.rfc-editor.org/rfc/rfc9111> | 一手（规范，类比） | 我们的 `ageSeconds` + 全局 TTL 是简化版；缺“按查询决定新鲜期” |
| T-f | 在检索到的官方文档里，**没有**厂商给出“搜索结果缓存 TTL 的建议值”；他们给出的是请求级新鲜度参数 | 同上 T-a/T-b/T-c | 观察（**E**：不能证明不存在） | 默认 900s 这个数我们没有外部依据，保持即可；要改的是“时间敏感查询的回放” |

### 5.2 建议卡

#### T1（P1）时间敏感查询：日期桶进键 + TTL 上限

- **机制**：检测时间敏感查询（`latest/current/today/now/price/news/release`、显式年份、`最新/今天/现在/价格/行情/发布` 等）→
  ① 缓存键加入 UTC 日期桶 `YYYY-MM-DD`；② 该次 `get` 的 TTL 上限压到 `min(cacheTtl, 300s)`。
- **来源**：<https://docs.tavily.com/documentation/best-practices/best-practices-search>（`max_age_hours` 1–720/0/-1）、
  <https://github.com/exa-labs/openapi-spec/blob/master/exa-openapi-spec.yaml>（`maxAgeHours`）、
  <https://api-dashboard.search.brave.com/documentation/services/web-search>（`freshness`）、
  <https://www.rfc-editor.org/rfc/rfc9111>（freshness lifetime / age，类比）。
- **为什么适合我们**：`CACHE_SEMANTICS_VERSION=3` 的键完全没有时间语义（`cache.js:47-55`），而 `cacheTtl` 上限 24h
  （`index.js:218`）；用户调到 24h 后，“latest pnpm”第二天会回放昨天结果。行业一致做法是把新鲜度**按请求**建模。
- **最小落地**：`lib/util/time.js` 新增 `looksTimeSensitive(query)` 与 `utcDayBucket(nowMs)`（+28）；
  `lib/cache.js:173` `get(key, nowMs, maxTtlMs)` 增加可选上限（+6，保持向后兼容）；
  `lib/provider.js:419-429` 计算 `freshnessBucket` 放入 `resultOptions`、命中时传 cap（+12）；
  `tests/time.test.js`（+5 断言）、`tests/up-v27.test.js`（+2 用例）。
- **风险与代价**：时间敏感查询命中率下降 → 后端调用增加（5 分钟内最多 1 次，上限可控）；检测误判只造成多 miss，
  **不会返回错结果**；**不需要 bump 缓存版本**（新桶字段只出现在命中查询的键上，旧键自然 miss）。
  是否新增设置项（如 `freshnessTtl`）可选：加了就多 1 个 Config 字段 + 面板标签，按 DSH “no hardcoded tunables” 惯例更干净。
- **优先级**：P1。

#### T2（P2）成功但空结果的短负缓存

- **机制**：“所有后端成功但 0 条结果”用 60s 负缓存（键 = 正缓存键 + `empty:1`）；失败/部分失败不缓存。
- **来源**：<https://www.rfc-editor.org/rfc/rfc9111>（负缓存/错误缓存需显式新鲜度，类比）；`provider.js` 现状（只在 `ordered.length>0` 时写缓存，`:897`）。
- **为什么适合我们**：现在冷僻/过滤后为空的查询每次都会重复扇出全部后端，既慢又费额度；空结果路径已有“成功即空”的分支（`provider.js:947`），改动很小。
- **最小落地**：`lib/provider.js` 空结果分支写缓存（+10）；`tests/up-v286-failures.test.js` 或 `up-v27.test.js`（+2 用例）。
- **风险与代价**：会短暂掩盖索引恢复；60s 上限 + 只在全部成功时缓存，风险可控。
- **优先级**：P2。

#### T3（P2）相对 `publishedAt` 归一 + recency 辅助排序

- **机制**：识别 `2 days ago / yesterday / 3 hours ago / 刚刚` 等相对日期，用搜索时刻换算成 ISO；
  仅在 `recency` 过滤已设置或查询时间敏感时，把 `publishedAt` 作为 rerank 的**稳定 tie-break**（不改主分）。
- **来源**：<https://schema.org/datePublished>（语义）、<https://docs.tavily.com/documentation/best-practices/best-practices-search>
  （发布日 vs 更新时间的坑，以及 `include_published_date`）、<https://www.elastic.co/docs/reference/elasticsearch/rest-apis/retrievers/rrf-retriever>（排序/截断语义）。
- **为什么适合我们**：`time.js:13` 现在直接丢弃相对日期（对 seam 契约是正确的），但如果能可靠换算，模型就多一个新鲜度信号；
  目前 `publishedAt` **完全不参与排序**。
- **最小落地**：`lib/util/time.js`（+12，`isoPublishedAt(raw, nowMs)` 可选第二参）；`lib/util/rank.js`（+10，`rerankSources(sources, query, {recency})`）；
  `tests/time.test.js`（+4）。
- **风险与代价**：相对日期本身模糊（发布/抓取/时区口径不同），误换算比丢弃更糟 → 只在明确 filter 场景启用。收益 **E**。
- **优先级**：P2。

---

## 6. 建议汇总

| ID | 建议 | P | 生产文件（行数量级） | 测试/脚本（行数量级） | 缓存版本 | 验证方式 |
| --- | --- | --- | --- | --- | --- | --- |
| **R1** | 重排打分改 IDF 加权 + 停用词抑制（§3.3） | **P0** | `util/rank.js` +45/−10 | `up-rank.test.js` +60 | **3→4** | 单测复现实测用例 + 161 eval A/B |
| **Q1** | 查询策略“先宽后窄”（§2.Q1） | P1 | `research-guidance.js` +2、`prompting.js` +2 | `research-guidance.test.js` +10 | 不需要 | 161 eval：queries/call、sources、groundedRate、tokens |
| **T1** | 时间敏感查询日期桶 + TTL 上限（§5.T1） | P1 | `util/time.js` +28、`cache.js` +6、`provider.js` +12 | `time.test.js` +15、`up-v27.test.js` +15 | 不需要 | 单测时钟推进 + 缓存命中率观测 |
| **C1** | eval 引用检查升级为句子级支撑（§4.C1） | P1 | — | `scripts/research-eval.mjs` +45 | — | 用 161 的 4 任务 + 人工抽查标定 |
| **Q2** | 多查询门控修正（§2.Q2） | P1 | `multiquery.js` +18/−6 | `multiquery.test.js` +35 | **3→4** | F2 的 6 个案例 + 真比较案例 |
| F1 | 多查询后按变体配额截断（§3.F1） | P2 | `rrf.js` +28、`provider.js` +8 | `up-rrf.test.js` +20 | 不需要 | 161 eval + 单测 |
| C2 | 输出 URL 规范化（§4.C2） | P2 | `rank.js`/`rrf.js` +8、`prompting.js` +1 | `up-rrf.test.js` +10 | 不需要 | 单测 + 人工查看 |
| T2 | 空结果短负缓存（§5.T2） | P2 | `provider.js` +10 | `up-v27.test.js` +12 | 不需要 | 单测 |
| T3 | 相对日期归一/recency tie-break（§5.T3） | P2 | `util/time.js` +12、`util/rank.js` +10 | `time.test.js` +12 | 不需要 | 单测（收益 E） |

**版本号协调**：R1 与 Q2 都必须把 `CACHE_SEMANTICS_VERSION` 从 3 提到 4（两者都是“键字段不变但结果语义变了”）。
一次 bump 覆盖两项；T1 不需要（新桶字段只出现在时间敏感查询的键上）。

**做 R1+Q1+T1 的总改动面**：5 个生产文件（`util/rank.js`、`util/time.js`、`cache.js`、`provider.js`、`research-guidance.js`），
约 100–120 行生产代码 + 约 100–120 行测试；无新依赖；无新增配置面（T1 若不加强度设置项）。

---

## 7. 明确“不该抄”

| # | 不该抄的方案 | 理由 | 替代 |
| --- | --- | --- | --- |
| 7.1 | **把 cross-encoder / Cohere Rerank / LLM reranker 接进插件** | 需要模型或外部 API：Cohere 按“search”计费（一次 ≤100 documents、超 500 token 自动切块计数，<https://cohere.com/pricing>）；ARAGOG 的受控实验里 Cohere rerank **没有**优于 naive baseline（<https://arxiv.org/abs/2404.01037>）；插件是零依赖、无模型访问，接入后每次搜索都多一跳延迟和一份凭证面，收益却不确定 | 先修 R1 的纯函数打分（IDF/停用词），把“便宜重排”做到位再谈外部模型 |
| 7.2 | **HyDE / Step-Back 自动改写查询** | HyDE 的机制是“LLM 生成假想文档 → 稠密编码器检索”（<https://arxiv.org/abs/2212.10496>），我们没有 embedding 管线；Step-Back 评测在 STEM/知识 QA 的**推理**任务（<https://arxiv.org/abs/2310.06117>），不是检索召回；Rewrite-Retrieve-Read 的完整方案需要可训练 rewriter（<https://arxiv.org/abs/2305.14283>）。在插件里做只会多一次模型调用、破坏零依赖 | 留在提示词层（模型/宿主可选择用 HyDE 思路重查），不写进 provider |
| 7.3 | **Borda / Condorcet 融合** | RRF 论文标题即结论：RRF **优于** Condorcet 与个体 rank learning（<https://cormack.uwaterloo.ca/cormacksigir09-rrf.pdf>）；Borda 需要完整排名、对列表长度敏感，我们已有的加权 RRF（Elastic 现行文档支持 per-retriever weight）足够 | 保持 RRF；真要改就改窗口/配额（F1），不改融合族 |
| 7.4 | **默认开启内部多查询 / 盲目扇出** | ARAGOG：multi-query 在受控对比中 underperform（<https://arxiv.org/abs/2404.01037>）；Anthropic：多代理约 15× token、且“简单任务过度投入”是早期常见失败模式（<https://www.anthropic.com/engineering/multi-agent-research-system>）；宿主本来支持一次 1–10 条查询，默认开只会让单事实查询成本×3 | 保持默认关 + 修 Q2 门控；多查询交给模型/宿主按复杂度选择 |
| 7.5 | **为引用校验去改宿主 agent-loop / 新增会话事件面** | `ctx.web` 是单向的：插件看不到最终答案（§4.2）；要在产品内做 claim verification，必须跨包改宿主并新增事件/接口，违背“插件不改 loop”，且宿主已有三层引用提示词 | 评测侧做 C1；产品侧只做 C2（可引用集合稳定） |
| 7.6 | **把 RRF 的 k / weights / rank_window 做成用户配置** | 没有实证支持调参（Elastic 默认 k=60、rank_window=10；RRF 论文的原始取值本次未能解析验证），每个新配置都进缓存键 → 缓存碎片化、设置面板/测试面变大，收益不可测 | 保持常量（`RRF_K=60`、权重 2:1）；要调就改代码 + 一次 cache bump |
| 7.7 | **用 NLI 模型做每次搜索的 claim verification** | ALCE 的 NLI（TRUE）是**离线评测**手段（<https://arxiv.org/abs/2305.14627>），不是在线组件；引入模型/GPU/延迟与本插件的零依赖定位冲突 | 只在 eval 里用便宜规则（C1），硬判定留给人工/离线 |

---

## 8. 来源清单（一手 / 二手 / E）

| # | URL 或位置 | 类型 | 验证 | 用途 |
| --- | --- | --- | --- | --- |
| S1 | <https://www.elastic.co/docs/reference/elasticsearch/rest-apis/retrievers/rrf-retriever> | 一手（厂商文档） | 已读全文 | RRF k/window/weights 语义 |
| S2 | <https://cormack.uwaterloo.ca/cormacksigir09-rrf.pdf> | 一手（论文） | 已下载（PDF 文本未能本机解析；标题/作者由检索页确认） | RRF 优于 Condorcet |
| S3 | <https://arxiv.org/abs/2404.01037> | 一手（论文） | 已读摘要 + 作者 | 多查询劣化；Cohere/MMR rerank 无增益 |
| S4 | <https://www.anthropic.com/engineering/multi-agent-research-system> | 一手（厂商工程博客） | 已读全文 | 先宽后窄；effort scaling；15× token；CitationAgent |
| S5 | <https://www.anthropic.com/news/introducing-citations-api> | 一手（厂商公告） | 已读全文 | Citations 机制与效果数字 |
| S6 | <https://github.com/anthropics/anthropic-sdk-typescript/blob/main/src/resources/messages/messages.ts> | 一手（官方 SDK 类型） | 已读 raw 源 | `Citations*Location` 字段 |
| S7 | <https://github.com/openai/openai-node/blob/master/src/resources/responses/responses.ts> | 一手（官方 SDK 类型） | 已读 raw 源 | `URLCitation`、`search_context_size` |
| S8 | <https://learn.microsoft.com/en-us/azure/ai-foundry/agents/how-to/tools-classic/bing-grounding> | 一手（厂商文档） | 已读 | Bing grounding 引用要求 |
| S9 | <https://generativelanguage.googleapis.com/$discovery/rest?version=v1beta> | 一手（API spec） | 已读 JSON schema | `groundingSupports`/`groundingChunks` |
| S10 | <https://arxiv.org/abs/2305.14627> | 一手（论文） | 已读 HTML 正文 | citation recall/precision；NLI；rerank 提升引用质量 |
| S11 | <https://arxiv.org/abs/2506.11763> | 一手（论文） | 已读摘要 | 引用数/引用准确率是 DRA 核心指标 |
| S12 | <https://docs.tavily.com/documentation/best-practices/best-practices-search> | 一手（厂商文档） | 已读全文 | <1500 字符；拆子查询；`max_age_hours`；发布日≠更新时间 |
| S13 | <https://docs.exa.ai/reference/search> | 一手（厂商文档） | 已读 | `numResults`/`additionalQueries`/ISO 日期 |
| S14 | <https://github.com/exa-labs/openapi-spec/blob/master/exa-openapi-spec.yaml> | 一手（OpenAPI） | 已读 raw 源 | `maxAgeHours` 取值语义 |
| S15 | <https://api-dashboard.search.brave.com/documentation/services/web-search> | 一手（厂商文档） | 已读 | `freshness` 取值 |
| S16 | <https://schema.org/datePublished> | 一手（规范） | 已读 | `datePublished` 定义 |
| S17 | <https://www.rfc-editor.org/rfc/rfc9111> | 一手（规范，类比） | 已读目录/章节 | freshness lifetime / age 建模 |
| S18 | <https://arxiv.org/abs/2212.10496> | 一手（论文） | 已读摘要 | HyDE 依赖稠密编码器 |
| S19 | <https://arxiv.org/abs/2310.06117> | 一手（论文） | 已读摘要 | Step-Back 面向推理任务 |
| S20 | <https://arxiv.org/abs/2305.14283> | 一手（论文） | 已读摘要 | 改写需要可训练 rewriter |
| S21 | <https://arxiv.org/abs/2503.09516> | 一手（论文） | 已读摘要 | 多轮查询是训练出来的能力 |
| S22 | <https://arxiv.org/abs/2504.03160> | 一手（论文） | 已读摘要 | 同上（真实 web 环境 RL） |
| S23 | <https://arxiv.org/abs/2504.12516> | 一手（论文） | 已读摘要 | 深度浏览需要持续检索（BrowseComp） |
| S24 | <https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/web/tool-web/src/search.ts> | 一手（宿主源码） | 已读 raw 源（0.2.3 本机构建同逻辑） | 多查询 round-robin、maxResults |
| S25 | <https://lucene.apache.org/core/9_12_0/core/org/apache/lucene/search/similarities/BM25Similarity.html> | 一手（工业实现 Javadoc） | 已确认页面 | `idf(docFreq, docCount)` |
| S26 | <https://www.staff.city.ac.uk/~sbrp622/papers/foundations_bm25_review.pdf> | 一手（BM25 综述） | 已下载（正文未本机解析） | IDF / 词频饱和 |
| S27 | <https://cohere.com/pricing> | 一手（厂商定价页） | 已读 | Rerank 计价单位（100 docs/search） |
| S28 | <https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool> | 一手，但 **E** | 本机区域被阻断，未读到正文 | 我们代码注释引用了它；本次未独立验证 |
| S29 | <https://developers.openai.com/api/docs/guides/tools-web-search> | 一手，但 **E** | 403，未读到正文 | 以 S7 的官方类型替代验证 |
| S30 | `docs/audit/161-tier-eval-20261129.md`、`162-baseline-compare-20261130.md` | 二手（本项目自测） | 本仓库内 | 我们自己的 groundedRate/基线，不构成行业证据 |

本报告的**结论不依赖任何二手解读**；S30 仅用于描述我们自己的基线，S28/S29 只用于说明“引用页存在但本次未验证”。

---

## 9. 方法与残余风险

- **搜索路径**：`web_search`（本插件）用于发现来源；关键论据一律回到一手页面用 HTTP 读取（arXiv abs 页、厂商文档、
  官方 SDK 原始文件、API discovery JSON），不靠搜索摘要下结论。本机唯一出口为 `172.30.66.1:1091`。
- **版本差异**：宿主源码以本机 0.2.3 构建为准；公开仓库 `master` 的 `search.ts` 与 0.2.3 逻辑一致（行号可能不同），
  引用时已注明。安装包里的 `lib/` 是构建产物，不是源码。
- **未验证项（E）**：
  E1 多查询在**真实开放 web**（非固定语料）上劣化——ARAGOG 是固定语料 RAG，外推未证实；
  E2 Step-Back 对 web 检索召回的收益——未找到实证；
  E3 HyDE 在关键词型搜索 API 上的可迁移性——机制依赖 embedding；
  E4 OpenAI `search_context_size` 与返回条数的关系——文档描述为上下文预算，未证实与条数挂钩；
  E5 行业“搜索结果缓存 TTL 建议值”——未找到（只能确认新鲜度参数是请求级的）；
  E6 句子-来源 Jaccard 阈值能否有效区分“支持/不支持”——需标定；
  E7 宿主 round-robin 是“行业标准配额做法”——只能确认宿主这么做；
  E8 `platform.claude.com` 与 `developers.openai.com` 正文（区域阻断/403），以官方 SDK 类型与公告替代。
- **残余风险**：本报告中的行数量级是估计（±30%）；R1 的收益方向有 IR 理论支撑，但“在我们 10 条截断 + 多后端合并的
  真实数据上提升多少”必须用 161 的 eval 量一次；T1 的收益取决于用户是否把 `cacheTtl` 调大。
- **不做的事**：本报告不提议修改 `lib/`/`tests/`/`package.json`，也不提议改宿主；所有落地步骤留给后续执行任务。

---

## 10. 最后：如果只做一件事，做 R1（重排 IDF 修正）

理由按“价值/成本/证据”三项打分：

1. **是 bug，不是优化**：查询里的 `what/is/the` 会给几乎所有候选加分（实测 §1.2），官方页被内容泛泛的页面压下去；
   而 `ordered.slice(0, maxResults)`（`provider.js:884`）意味着**排序直接决定模型看到哪 10 条**，也决定它引用谁。
2. **成本最低**：单文件纯函数（`lib/util/rank.js:118-142`），零依赖、零配置、无 UI、无网络；一次缓存版本 bump 收尾。
3. **证据最硬**：IDF/词频饱和是 IR 教科书结论（BM25 综述 <https://www.staff.city.ac.uk/~sbrp622/papers/foundations_bm25_review.pdf>；
   Lucene `BM25Similarity.idf(docFreq, docCount)` 是工业实现 <https://lucene.apache.org/core/9_12_0/core/org/apache/lucene/search/similarities/BM25Similarity.html>），
   且“重排同时提升引用质量”有 ALCE 的后处理实验佐证（<https://arxiv.org/abs/2305.14627>）。
4. **不会伤到默认档**：`rerank` 默认 false，只有 `thorough`（强制开）或用户显式开启时生效；其余路径完全不变。

落地要点（可直接照做）：

```text
score(source, q) = Σ_{t ∈ q ∩ fields} idf(t) × fieldWeight(t)      // title 3 / snippet 2 / url 1
idf(t)           = log(1 + (N + 1) / (df(t) + 1))                  // N = 候选集大小，df = 含该 token 的候选数
停用词            : df(t)/N > 0.5 时权重记为 0（仍参与去重，不参与打分）
小样本回退        : N < 5 时退回现有 3/2/1 计数（IDF 不稳定）
确定性            : token 先排序再求和；仍用稳定排序（分数相同保持 fan-out 顺序）
```

验收：① 把 §1.2 的复现用例固化为单测（期望 `pnpm.io/installation` 第一）；② 加 3 个反例（单候选、全停用词查询、
中英混排）确认不退化；③ 用 161 的 eval 跑 `thorough` 档 A/B，`groundedRate` 与 `sources` 不降、`citedUrls` 不降。

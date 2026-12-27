# Thorough Search Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpower-subagent-driven-development (recommended) or superpower-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 彻底档在需要外部证据时主动查证，先保证相关性，再让各子题进入前列，重活交给获得完整材料的子代理。

**Architecture:** 提示决定是否检索、分工和补缺，提供方只处理本次已收到的候选。把原始后端榜传给纯排序模块，沿用原并发、计时、取消和结果呈现。先固定回放基线，再验证改动。

**Tech Stack:** Node.js ≥20.3、ESM、node:test、现有运行时技能和系统提示接口，不引入依赖。

**Spec:** [主设计](../specs/2026-12-27-thorough-search-design.md) · [排序夹具](../specs/2026-12-27-thorough-ranking-cases.md) · [主动触发及完整委派单](../specs/2026-12-27-thorough-trigger-cases.md)

## Global Constraints

- 仅改 `@240xu/dsh-websearch`。不动宿主、线上配置、其他插件、默认档位、设置结构、工具参数或版本；不发布、不推送、不部署。
- 仅 `intervention === 'thorough'` 改检索。每后端仍请求 `ceil(1.5 × K)`；内部多查询默认关闭，显式开启时原问加至多两条。保留域名与安全过滤、限时、熔断、缓存、截断、历史和遥测语义。
- 只有彻底档且 `researchGuidance` 开启才注入覆盖优先提示；不扩大共享描述的适用范围。对比及复杂调研全任务默认 20 次外部调用、最多两轮补搜，用户及宿主限制见主设计。禁止外发敏感信息，禁网约束贯穿子任务和专用工具。
- 子代理读对应任务单和相关设计材料、先报告可复现的失败再修改、仅提交指定文件，交付变更、测试、差异、限制。主代理复核，独立评审后进入下一项。模型行为与静态规则分开报告。

## Review Focus

1. 不同网址同标题：代表页不能获得别页才有的摘要或日期。
2. 一页在一个榜反复出现：不能多次累计，空主榜不能丢弃副榜。
3. 带引号、站点、版本或多词实体：不确定就不拆，绝不扩大范围。
4. 全部候选很像或仅一个站点：不为多样性插入无关页面，也不能误报截断。
5. 已加载旧技能、实时切档、技能或代理不可用：不叠加流程，不用其他工具绕过禁网。

---

### Task 1: 冻结可复现的排序回放

**Files:** 新建 `tests/fixtures/thorough-cases.js`、`tests/thorough-replay.test.js`。

**Interfaces:** `cases` 为含 `id, query, variants, k, judgments, targets` 的数组；`variants` 每项为 `{query, lists}`，`lists` 是按后端顺序排列的来源二维数组。`scoreCase(c, sources)` 返回 `{coverage, ndcg, duplicateShare, irrelevantShare}`，标签只在测试读取。

- [ ] 先写 `ideal ranking and empty answers`：`assert.equal(scoreCase(c, ideal).ndcg, 1)` 和 `assert.equal(scoreCase(c, []).coverage, 0)`；用空评分结果确认 `node --test tests/thorough-replay.test.js` 断言失败。
- [ ] 按排序附录生成 C1–C10 的普通来源，分开保管评分、簇和覆盖标签。按规范 URL 唯一计分，采用附录增益和折损，缺位贡献零。用现有轮转、`dedupeSources`、`rerankSources`、`rrfFuse` 还原旧排名，冻结逐题旧顺序并对照旧提供方可重放的样例，C8 的失败在任务 3 注入。
- [ ] 重跑同一测试，确认评分断言、基线排序和分组通过。C1 的 `assert.deepEqual(ids.slice(0,8), ['m0','m1','m2','m3','m4','m5','m6','m7'])` 必须成立。C9–C10 不用于调参。
- [ ] 提交 `test: freeze thorough retrieval cases and baseline rankings`，报告每题旧排序和分组平均值。

### Task 2: 只对明确的多查询保留共有条件

**Files:** 修改 `lib/multiquery.js`、`lib/provider.js` 的变体选择与缓存模式；新建 `tests/thorough-query.test.js`。

**Interfaces:** `deriveThoroughQueries(query: string): string[]`；输入为整形后的查询，输出原问优先的唯一列表。其他档保持 `deriveSubQueries`。

- [ ] 先从真实提供方记录请求，`shared comparison terms` 断言 `assert.deepEqual(sent,[q,'Redis 集群故障转移','Valkey 集群故障转移'])`，其中 `q='Redis 和 Valkey 集群故障转移'`。`protected expressions` 对引号、`site:`、排除词、歧义短语和不明确的多词实体断言 `assert.deepEqual(sent,[q])`。另测 C3、独立完整子题 C4、版本、英文和无空格中英文对比、默认关及均衡旧行为。
- [ ] `node --test tests/thorough-query.test.js`，确认旧实现丢条件或过度拆分。
- [ ] 显式多查且彻底档才使用新函数。先保护限制表达式，再识别有明确边界的两个实体与共有尾部、对称独立子题；保留原始大小写和版本，歧义退回原问。给彻底档缓存模式追加独立版本标记，其余缓存键不变。
- [ ] `node --test tests/{thorough-query,multiquery-gate,lead-20261128-tiers}.test.js` 全绿；检查计划型后端仅收到一次合并请求、未开启时后端调用不增。
- [ ] 提交 `feat: preserve constraints in opt-in thorough query variants`。

### Task 3: 接入多榜融合与覆盖排序

**Files:** 新建 `lib/thorough-rank.js`、`tests/thorough-rank.test.js`；修改 `lib/provider.js`、`tests/thorough-replay.test.js`、`README.md`、`README.zh-CN.md`；复用 `lib/util/rank.js` 及 `lib/rrf.js`。

**Interfaces:** `rankThorough(variants, {query, maxResults, dedupStrategy}): Source[]` 接任务 1 的榜单结构，返回去重排序后未截断的来源；提供方继续负责最终截断。`collectFanoutResults` 复用其已有 `perBackend` 列表，不重新发请求。

- [ ] 先用提供方假后端复现 C1、C2、C8 及评审重点 1、2、4：`assert.ok(ids.some(id=>id.startsWith('b')))`，`assert.ok(['s1','s2'].every(id=>ids.includes(id)))`，`assert.equal(kept.snippet,undefined)`（代表页缺摘要且仅异址镜像有），同页重复不增票，部分失败仍返回两项。加入空主榜、同页补全、无效 URL、缓存重放、切档、K=1、同站章节、宿主截断和取消。
- [ ] `node --test tests/thorough-rank.test.js`，记录缺覆盖或跨 URL 补字段的失败，不以导入错误当作行为失败。
- [ ] 单变体按后端去重、合并同 URL 缺字段，融合后端名次（RRF，k=60）与现有词项相关性排名；多变体保留主榜 2:1 权重，主榜有结果时保留主查询首选。保留每页所在榜集合和稳定首见序，合并计划只算一榜。标题去重只选代表页，不跨 URL 补字段。
- [ ] 对前 K 贪心选择：优先新增有效子题信息，按标题/摘要重合与同主机重复软降权，保留不同版本；无有效替代时回填。词集预计算并限制文本长度，比较候选与已选项，不建全量相似度矩阵。剩余有效项保持基础排名用于判断截断。只对彻底档接入，更新其缓存版本和双语架构树、排序说明。
- [ ] `node --test tests/{thorough-rank,thorough-replay,thorough-query,lead-20261128-tiers,rank,up-rrf}.test.js`。先核对开发组 `assert.ok(after.coverage>before.coverage && after.ndcg>=before.ndcg)` 和逐题要求，定稿后单独报告留出组；再核对实际调用次数、部分失败和稳定性。
- [ ] 提交 `feat: diversify thorough results across relevant sources and facets`，附每组前后指标，不将合成测试当线上收益。

### Task 4: 主动触发与材料齐全的调研委派

**Files:** 修改 `lib/research-guidance.js`、`lib/research-skill.js`、`tests/research-guidance.test.js`、`tests/research-skill.test.js`、`README.md`、`README.zh-CN.md`。

**Interfaces:** 保持 `guidanceText(enabled,tier)`、`registerResearchSkill(skills)`、现有技能名和注册方式。用系统段专有标志 `Coverage-first research` 选择新正文，否则保留原流程。

- [ ] 主代理组织全新上下文的无新版引导对照，模拟时间压力、部分证据和调用额度不足的 S1 委派，并测 D1、N4、N7 和停止场景。每种提示至少五次独立措辞抽查，记录真实遗漏及公开动作，不执行外网搜索；隔离模拟和真实宿主调用分开统计。
- [ ] 先测 `assert.match(guidanceText(true,'thorough'),/Coverage-first research/)`、`assert.equal(guidanceText(false,'thorough'),'')`、`assert.equal(guidanceText(true,'balanced'),STANDARD_GUIDANCE_TEXT)`；测试新旧预算互斥、必要字段、禁网、降级与原技能注册。`node --test tests/research-{guidance,skill}.test.js` 先确认新行为缺失。
- [ ] 更新彻底档短提示：外部事实主动查，单事实直接查，复杂问题按需加载，禁网优先；保留引用与缺失降级。共享技能开头分流，原流程只在未启用时适用。覆盖流程纳入主设计预算、来源核对、定向补缺、无代理顺序执行和附录 S1 的精简任务单；不强制代理人数。替换仅绑定旧彻底档人数的断言，保留常规流程和引用测试，更新双语说明。
- [ ] 设置 `DSH_INSTALL_DIR=/usr/local/lib/node_modules/@deepseek-ai/dsh` 重跑两份测试；主代理用新上下文复测相同压力场景与留出组，检查原文、分工、额外查询和禁网，记录首轮长度和能获得的同口径 token。未实测项目明确列出；不能以文案测试推断调用率。
- [ ] 提交 `feat: guide proactive evidence checks and bounded delegation in thorough mode`。

### Task 5: 集成验收（主代理）

**Files:** 只读任务 1–4 的最终差异；如有缺陷，退回对应责任人先加失败测试再修复和提交。

**Interfaces:** 以上公开行为不变，交付改动摘要、测试证据、离线样本差异、未验证项和分支位置。

- [ ] 独立评审全分支，核对只改搜索插件、无标签泄漏、无默认扩搜，检查 `git diff --check 2ea7ceb...HEAD` 和 `git status --short`。
- [ ] `export DSH_INSTALL_DIR=/usr/local/lib/node_modules/@deepseek-ai/dsh; npm test && npm run test:offline && npm run perf:smoke`，要求无失败、离线包检查通过；核查跳过项及性能异常，不发布。
- [ ] 分开交付排序与触发结果；汇报未覆盖的真实模型或网络条件，保留本地分支供用户验收。

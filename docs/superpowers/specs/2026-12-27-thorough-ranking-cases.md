# Web Search「彻底」档排名回放样例附录

基线：`@240xu/dsh-websearch` 2.46.4（`721bbe2`）。主设计见 [2026-12-27-thorough-search-design.md](2026-12-27-thorough-search-design.md)。本附录只用于固定候选回放，全部 URL 与主机名均为 `.example` 合成夹具，不指向真实站点。

## 口径

- 仅验证 `thorough`；默认 `multiQueryEnabled=false`，不增加请求；仅 C1、C3、C4 与 C9 的拆词断言显式开启内部变体，且最多 3 个变体。
- 相关度按文档预设为 0–3：0 无关，1 弱相关或同一事实的非独立转载，2 有用，3 直接且权威。**同一正确事实的转载不记 0 分**；同一转载簇另打簇标记，不等于多份独立佐证。
- 覆盖标记按夹具元数据计；同一转载簇命中同一标记只算一份证据。报告 `coverage@K`、`nDCG@K`、同转载簇占比、无关结果占比、首个结果和实际后端请求数。
- 排序器只能看到正常的搜索字段和榜单名次，不得读取标签、相关度、转载簇或按夹具域名特判。覆盖率为前 K 条覆盖的目标标签数除以目标总数；按名次 i 从 1 起累加 `(2^相关度 - 1) / log2(i + 1)`，再除以同一候选池理想前 K 条的得分得到 nDCG。缺位贡献为零，占比以实际返回条数为分母，空榜占比记为不适用。
- “原样实测”只指在 `721bbe2` 上对旧夹具只读调用现有纯函数；“修订后预期”均为待实现和固定回放验证的验收目标，不是已取得成绩。

## 原样实测（旧夹具，基线 `721bbe2`）

- C1：`M/A/B` 三榜各 12 条独占、权重 2:1:1 时，top8 为 `m0..m7`，全部来自主榜。
- C2（旧夹具）：四篇转载全部排在两份规范之前。
- C3：变体为 `[原查询,"pnpm","npm workspace 协议差异"]`；加权 RRF top2 为 `compare,pnpm-home`。
- C4：变体为 `[原查询,"DSH 0.3 插件安装","Windows 签名"]`；加权 RRF top3 为 `i0,i1,i2`，全为安装类。
- C5：`dedupeSources(url+title)` 保留 3 个版本，重排为 `v24,v22,v20`。
- C6：重排前四均为同站章节，无关项最后。
- C7（旧夹具）：转载排在官方原文之前。
- C8（旧夹具）：重排为 `batch,retry,cook`；C9（旧夹具）：纯函数不执行域名过滤，含外域输入时外域可排到第二；C10（旧夹具）：整句查询词堆标题的页面排第一。
- 修订涉及 C2、C7、C8、C9、C10；其新夹具尚未实测，不能把下列预期写成基线输出。

## A 组：开发回归（C1–C8）

| # | 查询与候选（按名次） | K | 相关度 | 覆盖标记 | 预期不变量 / 困难反例 |
|---|---|---|---|---|---|
| C1 | `Redis 和 Valkey 集群故障转移`；显式 multiQuery；`M=[m0..m11]`、`A=[a0..a11]`、`B=[b0..b11]`，各榜独占，w=2:1:1 | 8 | m0=3；m1..11=2；a*=2；b*=2 | R=Redis 故障转移（M/A）；V=Valkey 故障转移（B） | 预期 m0 仍第 1；top8 至少含 1 条 B；cov 2/2；nDCG@8 不低于基线。反例：主榜 12 条在 2:1:1 下全部压过 B 第 1 条（实测）；硬配额或等权会动主榜首选，RRF 后直接截断无法覆盖。 |
| C2 | `Redis 和 Valkey 集群故障转移官方规范`；单查询；`L=[r1,r2,r3,r4,s1,s2]`；四篇 `r*` 标记同一转载簇 `cluster=R` | 4 | r1..4=1；s1=s2=3 | RS=Redis 规范原文（s1）；VS=Valkey 规范原文（s2）；转载仅记“二手摘要” | 预期 top4 同时含 s1、s2；同簇转载在 top4 至多 2 篇；官方规范覆盖 2/2；不把同簇多页算独立证据。反例：转载分属不同 `.example` 域，单域硬限无效；标题可辨识不同，不能只靠 URL/标题完全去重；相关度为 1 时不得直接当垃圾丢弃。 |
| C3 | `pnpm vs npm workspace 协议差异`；显式 multiQuery；`M=[cmp]`、`A=[pnpm-home,pnpm-ws]`、`B=[npm-ws]`，w=2:1:1 | 3 | cmp=3；pnpm-home=0；pnpm-ws=3；npm-ws=3 | C=对比（cmp）；P=pnpm workspace 细节（pnpm-ws）；N=npm workspace 细节（npm-ws） | 预期 `cmp` 保留，top3 同时覆盖 P、N，无关首页不入 top3；cov 3/3；变体双方保留“workspace 协议差异”；请求数不变。反例：旧变体 `pnpm` 丢共有条件；实测 K=2 已出现 `compare,pnpm-home`；纯加权 RRF 或只保主榜会让泛化首页挤掉 npm 细节。 |
| C4 | `DSH 0.3 插件安装 和 Windows 签名`；显式 multiQuery；`M=[i0,i1,i2]`、`A=[i3]`、`B=[s0]`，w=2:1:1 | 3 | i0=3；i1=2；i2=2；i3=3；s0=3 | I=插件安装（M/A）；W=Windows 签名（B） | 预期 i0 第 1；top3 同时含 I 与 W；cov 2/2；nDCG 不低于基线。反例：实测旧夹具 top3 全为安装类；单子题时硬按榜配额会塞低相关或留空。 |
| C5 | `Node.js 24 undici proxy 配置`；单查询；`L=[v24,v22,v20]` | 3 | v24=3；v22=1；v20=1 | V=版本 24（v24）；P=proxy 配置（全部） | 预期 v24 第 1；三个版本不合并；v22/v20 不越级；非多查询不扩请求。反例：标题去数字会误合并版本；当前实测顺序作为回归基线保留。 |
| C6 | `PostgreSQL 18 VACUUM 参数调优`；单查询；`L=[c1,c2,c3,c4,u]` | 4 | c1=3；c2=2；c3=2；c4=2；u=0 | P=参数；A=autovacuum；C=cost；L=日志 | 预期 top4 为同站四个章节，cov 4/4，不选 u，允许同站占满；不设单域硬上限。反例：硬“一域一条”会掉相关章节并回填无关页。 |
| C7 | `PostgreSQL 18 default port`；单查询；`L=[official,repost,old]` | 1 | official=3；repost=1（同一正确事实转载）；old=1（旧版本） | A=18 端口答案及官方原文（official）；转载仅记“同事实复述” | 预期 top1=official；nDCG@1=1；K=1 不靠多样性；保留原名次信号。反例：正确转载不能记 0 分或当垃圾；关键词精确匹配可能让转载越级，需用原始名次与同事实复述信号约束，不能靠多样性补救。 |
| C8 | `OpenTelemetry Collector 批处理 重试 配置`；单查询；`A=[batch,retry]`，`B=FAIL(timeout/503)` | 3 | batch=3；retry=3 | BATCH=批处理；RETRY=重试；不设“后端数/独立来源”标记 | 预期只返回 A 的 2 条，允许少于 K；不填充占位、不伪造 B、不把两个后端算作独立证据；cov 2/2；B 失败不拖垮整次搜索，不做额外重试风暴。反例：为凑 K 加无关或重复项；把后端数量计入覆盖或置信；把部分失败升级为整次报错。 |

## B 组：独立留出回归（C9–C10）

B 组夹具冻结，不参与实现调参；仅最终验收时与 A 组独立运行。

| # | 查询与候选（按名次） | K | 相关度 | 覆盖标记 | 预期不变量 / 困难反例 |
|---|---|---|---|---|---|
| C9 / H1 | `site:docs.k8s.example 存活探针 和 就绪探针`；显式 multiQuery 仅测拆分；输入已过滤 `L=[k1,k2,k3]`，全部属于 `docs.k8s.example` | 4 | k1=3；k2=3；k3=2 | L=存活探针；R=就绪探针；S=site 约束（docs.k8s.example） | 预期所有返回项均为已过滤的站内结果（3 条少于 K 也不回填）；cov 3/3；查询整形及每个派生变体都保留 `site:docs.k8s.example`，无法安全保留时退回原查询。反例：拆词丢掉 `site:` 或把 `和` 两侧拆成无站点约束的查询；不得承诺新增域名过滤，也不得因多样性引入外域或硬限单站。 |
| C10 / H2 | `how to configure the proxy for node 24 fetch`；单查询；`L=[official,distractor]` | 1 | official=3；distractor=0（摘要明确为烹饪内容，与查询主题无关） | P=Node24 fetch proxy（official） | 预期 top1=official；nDCG@1=1；`isComplexQuery=false` 时保持单查询、请求不增。反例：不得仅因标题匹配查询就判为垃圾或直接排除；必须结合摘要判不相关；只做停用词删除不能解决 `configure/configuration` 词形差异，K=1 也不能靠多样性补救。 |

## 夹具细节

- C1：`m*/a*` 标题与摘要含“Redis 集群故障转移”，`b*` 含“Valkey 集群故障转移”；URL 唯一。
- C2：`r1` 标题“Redis 与 Valkey 集群故障转移规范摘要”，`r2`“Redis / Valkey cluster failover 规范速览”，`r3`“Redis 和 Valkey 故障转移官方规范解读”，`r4`“Redis & Valkey cluster failover 规范说明”；四篇分别置于 `repost1.example` 至 `repost4.example`，摘要注明引用同一公告，元数据统一标记 `cluster=R`。`s1` 位于 `redis-spec.example`，中文标题“Redis 集群故障转移官方规范”；`s2` 位于 `valkey-spec.example`，英文标题“Valkey Cluster Failover Specification”。四篇转载相关度均为 1，不标 0。
- C3：`cmp` 标题“pnpm vs npm workspace 协议差异”；`pnpm-home` 标题“pnpm 官方首页”，摘要仅泛化介绍；`pnpm-ws` 与 `npm-ws` 摘要分别含对应 workspace 协议细节。
- C4：`i0/i1/i2/i3` 为安装指南/示例/排错/详解；`s0` 标题“Windows 签名 指南”。
- C5：标题/摘要仅版本号不同，模板为 `Node.js {24|22|20} HTTP proxy 配置`。
- C6：`c1..c4` 为 VACUUM 参数、autovacuum、cost、日志四章；`u` 为无关烹饪指南。
- C7：`official`（`pg-spec.example`）标题“PostgreSQL 18: server and port”，摘要“Default port is 5432.”；`repost`（`pg-repost.example`）标题“PostgreSQL 18 default port”，摘要“PostgreSQL 18 default port is 5432.”；`old`（`pg-old.example`）标题“PostgreSQL 9.6 default port”。
- C8：`batch` 标题“OpenTelemetry Collector 批处理 配置”，摘要含 batch processor；`retry` 标题“OpenTelemetry Collector 重试 配置”，摘要含 retry；无 `cook` 或第三项。
- C9：`k1/k2/k3` 标题分别为“Kubernetes 存活探针 就绪探针 配置方法”“存活探针 就绪探针 概念”“Kubernetes Pod probes”，均在 `docs.k8s.example`；输入已由外部完成站点过滤，不包含外域候选，也不测试新增过滤实现。
- C10：`official`（`node-docs.example`）标题“Node.js 24 fetch proxy configuration”，摘要“Configure undici ProxyAgent for fetch in Node.js 24.”；`distractor`（`cooking.example`）标题匹配整句查询，但摘要“Weekend cooking plan: 24 recipes for a dinner party, grocery checklist, and kitchen timing.”，相关度因摘要主题不符记 0，而非因标题匹配。

## 回归要求

1. A、B 两组分开运行，夹具、缓存、后端状态互不共享；B 组不参与调参。所有用例仅在 `thorough` 下比较；`official`/`balanced` 保持既有输出与调用次数。
2. C1、C3、C4 显式开启 `multiQueryEnabled`；C9 仅在拆分断言中显式开启。其余单查询，默认请求数不得增加；显式变体不超过 3 个。
3. 固定回放先记录基线再实现，修订样例必须重新实测；报告中把基线实测、实现后实测与预期目标分列，不得把预期写成已通过。
4. 每个样例记录 topK 顺序、`coverage@K`、`nDCG@K`、同转载簇占比、无关结果占比和实际请求数；稳定排序并列保持既有首见顺序。
5. C2/C7 必须保留转载为非零相关度并单列“非独立/同转载簇”指标；C8 不把后端数当独立证据；C9 不新增域名过滤承诺；C10 不以标题匹配本身判垃圾。基线只读分析结论与实现后成绩分开记录。

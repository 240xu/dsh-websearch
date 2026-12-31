# Changelog

## 2.47.1 - 2026-12-31

- 彻底档在文档查询中保留匹配的版本和章节，不改变第一名。均衡档和彻底档后移有同页证据的协议或 www 别名；按标题去重时区分版本和应用路由。
- Exa 摘要支持普通段落和列表。SearXNG 在未指定语言时为含汉字但不含假名或韩文的查询选择中文。
- 必要查询无成功响应时不缓存；多路因故障、冷却或预算限制只剩至多一路提供有效链接时，最多缓存 60 秒。开启诊断后，部分结果在首次搜索与缓存命中时都带有提示。
- Thorough mode keeps a matching reference chapter visible without replacing the first result. Balanced and thorough modes defer likely URL aliases. Title deduplication distinguishes versions and app routes.
- Exa extracts prose and list highlights. SearXNG infers Chinese for Han queries without kana or Hangul unless a language was set.
- Missing responses for an entire required query prevent caching. Severely degraded results expire within 60 seconds. Diagnostics identify partial coverage on both fresh and cached results.

## 2.47.0 - 2026-12-29

- 彻底档融合多后端排名，优先覆盖不同来源和问题维度；仅该档更新缓存标记。多查询仍默认关闭，开启后拆分时保留共享条件。
- 彻底档启用调研指引时，提示模型主动查证时效性事实，复杂任务共享外部调用预算并由主代理复核。预算是指引，不是强制配额。
- Thorough mode improves source diversity, preserves constraints in opt-in query variants and guides evidence checks and delegation. Official and balanced modes retain their existing ranking.

## 2.46.4 - 2026-12-27

插件图标改为干净的白底版本。

- 使用本地 `gpt-image-2.6` 重绘 `icon.png`：保留拿着放大镜的鲸鱼娘、白色搜索结果卡片与
  `>_`/小地球搜索图形；移除蓝色渐变圆角徽章与背景装饰，改为纯白 `#FFFFFF` 背景和均匀安全留白，
  仍是 256×256 PNG。
- 无其它功能或文档变更；用例 795。

## 2.46.3 - 2026-12-27

README 专属视觉与插件图标。

- 新增 `icon.png`（256×256 鲸鱼娘放大镜图标）与 `assets/brand/`：中英文 README 主图
  `banner-en.webp` / `banner-zh.webp`，搜索与抓取功能插画 `search-feature.webp` / `fetch-feature.webp`；
  插画由本地 `gpt-image-2.6` 生成。
- `README.md` / `README.zh-CN.md` 顶部加入主图、图标与徽章，加入功能插画表和形象来源署名。
- `package.json` 增加 `icon` 字段与 `./icon` 导出，`assets` / `icon.png` 纳入发布文件；
  `scripts/check-package-offline.mjs` 白名单与必选条目同步更新。
- 用例 795（无生产逻辑变更）。

## 2.46.2 - 2026-12-25

安全性、可访问性、设置写入边界与验证体系加固。

- **[Fix] Discover 诊断脱敏与回显收敛**：MCP Discover 的列表/调用/凭据/端点错误统一脱敏，
  上游回显的 token、Authorization、内部路径不会出现在浏览器响应；HTTP outcome 不再回显
  主机解析出的 connector endpoint。
- **[Fix] 设置写入边界**：`POST /api/unified-search/settings` 只允许卡片可编辑字段，
  拒绝 `searxngBaseURL` 等 profile-only endpoint/模型字段（400 `SETTINGS_FIELD_NOT_ALLOWED`），
  仅允许 `unset enabledBackends` 清除覆盖；写入错误返回稳定结构化 `code`/`field`。
- **[Fix] 自定义 MCP 后端就绪判断**：带 `authRef` 的 custom backend 暴露 `requiresKey`，
  缺失凭据时 `ready()` 不再误报可用。
- **[Fix] 客户端可访问说明与本地化**：后端说明通过 `aria-describedby`/sr-only 暴露，
  保留 `title` 作鼠标增强；设置提示、凭据失败原因等文案统一走 zh/en 字典；删除未使用的
  混合语言 label；凭据写入成功后重新读取确认再标记已配置，保留结构化错误分类。
- **[Fix] 官方清单适配**：`dsh.client.inject` 移除当前宿主不存在的
  `@deepseek-ai/dsh-client-runtime` 与可选 `dsh-client-connection`。
- **[Feat] 持续验证工具**：新增 `npm run perf:smoke`（离线热路径性能验证与基线）、
  `npm run test:offline`（网络隔离守卫、完整离线测试与离线打包/入口导入检查）；
  测试夹具恢复 `fetch`/`document`/环境变量/临时目录/子进程并处理 POSIX 模式断言平台条件。
- **[Fix] 文档与注释**：修正 README/README.zh-CN 的默认模型、设置 namespace、热加载说明、
  离线测试范围与兼容限制；更新 OPERATIONS 发布 preflight、动态 g5 计数与部署配置漂移说明；
  清理活跃代码中的审计/版次过程叙述。
- 用例 760 → **795**。

## 2.46.1 - 2026-12-25

- **[Fix] 设置页紧凑布局与注释化**：免密钥后端在手机宽度下四列一行、计量型后端两列一行，
  超窄屏回退两列；后端名称去掉括号说明，改为悬停注释（`title`），分组标题的括号内容改为同线弱化注释。
  用例 756 → **760**。

## 2.46.0 - 2026-12-25

设置页 UI/UX、阴影层级、存储位置、DSH 宿主兼容与多端适配优化。

- **[Fix] 设置页视觉与阴影层级**：分组表面、钥匙卡、自定义后端编辑区与粘性操作栏使用 DSH
  elevation 令牌（带旧主题回退），移除内联视觉样式与低对比度文本透明度；新增主题/阴影回归测试。
- **[Feat] 设置页可访问性**：主要分组改为带标题关联的语义 section，补齐控件可访问名称、
  `aria-invalid`/`aria-describedby` 关联与焦点可见 outline；保存中按钮使用 `aria-disabled`
  保住焦点，状态区通过 live region 播报；Keyed 后端开关失败可正确展示与关联。
- **[Feat] 多端与响应式**：卡片使用容器查询与安全网格，窄屏/320px 不横向溢出；长文本、
  下拉框、粘性操作栏安全换行并支持底部安全区；触屏目标增大、悬停按设备门控；补齐减少动效、
  高对比度/forced-colors、`color-mix()` 与 `:has()` 回退。
- **[Fix] 存储位置与数据生命周期**：缓存保留在 `<DSH_HOME>/cache/websearch/results`，
  搜索历史迁移到持久目录 `<DSH_HOME>/storages/websearch/history.json`；按宿主规则解析
  `DSH_HOME`（空白忽略、trim、`~` 展开、绝对路径），首次使用自动原子迁移旧历史；历史锁使用
  owner 令牌保护并支持陈旧锁回收，`list()` 迁移不阻塞事件循环；迁移/读取失败不遮蔽旧历史，
  失败诊断不回显查询文本。
- **[Feat] DSH 宿主兼容**：可选服务（settings/skills/systemPrompt/webServer/credentials/
  mcpManager/fetch seam）按能力探测局部降级并输出脱敏诊断；客户端移除硬 `connection` inject，
  保留 `remote.credentials` 与旧 connection 凭证回退；新增 `engines.dsh` 声明和 0.2.x/0.3.x
  能力矩阵测试；`test:coverage` 改为只统计插件 `lib/**`。
- 用例 667 → **756**。

## 2.45.12 - 2026-12-22

- **[Fix] 深度调研技能加载**：`websearch-deep-research` 注册时补齐 `source: "runtime"`，
  修复 DSH 0.3.0-rc.3 能发现技能却无法读取正文的错误。
- **[Fix] settings.describe() 热路径**：`current()` 缓存本插件的设置快照，只在
  `settings/document-updated` 报告本插件命名空间变化时失效刷新；旧的宿主上下文不支持事件时
  保留逐次读取。`resolveOptions` 结果按设置快照复用，`available()` / `ready()` 不再重复解析。
  避免 readiness 与 prompt 组装每次触发宿主重载全部 profile bundle，修复 NodeJS 诊断页等
  响应被主线程阻塞的问题。
- **[Fix] 后端开关点击反馈**：设置卡片的后端开关在写入响应返回前就显示用户点击后的选中状态；
  写入被宿主拒绝时回滚并重新读取，较旧的成功响应不会覆盖较新的点击。补充并发与失败回滚回归测试。
- **[Fix] 设置页提示文案错位**：多查询融合、深度覆盖、reader 兜底与 DeepSeek 官方 API 的说明
  段落与对应控件放入同一网格单元，避免在 `wsc-grid` 自动排布时漂移到相邻列或下一行。
- 用例 660 → **667**。

## 2.45.11 - 2026-12-16

audit 203 遗留的 B6 收尾。

- **[Fix] 自定义 MCP 端点的运行期 DNS 检查**：新增 `lib/util/endpoint-dns.js`。
  搜索、MCP fetch 抽取与端点探测在请求前解析端点主机名；任一解析结果为
  loopback、RFC1918、link-local、CGNAT、文档/组播/保留地址或 IPv4-mapped
  私有地址就拒绝，`localhost` / `*.localhost` 直接拒绝。
- 解析失败或超过 1.5 秒保持 fail-open，由传输层报告自己的错误；静态
  `invalidEndpointReason` 与同步 `normalizeCustomBackends` 契约不变，resolver 可注入测试。
- 用例 655 → **660**。

## 2.45.10 - 2026-12-15

audit 202 遗留的收尾加固。

- **[Fix] reader 正文字节上限**：`readThroughProxy` 流式读取并在 `maxResponseBytes`
  处取消响应，返回 `{ text, truncated }`；字节截断会反映在结果的 `truncated` 标志里，
  两处 reader 兜底调用合并该标志。
- **[Fix] 隧道路径跨源重定向**：3xx 跟随到不同 origin 时剥离 `authorization`、
  `proxy-authorization`、`cookie`、`x-api-key`、`api-key`、`x-goog-api-key`、
  `x-auth-token`；同源保留，非凭据自定义 header 保留。原生 fetch 与 forwarder 路径不变。
- **[Fix] POST 正文读取 deadline**：settings/inspect 共用 `lib/util/read-body.js`，
  在 64 KiB / 8 KiB 上限之外增加 10 秒读取超时（408），413/408 后都排空正文；
  history clear 释放未读正文。
- 用例 642 → **655**。

## 2.45.9 - 2026-12-14

audit 201 遗留的收尾加固。

- **[Fix] Discover 不再覆盖编辑**：探测返回时把当前草稿与发起时的快照比对；期间有编辑则保留
  用户草稿并提示，不再用探测结果覆盖。
- **[Fix] 无鉴权宿主的写方法 fail-closed**：settings POST 与 history clear 在没有 host
  `connection` 服务时返回 503，不再仅凭 loopback/Origin 结构判断放行；只读 GET 保持可用。
- **[Fix] settings 错误脱敏**：mutate 错误统一走 `redact` 并清除绝对 profile 路径，
  卡片不再回显 `/home/...` 或 key。
- 用例 638 → **642**。

## 2.45.8 - 2026-12-14

audit 200 遗留的第二轮加固，无新增功能。

- **[Fix] 并发 breaker 折叠竞态**：后台健康记录现在带 `lastFoldedAt`；晚到的旧结果不再覆盖
  新失败/冷却，旧成功也不会抹掉新冷却。
- **[Fix] 卡片状态**：保存飞行中把值改回旧值不再丢草稿；外部插件的凭证失效事件不再造成永久
  “读取失败”横幅；密钥保存失败的 `<p>` 现在有 id，keyed/optional 输入都通过
  `aria-describedby` 关联到它。
- **[Fix] 设置路由卫生**：health/history 响应带 `cache-control: no-store`，405 带 `Allow`；
  settings 的 Allow 补上 HEAD。
- **[Fix] 自定义后端**：第 9 个声明会显式报错而不是静默丢弃；带空格的文本标签
  （`Source URL` 等）可以通过校验；inspect 的 413 不再被映射成 500。
- **[Fix] plan-only 多查询**：成功的 plan 覆盖全部 facet 时，不再误报
  “facets not run (search budget)”，并恢复缓存写入。
- **[Ops] tag workflow 改为验证器**：不再无人值守 `npm publish`；校验 tag/版本/README 钉/
  CHANGELOG/release note/tarball 内容，并要求该版本已在 npm 上。
- **[Ops] `dev-instance.sh`**：默认 host 改为实际运行的 0.3.0-rc.1；按端口停止时只杀该脚本
  的 dev 二进制，且拒绝动 `dsh-web` 的 MainPID；`restart` 不再丢端口参数。
- 用例 631 → **638**。

## 2.45.7 - 2026-12-14

发布元数据修正，无运行时变化。

- 2.45.6 的 `files` 包含 `docs/releases/`，发布后补记 commit 会改变 tarball 内容，
  导致包内 release note 与 registry integrity 不一致。2.45.7 不再发布 `docs/releases/`，
  只保留 `CHANGELOG.md`；代码与 2.45.6 相同。
- 用例仍为 **631**。

## 2.45.6 - 2026-12-14

专家审计后的加固补丁；无新增功能。

- **[Fix] 自定义 MCP 后端从未被执行**：provider 只查静态 `BACKENDS`，配置声明的
  `custom:<id>` 在扇出时被跳过（`available()` 也随之报 false）。现在统一从内置 registry
  与 options 里的实现解析，`available/ready/扇出/registered` 四处一致。
- **[Fix] 抓取安全**：metadata 拦截补上 IPv4-mapped IPv6 与末尾点 FQDN；reader 不再把内网目标
  交给公网 reader，也不再自动跟随 reader 重定向；proxied CONNECT 的 body 现在能被超时/取消中止，
  非法 header 不再以 uncaught exception 终止进程；非法 `DSH_EGRESS_FORWARDER` 回退代理。
- **[Fix] 模型可见输出**：来源 title/snippet 压平换行、断开 `](`、限长并编码 URL 括号，阻止伪造
  source 行；SearXNG 错类型字段不再抛 TypeError；畸形 redirect Location 归为 `WEB_PROVIDER_ERROR`。
- **[Fix] 卡片**：熔断阈值/冷却改为数值提交，冷却允许 0；这两个控件此前无法保存。
- **[Fix] MCP**：session 缓存对全部转发 header 做摘要，非标准认证 header 轮换不再复用旧会话；
  `error:null` 与 primitive error 不再抛 TypeError；inspect 不再推断读不回的数组路径。
- **[Fix] 密钥**：部分配置缺 `searxngApiKeyEnv` 时不再把 `DEEPSEEK_API_KEY` 发给自建 SearXNG；
  `cache.set()` 恢复 never-throw 契约。
- **[Ops] `restore-plugin.sh`** 对 2.41.0+ 直接拒绝且不写文件；发布 `CHANGELOG.md`/`docs/releases`；
  README 矩阵标题修正为 16 并加门禁；两个 wall-clock flaky 测试改为确定性。
- 用例 614 → **631**。

## 2.45.5 - 2026-12-14

设置卡片与诊断文案修正，无新增功能。

- **[Fix] 设置卡片漏算 DeepSeek 开关**：卡片的后端元数据只有 15 项，`deepseekApi` 只以独立开关渲染。
  显式 `enabledBackends` 含 `deepseekApi` 时被过滤掉（覆盖横幅不显示、开关仍可编辑、可能误报
  “全部关闭”），启用计数显示 `N/15`，计量提示写 2（实际 3）。现在覆盖过滤、计数（16）
  与计量数（3）都把该开关算入；覆盖生效时开关同步禁用并按列表回显。
- **[Copy] DeepSeek 诊断去黑话**：`invalid response body` 改为 `invalid response`，
  模型可见错误不再带传输层词汇。
- 用例 611 → **614**。

## 2.45.4 - 2026-12-13

两处质量修复，无新增功能。

- **[Fix] reader 兜底正文越过上限**：`readThroughProxy` 已把文本截到 `maxBodyChars`，调用处再拼来源前缀，
  最终正文超上限（实测上限 300 时输出 382 字符、上限 500 时输出 606 字符）。现在 MCP、PDF reader、
  JS 空壳 reader 三处抽取统一走 `cappedExtraction()`，前缀计入上限。
- **[Gate] DeepSeek 路由不再自引用**：`endpoint-defaults` 门禁此前直接 `import` 被测模块的常量，改常量即可绕过；
  `/fetch` 路径完全没有门禁。现在 `/search` 与 `/fetch` 钉成字面量，并断言源码确实用常量拼 URL。
  破坏实验：把任一常量改成 `/regressed-*`，门禁立即失败。
- 用例 607 → **611**。

## 2.45.3 - 2026-12-12

DeepSeek 通路的三处错误分类。2.45.1 修了装配、取消与撤销，但没有覆盖“读响应体”和“畸形 200”这两个边界；
这轮补上并加了回归测试。没有新增功能。

- **[Fix][P2] 畸形 200 不再伪装成“0 结果”**：Search API 顶层不是对象、或 `results` 不是数组时抛
  `WEB_PROVIDER_ERROR`（invalid response body）。此前 `{"foo":"bar"}` / `{"results":"not-an-array"}` 会被
  记录成 `ok:true, 0 sources`，健康检查与熔断器都看不到后端故障。空的 `{"results":[]}` 仍是正常成功。
- **[Fix][P2] 读响应体期间账号登出按凭证失败上报**：`response.json()` 与错误体读取期间 `revoked` 触发时，
  分类为 `WEB_PROVIDER_CREDENTIAL_MISSING`（“withdrawn … sign in again”），不再报成 `invalid JSON response`；
  调用方自己的取消仍报 `WEB_ABORTED`。此前只有“等响应头时登出”被正确识别。
- **[Fix][P3] Fetch 抽取源不再吞掉登出**：DeepSeek Fetch 抽取源在登出时抛凭证失败并带 `credentialWithdrawn`
  标记，抽取 helper 对该标记原样传播——`web_fetch` 不再静默退回裸 HTTP 正文或“不支持的内容类型”。
- 用例 599 → **607**（新增 8 条回归：畸形响应、三种时机的登出、抽取传播）。

## 2.45.2 - 2026-12-06

元数据修正。2.45.1 发布后核对 npm 页面发现包描述仍写 "15 backends"，而注册表已是 16（2.45.0 加了 DeepSeek
直连 Search API）。描述随 tarball 发布，只能发一个版本修正；运行时行为不变。

- **[Fix] npm 包描述与注册表一致**：`package.json.description` 改为 "16 search backends / 16 后端"，
  并把 `deepseekApi`（DeepSeek 直连 Search API，opt-in、按次计费）列进枚举。
- **[Gate] 描述计数进文档门禁**：`tests/docs-consistency.test.js` 现在用 `Object.keys(BACKENDS).length`
  校验描述中英文两处计数；改回 15 会直接失败（已用破坏实验验证）。
- 用例 598 → **599**。

## 2.45.1 - 2026-12-06

2.45.0 的独立代码复审修复版。复审发现 5 个阻断问题：DeepSeek 的两条新通路在真实装配里都不可达，
抓取抽取层还丢掉了取消与撤销语义。没有新增功能。

- **[Fix][P1] 卡片开关不启用搜索后端**：启用集合由 `enable<Id>` 派生，而开关叫 `deepseekApiEnabled`，
  打开后 `deepseekApi` 永远不进扇出。新增 `ENABLE_FIELD_OVERRIDES` 显式映射（开关同时管搜索与抓取，仍不叫
  `enableDeepseekApi`）。
- **[Fix][P1] Fetch 抽取器在真实装配中不可达**：`resolveOptions()` 的返回对象漏了 `deepseekApiEnabled` /
  `deepseekApiBaseURL` / `deepseekApiKeyEnv`，而 fetch provider 装配时读的正是这三个属性。现在随 resolved
  options 一起返回（`web_fetch` 无缓存，不进 `cacheKeyFields`）。
- **[Fix][P1] 账号撤销信号被丢弃**：宿主 `authorize()` 的 `revoked`（登出时 abort）没有被复制。搜索与抓取现在
  用 `AbortSignal.any([调用方, revoked])`，撤销后请求立即结束；搜索侧报 `WEB_PROVIDER_CREDENTIAL_MISSING`
  （"credential was withdrawn … sign in again"），不报成调用方取消。
- **[Fix][P1] 抽取结果绕过正文上限**：`extractThroughMcp()` 原先原样返回文本。现在与裸读共用 `maxBodyChars`，
  截断后如实返回 `truncated`。
- **[Fix][P1] 取消/超时被抽取层吞掉**：helper 原先对所有错误 `catch/continue`，抽取器把 abort 当空结果。现在
  调用方取消/超时抛 `WEB_ABORTED` / `WEB_FETCH_TIMEOUT`，不继续试下一个源、不返回迟到文本；reader 兜底同样处理。
- **[Fix][P2] readiness/health 把 `deepseekApi` 当免 Key**：`requiresKey` 显式为 true；`ready()` 新增
  `credentialAvailable()` 走宿主授权层，账号-only 部署仍算可用；`/health` 不再误报 keyless。
- **[Fix][P2] Fetch 抽取器缺 baseURL 校验**：与后端同一套 `invalidBaseURL()`；非法 base 在读取凭证之前拒绝。
- **[Fix][P2] 宿主授权异常被一律降级**：只有 Cordis 服务隔离（`without inject`）才退回 Key；`INVALID_CREDENTIAL`、
  `UNRESOLVED_CONNECTION`、存储故障与取消原样上报。
- **[Fix][P2] 凭证顺序与文档相反**：README 两份翻译、CHANGELOG 与 2.45.0 说明改为宿主真实顺序（会话外：
  先 API Key，再账号登录态）；账号-only 部署仍然可用。
- **[Fix][P2] 开关说明不渲染**：补上 `wsc-deepseekApiEnabled-hint` 元素。
- **[Fix][P2] DeepSeek 抓取被标成 "MCP tool"**：抽取头改由来源声明 `provenance`；DeepSeek 写
  `the DeepSeek Fetch API`，MCP 写 `MCP tool "<label>"`。
- **[Fix][P2] 测试依赖环境与时钟**：凭证降级测试改用环境里绝不会出现的变量名；限流窗口抽成纯函数
  `requestWindowDelayMs()` 并单测，去掉墙钟断言。
- **[Fix][P3] 小门禁与文案**：endpoint 门禁改为要求模块真的声明该 route 字面量（假后缀会失败）；卡片描述不再
  写死"2 个计量型后端"（服务端分类为 3）；装配级回归测试 `tests/deepseek-wiring.test.js` 直接驱动 `apply()`
  注册出的 fetch provider 跑一次 PDF 抓取，不再只构造对象。
- 用例 575 → **598**（连续 10 次全绿）；覆盖率 **92.54 / 79.22 / 84.15**（下限 90/77/82）；两个兼容补丁各
  **48/48** 文件字节一致。

## 2.45.0 - 2026-12-05

两件产品细节：设置导航里换成自绘的放大镜图标；把 DeepSeek 官方的搜索/抓取 API 接回聚合。

- **[Feature] 设置图标**：宿主按 `settings.section.icon`（以 section id 寻址）渲染导航图标，没注册就回落到通用齿轮。
  现在注册 `id: "websearch"`，画一个 16×16 的放大镜——镜片内三条结果条表示"搜索 + 聚合"，`currentColor` 继承导航颜色，
  选中态描边加粗、条更实。**不用宿主图标导出**：那是私有 API，跨版本会移走；本 bundle 仍只依赖 `react`。
- **[Feature] DeepSeek 官方 Search API 后端（`deepseekApi`）**：`POST {base}/search` `{query, count}`，
  单请求、无模型轮次；`results[]{url,title,snippet,summary,date}` 全字段映射（`summary` 与 `snippet` 分开保留，
  `date: null` 丢弃）。按官方文档的**每账号 5 请求/秒**排队，超限等待而不是让搜索失败。
- **[Feature] DeepSeek Fetch API 作为抓取抽取源**：同一个开关下，`POST {base}/fetch` `{url}` → `{content}`
  接入 `web_fetch` 的抽取链（只在 PDF/二进制与 JS 空壳两条路径触发，内网地址不外发），排在已声明的 MCP 抓取工具**之后**，
  免费源先试。
- **[Feature] 凭证走宿主的 `ctx.deepseekAuth`**：按宿主自己的顺序解析（会话外操作：**先 API Key，再账号登录态**），
  所以只登录过、没存 Key 的部署也能用。宿主没有该服务时**退回 `DEEPSEEK_API_KEY`**（照 audit 190 的教训：宿主的
  异常不是判决）；宿主给出的授权判决则作为后端失败上报。`deepseekApi` 与 Messages 的 `deepseek` 共用
  `deepseekApiKeyEnv`，不新增第二个同值字段。
  *（2.45.1 修正：本条原文写"优先账号登录态"，与宿主 `billing:"auto"` 在会话外"先 Key、后账号"的顺序不符；
  当时的降级还把宿主的授权异常一并吞掉了。）*
- **默认关**：`deepseekApiEnabled` 默认 false，因为每次调用计费；卡片里有开关与说明。
- 字段 74 → **76**（面板 27 → 28，profile-only 19 → 20）；后端 15 → **16**；用例 560 → **575**。

## 2.44.1 - 2026-12-04

README 规范化：修掉一个坏表格，并把中英文拆成两份可切换的文档。

- **[Fix] 后端表格是坏的**：一段说明被插在**表头与数据行之间**，表格被截成两半；另外 `exa` 那行正文里有一个
  未转义的 `|`（`Highlights:|Text:`），把单元格劈开成 6 列。渲染结果是整段原始竖线而不是表格。
  现在 17 个表全部对齐。**新增门禁**：结构不对的表格（列数不一致 / 无分隔行 / 无数据行 / 前后缺空行）直接失败。
- **[Feature] 双语 README**：`README.md`（英文，npm 默认展示）+ `README.zh-CN.md`（简体中文），
  两份都是**单语**文档，顶部互相切换。原来的「`## Install | 安装`」式混合标题不复存在。
  「多语言」按约定扩展：复制 `README.md` 为 `README.<bcp47>.md`，在每处切换行加一个链接即可。
- **[Fix] 相对链接在 npm 上全是死链**：`docs/audit/*.md` 共 12 处链接改为 GitHub 绝对地址
  （npm 把相对链接解析到包页面，那些文件不在 tarball 里）。
- **[Fix] `README.zh-CN.md` 未进发布清单**：只写 `README.md` 会让 npm 上切换语言直接 404；已加入 `files`。
- **门禁重写为「按语言跑一遍」**：每个翻译各自校验字段覆盖、五个会计数字、profile-only 表、版本钉、
  架构树双向、无硬编码用例数、Mojeek 陈述、后端数量词、语言切换链接可解析、表格结构；另加一条跨语言
  校验「两份必须钉同一个版本」。破坏实验已验证：表格劈开、把 27 改成 26、让两份版本不一致，三者都能失败。
- 用例 546 → **560**。

## 2.44.0 - 2026-12-04

搜索与抓取本就是两个 provider（`unified` / `unified-fetch`），fetch 不依赖任何搜索后端——
所以「只能搜索不能抓取」的服务器一直可用。这轮补上反向缺口：**有抓取工具的服务器可以让 `web_fetch` 用它**。

- **[Feature] `fetchTool`：把 MCP 的抓取工具接成 web_fetch 的抽取源**。声明里写了 `fetchTool`
  才参与；不写就完全不参与，搜索链路一字不变。只为裸 HTTP 抓不了的两类文档服务：
  `WEB_UNSUPPORTED_CONTENT_TYPE`（PDF/二进制）与 JavaScript 渲染的空壳页。
  普通 HTML 页一律不问 MCP。
- **可选参数**：`fetchUrlArg`（默认 `url`；Exa 是 `urls`）、`fetchUrlArray`（Exa 要单元素数组）、
  `fetchArgs`（额外固定参数，如 Firecrawl 必填的 `objective`）、`fetchTextPath`（正文路径，
  空则按 `markdown`/`content`/`text`/`body`/`html` 自动挑）、`fetchEnabled`（保留声明但暂停抓取）。
- **[Fix] 隐私边界统一**：走 MCP 等于把目标 URL 交给对方，因此内网/回环/单段主机名**永不外发**。
  规则抽到 `lib/util/public-host.js`，**provider 自己也再判一次**——只靠 fetcher 工厂判，
  将来换来源就会绕过。
- **不拿残句换正文**：MCP 返回少于 400 字符（JS 空壳分支）或抛错时**保留原结果**，不降级成半截文本。
- **[Feature] 探测顺带给出 `fetchToolSuggestion`**：服务器若同时暴露抓取工具（如 `web_fetch_exa`），
  探测结果直接点名，省得去猜字段值。
- **实测（真实端点，非桩）**：
  - PDF `https://www.w3.org/.../dummy.pdf`：无 MCP → `WEB_UNSUPPORTED_CONTENT_TYPE`；
    带 `fetchTool` → 260 字符正文，前缀注明「extracted by MCP tool "Exa web_fetch_exa"; the response was application/pdf…」。
  - JS 空壳 `https://app.diagrams.net/`：裸抓 4134 字节但只有 411 字符可见文本；
    带 `fetchTool` → 589 字符正文，前缀注明「the raw HTML carried 411 characters of text because the page renders with JavaScript」。
  - `https://excalidraw.com/`（MCP 只抽出 252 字符）：**正确保留原空壳**，未被残句替换。
- 用例 527 → **546**；`lib/util/public-host.js` 100% 行 / 84.62% 分支，`lib/web-fetch.js` 94.57% 行。

## 2.43.4 - 2026-12-04

逐个后端的可用性实测，修正一处错误结论。只改文档。

- **[Docs] 重测全部 6 个免 Key 后端**（关闭缓存 + 每次全新查询 + 直接调 `BACKENDS[id].search()`，
  不是聚合遥测的一行）：`exa` / `parallel` / `firecrawl` / `tinyfish` 成功返回 5 条；
  `ddg` / `searxng` 失败。**4 可用 2 不可用**。
- **[Fix] "firecrawl 免 Key 必撞日限额、需要 Key" 是错的**：那是 2026-12-02 当天配额已用尽的观测。
  限额**按日重置**，本轮实测免 Key 返回 5 条结果（2.4 s）。README 改为「按日限额，用完当天才转 needs a key；次日恢复」。
- **[Docs] ddg 的失败原因写得更准**：不只是超时——走 HK 代理会拿到 **HTTP 202 + 反爬挑战页**
  （"Select all squares containing a duck"），所以换代理也绕不过。另记一条实现限制：`ddg` 的 endpoint
  是写死的（`DDG_ENDPOINT`），没有 baseURL 覆盖项。
- **[Docs] 公开 SearXNG 的 JSON API 事实上已不可用**：实测 7 个公开实例，
  `searx.be` / `search.inetol.net` / `baresearch.org` 全部返回反爬拦截页（Anubis / Substation / "not a bot"），
  `searx.tiekoetter.com` / `priv.au` / `paulgo.io` / `search.hbubli.cc` 返回 429，另两个连不上。
  ⇒ `searxngBaseURL` 只有指向**自建实例**才有意义。
- **[Docs] 附「失败是外部原因」的证据**：把真实形状的 payload 直接喂给后端——
  `searxng` 解析出 2 条、`parseDdgHtml` 解析出 2 条（含 `uddg` 解码、title 去标签、snippet 归属）。
  证明解析器没坏，坏的是网络。

## 2.43.3 - 2026-12-03

只改安装文档，无代码变化。

- **[Docs] 安装命令补上"先确认版本真的在 npm 上"**：刚发布时 CDN/镜像可能还没到位，
  直接 `add` 会报「latest 还是上一版」。现在把核对、触发镜像同步、删 pnpm 元数据缓存、
  以及 `--registry` 的正确位置（**必须放在包名之后**，走 pnpm 透传）都写进 README。
- **[Fix] 验收命令本身是错的**（本轮实测发现）：
  - 原写 `ls ~/.dsh/profiles/web/node_modules/@deepseek-ai/* | wc -l`「应为 0」——
    该命令列出的是**目录内容**，本机实测输出 **68**，而真实包数是 **7**；
  - 且「应为 0」这个断言在本部署上**从未成立**：第三方插件（`dsh-subagent-*`）把
    `@deepseek-ai/{cosmokit,schemastery,dsh-brand,dsh-sdk-protocol,dsh-tool-subagent}`
    写成硬依赖，profile 里必然有这些同名副本。真正致命的是 **`cordis` 本体**（有副本才会出现
    两个 `Context` 类），而它确实没有副本。
  - 现在第 3 条改成只查 `cordis`（期望 0），并把「哪些副本是已知可接受的」和「别用那个 glob 数个数」写清楚。
- 四条验收命令已在真机逐条实跑：版本 `2.43.2`、bundle 列表含本插件、`cordis` 副本 `0`、装配层可见。

## 2.43.2 - 2026-12-03

- **[Fix] `server` 模式的报错会误导人在自己看得到的名字上找错别字**：连接器列表里明明有
  `open-design`，指向它却报「no host MCP connector named "open-design"」。原因是 `config.servers`
  只存**从连接器页面添加**的条目；由 profile 的 `mcp-server-*` row 注册的服务器在宿主私有的注册表里，
  任何服务方法都不暴露其端点。现在分三种说法：composition 注册（解释 + 给出两条出路）、
  一个都没添加、名字打错时附上现有名字列表。
- 用例 526 → **527**（新增「composition 注册的服务器要解释而不是报未找到」）。

## 2.43.1 - 2026-12-03

2.43.0 的探测在**真实端点**上暴露了一个缺口：Exa 这类服务器根本不说 JSON。

- **[Fix] 探测认不出带标签的文本服务器**：对 `https://mcp.exa.ai/mcp` 探测时，工具列表拿得到
  （`web_search_exa` / `web_fetch_exa`），但结果推导返回「no array of objects with an http(s) URL」——
  因为 Exa 返回的是 markdown 文本块（`Title:` / `URL:` / `Published:` / `Highlights:` + `- 要点`，
  块间 `---`），`JSON.parse` 直接失败。现在新增 `lib/custom/text.js`：按标签行解析成记录、
  自动识别承载 URL 的标签，把五个映射字段解释成**行标签**并记下 `format: "text"`。
- **[Feature] 自定义后端支持 `format: "text"`**：声明可以读文本块服务器。同一份声明形状同时覆盖 JSON 与文本，
  只是字段名从「JSON 键」变成「行标签」。`Published: N/A` 这类占位不会被当成日期；摘要取第一个非空要点。
- 实测（本机，真实端点）：
  - `inspectEndpoint("https://mcp.exa.ai/mcp")` → `tool: web_search_exa`、`stateless: true`、
    `format: text`、`urlField: URL`、`count: 5`；
  - 把该探测结果直接生成声明后搜索「deepseek harness」→ 3 条结果，标题/URL/摘要/发布日期齐全
    （`datacamp.com` 那条带 `2026-08-20T13:15:00.000Z`）。
- 用例 521 → **526**；`lib/custom/text.js` 覆盖率 100.00 行 / 83.64 分支。

## 2.43.0 - 2026-12-02

自定义 MCP 后端：从「手写 11 个字段」变成「指向官方连接器 + 一键探测」。

- **[Feature] 复用官方连接器（`server` 模式）**：`customBackends` 的条目可以用 `server: "<name>"` 指向
  「插件 → 连接器」里已经配置的 MCP 服务器，插件从宿主 `mcp-manager` 的 `servers` 读它的 URL 与静态请求头。
  端点、认证、请求头只维护一处，不用在两个地方各填一遍。只接受 `streamable-http` + 公网 HTTPS：
  `stdio` 服务器（本地命令）不能当远程搜索后端；连接器头里用宿主模板（`{{credential:…}}`）时明确报错并提示改用 `authRef`。
  与直写 `endpoint` 互斥，两者都写会报错。
- **[Feature] 探测端点（`POST /api/unified-search/mcp-inspect` + 卡片按钮）**：列工具 → 挑工具 → 跑一次样例 →
  自动推导 `resultsPath`/`urlField`/`titleField`/`snippetField`/`dateField`，并**记下该服务器要哪种握手**
  （无状态单次 vs `initialize` 会话），不用再猜 `stateless`。探测不写配置，只填待保存的草稿。
  推导规则：取「含 http(s) URL 的最长对象数组」（深度 ≤ 4）作为结果数组，再按常见键名命中标题/摘要/日期；
  工具自动挑 `search/query/find` 命中的那个，或唯一候选，多个候选会提示选择而不是瞎猜。
- **[Fix] 自定义后端也会带上从连接器继承的请求头**：调用与工具名探测都走同一份合并头，凭据（`authRef`）优先。
- 默认行为对既有配置**没有变化**：只写 `endpoint` 的声明仍按原规则校验与运行。
- 用例 497 → **521**；`lib/custom/mcp.js`、新增 `lib/custom/inspect.js` 与 `lib/inspect-api.js` 覆盖率
  93.24 / 94.92 / 89.68（行）。

## 2.42.2 - 2026-12-02

**设置面板、health、history 三个路由在 dsh 0.2.3 上全部 503**，用户看到的是
「设置暂不可用：宿主没有返回配置快照」。根因是本插件自建的请求围栏把宿主的一次内部异常
当成了拒绝。

- **[P0] 宿主 admit 抛错 → 三条路由全死**。`lib/trust.js` 调用宿主的
  `connection.admit(req)`；dsh 0.2.3 的 cordis 服务隔离在 admit 内部读
  `connection.authentication` 时按**调用方 fiber** 校验 inject，本插件 `inject` 只有 `["web"]`，
  于是抛 `cannot get property "connection.authentication" without inject`。围栏把它记成
  `admission-error` → **503 `admission unavailable`**。实测：`/api/unified-search/settings`、
  `/health`、`/websearch/history` 全部 503，与本机/公网 Host 无关。
  修法：**异常不构成判决**——admit 抛错即放行，把权威交还宿主。
  证据显示这样做不降低安全性：同一台宿主上，未认证请求根本到不了本插件的 handler
  （非可信 Host → 宿主回纯文本 `403 forbidden`；可信 Host 无 cookie → 纯文本 `401 unauthorized`），
  宿主自己的 `webserver/authorize` 已经覆盖插件注册的路由。
- **[P0] 宿主明确放行后仍走自建围栏 → `--trusted-host` 部署全 403**。`admit` 返回 `{ peer }`
  是宿主的"允许"，原实现却继续用"只认回环 Host"的结构围栏复核，于是
  `https://dsh.sepic.space` 这类反代部署即使过了宿主鉴权也拿 403。修法：宿主的允许即为最终判决。
- 老宿主（无 `connection` 服务）行为不变：结构围栏照旧（回环 Host + 同源 + 非跨站），
  该部署下经反代访问仍是 403，这是既有且已记录的限制。
- 用例 496 → **497**（新增"宿主 allow 具有终局性"与"抛错不是判决"两条断言），
  覆盖率维持下限之上。

## 2.42.1 - 2026-12-02

独立复核（第二个 DSH 实例）在 2.42.0 上找到 1 个 P1、4 个 P2、3 个 P3，全部修复；无行为回退。

- **[P1] 发布说明自相矛盾**：`docs/releases/2.42.0.md` 头部写 494/494，正文两处仍写 485；`CHANGELOG` 也写 485。
  统一为 494（2.42.0 的真实值）。新增门禁：发布说明与 CHANGELOG 不得对测试计数各说各话。
- **[P2] README 的 profile-only 表列了 20 个名字却说 19 个**：`customBackendErrors` 是 `customBackends` 的派生诊断，
  **不是 Config 字段**。从字段表移出，改为脚注说明；门禁增加反向检查（表里每个名字都必须是 Config 字段）。
- **[P2] 门禁只兑现一半承诺**：`docs-consistency` 原本只校验 27/19 两个数字，`47`/`28`/`74` 改成什么都能过；
  架构树的"多余文件"方向也失效（提取器只认 `lib/` 前缀，真实树用的是裸文件名）。
  现在五个数字全部解析并断言，架构树双向比对（漏列和多列都会失败）。
- **[P2] `package.json` description 说 13 个后端**：英文枚举漏了 Ark 和 Perplexity、中文直接写"13 后端"，
  与注册表的 15 个矛盾。修正为 15 并补齐枚举；门禁同时校验 README 与 npm 描述。
- **[P2] git 里跟踪了 `node_modules` 符号链接**：fresh clone 会得到指向 `../repo/node_modules` 的悬空链接。
  `git rm --cached node_modules`，并把 `node_modules`（无尾斜杠）加进 `.gitignore`。
- **[P3] `exaApiKeyEnv` 描述说"留空"**：字段是 `.min(1)`，清空会被校验拒绝。改为"不配置该凭证"。
- **[P3] Exa 限流提示硬编码 `EXA_API_KEY`**：用了自定义 `exaApiKeyEnv` 的用户会被指到错误的变量名。
  现在提示使用 `resolveOptions` 传入的实际凭据名。
- **[P3] README 对 MCP 握手的表述过度**：原写"对 Exa/Parallel/Firecrawl/TinyFish 都走 initialize 握手"，
  实际前三个用 `skipInitialize` 的无状态单次 `tools/call`。改为分别说明两种模式。
- 用例 494 → **496**（门禁新增 3 条断言），覆盖率维持 91.75/77.98/83.33。

## 2.42.0 - 2026-12-02

行为修复 + 文档对齐。三处"一直在红"的运行时问题，加上一份自相矛盾的 README。

- **Fix [P0] Mojeek 端点回归**：`DEFAULT_BASE_URLS.mojeek` 仍是 `/v1/search`（404），而 2.40.0 已把模块常量改成
  `/search`。运行时 `resolveOptions()` 永远把 Config 默认值塞给后端，所以**正确常量成了死代码**，任何配了 Mojeek Key 的
  用户都会拿到 404。实测 `/search` → 403（端点存在，需 Key），`/v1/search` → 404。默认值改正，并新增
  `tests/endpoint-defaults.test.js`：每个后端的 Config 默认值必须等于模块端点常量（附加路径型断言前缀），
  另加一条行为断言——不带显式 baseURL 时 Exa/Mojeek 必须打到文档端点。
- **Fix [P0] Exa 免 Key 限流被误判为 HTTP 429**：Exa 用 HTTP 200 + `result._meta["ai.exa/rateLimited"]=true` +
  `isError` 表示匿名层限流，插件只看了 `isError`、丢掉了结构化标记，随后标签正则把英文文案里的 "rate limit"
  猜成 `rate-limited (HTTP 429)`——用户看到的 429 从不存在。现在命中该标记即抛带 `rateLimited` 的
  `RATE_LIMIT` 错误（照常进入熔断冷却），标签区分 `rate-limited (free tier)` 与真 429。
- **Feature [P0] Exa 可选 Key**：新增 `exaApiKeyEnv`（默认 `EXA_API_KEY`，标为 optional）与 `exaBaseURL`。
  有 Key 时走 `x-api-key` 头（上游最高优先级、且不进 URL）；无 Key 行为不变（零配置体验保留）。
  设置卡片据此渲染「Exa Key（可选）」输入框。
- **Fix [P0] Firecrawl 免 Key 墙分类过期**：其文案已改成 "You've reached Firecrawl's daily limit without an account"，
  旧分类器只认 "Anonymous keyless access is unavailable"，于是每次搜索都当成普通故障计入熔断。
  现在两种文案都归为 keyless 权限拒绝。
- **Chore 文档重建**：README 删掉 8 个 2.7/2.8 时代的 "What's new" 段落（其中的有效契约先迁进正文），
  修正 Mojeek 的"改走 Authorization 头"错误陈述与三个自相矛盾的测试计数（329/241/76+），
  新增「抓取出网通道」与「选可用的后端」两节，架构树改成磁盘上的真实文件，并补上从未写进 README 的
  `GET /api/unified-search/health`。Settings 章节改为覆盖全部 74 个字段的参照表。
- **Chore 随包 example 重写**：`examples/cordis.patch.yml` 不再是 v2.0.3 时代的"安装+手写两条 seam"教程，
  改为"包自带 bundle patch 已钉两条 seam，本文件只示范覆盖"。
- **Test**：新增 `docs-consistency` / `endpoint-defaults` / `mcp-rate-limit` / `anthropic-like-fakes` /
  `health-route` / `history-route` / `plugin-wiring` 七个文件，用例 434 → 485；新增 `npm run test:coverage`
  覆盖率下限。门禁把本轮的漂移变成会失败的测试：README 字段覆盖、数字、版本、架构树、example、后端数。

## 2.41.1 - 2026-12-02

Docs-only release: the install instructions now describe the DSH-native path.

- README: lead with `dsh plugin --profile web add @240xu/dsh-websearch@<version>` instead of
  a manual `file:` dependency + `pnpm install`. The native path is the officially supported
  one: it pre-checks `engines.dsh`, writes the version into `dependencies`, appends the package
  to `dsh.profile.bundles` (which is what makes `dsh.bundle.patch` take effect), and rolls
  back on failure.
- README: documents why `npm install` must not be used for DSH plugins — `dsh plugin` never
  falls back to npm; npm auto-installs peers (two `@deepseek-ai/*` copies → two Cordis
  instances); npm ignores `pnpm-workspace.yaml`, so `patchedDependencies` silently disappear;
  npm does not write `dsh.profile.bundles`, so the plugin is not loaded and a later `add`
  cannot repair it (remove → add is required).
- README: the upgrade recipe is now remove → add → restart, and the acceptance checks are
  listed as runnable commands (bundles list, zero `@deepseek-ai/*` copies, `--dump-config`
  layer line).
- README: the provider-pinning note stays, but it is now described as an override
  (switch back to `http` / `deepseek-fetch-api`) — the bundle patch already pins both seams,
  so a normal install needs no manual profile edit.
- Tests: 434/434 unchanged (no code change).

## 2.41.0 - 2026-12-01

- Fix: GitHub fetches failed with a bare `fetch failed`. Measured on this host:
  `raw.githubusercontent.com` stalls during the TLS handshake (TCP connects to the
  correct Fastly IPs, then no handshake) and `gist.github.com` is DNS-poisoned to
  `159.24.3.173`, so both hang until timeout on the direct path. The official fetch
  provider cannot proxy, and the service runs without `HTTP(S)_PROXY` by design.
- Feature: the plugin's egress transport gained a per-host proxy map,
  `DSH_EGRESS_HOST_PROXY="suffix=proxyUrl,..."`. A bare name matches the host and its
  subdomains, `NO_PROXY` still wins, and a host entry takes precedence over the
  optional TLS forwarder. This keeps the fast hosts direct (github.com: 2 s direct vs
  22 s proxied) while routing only the blocked ones through the proxy.
- Verified through the real `unified-fetch` provider: github.com 200/1.8 s,
  api.github.com 200/1.1 s, raw.githubusercontent.com 200/4.5 s (mapped),
  gist.github.com 200/12.5 s (mapped), example.com 200/0.6 s. The same raw fetch
  without the map fails, reproducing the report.
- Tests: 432 → 434.

## 2.40.0 - 2026-12-01

An independent review (a second DSH instance, audit 186) was run against 2.36.0–2.39.0.
It found a broken backend and several false claims; this release fixes them (audit 187).

- Fix (high): **Mojeek could not work.** Wrong endpoint (`/v1/search` → 404), wrong
  authentication (`Authorization: Bearer` instead of the documented `api_key`
  parameter), wrong result-count parameter (`count` → `t`), wrong date field
  (`last_updated` → `date`/`pdate`). Rewritten to the vendor contract, with `date=1` so
  dates are returned at all, `pdate` normalized to ISO-8601, and a 200-body error status
  ("Access Denied: …") raised instead of being read as an empty result. The key travels
  in the URL as the vendor requires, so the request log records the endpoint without
  its query.
- Fix: **Tavily dropped every publish date** — `published_date` is opt-in and the
  backend read a field the vendor never sends. It now sends
  `include_published_date: true` and normalizes RFC 1123 to ISO-8601.
- Fix (security): **the request fence failed open on shapes it did not understand.**
  An array `Origin`/`Referer` (duplicate headers through some adapters) was skipped as
  absent, and an `admit` returning a boolean or an unrecognized object read as allow.
  Both now reject (`${header}-invalid`, `503`); the documented allow shapes
  (`undefined`, the Host's `{ peer }`) still pass.
- Fix: `breakerEnabled` / `historyEnabled` were locked in the `official` tier although
  the provider honours them in every tier; `deepCoverage` ignored the `thorough` tier
  that forces it on and now mirrors `rerank` (shows "on", locked, with its hint).
- Fix: two diagnostics rendered as raw keys (`customEntryInvalid`, `domainsInvalid`);
  added to both dictionaries, plus the English `backendPerplexity`. A new test scans
  every `t("…")` call and fails when a key is missing from either map.
- Fix: the config-coverage gate could be passed by a substring — any `*Model`/`*BaseURL`
  was accepted because the marker was the bare word `"model"`. Family wiring now needs
  per-backend evidence, and the guard test uses synthetic sources instead of two fields
  that passed under the old rule too.
- Removed `connectionAdmissionView`: exported, tested and described in audit 185, never
  used by production. Bare `::1` now counts as a loopback bind address.
- Bounds: Brave/Serper/Mojeek/Tavily titles are cut at 300 and snippets at 500 (the
  vendor text previously reached the model unbounded).
- Docs: README no longer claims `searxngBaseURL` is card-editable (it is profile-only)
  and `cacheTtl: 0` is described as result-cache no-store — history has its own switch,
  now asserted by a test.
- Tests: 423 → 432.

## 2.39.0 - 2026-12-01

- Tests only; no product behaviour changed.
- Coverage audit of the whole tree (82.12% lines) named the request fence as the
  weakest spot: `lib/trust.js` at 53% of lines, while it is the only check between a
  loopback caller and the plugin's settings route (the plugin's prefix outranks the
  kernel's `/api`, so the host's own admission check never runs). `tests/trust-fence.test.js`
  (12) now pins the DNS-rebinding Host rule, the cross-site fetch refusal, the
  Origin/Referer authority match, the `dsh-app://app` relay exception and its
  "no browser markers" precondition, the mounted-`connection` decision (including that
  an admitting Host is authoritative), the 503-never-bypass failure mode, the pre-0.1.7
  `requestRejection` spelling, the late-bound admission view, the fixed-field rejection
  diagnostic, and the loopback-only bind rule. `lib/trust.js`: **53% → 100% lines,
  98.84% branches**.
- Tests: 402 → 423. `tests/keyed-backends-fakes.test.js` (9) drives brave, serper,
  tavily, mojeek and perplexity through the full `search()` path against local fake
  APIs, pinning the wire shape (method, path, query, auth header, body) and the
  documented response fields, plus: a human-text Brave `age` must not become
  `publishedAt`; Tavily's generated answer stays in `content`; 429 carries
  `rateLimited`/`retryAfter`, 402 is `QUOTA`, and 403 is deliberately not quota; a
  missing credential fails before any dial; and the request log never carries the
  credential.
- Backlog re-checked rather than carried forward: no-store (`cacheTtl: 0`, 2.37.0),
  private/loopback backend URLs (already allowed by `lib/util/base-url.js`), forwarder
  `502` + `x-sidecar-error` (already implemented and tested), and the live custom MCP
  server (covered by the local MCP HTTP server tests).
- Audit 185 records the method, the coverage numbers, and the two of my own
  expectations that the code correctly contradicted.

## 2.38.0 - 2026-12-01

- Fix: the config-coverage gate had a helper nothing called. 2.36.0 added a check
  requiring a field to be read **and** written, but the test still used
  `CLIENT.includes(key)` — a bare mention counted as a control, which is how the
  reader fallback shipped without a toggle. The helper is wired in, and a guard test
  asserts it rejects a mentioned-but-unrendered field.
- Fix: the wired gate named sixteen fields with no control. Four were left over from
  an `ADVANCED_FLAGS` array nothing iterated — `breakerEnabled`, `historyEnabled`,
  `multiQueryEnabled`, `deepCoverage` were unreachable from the card; they are real
  selects now (with the `official` lock the tier already applied) and the dead array
  is gone. The twelve `*BaseURL` overrides join the model overrides as documented
  profile-only fields: an endpoint is a deployment fact, and the card shows the
  credential input instead.
- Tests: 401 → 402 (the gate is stricter; four selects added to the count
  assertion).
- Acceptance: `docs/audit/184-acceptance-audit-20261201.md` records evidence for all
  six goal items — 72 Config fields with 0 missing descriptions, 24 eval JSONs, the
  complete 30-cell gate, 181 audit files, 54 published releases, 402 tests green.
  No model-facing change, so the 2.34.0 gate remains the reference run.

## 2.37.0 - 2026-11-30

- Fix: `cacheTtl: 0` ("no-store") still wrote result files. The provider consulted
  only `cacheEnabled` and the recency window; the zero TTL reached the cache object
  as an entry lifetime and did not stop `set()`. A probe showed 2 backend calls and
  **2 cache writes** with caching supposedly off — and a later settings change that
  raised the TTL would have served those entries as if they had been cached on
  purpose. The provider now treats `cacheTtl <= 0` as a bypass (no read, no write)
  and `cache.set()` refuses to store anything under a zero TTL.
- Tests: 396 → 401. New `tests/cache-window-matrix.test.js` pins the two TTL
  settings as a matrix: no-store is a bypass; a zero recency window bypasses only
  recency queries; ordinary entries live exactly `cacheTtl`; a recency entry never
  outlives its window even with a 24 h TTL; and the shorter of the two bounds wins.
  It runs against the real disk cache with a clock aligned to each window boundary.
- Eval: no model-facing change (the shipped default `cacheTtl: 900` behaves
  identically); the 30-cell gate from 2.34.0 remains the reference run and this
  release records the invariant measurements instead — audit 183.

## 2.36.0 - 2026-11-30

- Fix: the reader fallback had **no control in the settings card**. 2.29.0 added
  `readerFallback` and `readerBaseURL`; the endpoint input landed in the Advanced
  section, the on/off toggle did not — it was appended to an `ADVANCED_FLAGS` list
  that nothing renders. Because the endpoint is disabled unless the toggle is on,
  the whole feature was unreachable from the UI for three releases. It is now a
  real select with its hint, next to the field it gates.
- Fix: 42 of 49 form controls had no `id` or `name` (all 15 backend checkboxes, all
  12 credential inputs, every select, the intervention slider, the custom-backend
  editor and four text fields). They now carry stable ids, and credential inputs use
  the env name as `name` so password managers can file them.
- Fix: one diagnostics row passed `key` inside the props object; React 19 rejects
  that (`A props object containing a key prop is being spread into JSX`). The key is
  now the third argument.
- The card-coverage gate now requires a field to be **read and written** rather than
  merely mentioned: under the old rule the missing reader toggle passed, because the
  field name appeared in the `disabled` expression of the input below it.
- Browser regression: the shipped `lib/client.js` now renders in Chrome against a
  harness with production React 19.1.2 and a stubbed settings route
  (`webcheck/`). Verified: 50 controls, 0 missing id/name; the reader toggle flips
  and its endpoint input disables in the same repaint; invalid JSON blocks the save
  (0 POSTs, `aria-invalid`), valid JSON saves
  `[["set","readerFallback",false],["set","customBackends",[…]]]`.
- Tests: 396 (one select-count assertion updated; the coverage gate is stricter).
  Audit 182 records the method and corrects the earlier release notes that claimed
  both reader fields were in the card.

## 2.35.1 - 2026-11-30

- Fix (harness): the runner now exits once the record is written. A run that hits
  its deadline is abandoned rather than cancelled, so its socket or retry timer can
  outlive the matrix; the spot check wrote all twelve runs and then hung until the
  wrapper's `timeout` killed it (exit 124 with a complete file on disk). Exit is
  `0`, or `2` when cells were skipped.

## 2.35.0 - 2026-11-30

- Fix: stale answers leaked through holes in the time-sensitivity detector. The
  freshness window protects recency queries by putting a time bucket in the cache
  key, but the detector that decides which queries count is a fixed keyword list,
  and eight realistic phrasings missed it — `what is the Node LTS version now`,
  `when does Node 25 come out`, `upcoming Chrome release schedule`, `recent Node
  security advisories`, `just released pnpm 10`, `Node.js 版本时间表`, `上次发布是什么时候`,
  `who won the game last night`. Each of those was cached for the full 24-hour TTL
  and replayed verbatim. The list now covers question forms (`when does/do/will`),
  recency adjectives (`recent`, `upcoming`, `so far`, `just released`), schedules,
  `trending`, `who won`, bare `now`, `last night/week/month`, and the Chinese
  equivalents (`近期`, `时间表`, `上次发布`, `刚刚发布`, `版本发布`, `发布计划`).
- Validated on 35 queries with explicit expected values: 0 false negatives and 0
  false positives, with nine ordinary technical queries as cost controls.
- Tests: 390 → 392 (detector coverage; with a zero window the widened phrasings
  provably bypass the cache, which the old list did not).
- Fix (harness): a run can no longer hang the matrix. `AbortSignal.timeout` only
  stops work that cooperates, so a model call stuck in a retry loop outlived its
  own deadline and one cell sat for ~19 minutes before the outer wrapper killed
  the invocation, leaving `partial: true` behind. `withDeadline()` now races each
  run body against a timer and records `finished: false` with an explicit answer;
  `chat()` rethrows immediately on a caller abort instead of retrying it.
- Tests: 392 → 396 (`tests/eval-deadline.test.js`: settles in time, never settles,
  rejects, timer cleanup).
- Eval: spot check `eval/freshness-2.35.0.json` (2 conditions × 3 tasks × 2 reps) —
  `balanced` 3.20 supported per finished answer with 0 fabricated; `thorough`
  finished only 2 of 6 runs during an upstream slowdown, so that cell carries no
  signal. The 30-cell gate from 2.34.0 remains the reference run.

## 2.34.0 - 2026-11-30

- Fix: a truncated gate looked complete. `bootProviders()` ran outside any `try`,
  so one cell that could not start (a backend refusing to initialise) rejected the
  whole invocation: the completed runs stayed in a `partial: true` file, the missing
  cells vanished, and the only trace went to stderr. Two of the last four releases
  shipped with exactly that file on disk. The matrix now runs through
  `runMatrix()`, which records `{ task, tier, reason }` per cell in a `skipped`
  array, prints a `SKIPPED` line to stdout, keeps going, and exits **2** when any
  cell was skipped so a wrapper cannot read a partial gate as a full one. The final
  and partial records both carry `skipped`.
- Testability: `runMatrix` takes injectable `boot`/`runCell` and the script only
  runs `main()` when executed directly, so the failure path is covered without a
  model key or network.
- Tests: 388 → 390 (`tests/eval-matrix.test.js`: a failed cell does not stop the
  cells after it; a healthy matrix reports no skips).
- Eval: the full standing matrix completed for the first time — 30 runs,
  0 skipped, 0 partial (`eval/2.34.0-quality-gate.json`). `balanced` produced 0
  fabricated citations in 6 runs (2 in the 2.28.0 gate); `official`, the tier with
  no guidance, had the highest per-answer grounding at 4.25 supported citations.
  Seven runs hit the 120 s timeout during an upstream slowdown, so both the
  all-runs and finished-runs columns are published (audit 180).
- Docs: the README states which backends have been exercised live (the four
  keyless ones) and which are only covered by local fake-server tests (every keyed
  one — no keys exist on this host).

## 2.33.0 - 2026-11-30

- Fix: the shell threshold from 2.32.0 was a guess, and it missed a real case.
  Twenty-two live pages were measured (`scripts/page-text-scan.mjs`,
  `eval/pages-2.33.0.json`): every content page carries 3,791+ visible characters
  while `app.diagrams.net` — a JavaScript application — carries 411 characters of
  boilerplate around an empty mount, so the "under 200" rule declined it and
  returned a 4 KB document with no content. The rule is now **visible text under
  500 characters AND at least 8 bytes of markup per visible character**; shells
  measure 10–97 and server-rendered pages 6.5–6.6. `diagrams.net` now comes back
  as 38 KB of rendered text, and `docs.python.org` (3,883 characters) is
  untouched.
- The same measurement found the fallback recovers bot-challenge stubs it was not
  designed for: `stackoverflow.com` answers an HTML stub with 58 visible
  characters, and the reader returns 44,250.
- Tests: 387 → 388 (a short page with ordinary markup is not treated as a shell
  and costs no reader request).
- Eval: `balanced` 4.50 supported citations per answer with 0 fabricated,
  `thorough` 3.67 with 0 — the best recorded pair; recorded as a no-regression
  signal because the change is inert with the reader off (audit 179).

## 2.32.0 - 2026-11-30

- Fix: a JavaScript-rendered page returned a shell. `web_fetch` decodes HTML but
  does not run scripts, so a single-page app answered `200 text/html` with
  thousands of bytes of markup and almost no text (measured: `excalidraw.com`,
  6,924 bytes of HTML, **79 characters** of visible text) — the fetch looked
  successful and handed the model something unusable. The existing reader
  fallback now also covers this case: when the decoded HTML carries fewer than
  200 characters of visible text (scripts and styles stripped) and the reader is
  enabled, the rendered text is substituted and labelled
  `[extracted by reader; the raw HTML carried N characters of text because the
  page renders with JavaScript]`. A reader answer under 400 characters is not an
  improvement, so the shell is kept; a reader failure never turns a successful
  fetch into an error.
- The fallback is still opt-in (`readerFallback`, off by default) and still sends
  the target URL to the third-party reader only when the plugin cannot read the
  page itself. Descriptions and the card hint now name the shell case.
- Tests: 383 → 387 (shell substitution, text-rich pages cost no second request,
  thin reader answers are ignored, `visibleTextLength` ignores scripts/styles).
- Eval: regression run with the reader off (the shipped default) — `balanced`
  3.67 supported citations per answer with 2 fabricated, `thorough` 1.83 with 2.
  Four of twelve runs hit the 120 s timeout during an upstream slowdown, so the
  model-level numbers are inconclusive; the deterministic unit cases carry this
  release (audit 178).

## 2.31.0 - 2026-11-30

- Guidance: URLs must be copied character for character from the tool output.
  Both guidance texts and the skill now forbid rebuilding a URL from memory or
  substituting a "canonical"/"older" form, and say to write "source not
  retrieved" for an item with no URL instead of attaching a plausible link. This
  targets the mechanism observed in the recorded corpus: fabricated citations are
  near-miss paths of pages that *were* returned
  (`/docs/cli/mcp-server` for a fetched `/docs/ai-assistance/mcp-server`).
- Eval: the harness now separates `variantCitations` (same page re-spelled: scheme,
  trailing slash, `www`, `.md` vs `.md.txt`) from `fabricatedCitations` (unknown
  page). The metric self-test covers both classifications.
- Analysis: 78 recorded runs across six releases show fabrication is
  task-dominated — 5 of 26 `mcp-firebase-tools` runs (19%) versus 1 of 26 for the
  other two tasks — and only weakly related to claim count. On the failing task
  the rule produced 1 fabricated citation in 8 runs (12.5% versus 19%
  historical): right direction, not statistically significant (p ≈ 0.5). Audit
  177 records both the analysis and that caveat.
- Tests: 383 (no behaviour change beyond prompt text).

## 2.30.0 - 2026-11-30

- Fix: values the schema accepts but the provider rejects were invisible. A
  custom backend with a non-HTTPS endpoint, a malformed id, or a bad tool name —
  and a domain filter over the 20-entry cap — saved successfully and the affected
  backend silently never ran. The settings snapshot now carries a `diagnostics`
  section computed from the provider's own resolver, and the card renders each
  verdict under the control it belongs to (`该条目未生效: …` /
  `域名过滤未生效: …`). Diagnostics are advisory: if they fail to compute the
  form still renders its values, and a diagnostics failure is never surfaced as a
  settings error.
- `customBackends` leaves the documented profile-only list — the coverage gate
  now enforces that it has a card control.
- Tests: 378 → 383 (two settings-route cases, three card cases). Cost of the new
  diagnostics read: `resolveOptions` measured at 115.8 µs/call, so a poll adds
  ~0.12 ms.
- Eval: this release changes no model-facing text, ranking, caching or provider
  behaviour, so the standing gate was not re-run; the last full gate remains the
  2.28.0 run (audit 174) and the 2.29.0 no-regression run (audit 175).

## 2.29.0 - 2026-11-30

- Feature: optional **reader fallback** for pages `web_fetch` cannot decode (PDF
  and other binaries). With `readerFallback` on, the URL is handed to a reader
  service (default `https://r.jina.ai`, overridable via `readerBaseURL`) and the
  extracted text comes back as `kind: "text"`, prefixed with
  `[extracted by reader from application/pdf; layout, tables and images are
  omitted]`. Off by default because the target URL goes to a third party; the
  reader base passes the same `invalidBaseURL` trust gate as every endpoint, and
  the setting is read per request so a change applies without a restart.
- Failure handling: a failing reader keeps the original unsupported-content error
  and appends `(reader fallback also failed: …)`; an invalid reader base fails
  loud instead of silently acting as if the fallback were off.
- Settings: both fields are in the card's Advanced section with the reader URL
  disabled until the toggle is on.
- Tests: 375 (four reader-endpoint cases plus three option-default cases). Live
  check against the public reader returned the dummy PDF's text.
- Eval: no-regression run for `balanced` and `thorough` (reader off) —
  supported citations moved 3.67→4.67 and 2.50→3.00 with fabricated counts moving
  in both directions (2→0, 0→1), i.e. inside the measured spread.

## 2.28.0 - 2026-11-30

- Fix: a mistyped `customBackends[].tool` failed with only `MCP error -32602:
  Invalid params`. The backend now probes `tools/list` once (cached 10 minutes,
  only on failure) and appends the names the server actually exposes —
  `— available tools: search, fetch, crawl (+3 more)`. The probe is best-effort:
  a probe failure leaves the original error untouched. Wired through both the
  thrown error and an `isError` tool result.
- Tests: a real local MCP endpoint covers the probe end to end, including that
  two failures issue one `tools/list` and two `tools/call` requests. Suite 371.
- Eval: first full standing-gate run (30 runs, five conditions, two repetitions)
  recorded in `eval/2.28.0-quality-gate.json` and audit 174. Guidance remains the
  strongest quality lever — 4.50 supported citations per answer versus 2.33 for
  one backend without guidance, with no fabricated and no unlinked answers —
  while aggregation is not: `official` had the most sources and the fewest
  supported citations. Four fabricated citations in 30 runs (13%) keep the
  zero-fabrication target unmet; the protocol now scopes that threshold to
  model-facing releases.

## 2.27.0 - 2026-11-30

- Fix: `web_fetch` rejected binary payloads with `unsupported content type
  "application/pdf; qs=0.001"`, which says what failed but not what to do. The
  error now strips media-type parameters, names the format, and points at the
  actionable alternative — for PDFs "look for an HTML version of the same page
  (blog post, changelog, release notes)", with separate wording for media files
  and archive downloads.
- Tests: `tests/config-coverage.test.js` gains a gate that every `Config` field
  is read outside its own schema declaration, so a declared-but-inert setting
  (the failure class reported in #7) fails the suite. Suite 366.
- Eval: the baseline gains the missing 2x2 cell (one backend + guidance).
  Standard guidance takes supported citations per answer from 2.83 to 4.00 with
  a single backend, while aggregation does not raise them (2.83 to 2.50 with no
  guidance, 4.00 to 3.00 with guidance) — the gear is the answer-quality lever,
  the backend set is the coverage lever. The harness also reports
  `avgSupportedCitations` because the per-citation rate rewards citing fewer
  URLs (audit 172).

## 2.26.0 - 2026-11-30

- Guidance: an answer that used a tool must now carry at least one markdown link
  to a URL the tools returned, with the table case spelled out ("link inside the
  cell or list the sources under it"). Two of 24 recorded runs answered a fact
  question from fetched pages with zero URLs; `balanced` went from 0/1 citations
  per answer to 5/5 in the re-test. `official` still adds no guidance by design,
  so it can stay unlinked.
- Docs: audit 169 now records that the baseline conditions are not a clean 2x2 —
  only `parallel-only` vs `official` isolates aggregation, and the clean claim is
  that aggregation without guidance did not improve citation quality in six runs
  per cell. Audit 171 covers the citation rule.
- Tests: 364.

## 2.25.0 - 2026-11-30

- Settings: an **Advanced** section now exposes the nine knobs that were
  profile-only (`breakerThreshold`, `breakerCooldownMs`, `breakerEnabled`,
  `historyEnabled`, `multiQueryEnabled`, `deepCoverage`, `includeDomains`,
  `excludeDomains`, `tavilySearchDepth`). The two experimental flags disable
  themselves under the `official` gear, matching how the tier already overrides
  other fields.
- Tests: `tests/config-coverage.test.js` gates the reverse problem — every
  `Config` field must have a description and either a card control or a
  documented profile-only reason, and every per-backend field must resolve to a
  backend the card renders. Suite 362.
- Eval: the citation metric now checks sentence-level support against the text
  the tool actually returned, instead of URL-prefix matching. `--selftest`
  runs four synthetic cases (supported / unsupported / unjudged / partial).
- Docs: the README's aggregation claim is corrected. A 24-run re-measurement
  (2 repetitions per condition, `maxResults: 8`) shows the single keyless
  backend has the highest supported-citation rate (0.94 vs 0.64–0.75) and zero
  fabricated citations; aggregation increases source breadth (6.2 → 8.7/11.5
  unique hosts) but not citation quality. The earlier 3-run conclusion was
  noise (audit 169).

## 2.24.0 - 2026-11-30

- Fix: a time-sensitive query ("latest X", "price", "today's weather", 最新/价格/
  汇率/天气…) could be answered from a cached result up to a full `cacheTtl`
  (24 h) old. Such queries now carry a freshness window of their own: the window
  index enters the cache key, so an answer from the previous window is never
  replayed, while ordinary queries keep their existing keys. New Config field
  `timeSensitiveCacheTtl` (seconds, default 300, 0 = never cache these) with a
  Settings input beside the main cache TTL. No cache-format bump needed.
- Fix: `deriveSubQueries` split any `and`, so "research and development spending
  at Apple" produced a bare `research` variant that only diluted the rank fusion.
  Comparison separators (`vs` / 比较 / 对比) are trusted first; a conjunction split
  now requires every piece to stand alone (phrase, proper noun, digits, or a 2+
  character CJK term) or a symmetric single-word disjunction, otherwise the query
  stays one compound subject. "vite vs webpack build speed and config" and
  "cats and dogs vs ferrets and birds" still derive three variants.
- Docs: audit 168 (both fixes, trade-offs, verification).
- Tests: 359 (11 new: freshness window and multi-query gate).

## 2.23.0 - 2026-11-30

- Fix (P0): relevance rerank scored every query token equally, so a title made
  of the query's function words outranked the page that answered it
  ("what is the latest stable version of pnpm" put pnpm's install page last).
  Scoring is now stopword-suppressed and IDF-weighted over the candidate set;
  title×3 / snippet×2 / URL×1 weights are unchanged, determinism is preserved,
  and a query that is only stopwords keeps fan-out order. With `thorough`
  forcing rerank before the `maxResults` cut, this could drop the real answer.
- Fix: the standard research guidance told the model to "keep queries short and
  specific"; it now recommends starting broad (2–5 words), then narrowing —
  matching the reported failure mode of over-specific first queries.
- Docs: correct the multi-query citation (the blind-multi-query result is
  ARAGOG, arXiv:2404.01037, and it is about a fixed corpus; the open-web
  extrapolation is now marked unproven).
- Research: audit 166 (30 sources) records the next candidates — time-bucketed
  cache keys for "latest" queries, the multi-query complexity gate, and an
  eval-side grounding metric upgrade — plus the rejected reranker integrations.
- Tests: 348 (5 rerank regressions).

## 2.22.0 - 2026-11-30

- Add: `ark` backend — 火山方舟 (Volcengine Ark), carrying PR #5 by
  @agassiyzh. Ark's Responses API accepts the request/response subset this
  plugin already speaks for OpenAI (`POST {baseURL}/responses`,
  `tools: [{type: "web_search"}]`, `output[]` with `web_search_call` +
  `url_citation` annotations), so `lib/backends/ark.js` delegates transport and
  parsing to `openai.js` and pins only Ark's defaults
  (`https://ark.cn-beijing.volces.com/api/v3` + `doubao-seed-2.1-pro`; Agent
  Plan keys use the `/api/plan/v3` prefix). Config: `enableArk`,
  `arkApiKeyEnv` (`ARK_API_KEY`), `arkBaseURL`, `arkModel`. The Settings card
  gains an Ark toggle, an `ARK_API_KEY` field and a console shortcut link.
- Security: an Ark key cannot fall through to the shared transport's OpenAI
  endpoint — the wrapper fills Ark's endpoint/model before delegating; the
  resolved baseURL still goes through the existing `invalidBaseURL` trust gate,
  and `backendCacheKeyFields.ark` carries baseURL/model/apiKeyEnv so endpoint or
  model changes cannot serve each other's cached rows. Ark counts as a
  Responses domain-filter consumer like OpenAI/Anthropic.
- Tests: `tests/ark.test.js` pins the registry id, availability delegation,
  config defaults/descriptions/credential-ref role, `resolveOptions` toggles and
  overrides, cache-key fields, the baseURL trust gate and the outbound request
  shape through a fake fetch. Existing backend-count assertions move with the
  new backend: keyed cards 8 → 9, key badges 11 → 12, toggles 14 → 15.
  Suite: 343 (was 329).
- Docs: README backend table/counts and audit 165. No live Ark request was
  made (this host has no `ARK_API_KEY`); Ark's response details beyond the
  documented Responses subset remain unverified.
- Triage: the four open issues (#8 credentials inject, #4 `settingsScope`
  deadlock, #3 `installSettingsSection` import, #6 invisible Save button) and
  PR #7 (settings inert + RFC1918 baseURL) were re-verified against this
  release: every reported defect is already fixed in a published version
  (2.7.2 / 2.8.4 / 2.8.9). Audit 163 records the PR #7 equivalence check and the
  two `git apply` conflicts that make the original patch unmergeable; audit 164
  records the issue-by-issue evidence, including the design-token root cause
  behind #6. PR #7 and issues #3/#4/#8 are answered and closed; #6 asks the
  reporter to confirm on the current release.
- Evaluation: the baseline comparison was repeated at `maxResults: 8`
  (`eval/baseline-cap8-20261130.json`, `eval/baseline-cap8-num8-20261130.json`).
  Raising the cap doubles raw sources as expected; aggregation's host-diversity
  benefit appears only when the cap is loose (7.33 → 10.33 hosts at cap 8,
  versus the reverse at cap 4), and `thorough` is the only condition that keeps
  scaling (37.3 sources / 14 hosts / 18.2k tokens). Three tasks with one
  repetition cannot separate effect from variance, so these stay directional
  (audit 162).

## 2.21.1 - 2026-11-30

- Baseline comparison (alternative baseline; the official DeepSeek provider is
  unavailable on this host for credential reasons): single-backend Parallel vs
  aggregated Parallel+TinyFish across the three tiers, same model and budget.
  Aggregation matches single-backend latency and improves citation grounding,
  but at maxResults 4 merging reduces unique hosts; `balanced` is the fastest,
  most grounded condition at no token premium; `thorough` doubles tokens for
  breadth. Numbers and caveats in README and audit 162.
- No runtime code change; the evaluation harness gains a single-backend
  condition and per-search latency/host metrics.
## 2.21.0 - 2026-11-29

- Evaluation: ran a real model (WorkBuddy DS4.1 `deepseek-v4.1-flash`) through
  the plugin's actual search/fetch providers with four tasks and three
  guidance conditions (`official`, `balanced`, `thorough+skill`). The gear
  changes behaviour: thorough batches more queries, fetches and cites more,
  and costs ~2x tokens; official cites fewer but grounds everything.
- Fix from the result: standard/deep guidance and the skill now carry an
  explicit grounding rule — cite only URLs that appeared in tool results,
  never construct or guess one; name claims with no grounded source.
- `scripts/research-eval.mjs` and `eval/research-eval-2.20.0.json` record the
  harness and raw results (maintainer-only, not shipped).
- Tests: 329 (grounding-rule assertions).
## 2.20.0 - 2026-11-29

- The deep research playbook now ships as an on-demand skill
  `websearch-deep-research`, registered through the Host's `ctx.skills`
  runtime API; the always-on prompt section stays short and points at it.
- Skill body: effort scaling (1 worker / 3–10 calls for a fact, 2–4 workers /
  10–15 calls for comparisons, 5–10 / max 20 for complex work), subagent brief
  template, tool routing (specialized MCP tools and resources before generic
  search), query tactics, evidence discipline, citation pass and
  confidence/gaps.
- `thorough` keeps a minimal fallback if the skill cannot be loaded;
  `balanced` routes comparisons and multi-part questions to the skill.
- Tests: 329 (skill registration/body, guidance pointers, Host without a
  skill registry).
## 2.19.0 - 2026-11-29

- The intervention slider is now a gear for model behavior, not only for
  result processing: `official` injects no guidance, `balanced` injects the
  standard research loop, `thorough` injects a deep research playbook
  (3–5 sub-questions, parallel `subagent`/`subagent_fork`, per-worker budgets,
  domain MCP tools/resources, citation verification, confidence/gaps).
- `researchGuidance` now defaults to on and follows the live tier; an explicit
  `false` silences every stop. Still no cache-key impact.
- Playbook distilled from Anthropic research lead/subagent prompts and the
  deep-researcher skill, Anthropic's web-search `max_uses` guidance, and the
  Exa/Firecrawl MCP tool surfaces.
- Tests: 324 (tier→text mapping, deep-playbook content, live switching).
## 2.18.0 - 2026-11-29

- New `researchGuidance` setting (default off): a short model-facing research
  playbook injected through `ctx.systemPrompt.section` — decompose into 2–4
  sub-queries in one `web_search` call, at most two follow-up rounds, delegate
  independent sub-topics to `subagent`/`subagent_fork` in parallel.
- `intervention` renamed to 结果加工强度 / Result processing strength with copy
  stating it never changes how the model searches.
- Guidance stays out of the result cache key; live toggle without remounting.
- Tests: 322 (4 guidance cases + client staging).
## 2.17.0 - 2026-11-29

- Provider identity: picker titles now name the plugin (`dsh-websearch`,
  `dsh-websearch · fetch`) instead of a generic feature name.
- Official-seam takeover: the bundle pins `searchProvider: unified` and
  `fetchProvider: unified-fetch`, so `web_search` and `web_fetch` both run
  through this plugin after install (official `web` config API, not a hack).
- New `ctx.web.registerFetchProvider` provider over the plugin's egress
  transport: URL/redirect/content-type/size policy, non-2xx as result, abort
  and timeout codes; link-local/metadata blocked.
- Search `ready(llmProvider)` accepts the seam's route argument.
- Tests: 316 (9 fetch-provider cases).
## 2.16.1 - 2026-11-29

- Fix: the bundle patch replaced the whole `web` config, dropping the base
  bundle's `fetchProvider: http`; with two usable fetch providers `web_fetch`
  failed with WEB_PROVIDER_AMBIGUOUS. The row now restates both keys, and the
  README/example say why.
- Tests: 307 (bundle-patch invariant).
## 2.16.0 - 2026-11-29

- Settings: advanced JSON editor for custom MCP backends, staged with the same
  save/validation path; invalid JSON is a field error and never posts.
- Tests: 305.
## 2.15.0 - 2026-11-29

- Add config-declared custom MCP search backends: HTTPS DNS endpoint, one
  named tool, fixed query/limit args, dotted result mapping, authRef, timeout;
  public-host/redirect/credential constraints. Config-only activation.
- Health reports custom ids; cache keys include endpoint/tool/mapping/authRef.
- Tests: 303.
## 2.14.0 - 2026-11-29

- Add Perplexity Search backend: official POST /search, Bearer key, ranked
  pages (no generated answer), 1-20 results, recency/language/domain filters.
  Key-gated and off by default; config key/env/base URL and Settings card.
- Tests: 299 (no live Perplexity key; mocked request/parser coverage).
## 2.13.20 - 2026-11-28

- UX: tier draft-drop notice, 240px wrapping, h4 hierarchy, toggle error outside
  label, one save-model hint, empty-Save feedback, partial-save live region,
  refresh-failure preservation, credential-read retry, unavailable discard.
- Dark slider thumb ring; 0%/100% tick inset; disabled switch affordance.
- Optimization: shared telemetry renderer, MCP 60s per-RPC deadline, provider
  ready(), ISO publishedAt normalization.
- Tests: 296.
## 2.13.19 - 2026-11-28

- Cache: resolveOptions now owns the result-affecting key field list
  (`cacheKeyFields` / `backendCacheKeyFields`); provider flattens it instead of
  a regex + duplicated per-backend list. `concurrency` is keyed because the
  shared deadline can change which backends start. CACHE_SEMANTICS_VERSION 3.
- Legacy hosts: Save without setMany reports `partialApplied`, reloads, and
  keeps staged drafts; UI warns before multi-field best-effort saves.
- Tests: 285.
## 2.13.18 - 2026-11-28

- MCP: incremental SSE reads return on the matching frame; initialize validates
  JSON-RPC errors/protocolVersion; multi-text and structuredContent results are
  joined; session cache bounded; malformed Firecrawl responses fail loud.
- Security: prefixless high-entropy keys are redacted; metadata hosts with a
  trailing dot / `[::]` are rejected; SearXNG private keys stay off the public
  default instance.
- UI: enabledBackends override banner, disabled ignored switches and a
  user-level clear action; keyed and optional key cards share a read-failure
  badge; legacy credential read errors are no longer "unset".
- Provider: picker title + zh/en description.
- Exa: first highlight/Text snippet and objective forwarding.
- Docs: Exa blocks, host maxResults hard cap, timeout relationship.
- Tests: 281.
## 2.13.17 - 2026-11-28

- Quality: clear stale validation/credential errors when the user reverts a
  field or clears a rejected key, so Save is not silently dead.
- Quality: a hung backend that starts late is classified as a real timeout and
  reaches the breaker; queued backends are skipped after caller cancellation.
- Quality: RRF uses canonical URLs and the configured dedupe runs after fusion,
  so host-case/utm/title mirrors cannot occupy multiple slots.
- UI: slider label clicks restore the committed stop; pending keyboard settles
  are cancelled by pointer/label gestures; toggle and credential-read races
  are fixed; history route registration rolls back on collision.
- Docs: official override set, timeout-as-budget, dedup threshold, numResults
  caps, result-header/telemetry and cache-key conditions now match code.
- Tests: 267.
## 2.13.16 - 2026-11-28

- UI: thorough forces rerank and deep coverage, so the Relevance rerank select
  now shows `true`, is disabled under thorough, and drops a staged draft (and
  its validation error) when entering the tier. The intervention hint names
  the forced behavior.
- Tests: 256.
## 2.13.15 - 2026-11-28

- UI: replace the `intervention` enum select with a three-stop discrete
  slider styled from DSH tokens (track/ticks/thumb, selected labels, focus
  ring, reduced motion). The native range is the interaction layer; ticks and
  labels are decorative, labels are clickable shortcuts.
- Behavior: dragging previews without staging; release commits one string op;
  keyboard waits 160ms so arrow-walking through official does not drop the
  four overridden drafts. The uncontrolled range keeps focus across commits
  and re-syncs via ref when the committed tier changes.
- Accessibility: `aria-valuetext` carries the localized stop name,
  `aria-describedby` keeps the existing hint; no remount on commit.
- Tests: 255.
## 2.13.14 - 2026-11-28

- Fix: dropping invalid official-overridden drafts clears the validation
  status when no invalid fields remain, so the strip cannot keep reporting
  "invalid fields" with an empty list.
- Test: invalid `numResults` → Save fails → switch to official → the status
  is clean.
- Tests: 247.
## 2.13.13 - 2026-11-28

- Tests: the budget-starved breaker case advances a stubbed clock instead of
  sleeping 60ms against an 80ms budget; no wall-clock margin remains.
- Tests: deterministic zero-variant and admission race probes assert the
  budget error, including the path that previously produced "0 of N
  attempted".
- Tests: 246.
## 2.13.12 - 2026-11-28

- Fix: a variant whose deadline expired between admission and the first
  backend start no longer counts as attempted. It contributes no failures, so
  the public error cannot read "0 of N attempted" and the zero-variant guard /
  facet-skip note describes budget exhaustion.
- Test: `variantStarted` predicate matrix (all skipped / mixed / success).
- Tests: 244.
## 2.13.11 - 2026-11-28

- Fix (P1): a reload/reconcile no longer deletes `numResults`/`rerank` edits
  made after staging `balanced` away from a saved official profile; the
  effective tier is the staged one, and a reload to official still drops the
  overridden drafts.
- Fix: variant 1 needs at least a 50ms slice; a 1ms remainder no longer starts
  every backend with a 1ms timeout. The zero-variant guard remains.
- Docs: 242 test count, audit 139 restated as the 2.13.8 record, audit 137
  superseded sentence struck, official hint names multiQuery/deep coverage.
- Tests: 242.
## 2.13.10 - 2026-11-28

- Fix: variant 1 starts whenever any search budget remains; the 1s floor now
  applies only to later variants. A valid 1000ms timeout no longer fails on a
  single clock tick before the first backend.
- Fix: official-overridden drafts are dropped on reload/revert and external
  snapshot updates, not only on a local edit; their stale validation errors
  are cleared.
- Test: the starved-cache test uses the real cache hit shape and asserts the
  truncated run is not written.
- Docs: 241 test count, conditional cache-hit note, corrected key fields.
- Tests: 241.
## 2.13.9 - 2026-11-28

- Fix: result-cache keys include `CACHE_SEMANTICS_VERSION` (currently 2).
  A result-semantics change (multi-query truncation, plan parsing, …) now
  invalidates old entries instead of replaying them after an upgrade; files
  are not deleted, they simply miss.
- Tests: 240.
## 2.13.8 - 2026-11-28

- Fix: if the shared deadline is already spent before the first variant, the
  provider now throws `search budget exhausted before any backend could run`
  instead of returning an empty success.
- Test reliability: starvation tests advance a stubbed clock instead of
  sleeping; the sync-throw timeout has realistic headroom. 15 consecutive
  full-suite runs green.
- Tests: 240.
## 2.13.7 - 2026-11-28

- Fix: switching to `intervention=official` drops drafts for the four fields
  the provider overrides (`numResults`, `rerank`, `resultTelemetry`,
  `resultHeader`). They are no longer posted as ignored values, and an invalid
  draft cannot block Save behind a locked control.
- Tests: 240.
## 2.13.6 - 2026-11-28

- UI: under `intervention=official`, gate `numResults`, `rerank`,
  `resultTelemetry` and `resultHeader` because the provider overrides them;
  the intervention hint names the four and is wired via aria-describedby.
  A control with a staged draft stays editable, so it can be corrected; the
  gate only locks untouched fields.
- UI: cache switch and TTL are adjacent again; TTL stays editable while a
  staged value exists.
- Tests: 239.
## 2.13.5 - 2026-11-28

- Fix: an empty multi-query result stopped by the search budget still carries
  `multiQuery: N/M facets not run (search budget)` (previously only emitted
  when some backend had failed).
- Fix: `/api/websearch/history` backend entries expose `credentialMissing`,
  matching `/health`.
- Tests: 237.
## 2.13.4 - 2026-11-28

- Fix: a planned Parallel call parses up to `maxResults × facets` (cap 300)
  instead of the single-query bound, so facet 2/3 tail sources survive until
  the provider's cross-backend merge. Single-query behavior is unchanged.
- Tests: 236.
## 2.13.3 - 2026-11-28

- Fix: `credentialMissing` is preserved through the per-variant health fold;
  a missing key no longer cools the backend and `/health` reports the flag.
- Fix: a 2s `backendTimeoutMs` can run three fast multi-query facets (floor
  lowered from 2000ms to 1000ms).
- Fix: when the search deadline skips later facets, the result carries a
  `multiQuery: N/M facets not run (search budget)` note and is not cached;
  a transient slow variant no longer degrades identical searches for the TTL.
- Tests: 235.
## 2.13.2 - 2026-11-28

Frontend UX fixes from the round-6 review; details
`docs/audit/133-frontend-20261128.md`.

- Save is all-or-nothing: one invalid field no longer half-commits the valid
  siblings while reporting failure.
- Cache TTL shows its rules (30 s steps, 0 = no-store), is marked invalid, and
  is disabled with an explanatory hint while the cache is off.
- Cache switch and TTL now sit together in the globals grid.
- Save no longer disables itself after success (keyboard focus stays put); a
  failed validation focuses the first invalid field.
- Conflict Retry moved outside the `role=status` live region.
- Remove the duplicate `objective` assignment in the Parallel backend; correct
  the OpenAI domain-filter description to match the one-list behavior.
- Tests: 232.
## 2.13.1 - 2026-11-28

- Fix: a timed-out plan backend is not retried per variant. Only fast failures
  fall back; timeout errors are tagged so a hung Parallel call keeps its
  single-call cost (previously it doubled wall-clock time).
- Fix: telemetry latency follows the winning attempt instead of `max(ms)`, so
  a failed-then-succeeded backend no longer reports `124ms` while `/health`
  says `6ms`; failure-only folds still report the worst attempt.
- Fix: multi-query no longer divides `backendTimeoutMs` by the variant count.
  A variant gets the configured timeout while the absolute search deadline
  still bounds the total, so a healthy 1s backend no longer fails at 666ms.
- Fix: Exa no longer injects the undeclared `category` argument; the MCP
  `tools/list` schema only declares `query`, `numResults` and `objective`.
- Tests: 229.
## 2.13.0 - 2026-11-28

Round-5 fixes; details `docs/audit/131-round5-20261128.md`.

- Parallel plan fallback: if the primary `searchPlan` call fails, later
  variants retry the plan-capable backend per facet instead of losing it for
  the whole search. Success still costs one call.
- Cache-hit history uses the scheme-whitelisted source count, so a tampered
  `javascript:` cache entry cannot inflate `resultCount`.
- Exa advanced-domain backlog closed with evidence: the public endpoint's
  `tools/list` exposes only `web_search_exa` (query/numResults/objective) and
  `web_fetch_exa` (urls/maxCharacters); no advanced/domain tool exists.
- Tests: 227.
## 2.12.0 - 2026-11-28

Round-4 expert fixes; details `docs/audit/130-round4-20261128.md`.

- Fix: revert the `available()` presence gate. It hid the actionable missing-key
  error behind the seam's generic "registered but unavailable / none
  registered" response; `/health` now exposes `credentialMissing` instead.
- Fix: only budget-caused timeouts skip breaker/health. A 429/500 on a
  budget-clipped multi-query attempt still folds; the per-variant share is
  included in the clip classification.
- SearXNG page 2: caller abort rethrows `WEB_ABORTED`; any page-2 failure
  (including 5xx) pauses extra pages for 60 s; a successful extra page clears
  the pause.
- Domain filters: punycode TLDs and `https://*.example.com` accepted;
  `domainFilterError` only fires when OpenAI/Anthropic is enabled, so a
  keyless-only profile is not bricked by a domain setting it cannot use.
- All-failed errors distinguish attempted backends from budget-skipped ones;
  telemetry renders `⏭budget`, not a fake failure.
- Add cache controls to the card: `cacheEnabled` select and `cacheTtl` numeric
  (0 = no-store), 26 of 60 fields editable.
- Parallel: one primary call carries `searchPlan` with 2–3 facets; later
  variants skip it. Other backends remain per-variant.
- Fix cache/history directory mode with the missing `chmodSync` import; correct
  stale 24s/rank-major/cache-key/paging comments.
- Tests: 225.
## 2.11.0 - 2026-11-28

Round-3 expert fixes and the gated SearXNG pagination.

- Fix (P1): domain filters are part of the cache key (top-level and per-backend
  lists); enabling `includeDomains`/`excludeDomains` no longer serves the prior
  unfiltered entry for up to the TTL.
- Fix: domain normalization accepts fullwidth/Chinese commas, FQDN trailing
  dots and `*.` prefixes; bare IPs and malformed labels are rejected. A
  non-empty setting that normalizes to nothing fails the search loudly instead
  of silently disabling the restriction.
- Add: `available()` tracks credential presence observed by the last key
  resolve; a key-gated backend with a confirmed missing key stops advertising
  itself until a key is added (60 s unknown fallback), while optional-key
  backends stay usable.
- SearXNG: gated two-page fetch (single instance, `deepCoverage` without
  internal multi-query), cross-page URL dedupe, page-1 results survive a
  page-2 failure, page-2 429/5xx backs off pagination for 60 s. Multi-instance
  failover still uses one page per attempt.
- Fix: a backend cut by the shared search budget is no longer folded into the
  breaker/health as an outage, and skipped backends appear in telemetry rather
  than silently disappearing from history counts.
- OpenAI domain filters now follow include-wins (only one list is sent);
  Anthropic keeps include-wins, and the shared DeepSeek route no longer
  receives unprobed domain fields.
- Settings: numeric fields enforce server steps (`backendTimeoutMs` 1000,
  `cacheTtl` 30) client-side; a server schema 400 is attributed to the named
  field. `cacheEnabled`/`cacheTtl` are accepted by the shared field validator.
- Docs: cache no-store/cap/permissions/purge, SearXNG paging, domain scope.
- Tests: 225 unit tests.

## 2.10.0 - 2026-11-28

Implements the first authority-ranked deferred items from audit 127
(`docs/audit/128-domain-filters-20261128.md`).

- Add: `includeDomains` / `excludeDomains` Config fields (comma/space lists,
  URL or host, lowercased, invalid dropped, max 20). OpenAI sends
  `filters.allowed_domains`/`blocked_domains`; Anthropic sends top-level
  `allowed_domains`/`blocked_domains` (include wins if both are set). Exa's
  simple MCP tool has no domain field, so it is documented as not yet mapped.
- Align: `numResults` accepts 1-100 (Exa's documented max); Exa clamps to 100
  and defaults to 10 when a caller omits the count. Brave/Tavily stay at 20.
- Perf/clarity: multi-query telemetry is folded to one segment per backend
  (any success wins, max latency/count, error only when no success), so it
  matches history/health and cannot hide a backend behind the 12-slot cap.
- Fix: the cache key preserves backend fan-out order; reordering can change
  which duplicate's title/snippet wins, so it must not serve the old entry.
- Tests: 220 unit tests.

## 2.9.1 - 2026-11-28

Second expert re-audit on 2.9.0. Details: `docs/audit/127-expert-round2-20261128.md`.

- Fix (crash): a synchronously throwing backend could leave the timeout guard
  unhandled and terminate the process; the call is now evaluated in a promise
  chain so the guard is always cleaned up.
- Fix (timeout): the search-wide budget is now an absolute deadline. Each
  backend clamps to `remainingNow`, variants split the remaining time, and a
  variant with less than 2 s is not started; one hung backend or slow variant
  can no longer multiply the budget or be reported as a timeout after it
  already succeeded.
- Fix: default `backendTimeoutMs` is 24 s, leaving 6 s of headroom under the
  host's 30 s tool deadline; an abort at the host deadline no longer discards
  partial sources.
- Fix: cache TTL errors are a miss (valid entries are no longer deleted),
  expired reads no longer unlink by path, corrupt entries and aged orphan
  `.tmp` files are cleaned; `cacheTtl: 0` is a true no-store mode and cache /
  history files are owner-only (0700/0600).
- Fix: a missing API key no longer folds into the breaker/health as an outage;
  telemetry still reports it.
- Fix: `truncated` is true only for a cut at the seam's host bound; a
  `numResults` preference cut is not seam truncation. The host bound is part
  of the cache key.
- Fix: bare IPv6 entries in `NO_PROXY` now match (the last colon was parsed as
  a port).
- Fix: duplicate fast-fail history entry; malformed backends now appear in
  telemetry/health; `keyChecking` is defined in both dictionaries.
- Fix: cache-hit notes follow `resultTelemetry` rather than `resultHeader`.
- URL dedupe lowercases only protocol/host, preserving path case.
- Settings: all validated field edits are sent in one POST (`setMany`); legacy
  hosts fall back per field.
- UI: live region contains only the message strip; one conflict message plus a
  Retry button; dictionary loading text; read-only placeholders; per-row toggle
  errors; no-op edits do not stage; integer bounds; pending badge only when the
  state is unknown.
- Depth: status-specific error/warn colors (WCAG-fixed mixes), link hover class,
  env badge full contrast, disabled rows do not hover, official 32px input
  metrics, static retry bar.
- Tests: 218 unit tests; patches 32/32 (2.8.8) and 33/33 (2.8.4).

## 2.9.0 - 2026-11-28

Expert polish round on top of 2.8.9 (six independent audits: bugs, logic,
semantics, frontend, visual depth, authoritative evidence). Details and
deferred items: `docs/audit/126-expert-polish-20261128.md`.

- Security: the 10 MiB response ceiling now also applies on the native
  (no-proxy) egress path; previously only proxied/tunneled responses were
  bounded, so a direct or NO_PROXY host could stream unbounded bytes.
- Fix: a backend that ignores its abort signal can no longer hold the fan-out
  past its per-backend timeout; the call is raced against the timer, and a
  search-wide budget stops multi-query variants from multiplying 30s by N.
- Fix: missing API keys in Brave/Tavily/Serper/Mojeek now report
  `WEB_PROVIDER_CREDENTIAL_MISSING`, not the seam's "no provider installed"
  code; the all-failed hint is limited to that code.
- Fix: `official` no longer appends the diagnostic cache-hit note to
  `content`; the note follows the same `resultHeader` gate as the header.
- Fix: `truncated` now reflects the seam's host bound, not the user's
  `numResults`, so a preference cut is not reported as tool truncation.
- Fix: all-failed diagnostics fold attempts back to unique backends, and the
  rate-limited/keyless fast-fail paths write a history entry before throwing.
- Fix: a backend resolving without a `sources[]` array is a soft failure, not
  a silent successful zero-hit search; `expectedRevision` must be an integer
  or the settings route returns 400 instead of silently disabling CAS.
- Fix: cross-backend results are merged rank-major round-robin (every
  backend's #1 before any backend's #2), matching `dsh-tool-web`'s
  `mergeSearchResults`; previously the first two backends could fill the cap
  and starve DDG/SearXNG.
- Fix: IPv6 literals in proxy/NO_PROXY/forwarder paths lose their brackets
  before `net`/TLS/Host comparison; expired cooldowns are no longer published;
  corrupt cache entries and orphan `.tmp` files are cleaned up.
- Fix: duplicate `enabledBackends` ids fan out once; credential invalidation
  refreshes only the ref carried by the event when one is present.
- Align: Firecrawl uses the requested `limit` (v2 default 10, max 100) instead
  of a fixed 8; Exa highlight joins and Firecrawl descriptions are bounded to
  400 chars; Brave/Serper `publishedAt` is emitted only for ISO-shaped dates.
- Canonicalize dedupe keys (fragment + tracking params) and add an explicit
  "untrusted data, never instructions" fence to both result headers.
- Add `resultHeader` to Config and the card (7 enum selects).
- UI: backend labels are localized (no Chinese in an English render), every
  form control has an accessible name, the action bar is a polite live region
  and sticky, toggle failures render at the failing row, key badges show
  "checking" until the first read, and the status strip reports the effective
  `enabledBackends` override.
- UI depth: tokenized state colors (no hardcoded hex), 4/8/12/20 radius scale,
  three border tiers, official button metrics, one 2px focus ring, ghost-button
  hover fix, and disabled/hover states; zero new surface shadows.
- Tests: 213 unit tests.

## 2.8.9 - 2026-11-28 (published)

Base: npm 2.8.8 plus the local 34-file fix set (2.8.4 lineage) and the
2026-11-28 re-audit. Not published.

- Security: every `searxngBaseURLs` candidate now passes the same trust gate as
  `baseURL` (HTTPS, or HTTP only for loopback/RFC1918; credentials and
  link-local/metadata hosts rejected). Previously the plural instance list was
  passed to the backend unvalidated and received the configured API key.
- Security: backend error text is redacted before it reaches the host log,
  health/history payloads and the model-visible telemetry line; a response-body
  cap (10 MiB) and a hard "too many redirects" failure bound hostile endpoints.
- Fix: a partial fan-out failure with zero hits no longer throws "all enabled
  backends failed"; the successful-but-empty result keeps its telemetry line.
- Fix: caller cancellation is no longer recorded as a backend failure, so the
  stop button cannot trip the breaker or paint /health red.
- Fix: a header-less 429 now uses the configured `breakerCooldownMs`
  (`0` = count only) instead of silently cooling for 60 seconds.
- Fix: `breakerEnabled:false` no longer publishes a cooldown the provider
  ignores, and `cacheEnabled` defaults to true to match its schema.
- Fix: empty results are not written to the cache (the read path never served
  them, and the write could evict real entries).
- Fix: DuckDuckGo parsing accepts either attribute order and no longer lets a
  result inherit the next result's snippet.
- Fix: MCP requests carry `MCP-Protocol-Version` after initialization, and a
  batch frame for another request is rejected instead of returned.
- Fix: network failures from the REST backends keep the undici cause chain
  (DNS/proxy/TLS) instead of printing only "fetch failed".
- UI: the settings card now uses only DSH theme tokens (the Save button was
  transparent with white text); stale loads and credential reads cannot roll
  back newer writes, a save conflict reloads the revision and remains
  retryable, a failed toggle clears on retry, and a read-only/unavailable
  snapshot no longer renders live controls or fabricated counts.
- Add: `intervention` setting (`official` / `balanced` / `thorough`) that makes
  the provider's degree of query rewriting and result presentation explicit.
  `official` passes the model's query verbatim, adds no header/telemetry to
  `content`, and follows the consumer's `maxResults`; `balanced` is the
  historical default; `thorough` enables rerank + deep coverage. Internal
  multi-query stays an independent opt-in because the host tool already merges
  1-10 model-authored queries.
- Fix: query shaping no longer deletes content words or one side of a quoted
  phrase (`findability` -> `ability`, `searching` -> `ing`,
  `Google Search Console` -> `Console`, unbalanced quotes). Only explicit
  conversational/request prefixes are stripped; pure filler still fails early.
- Fix: ranking keeps version digits, so `url+title` dedupe and rerank no longer
  merge "GPT-4" with "GPT-5" or "Node 8" with "Node 9".
- Fix: RRF gives the original query double weight, so a homepage repeated in
  narrow sub-query variants cannot outrank the page that answers the query.
- Fix: breaker/health fold once per backend per search instead of once per
  multi-query variant; one search can no longer trip the 3-failure threshold
  by itself.
- Fix: the result header's language and the tier/shaping switches participate
  in the cache key, so cross-language or cross-tier hits cannot replay the
  wrong header or flags.
- Fix: TinyFish keyed searches reuse the per-credential MCP session instead of
  re-running initialize on every search (rotation still re-initializes).
- Fix: SearXNG's multi-instance budget now receives the effective backend
  timeout; per-instance attempts split the real budget instead of each taking
  4.5s against the provider's 8s ceiling.
- Perf: cache eviction counts directory names on the common path and only
  stats entries when over the cap, then trims to a low-water mark (about 3x
  faster at the default 200-entry cap, still a hard bound).
- Align: default `numResults` is 10, matching `dsh-tool-web`'s
  `searchMaxResults` default; `official` ignores the user count entirely.
- Tests: 211 unit tests plus the separate health suite.

## 2.8.6 - 2026-10-18

Search-failure hardening (online incident: every backend search failed with "all enabled backends failed (4)").

- Fix: the sidecar forwarder hop now speaks `node:http(s)` directly instead of the global `fetch`. Hosts that install a global dispatcher (e.g. an HTTP_PROXY-wired `EnvHttpProxyAgent`) hijacked the request to the sidecar: with the sidecar host missing from NO_PROXY it was proxied away through the very chain the sidecar fronts (proxy log: `dial -> sidecar ... EOF`), killing every search. Regression test pins it.
- Fix: the forwarder hop gains its own ceiling — `min(caller signal, DSH_EGRESS_FORWARDER_TIMEOUT_MS ?? 20s)` — with distinct errors for caller abort vs "sidecar stalled?" vs "unreachable (cause chain)".
- Fix: all-fail diagnostics keep the full cause chain and enumerate every backend reason (no >4 truncation; cooled skips counted).
- Fix: SearXNG semantic health — HTTP 200 without `results[]` (anti-bot interstitial) no longer records as success and no longer resets the breaker; anti-bot pages get a friendly label.
- Add: opt-in SearXNG multi-instance failover (`searxngBaseURLs`).
- Fix: DDG timeout ceiling 5s to 8s (measured scrapes up to 7.7s were killed).
- Fix: backend timeouts are classified as timeouts in telemetry/health (were misreported as `unified search aborted`, i.e. user cancellation); proxy/forwarder path failures get their own label.

## 2.8.5 - 2026-10-18

Fingerprint-gated upstreams (Exa, DuckDuckGo) behind TLS-censoring exits.

- Add: optional TLS-egress forwarder. When `DSH_EGRESS_FORWARDER` is set to a local sidecar's `/fwd` endpoint (a forwarder backed by a browser TLS stack), backend requests relay through it and carry the upstream proxy in the sidecar spec (`DSH_EGRESS_FORWARDER_PROXY`, defaulting to `HTTPS_PROXY`). Exists because some upstreams gate on the client TLS fingerprint (JA3) rather than on the exit IP — Node's fingerprint is rejected where a Chromium one is accepted. Unset = byte-identical behavior.
- Fix: the DuckDuckGo backend now uses the GET form. The html endpoint serves the same results page, but the POST form is rejected by its bot wall for non-browser clients (method + fingerprint double gate).
- Tests: 3 new forwarder tests (spec encoding/passthrough, 502 error mapping, NO_PROXY bypass).

## 2.8.4 - 2026-10-18

0.2.1-alpha compatibility: the settings section is visible again on builds without the legacy `settingsScope` client service.

- Fix: the client `inject` no longer hard-depends on `settingsScope` (a missing service kept the web boot pending forever). The legacy scope path is preserved for builds that still publish it.
- Add: `settings.section` registers unconditionally; on 0.2.x the card binds a fenced bridge (`GET/POST /api/unified-search/settings`) to the host settings service and writes the same volatile profile entry the provider resolves from — no second settings store. Headless/CI profiles never mount `webServer`, so nothing runs there.
- Fix: numeric fields (`numResults`, `concurrency`, `backendTimeoutMs`) lost their bounds check and could never be saved.
- Fix: credential invalidation now listens to `credentials/reference-updated` (0.2.x) with the legacy `credentials/updated` kept as a fallback; credential read/write prefers the 0.2.x remote face.
- Add: outbound backend requests now honor `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY` through a zero-dependency CONNECT tunnel (`lib/util/egress-fetch.js`), so deployments whose egress is a kill-switched proxy (containers) can search; behavior is unchanged when no proxy env is set.
- Fix: history/health routes fence through the host connection admission (kernel parity) instead of loopback-only host matching, so LAN and tunnel sessions are served; the health route gains the same fence.

## 2.8.3 - 2026-10-06

- v2.8.3: empty shaped-query rejected early (no fan-out/cache aliasing), ZH bare filler 搜索 added, CJK separators require a boundary on either side (entity protection), 4 regression tests

## 2.8.2 - 2026-09-30

- P1 fixes — legitimate zero-results no longer forged as all-backends-failed; limiter sync-throw no longer leaks running (deadlock); exa category inference gated on deepCoverage (parity with tavily/searxng); 3 regression tests

## 2.8.1 - 2026-09-29

DSH 0.2.0 SettingsForms adapter (ruling in dsh-plugin-hub/docs/reviews/
cross-settings-forms.md):

- Added: Config carries meta.volatile — the 0.2.0 settings service
  auto-generates its form from the plugin's Config but only fields under a
  volatile ancestor; without the mark the websearch form was empty. The whole
  Config is now the 0.2.0 Settings panel form.
- Removed: the "no installSection" console.warn on the 0.2.0 line (the
  auto-generated form IS the section; the warning contradicted the visible
  UI). The 0.1.5 installSection path is unchanged.
- Changed: descriptions added to all remaining bare fields (7 ×ApiKeyEnv,
  8 ×BaseURL, 3 ×Model) — meta.description is the only user-visible label
  lever on the 0.2.0 form renderer.
- Guard tests: Config.meta.volatile stays true; every top-level field has a
  non-empty description; RT volatileForm replication includes all fields.

## 2.8.0 - 2026-09-29

"Search wider, search deeper" — retrieval-depth upgrade, all feature-gated
(both new switches default OFF; see README "权威依据与取舍" for sources).

### Added
- multiQuery mode (`multiQueryEnabled`, default false): strictly gated
  (length > 60 or a vs/and/比较/对比/和 separator) derivation of 2-3 sub-queries,
  each fanned out fully, fused with Reciprocal Rank Fusion (k=60); the
  original query always participates with full weight (arXiv:2404.01037 guard).
- deepCoverage (`deepCoverage`, default false): per-backend result budget
  widened to ceil(maxResults × 1.5) before global dedupe/truncation; Tavily
  upgraded to search_depth "advanced"; SearXNG categories widened to
  "general,news,it"; Exa data-category inference (github / research paper /
  news, high-confidence only).
- Observability: GET /api/websearch/history now carries a `backends` array
  (last real outcome, latency, breaker state per backend — no error strings).
- Per-backend timeout ceilings: ddg/searxng capped at 5s
  (min(override, backendTimeoutMs)) so unreachable hosts no longer stall the
  fan-out tail; real-clock test at 5013ms.

### Verified
- Real-call: Exa MCP accepted `category: "github"` and returned github.com-only
  results (docs/real-call-2.8.0.md). DDG/SearXNG real calls blocked by this
  sandbox's egress policy (connection-level failures); covered by parse-level
  tests instead.

## 2.7.3 - 2026-09-29

Compatibility fixes from the six-package compat audit:

- Fixed (P0): the client settings card no longer hard-crashes on DSH 0.1.7 —
  settingsScope access is feature-detected (0.1.5 unchanged; 0.1.7 degrades to
  a console.warn breadcrumb with the shim/config guidance).
- Changed (P1): the server-side settings section no longer silently no-ops on
  the 0.1.7 SettingsForms line — one-time console.warn; search itself is
  unaffected via cordis config.
- Added: engines "node": ">=20.3" (AbortSignal.any).
- Fixed (P2): the cache/history store directory falls back to os.homedir()
  instead of process.env.HOME — HOME is usually unset on Windows, which made
  the store path relative and silently disabled cache/history.
- Changed: package description slimmed; version history lives in CHANGELOG.md.

## 2.7.2 - 2026-09-27

- Settings: the six v2.7 fields carry user-language labels at the schema layer
  (meta.label + top-level .label, units in the tail — e.g. "缓存有效期（秒）"),
  and descriptions now open with the human-readable name (fe-ui W1 remainder;
  on-device rendering tracked as visual-check V5).

## 2.7.1 - 2026-09-26

Review fixes (arch-review P1-1 + P2×3, fe-ui W1):

- Fixed: cache key now includes the enabledBackends selection set — switching
  the backend mix no longer serves a stale result from the old combination.
- Hardened: the cache-hit path re-applies the URL scheme whitelist (a tampered
  cache file cannot smuggle javascript:/data: sources to the model).
- Fixed: history record() serializes through an in-process promise chain (no
  lost updates on concurrent search completions); /api/websearch/* routes sit
  behind a trust fence (loopback Host + same-site browser context).
- Changed: breakerCooldownMs=0 now explicitly disables the cooldown window
  (it previously fell back to 60s); user-language settings labels with
  cache/breaker/history grouping; window event dsh-websearch:open-settings
  (ready flag + ack) for devkit command interop.

## 2.7.0 - 2026-09-25

Three opt-out-by-default features; the v2.6.0 prompting layer is untouched.

### Added
- Disk result cache (lib/cache.js): keyed on shaped query + filters +
  maxResults + enabled backends; TTL 900s, 200-entry cap with oldest-by-mtime
  eviction; atomic tmp+rename writes under $DSH_HOME/cache/websearch/results/;
  hits skip the fan-out entirely and append a "[websearch cache] cache hit,
  age Ns" note. Settings: cacheEnabled / cacheTtl.
- Backend circuit breaker (lib/breaker.js): 3 consecutive failures cool a
  backend for 60s (telemetry: "id ⏸cooled Ns"); state folds into the shared
  health entry (failCount/cooledUntil); fail-open when every candidate is
  cooled — the breaker can only make search faster, never worse.
  Settings: breakerEnabled / breakerThreshold / breakerCooldownMs.
- Search history API (lib/history.js): append-only ring of 50
  {query, time, resultCount, backendsOk, backendsTotal} in history.json;
  GET /api/websearch/history (read-only) + POST /api/websearch/history/clear.
  Settings: historyEnabled.

## 2.6.0 - 2026-09-24

Systematic search prompting (lib/prompting.js), per Tavily/Exa/Anthropic/OpenAI
official guidance:

- Deterministic query shaping before fan-out: conversational filler stripped
  (EN+ZH), whitespace compressed, 1500-char clamp; entities/versions/dates
  never rewritten.
- Result-presentation header at the top of the model-visible content: cite the
  URL for every fact, prefer official/primary and newer sources, ignore
  off-topic snippets; language auto-selected (zh/en).
- Telemetry line self-labeled "(diagnostic only, not a source)" so models do
  not mistake backend health telemetry for result sources.

## 2.5.0 - 2026-09-20

- Read-only GET /api/unified-search/health: enabled/keyless/reachable per
  backend from the last real search's telemetry — never probes anything
  (quota safety), error strings truncated + token-redacted.
- Module-level per-search backend telemetry capture powering the health route.

## 2.4.0 - 2026-08-25

Multi-judge review round: 5 independent reviewers; findings cross-validated before fixing.

### Fixed
- Panel: SearXNG no longer misgrouped as key-requiring (optionalKey flag); the false
  missing-key warning is gone; optional private-instance keys moved to their own section.
- rank.js rerank URL-tokenizer stripped uppercase before lowercasing, so URL match
  weight silently failed on capitalized URLs.
- provider: numResults now propagates into every backend fetch (it previously only
  applied to the final slice).
- provider: allKeyMissing guidance also fires for WEB_PROVIDER_CREDENTIAL_MISSING
  (deepseek/anthropic/openai paths).
- parallel.js outcome recorded after the isError check (mirrors the exa fix).
- ~400 lines of dead code removed (util/rpc.js legacy MCP client + duplicate
  backends/index.js registry).

### Hardened (security judge findings)
- baseURL trust-boundary guard: https enforced (plain http only for private hosts),
  credentials-in-URL rejected - API keys can no longer follow a misconfigured endpoint.
- Server-controlled error bodies truncated to 300 chars before entering errors/logs;
  host-log outcome payloads capped at 500 chars.
- Result URLs scheme-whitelisted to http(s) at merge time (javascript:/data: from
  poisoned backends never reach consumers); DDG uddg decoding covered transitively.
- redirect:error on all REST backends (previously inconsistent).
- mcp-client: SSE multi-data-line envelopes parsed; notification response drained;
  parallel session id no longer leaks pid (crypto.randomUUID).

### UX
- Read-only scope banner with disabled save; toggle writes surface conflict/failure
  instead of silent rejection; validation failures name the offending fields; an all-off
  state shows the fallback hint; telemetry line includes truncated failure reason.
- README: stale session.append design text replaced with the host-logger reality;
  availability semantics corrected; test command generalized.
## 2.3.0 - 2026-08-25

### Added

- Result health telemetry (default on): every search appends a compact
  [websearch backends] line (per-backend status + duration) to result.content so
  the agent can self-diagnose and guide the user; resultTelemetry=false opts out.
- SearXNG network failures hint at switching searxngBaseURL; README documents a
  curated public-instance table.
- Settings panel: telemetry toggle in the shaping section.


## 2.2.0 - 2026-08-25

### Fixed (P0)

- Session-log landmine removed: per-backend request/outcome diagnostics no
  longer append custom event types to the session ledger. The session event
  vocabulary is a closed generated set and session.append() cannot mark an
  envelope ignorable, so ANY session that ran a search was refused by the
  persistence read path on next load (writes succeeded, reads failed).
  Diagnostics now go to the host logger (ctx.logger), which is what
  out-of-repo plugins must use.

### Changed (UX)

- All-backends-failed errors now enumerate each backend's own reason and,
  when every enabled backend lacks its key, point at Settings > Web Search.
- Settings card: API-key inputs detect env-shadowed references via
  credentials.describe().writable - they render read-only with an
  "provided by env" badge instead of failing a doomed write.
- Per-key save failures are isolated and named instead of failing the whole
  card silently; SETTINGS_CONFLICT writes surface a retry banner.

### Tests

- Failure-enumeration, key-missing-guidance and ddg end-to-end regression
  coverage (68 total).

## 2.1.1 - 2026-08-25

### Fixed

- ddg.js crashed on EVERY real search (throwIfSearchAborted is not defined):
  the v2.0 abort-guard refactor added the call but never the import, and no
  test executed the backend end-to-end so it slipped through. Two regression
  tests now run ddgBackend.search against mocked HTML.

## 2.1.0 - 2026-08-25

### Added

- Cross-backend result shaping: settings-level recency / language / safeSearch
  filters mapped per-backend (Brave freshness/country/search_lang, Tavily
  time_range, Serper tbs/hl/gl, SearXNG time_range/language, DDG df);
  unsupported backends ignore unsupported dimensions. Request-level filters
  override settings defaults.
- dedupStrategy url | url+title - the new mode collapses syndicated mirrors by
  CJK-aware title similarity (Jaccard >= 0.9) with cross-entry field fill-in.
- Optional deterministic rerank (query-term overlap; title x3 / snippet x2 /
  URL x1; stable ties keep fan-out priority).
- Settings panel "结果策略 / Result shaping" section (recency, language, dedup
  strategy, rerank, safe search) with client-side validation; zh/en labels.
- tests/filters.test.js, tests/rank.test.js, tests/v21.test.js (30 new cases;
  64 total).

### Fixed

- exa.js recorded MCP isError results as successful outcomes before parsing;
  outcome events now reflect the real status/count.
- provider.js timeout machinery replaced: the old Promise.race left a dangling
  rejection path (unhandled-rejection crash risk) and misclassified internal
  timeouts as soft cancellations. Timeouts now fail loud as
  backend "<id>" timed out after Nms (WEB_PROVIDER_ERROR); caller cancellation
  semantics unchanged.
- mojeek.js no longer sends api_key in the query string (leaks into logs and
  history); auth moved to the Authorization bearer header.
- searxng.js language is configurable instead of hardcoded en; safe search is
  configurable (default ON, preserving prior behavior).
- resolveOptions scopes searchDepth to the Tavily backend options only.

## 2.0.6 - 2026-08-25

- Panel: group backend toggles into keyless/keyed sections.

## 2.0.5 - 2026-08-23

- npm publish pipeline established (@240xu/dsh-websearch).

## 2.0.0 - 2026-08-22

- Five new backends (Brave, Tavily, Serper, SearXNG, Mojeek) on the unified
  fan-out architecture; GUI metadata config schema.

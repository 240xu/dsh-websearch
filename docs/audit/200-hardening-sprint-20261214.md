# Audit 200 — hardening sprint on 2.45.5 (2026-12-14)

专家组对 `v2.45.5`（`52ede73`）做了一次只读审查：6 个并行子代理，根代理逐条复核并以 TDD 修复。
基线 `node --test tests/*.test.js` = 614/614；修复后 **631/631**。

## 方法

- 子代理只读、互不写仓库；根代理负责全部修改与验证。
- 每条接收的缺陷先写失败用例，再最小修复；无法复现或属于已文档化行为的条目不修，写明理由。
- 最终门禁：全套 ×10、覆盖率、`g5/refresh.sh`、文档门禁、发布与线上安装。

## 发现与处置

### 传输 / SSRF（transport-auditor）

| ID | 严重度 | 问题 | 处置 |
|---|---|---|---|
| T1 | P1 | reader 把内网/回环目标 URL 发给公网 reader（违反 `public-host.js` 的共享约束） | **修复**：仅当 reader 自身也非公网时才允许内网目标；本地 reader 的现有用例保留 |
| T2 | P1 | `validateFetchUrl` 的 metadata 拦截可被 IPv4-mapped IPv6（`::ffff:169.254…`）和末尾点 FQDN 绕过 | **修复**：规范化 host、解码 mapped IPv4、去末尾点；新增两条负例 |
| T3 | P1 | CONNECT 代理路径在响应头到达后移除 abort 监听，body 卡住时超时/取消无效 | **修复**：内层 `https.request` 携带 `signal`；新增真实 CONNECT+TLS 卡流回归 |
| T4 | P1 | CONNECT 回调里创建内层请求时，非法 header 值同步抛出 → uncaught exception 崩溃进程 | **修复**：把创建包进 try/catch 并走 `fail()`；新增代理回归（含 socket 清理） |
| T5 | P2 | reader 重定向被自动跟随，可绕过主路径的同源校验 | **修复**：`redirect:"manual"`，3xx 直接报错 |
| T6 | P3 | reader 正文不遵守 `maxResponseBytes` | 记录（`maxBodyChars` 仍限制返回内容；内存上限由 egress 10 MiB 兜底） |
| T7 | P2 | 畸形 redirect `Location` 以裸 `TypeError` 逃出，丢失 `WEB_PROVIDER_ERROR` 分类 | **修复**：包装为 WebError |
| T8 | P3 | 隧道路径跨源重定向会保留调用方 header（当前唯一 follow 调用不带凭据） | 记录（无现行泄漏；出现 follow+凭据调用时再加剥离） |
| T9 | P3 | `isPublicFetchTarget` 把 `*.localhost` 视为公网 | **修复**：`localhost` 及其子域一律本地 |
| T10 | P2 | 非法 `DSH_EGRESS_FORWARDER` 会让所有请求以 `Invalid URL` 失败 | **修复**（根代理发现）：解析失败即回退代理/native；新增回归 |

### Provider 核心（core-auditor）

| ID | 严重度 | 问题 | 处置 |
|---|---|---|---|
| C1 | P1 | `apply()` 把 custom MCP 实现放进 options map，provider 只查静态 `BACKENDS`，**配置声明的自定义后端从未被调用** | **修复**：`backendFor()` 统一查内置 registry 与 options 里的实现；`available/ready/fan-out/registered` 四处对齐；新增 shipped-shape 回归 |
| C2 | P2 | 并发搜索的 breaker/health 折叠使用陈旧时间戳，旧成功可抹掉新冷却 | 记录待下一轮（需按 outcome 时间戳排序折叠） |
| C3 | P2 | 四个 keyless 全关时回退 `DEFAULT_ENABLED`，卡片显示 0 但引擎仍跑 4 个 | **驳回**：README 与卡片 all-off 提示已明确记录该回退；不是静默行为 |
| C4 | P3 | plan-only 多查询误报 "facets not run (budget)" 且不写缓存 | 记录待下一轮 |
| C5 | P3 | `cache.set()` 在 ttl 读取抛错时违反 never-throw 契约 | **修复**：set 内捕获；新增回归 |
| C6 | P3 | 部分配置缺 `searxngApiKeyEnv` 时回退到 `DEEPSEEK_API_KEY` 并发给自建 SearXNG | **修复**：`DEFAULT_KEY_ENV.searxng` 补全；新增回归 |
| C7 | P3 | `available()` 不查凭证、宿主不调用 `ready()` | 记录（seam 设计限制；影响错误分类而非执行） |

### 后端 / MCP（backend-auditor）

| ID | 严重度 | 问题 | 处置 |
|---|---|---|---|
| B1 | P2 | MCP deadline 无法中止 CONNECT 路径的 body 读取 | 同 T3 修复 |
| B2 | P2 | session 缓存只对三个 header 做摘要，其它认证 header 轮换会复用旧会话 | **修复**：对所有转发 header 做 SHA-256 摘要；新增 `X-Goog-Api-Key` 回归 |
| B3 | P2 | 标题/snippet 可含换行与 `](`，伪造宿主渲染的 source 行/链接，且无长度上限 | **修复**：`finalizeSources` 统一压平空白、断开 `](`、编码 URL 括号、title 300 / snippet 800 上限；新增回归 |
| B4 | P2 | inspect 推断出穿过数组的 `resultsPath`，保存后 `readField` 读不到，静默 0 结果 | **修复**：只接受能读回的路径；新增嵌套数组回归 |
| B5 | P3 | initialize 的 `error:null` 触发 TypeError；primitive error 显示 undefined | **修复**：null/非对象错误安全格式化 |
| B6 | P3 | private endpoint 检查不解析 DNS（`localtest.me` 可解析回环） | 记录（需要 resolver 注入或运行期 DNS 检查，下一轮） |
| B7 | P3 | 第 9 个 custom backend 被静默丢弃 | 记录待下一轮 |
| B8 | P3 | SearXNG JSON 字段类型错误会抛 TypeError / 透传对象标题 | **修复**：字符串校验与截断 |
| B9 | P3 | 带空格的文本标签无法通过字段校验 | 记录待下一轮 |
| B10 | P3 | inspect 的 413 被 guarded 映射成 500 | 记录待下一轮 |

### 设置卡片（client-auditor）

| ID | 严重度 | 问题 | 处置 |
|---|---|---|---|
| K1 | P1 | 熔断阈值/冷却的下拉输入以字符串 POST，schema 拒绝整个批次；冷却最小值也写成 1000 与 schema 的 0 冲突 | **修复**：两个字段纳入数值转换，冷却下限改 0；新增回归 |
| K2 | P2 | 保存飞行中把值改回旧值会静默丢草稿 | 记录待下一轮（需 in-flight 标记） |
| K3 | P2 | Discover 探测期间编辑会被旧快照覆盖 | 记录待下一轮 |
| K4 | P2 | 密钥保存失败的 `aria-describedby` 指向不存在的 id；可选密钥输入无关联 | 记录待下一轮 |
| K5 | P2 | 其它插件的凭证读取失败进入永久横幅，重试只读自己的 refs | 记录待下一轮 |
| K6–K10 | P3 | failed 标志、硬编码 toast/后缀、official 档显示、原始错误透出、残留提示 | 记录待下一轮 |

### 运维（ops-auditor / ops-auditor-2）

| ID | 严重度 | 问题 | 处置 |
|---|---|---|---|
| O1 | P1 | `restore-plugin.sh` 对现代版本套用 2.8.4 补丁，会先改 profile/pnpm 键、删 `node_modules`，然后全部 hunk 失败 | **修复**：2.41.0+ 检测为 modern，无写入直接退出并打印 `dsh plugin` 恢复步骤；已用临时 profile 验证 exit 2 且文件未变 |
| O2 | P2 | tag 触发的 publish workflow 不跑任何门禁 | 记录；运行手册要求本地门禁先行，CI 兜底下一轮补 |
| O3 | P2 | 覆盖率全局阈值 + 排除 `client.js`，README 表述过强 | 运行手册与文档说明；卡由 `client-behavior` 84+ 条行为测试覆盖，下一轮考虑独立门 |
| O4 | P2 | 两个墙钟断言在并发 CPU 竞争下 flake（breaker 20ms、SSE <1000ms） | **修复**：breaker 用 0ms/400ms 预算拉开边界；SSE 改为 2s abort 上限、去掉墙钟断言 |
| O5 | P2 | 进程启动早于插件安装，运行时热重载未证 | `verify-live.sh` 以 `[warn]` 明示；浏览器刷新确认卡片；不为此重启 |
| O6 | P3 | README 后端矩阵标题写 15（实际 16），门禁只查描述 | **修复**：标题改 16，新增标题计数门禁 |
| O7 | P3 | npm 描述指向 CHANGELOG，但 `files` 不发布它 | **修复**：发布 `CHANGELOG.md` 与 `docs/releases` |
| O8 | P3 | dev-instance 路径指向已退役宿主、stop 按端口杀进程 | 记录待下一轮 |
| O9 | P3 | g5 refresh 用同一 base 自证 | 记录（补丁为历史证据） |
| O10 | P3 | 轮转日志含 token 查询串 | 运行手册警示；不在本轮改系统日志管线 |

### 设置路由

第一次 settings 子代理以 provider `INVALID_REQUEST` 失败；重派后返回以下结果（第二次成功）。

| ID | 严重度 | 问题 | 处置 |
|---|---|---|---|
| S1 | P2 | `describe()` 硬编码 `writable:true`，只读 seam/只读 provider 仍显示可编辑并尝试 `mutate` | **修复**：按 `settings.writable` 返回；POST 在 mutate 前直接 403；新增回归 |
| S2 | P2（条件） | 宿主未挂 `connection` 时，结构兜底只校验 loopback/Origin，无浏览器 cookie；同机进程可写 settings/清 history | 记录待下一轮：对写方法 fail-closed（或要求宿主 admission）会改变旧宿主兼容策略，需要单独评估 |
| S3 | P3 | history/health 响应缺 `cache-control:no-store` | 记录待下一轮 |
| S4 | P3 | 405 缺 `Allow`；settings 允许 HEAD 但只声明 GET/POST | 记录待下一轮 |
| S5 | P3 | 路由 disposer 在 cleanup 中抛错会中断后续 dispose | 记录待下一轮 |
| S6 | P3 | 客户端 settings 请求无超时/Abort，挂起后需刷新 | 记录待下一轮 |
| S7 | P3 | mutate 失败信息未脱敏（回显 provider 文案/路径） | 记录待下一轮 |
| S8 | P3 | settings body 无读取 deadline；history clear 不 drain body | 记录待下一轮 |

已复核通过：HEAD 无 body、写操作单元素 path/自有字段/原型字段拒绝、409 CAS 先于字段错误、
64 KiB/64 ops 上限、health/history 不泄漏 URL/密钥/错误文本。

## 修复后验证

```
node --test tests/*.test.js                 631/631
新增回归                                  17 条
coverage / g5 / docs                      见 release note 2.45.6
```

## 遗留（下一轮优先级）

1. C2 并发 breaker 折叠竞态（P2）
2. K2/K3/K4/K5 卡片状态与无障碍（P2）
3. O2 CI 发布门禁、O8 开发脚本安全（P2/P3）
4. B6/B7/B9/B10、C4/C7、T6/T8（P3）
5. 设置路由独立复审（本轮未完成）

## 发布过程事故（2.45.6 → 2.45.7）

2.45.6 把 `docs/releases/` 加入 `files`。发布后补记 commit 会改写包内 release note，
tarball 随之变化：2.45.6 的 registry integrity 与包内记录不一致。2.45.7 作为
**纯发布元数据修正**移除该目录，代码不变；release note 不再参与 tarball，
补记 commit 不再改变发布字节。教训写入 `docs/OPERATIONS.md` 的 hazards 表。

# 计划：第 8–12 轮（worktree `wt-round-8`，分支 `polish/round-8`）

工作树：`../wt-round-8`（从 `merge/upstream-288-plus-fixes@c12155e` 切出）。
`node_modules` 是指向主 checkout 的符号链接（仅测试用 dev shim，发布包无运行期依赖）。
每轮从这里提交，再把 `HEAD` 推到远端发布分支并打 tag。

## 目标（已重建 goal-54eeab5f，10 轮上限）

1. P0/P1 清零：已完成 rerank IDF、时效缓存 T1、Q2 复合词门控、E1 引用度量升级。
2. 每次发布带可复现量化评估（≥2 次重复、留 JSON）；**评估必须完整执行**（新增约束：
   不得静默丢格）。
3. 每个 Config 字段有 description、卡片可见、cacheKey 分类有归属（门禁已覆盖）。
4. 每次修复有审计编号 + 可执行证据命令。
5. 每轮 `node --test` 全绿且连续 10 次无 flake。
6. 每轮同步 CHANGELOG/README/release notes/AGENTS §12/运行副本，发布 npm + GitHub Release。

## 剩余轮次分解

| 轮 | 发布 | 内容 |
| --- | --- | --- |
| 8 | 2.34.0 | **修评估工具静默丢格**（`bootProviders` 抛错会让整次调用中止，且错误被 grep 吞掉）；加 `skippedCells` 记录、"不得静默"门禁单测；重跑完整 5 条件 × 3 任务 × 2 次 = 30 格标准门，产出 `eval/2.34.0-quality-gate.json`；审计 180 |
| 9 | 2.35.0 | `cacheTtl` 与时效窗口的相互影响复核（24h 缓存 + 5min 时效桶的边界），必要时修正并加测试；审计 181 |
| 10 | 2.36.0 | 真实浏览器回归：启动 GUI，用 chrome-devtools MCP 打开插件设置页，验证读者兜底/诊断/自建后端三个新控件真实可见可保存；审计 182 |
| 11 | 2.37.0 | 需 key 的后端（Perplexity/Tavily/Brave/Serper）真机可得性说明 + 无 key 时的行为固化；或补 `allowPrivate`；审计 183 |
| 12 | 2.38.0 | 收尾：`eval/QUALITY-GATE.md` 汇总 6 次门禁结果，README 数字校准，goal 验收核对后标记完成 |

## 每轮固定动作

1. worktree 内改代码 → `node --test` 全绿（连续 10 次）→ `bash g5/refresh.sh` 校验补丁
   41/41 字节一致 → 同步运行副本（patch + `lib/`）。
2. 审计文件 + CHANGELOG + 版本号；量化证据 JSON 入库。
3. 提交 → `git push origin HEAD:merge/upstream-288-plus-fixes` → `npm publish` →
   轮询 packument/tarball → 逐字节比对 → release notes → tag → GitHub Release →
   更新 `AGENTS.md` §12 版本行。

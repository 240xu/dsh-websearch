# 彻底档搜索：审阅与复测

基线 `721bbe2`，两轮独立审阅对象 `1c1245f`，提示措辞修订 `32020d2`。这是分支验收记录，不是已发布版本说明。

## 相关资料

- [中文使用说明](../README.zh-CN.md) · [English README](../README.md)
- [设计](superpowers/specs/2026-12-27-thorough-search-design.md) · [原始实施计划](superpowers/plans/2026-12-27-thorough-search.md)
- [排序用例](superpowers/specs/2026-12-27-thorough-ranking-cases.md) · [触发用例](superpowers/specs/2026-12-27-thorough-trigger-cases.md)
- [冻结候选与标签](../tests/fixtures/thorough-cases.js) · [回放与评分](../tests/thorough-replay.test.js)

## 离线结果

固定候选列表按调用顺序返回，查询拆分另行测试。C1–C8 逐例评分后取平均，不能据此推断线上召回率。

| 指标 | 基线 | 彻底档 |
| --- | ---: | ---: |
| 覆盖率@K | 64.58% | 100% |
| nDCG@K | 0.779614 | 0.971076 |
| 重复占比 | 21.875% | 6.25% |
| 无关占比 | 4.167% | 0% |

C9、C10 留出用例的覆盖率和 nDCG 前后均满分，只验证未退化。十组模拟请求合计 19 → 17，计入 C8 的一次失败；差异全部来自 C9 的站点限定查询从三次降至一次。多查询默认关闭。

两轮共八位审阅者，未发现阻断推送的问题。独立复算用旧版提供方核对了基线。34 个差分场景中，官方档与均衡档的结果、请求数和缓存键一致（忽略耗时）；彻底档关闭多查询时请求数不变，排序和缓存版本有变化。措辞修订前的新旧提示在 31 个首动作模拟题上均全对，不能证明实际模型触发率提高。共享调用预算与委派由提示引导，并非强制配额。

## 复测

在仓库根目录按使用说明准备依赖和宿主环境后执行：

```sh
node --test tests/thorough-*.test.js tests/research-guidance.test.js tests/research-skill.test.js tests/docs-consistency.test.js
npm test
npm run test:offline
```

措辞修订后常规与离线测试各 854/854 通过，离线打包 66 项。上述命令不重现独立人工审阅、模型模拟或极端性能采样。

## 尚未解决的边界情况

- 仅主榜执行与额外返回空榜时，主榜权重不同，可能改变前 K 项。
- 字母数字版本号在标题去重时可保留，但相似度惩罚未给予与纯数字版本相同的减免。
- 可选 `url+title` 去重最坏为二次复杂度，密集标题 4800 条的本地样例耗时约 2.2–5.7 秒；默认 `url` 不走该去重路径。
- 开启多查询后，部分没有共享尾词的中文对比（如“华为 vs 小米”）仍只发送原查询。

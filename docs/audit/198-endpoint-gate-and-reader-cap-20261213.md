# Audit 198 — 端点门禁自引用与 reader 上限（2026-12-13）

## 起因

2.45.3 发布后收尾两处既有质量问题：DeepSeek 端点门禁的断言自引用；reader 兜底正文把来源前缀算在上限之外。

## 复现（修复前，真实 provider + 本地服务）

reader 上限（`maxBodyChars`）：

| 分支 | 上限 | 实际输出 | 超出 |
|---|---|---|---|
| PDF（application/pdf） | 300 | 382 | +82 |
| JS 空壳（html） | 500 | 606 | +106 |

端点门禁：

- `tests/endpoint-defaults.test.js` 的 `PATH_APPENDED.deepseekApi.suffix` 直接 import `DEEPSEEK_API_SEARCH_PATH`。
  把它改成 `/regressed-route` 后，整套端点测试仍然 6/6 通过（修复前）。
- `DEEPSEEK_API_FETCH_PATH`（`/fetch`）没有任何断言。

## 修复

1. `cappedExtraction()`：`label + "\n" + text` 先拼接，再按 `maxChars` 截断；上限包含前缀。
   三处使用：`extractThroughMcp`、PDF reader 分支、JS 空壳 reader 分支。
2. `/search`、`/fetch` 改为字面量期望值，并断言源码确实用两个常量拼 URL。

## 破坏实验（修复后）

```
把 DEEPSEEK_API_SEARCH_PATH 改成 /regressed-route -> 门禁 fail（5 pass / 1 fail）
把 DEEPSEEK_API_FETCH_PATH 改成 /regressed-fetch  -> 门禁 fail（5 pass / 1 fail）
恢复                                              -> 6/6 pass
```

## 仍存在的边界

- 端点门禁只锁 `deepseekApi` 的两条路由；其它 path-appended 后端（`/messages`、`/responses`）本来就是字面量，未改动。
- reader 兜底会丢掉前缀之外的内容（与原行为一致），区别只是不再超出上限。

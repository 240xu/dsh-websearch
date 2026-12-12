# Audit 197 — DeepSeek 通路的响应分类与登出边界（2026-12-12）

## 起因

2.45.2 上线后继续审新增的 DeepSeek 通路。2.45.1 已经处理了真实的装配与取消/撤销问题，但撤销信号只在
“等待响应头”和“HTTP 调用”两处被检查；响应体读取是之后单独的一步。另一个独立问题是 200 响应的解析过于宽松。

## 复现（修复前，均为真实代码而非桩）

用本地 HTTP server 返回 200 后只写半截 JSON，再分别触发 `revoked.abort()` / 调用方 `abort()`：

| 场景 | 结果 |
|---|---|
| `{"foo":"bar"}` | 后端返回 `sources: []`；provider `health ok: true` |
| `{"results":"not-an-array"}` | 同上 |
| `{"results":[{"url":"https://a"}]}` | 接受 1 条（宿主实现会拒绝缺失 title/snippet 的条目） |
| 读 body 时 `revoked.abort()` | `WEB_PROVIDER_ERROR: DeepSeek Search API: invalid JSON response` |
| 读 body 时 caller abort | 后端报 `invalid JSON`，provider 层纠正为 `WEB_ABORTED` |
| 读错误体（500）时 `revoked.abort()` | 报告 HTTP 状态，登出被吞 |
| Fetch 抽取时 `revoked.abort()` | 抽取源返回 `""`，抓取静默退回裸正文 |

关键点：调用方取消在 provider 的 rejection 分支会被 `signal.aborted` 纠正，所以 API 层看起来“正常”；
`revoked` 是独立信号，provider 看不到，错误分类就会原样进入 telemetry / health / breaker。

## 修复

1. `parseDeepseekApiResult()` 先校验顶层是对象且 `results` 是数组，否则抛
   `WEB_PROVIDER_ERROR: invalid response body`。空的 `{"results":[]}` 仍是成功。
2. `search()` 的 `response.json()` catch 先判 `revoked`（→ `WEB_PROVIDER_CREDENTIAL_MISSING`）、
   `signal`（→ `WEB_ABORTED`），最后才是 `invalid JSON`；解析后与错误体读取后同样补检查。
3. `credentialWithdrawn()` 返回的错误带 `credentialWithdrawn = true`；`extractThroughMcp()` 对该标记
   原样抛出，而不是按“某个源失败就跳过”处理。
4. Fetch 抽取源在请求前、请求失败、读 body、读错误体四处置检查 `revoked`。

## 测试

新增 8 条：畸形 200（三种形状）、error body 登出、body 登出、caller 取消、抽取源预置撤销、抽取中登出、
抽取读 body 登出、helper 传播标记。全套 599 → 607。

## 仍然存在的边界

- 抽取 helper 只传播带 `credentialWithdrawn` 标记的错误；其他抽取源仍然遵循“一个源失败不影响抓取”。
- `deepseekApi` 的 `available()` 在无凭证时仍返回 true，因此启用但未配置凭证时每次搜索会记录一次凭证缺失
  （由 `ready()` 挡住自动选择，但不是零成本）。这是 2.45.1 的既有取舍，未在本轮改动。

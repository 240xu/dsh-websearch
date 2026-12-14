# Audit 199 — 设置卡片漏算 `deepseekApi`（2026-12-14）

## 起因

2.45.4 之后的独立审查发现：卡片的后端模型是 15 项，服务端 `ALL_BACKENDS` 是 16 项；
`deepseekApi` 只作为独立 `<select>` 渲染，未参与覆盖列表、启用计数和计量提示。

## 复现（修复前，真实卡片测试）

```
enabledBackends: ["deepseekApi"]
  -> 覆盖横幅不显示
  -> wsc-deepseekApiEnabled 可编辑、显示 false
  -> 状态计数 0/15
  -> “全部后端已关闭”警告可能出现

deepseekApiEnabled: true（无覆盖）
  -> 状态计数 0/15
  -> 计量提示 2（服务端计量后端为 3）

enabledBackends: ["deepseekApi", "exa"]
  -> 状态计数 1/15（只算 exa）
```

三条新用例在修复前全部失败；修复后 `tests/client-behavior.test.js` 84/84 通过。

## 根因

`lib/client.js` 的 `BACKENDS` 只有 15 个后端行；`override` 过滤、`enabledCount`、
`StatusSummary` 的分母与 `METERED.length` 都只读这个列表。服务端
`resolveOptions` 的显式列表按 `ALL_BACKENDS`（16 项）过滤，因此两边对同一配置给出不同状态。

## 修复

- 新增 `SWITCH_BACKENDS = [{ id: "deepseekApi", field: "deepseekApiEnabled", metered: true }]`
  与 `KNOWN_IDS`（16 项），仅参与状态计算，不渲染第二个 Key 输入框。
- 覆盖过滤改用 `KNOWN_IDS`；无覆盖计数加上开关值；状态条分母用 `KNOWN_IDS.length`；
  计量提示用 `METERED + SWITCH_BACKENDS` 的合计（3）。
- 覆盖生效时 `deepseekApiEnabled` 同步禁用，显示值来自覆盖列表。

## 边界

- 客户端仍只认识内置后端；自定义后端不在 `enabledBackends` 的覆盖语义里（服务端也只过滤内置 id）。
- 无凭证仍扇出的噪声未修（audit 197 已接受）。

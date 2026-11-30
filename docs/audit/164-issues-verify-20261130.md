# 164 · Issues #8 / #4 / #3 / #6 独立核对报告（2026-11-30）

> 核对对象（全部 state=OPEN）：
> - [#8 保存 API Key 失败：client inject 缺少 remote.credentials（DSH 0.2.x）](https://github.com/240xu/dsh-websearch/issues/8)
>   — Maluslock，2026-11-05；环境：插件 **2.8.8**、host **0.2.1-rc.5**
> - [#4 Client fiber deadlocks web boot: settingsScope stays in inject on DSH >= 0.1.7](https://github.com/240xu/dsh-websearch/issues/4)
>   — lovmov，2026-10-08；环境：插件 **2.8.3**、host **0.2.0-rc.2**；评论人 luachuan 追加 `configForms` 建议
> - [#3 升级到 dsh 0.12-rc1 之后无法使用](https://github.com/240xu/dsh-websearch/issues/3)
>   — yeungtuzi，2026-09-08（无评论）
> - [#6 【BUG】保存按钮怎么没有？](https://github.com/240xu/dsh-websearch/issues/6)
>   — G-Grant，2026-10-30（仅一张截图，无正文）
>
> 核对基线：仓库 `merge/upstream-288-plus-fixes` 的 **HEAD `ebf8284`（chore(release): record 2.21.1，version 2.21.1）**。
> npm 官方源 latest = **2.21.1**（`2026-11-30T07:12:44Z` 发布）。
>
> 核对方式：不采信 issue 描述，以「当前源码行号 + npm 历史 tarball 对照 + 真实 cordis 4.1.0 复现 + `node --test`」逐条取证。
>
> **结论：四条都已在已发布版本中修复，均可关闭。**#8/#4/#3 有 A 级（真实运行时复现）证据；#6 有 B+ 级证据（截图重读 + 主题 token 取证 + 渲染测试）——按钮不是"没有"，而是"渲染了但不可见"，根因与 2.8.9 的 CSS 主题 token 修复一致。

---

## 0. 结论速览

| # | 现象 | 根因 | 首个修复版本 | 证据 | 建议动作 |
|---|---|---|---|---|---|
| #8 | 所有 key-gated 后端保存失败，已配置角标永不亮 | 0.2.x 每个 remote namespace 是独立 cordis 服务；未在 `inject` 声明时裸访问 `remote.credentials` **抛异常**（不是 undefined）。异常进 `save()` 的 per-key catch → failedKeys；读路径被 `catch {}` 吞掉 → 角标永远"未配置"。另外 `{ok:false}` 包络被当成功 | **2.8.9**（2026-11-28） | A：真实 cordis 4.1.0 两版本对照 + 静态 pin 测试 | 可关 |
| #4 | web boot 报 `pending (waiting for service: settingsScope)`，client half 不激活 | `inject` 依赖已从 host 移除的 `settingsScope`；cordis fiber 只在**全部** inject 解析后 `apply`，所以 `apply()` 里的 feature-detect 永远不可达 | **2.8.4**（2026-10-18） | A：真实 cordis fiber PENDING→ACTIVE 对照 | 可关 |
| #3 | 启动即 `does not provide an export named 'installSettingsSection'` | 仍 `import { installSettingsSection, settingsNamespace } from "@deepseek-ai/dsh-settings"`；该导出在 host 0.1.5 线已移除 | **2.7.2**（2026-09-27） | A：真实 ESM 链接错误两版本对照 | 可关 |
| #6 | 设置卡看不到保存按钮 | 按钮**渲染了但不可见**：`.wsc-btn` 背景用 `var(--dsw-alias-accent-primary)`，该 token 在 0.2.x 主题**不存在** → 背景声明失效（透明），文字仍是 `#fff` → 白底白字。幽灵按钮「放弃修改」用 `label-primary`（存在）所以可见 | **2.8.9**（2026-11-28）（CSS 重写） | B+：截图重读 + 主题 token 取证 + 渲染/禁用测试 | 可关，回复请作者升级后确认 |

---

## 1. 方法与证据边界

### 1.1 干净树（工作树被并行任务污染）

核对期间另一并行任务（Ark 后端）正在改写共享工作树（`lib/client.js` +4 行、`lib/index.js` +25 行等）。因此**所有行号、实跑都在 `git archive HEAD` 解出的干净 2.21.1 树上完成**，不是共享工作树：

```bash
cd repo && git archive HEAD | tar -x -C /tmp/verify-2211
ln -sfn "$PWD/node_modules" /tmp/verify-2211/node_modules
cd /tmp/verify-2211 && node --test tests/*.test.js
# ℹ tests 329 / pass 329 / fail 0
```

后文 `lib/client.js:NNNN` 一律指 **HEAD `ebf8284`**。若在更晚的工作树阅读，行号会因 Ark 改动整体下移。

测试子集（干净树）：

| 命令 | 结果 |
|---|---|
| `node --test tests/client-behavior.test.js` | tests 68 / pass 68 / fail 0 |
| `node --test tests/lead-20261106.test.js` | tests 11 / pass 11 / fail 0 |
| `node --test tests/*.test.js` | tests 329 / pass 329 / fail 0 |

### 1.2 版本对照（npm 官方 tarball 逐版本取证，不靠记忆）

```bash
for v in 2.4.0 2.7.2 2.8.3 2.8.8 2.8.9 2.21.1; do
  curl -sS -x http://172.30.66.1:1091 -L -o /tmp/dsh-websearch-$v.tgz \
    "https://registry.npmjs.org/@240xu/dsh-websearch/-/dsh-websearch-$v.tgz"
  mkdir -p /tmp/ver/$v && tar xzf /tmp/dsh-websearch-$v.tgz -C /tmp/ver/$v --strip-components=1
done
```

| 版本 | npm 发布时刻 | `lib/client.js` inject | `lib/index.js` 的 `installSettingsSection` | `.wsc-btn` 背景 token |
|---|---|---|---|---|
| 2.4.0 | 2026-08-26T08:24Z | `[slots, locale, connection, remote, settingsScope]` | **真 import（:14-15）+ 调用（:42, :288）** | `accent-primary`（未定义） |
| 2.7.2 | 2026-09-27T22:02Z | 同上 | 已删除（仅 NOTE 注释） | `accent-primary`（未定义） |
| 2.8.3 | 2026-10-05T02:26Z | 同上（:552） | 仅注释 | `accent-primary`（未定义） |
| 2.8.4 | 2026-10-18T06:02Z | `[slots, locale, connection, remote]` | 仅注释 | `accent-primary`（未定义） |
| 2.8.8 | 2026-10-21T14:10Z | 同上（:649） | 仅注释 | `accent-primary`（未定义） |
| **2.8.9** | 2026-11-28T05:44Z | `[slots, locale, connection, remote, remote.credentials]`（:1025） | 仅注释 | **`button-primary-fill`（存在）** |
| 2.21.1 | 2026-11-30T07:12Z | 同上（:1592） | 仅注释（:13） | `button-primary-fill`（存在） |

> 2.5.x / 2.6.x 在 npm 上**不存在**（`npm view @240xu/dsh-websearch time` 里 2.4.0 与 2.7.2 相邻），因此"首个修复版本"可直接从相邻已发布版本判定。

---

## 2. issue #8（保存 API Key 失败 / 角标不亮）

### 2.1 报告要点

作者给出的证据链我们已经复核，成立：

- host 0.2.x 把每个 remote namespace 注册成**独立服务键** `remote.<namespace>`；
- cordis 的服务属性访问在未声明 `inject` 时**抛错**（`cannot get property "remote.credentials" without inject`），不是返回 `undefined`；
- 于是 2.8.8 的 `writeCredential` 裸访问抛错 → `save()` 的 per-key catch → `failedKeys` → 界面"保存失败 + 该 Key 保存失败"；
- `readCredential` 的裸访问被外层 `catch {}` 吞掉 → `keyState` 永不写入 → "已配置"角标永不亮；
- 另外 `remote.credentials.set()` 返回 `{ok,value}|{ok:false,error}` 包络，2.8.8 忽略返回值 → 服务端拒绝也显示"已保存"。

### 2.2 当前代码取证（HEAD `ebf8284`）

| 位置 | 取证内容 |
|---|---|
| `lib/client.js:1592` | `const inject = ["slots", "locale", "connection", "remote", "remote.credentials"];` |
| `lib/client.js:711-776` `readCredential` | `:723` 先 `try { api = this.remote.credentials } catch { api = undefined; }`；`ok===false` 判为读失败（fixed code 落 `readErrors`）；`view===undefined` 才走旧 `connection.api.credentials` 回退 |
| `lib/client.js:777-801` `writeCredential` | `:784` 同样 guard；`:786-790` 校验 `res.ok === false` 并抛错（不再假成功）；`:791-798` 旧 connection 面兜底；`:800` 完全无凭证面时抛 `credentials service unavailable` |
| `package.json` `dsh.client.inject` | 仍是**包级模块名**列表，**没有**把 `remote.credentials` 加进去（正确——服务键只属于 client 模块的 `inject`） |

修复版本 2.8.9 的同一位置（npm tarball）：inject `:1025`、两处 guard `:501`/`:546`、包络检查 `:509`/`:549`/`:556`。

### 2.3 回归测试（已存在，非本次新增）

| 测试 | 作用 |
|---|---|
| `tests/lead-20261106.test.js:181` | 静态 pin：inject 必须含 `remote.credentials`；两处 guard 必须存在；`res.ok === false` 必须抛错；不得把服务键写进 package-level inject |
| `tests/client-behavior.test.js:441` | `credentials.set` 返回 `{ok:false}` 时必须报失败而不是"已保存" |
| `tests/client-behavior.test.js:555` | remote 面缺失时回退旧 `connection.api.credentials` |
| `tests/client-behavior.test.js:852` | 先发出的读请求不能把更晚成功的 key 保存重新涂黑 |

### 2.4 复现（真实 cordis 4.1.0，不是 mock 断言）

用真实 cordis 起 host 服务集（`slots`/`locale`/`connection`/`remote`/`remote.credentials`），把 **npm 2.8.8** 与 **HEAD 2.21.1** 的 `apply` 分别挂成插件，驱动同一段「填 key → 保存」：

```
=== @240xu/dsh-websearch 2.8.8 on a DSH 0.2.x host ===
inject: slots, locale, connection, remote
apply ran: true
pre-existing OPENAI_API_KEY badge lit: false (read errors: 0)
after editing+Save TAVILY_API_KEY: failedKeys=[{"ref":"TAVILY_API_KEY","reason":"cannot get property \"remote.credentials\" without inject"}]
TAVILY_API_KEY badge lit: false
credential actually written to host store: false
save reported failed=true, savedAt=0, stagedKeys left=1

=== @240xu/dsh-websearch 2.21.1 on a DSH 0.2.x host ===
inject: slots, locale, connection, remote, remote.credentials
apply ran: true
pre-existing OPENAI_API_KEY badge lit: true (read errors: 0)
after editing+Save TAVILY_API_KEY: failedKeys=[]
TAVILY_API_KEY badge lit: true
credential actually written to host store: true
save reported failed=false, savedAt=…, stagedKeys left=0
```

旧版失败的报错文本与 issue 正文里 cordis 的报错逐字一致，说明复现的是同一条路径。

### 2.5 结论与建议动作

- **已修复，可关。** 首个修复版本 **2.8.9**（2026-11-28，npm），当前 **2.21.1**。
- 时间线补充（回复时值得说清）：维护者在 2026-11-07 回复"ok了，感谢"，但 2.8.9 直到 **2026-11-28** 才在 npm 发布——作者的报错环境（2.8.8）当时并未拿到修复。这不是用户的误报。
- 回复请附升级方式与三步验证（见 `164-issues-replies.md` §Issue #8）。

---

## 3. issue #4（settingsScope 仍在 inject → web boot deadlock）

### 3.1 报告要点

作者与评论人（luachuan）的分析都成立：v2.7.3 只修了 `apply()` 内的 feature-detect，但 `settingsScope` 仍在 `inject`；cordis fiber **只有全部 inject 解析后才 apply**，所以 feature-detect 根本执行不到，web boot 停在 `pending (waiting for service: settingsScope)`。

### 3.2 当前代码取证（HEAD `ebf8284`）

| 位置 | 取证内容 |
|---|---|
| `lib/client.js:1592` | inject = `["slots", "locale", "connection", "remote", "remote.credentials"]`——**没有 `settingsScope`** |
| `lib/client.js:1602-1609` `selectBridge` | 仍在 `try/catch` 里 `ctx.get("settingsScope")` 做特性检测；有 `bind()` 时走 legacy scope，否则返回 `SettingsRoutesBridge`（0.2.x 自有 fenced routes） |
| `lib/client.js:1634-1641` | `ctx.slots.inject("settings.section", …)` **无条件注册**（不再依赖任何 scope 服务） |
| `tests/client-behavior.test.js:514` | host `settingsScope` 存在时被优先使用（且不发 HTTP：`fetches === 0`） |
| `tests/client-behavior.test.js:737` | 只读快照通过 fieldset 禁用全部控件 |

对照修复前（npm 2.8.3 tarball）：

```js
const inject = ["slots", "locale", "connection", "remote", "settingsScope"];   // :552
const hasSettingsScope = ctx.get("settingsScope") !== undefined && …;          // :555
if (!hasSettingsScope) { console.warn(…card disabled…); return; }              // :556
```

### 3.3 复现（真实 cordis，模拟 0.2.x host 服务集：有 remote.credentials、无 settingsScope）

```
module      | inject keys                                              | apply? | fiber.state | section registered | routes GET
2.8.3       | slots, locale, connection, remote, settingsScope         | false  | 0           | 0                  | 0
             missing services -> host log: pending (waiting for service: settingsScope)
2.21.1      | slots, locale, connection, remote, remote.credentials    | true   | 2           | 1                  | 1
```

`fiber.state` 的含义取自 bundled cordis `src/fiber.ts:142-148`：`PENDING`（0）＝ waiting for required services；`ACTIVE`（2）＝ 插件回调已执行。即：旧版 fiber 永远 PENDING（= issue 报错）；新版 fiber 激活、设置段注册、routes bridge 发起 GET。

另核对 host 侧（本机安装的 0.2.2-rc.5 与 0.2.3）：

- `settingsScope` 在 0.2.2-rc.5 / 0.2.3 的 client bundles 中**零出现**（服务已移除，不能留在 inject）；
- `dsh-api-gateway/lib/client.node.js:1908` `remoteServiceKey(namespace) { return \`remote.${namespace}\`; }`，服务以该键注册（`:1611`、`:1795`）；
- 官方 `dsh-client-ui-settings-models/lib/client.js` 同样声明 `remote.credentials`（还有 llm/settings/session），与我们的 fix 同构；
- 0.1.5-rc.3 的 `dsh-api-gateway/lib/client.js:1399` 注释即写明 "install traced `remote.<namespace>` services; no JavaScript Proxy"——说明命名空间服务在 0.1.5 线已按 `remote.<ns>` 安装，不是 0.2.x 独有。

### 3.4 关于评论里的 `configForms` 建议

我们没有采用 `configForms`（`ctx.configForms.whileServed`）路线，但结论不受影响：0.2.x 的 settings shell 仍渲染 client slot section，卡片通过 `settings.section` 无条件注册，数据面用插件自己的 fenced routes（`GET/POST /api/unified-search/settings`），因此 **boot 死锁消失，设置卡片也回来了**——两条建议里更保守的那条（去掉 inject）已落地，更进取的那条（configForms）用等价方案替代。

### 3.5 结论与建议动作

- **已修复，可关。** 首个修复版本 **2.8.4**（2026-10-18，npm），当前 **2.21.1**。
- 回复提一句：`dsh-settings-scope-shim` 不再需要；`settingsScope` 已从 inject 移除，同时保留了对它的特性检测（0.1.5/带 shim 的 host 行为不变）。

---

## 4. issue #3（`installSettingsSection` 导出不存在）

### 4.1 报告要点

报错栈指向 `@240xu/dsh-websearch/lib/index.js:14` 的 `installSettingsSection` 具名导入，host 的 `@deepseek-ai/dsh-settings` 已不提供该导出。

### 4.2 版本定位（决定性）

| 证据 | 结果 |
|---|---|
| npm 2.4.0 `lib/index.js` | `:14 installSettingsSection,` / `:15 settingsNamespace,`；`:42 settingsNamespace("unified-search")`；`:288 installSettingsSection(ctx, NAMESPACE, Config, config, {…})` |
| issue 报错栈 | `.../@240xu/dsh-websearch/lib/index.js:14  installSettingsSection,` —— **行号与 2.4.0 完全一致**；issue 创建于 2026-09-08，当时 npm latest 正是 2.4.0（2.7.2 发布于 2026-09-27） |
| 当前 HEAD `lib/index.js` | 没有 import；只有 `:13` 起的 NOTE 注释说明「0.1.5 线移除了 installSettingsSection + settingsNamespace，改走 settings service」 |
| 本机 host 包实际导出 | `import('@deepseek-ai/dsh-settings')` → `SettingsConflictError, SettingsForms, default, redactSecrets`（**没有 installSettingsSection**，与 issue 报错吻合） |

### 4.3 复现（真实 ESM 链接，不是文本断言）

把 npm 2.4.0 解包到 `/tmp/repro3`、`node_modules` 指向本仓库安装的 host 包，直接 `import`：

```
2.4.0 import FAILED: SyntaxError: The requested module '@deepseek-ai/dsh-settings' does not provide an export named 'installSettingsSection'

2.21.1 (HEAD) loaded exports: Config,apply,inject,name,resolveOptions,resolveStoreDir
```

与 issue 正文的 `SyntaxError` 逐字一致；当前版本正常加载。

### 4.4 结论与建议动作

- **已修复，可关。** 首个修复版本 **2.7.2**（2026-09-27，npm；2.4.0 与 2.7.2 之间无已发布版本），当前 **2.21.1**。
- issue 标题写的是 "dsh 0.12-rc1"（大概率是 0.1.2-rc.1 的笔误），而修复针对的是 0.1.5 线的 API 面变化；如果作者仍在很老的 host 线上，建议同时升级 DSH（当前插件针对 0.2.x 包面，`engines.node >= 20.3`）。
- 回复请附 `dsh --version` / 插件版本索取方式（见 reply 草稿）——这条可关，但"彻底不再出现"依赖用户升级到当前 host 线。

---

## 5. issue #6（保存按钮"没有"）

### 5.1 截图重读（有决定性信息）

截图（`https://github.com/user-attachments/assets/dec0508d-970f-4a78-94b0-acfd37ae6939`，1220×1596，已下载到本机核对）显示的是**旧版卡片布局**（key 网格 + 「获取 Key ↗」链接 + 旧 top bar），底部动作条：

- 左侧文字：**「有未保存的修改」**（= `stagedCount > 0`，说明 Save 按钮此时**不应**是 disabled 的 `stagedCount === 0` 分支）；
- 右侧可见按钮：**「放弃修改」**（ghost 样式，`background: 0 0`，文字 `label-primary`）；
- 二者之间有一大段**空白**（「放弃修改」字形起点在动作条偏左 1/5 处，而不是紧贴左端）。旧版 DOM 顺序是 **Save 在先、Discard 在后**（npm 2.8.8 `lib/client.js:633-634`），动作条是 `display:flex; gap:8px`（无 `justify-content`），所以 Discard 之前的空白只可能是 Save 按钮本身：它被渲染、参与了 flex 布局，但背景透明 + 白字 ⇒ 不可见。

两个额外旁证（同一根因）：

1. 同一张截图里「获取 Key ↗」是普通深色文字而非主题强调色——对应旧代码 `2.8.8:601` 内联 `color: "var(--dsw-alias-accent-primary)"` 失效（未定义 token → 声明无效 → 继承父色）；
2. 「未配置」是**无边框**的纯文字而非胶囊 badge——对应旧 `.wsc-badge{border:1px solid var(--dsw-alias-border-subtle)}`，`border-subtle` 同样在 0.2.x 主题不存在。

### 5.2 旧渲染 + CSS 取证（npm 2.8.8 tarball）

```js
// 2.8.8 lib/client.js:153
const css = "… .wsc-btn{cursor:pointer;border:none;border-radius:10px;padding:8px 16px;font-size:13px;font-family:inherit;background:var(--dsw-alias-accent-primary);color:#fff} …"
// 2.8.8 lib/client.js:633（按钮永远是"渲染"的，只是可能 disabled）
{ className: "wsc-btn", disabled: state.saving || state.stagedCount === 0 || state.writable === false, … children: … t("save") }
```

主题取证（本机安装的 host + npm 0.2.1-alpha.5 theme tarball）：

| 主题来源 | `--dsw-alias-accent-primary:` 定义数 | `--dsw-alias-button-primary-fill:` 定义数 |
|---|---|---|
| DSH 0.2.2-rc.5 `design-platform.css` + `base.css` | **0** | 2 |
| DSH 0.2.3 `design-platform.css` + `base.css` | **0** | 2 |
| `@deepseek-ai/dsh-client-ui-theme@0.2.1-alpha.5`（npm） | **0** | 1 |

CSS 自定义属性未定义时，`background: var(--undefined)` 在 computed-value 阶段**整条声明失效**（回到 initial = transparent），而 `color:#fff` 是字面量照常生效 ⇒ 白底卡片上的"白字透明按钮"= 看起来"没有按钮"。这就是 changelog 2.8.9 里那句 "the Save button was transparent with white text"。

### 5.3 当前实现：Save 永远渲染，只禁用、不隐藏

`lib/client.js:1499`（HEAD）：

```js
jsx("button", { className: "wsc-btn", disabled: state.saving || state.writable === false,
  onClick: () => card.save(), children: state.saving ? t("saving") : t("save") })
```

- `.wsc-btn` 当前背景 `var(--dsw-alias-button-primary-fill)`、文字 `var(--dsw-alias-label-primary-foreground)`（`:304` 的 css 常量），两者在 0.2.x 主题均存在；
- `.wsc-actions` 始终 `display:flex`，全文件无 `display:none`（grep 零命中）；
- 旧版 `stagedCount === 0` 的禁用条件也已被移除（2.13.20 起"空保存也给反馈"，`Save with no changes acknowledges` 测试）。

渲染实测（真实模块 + 假 ctx 渲染，HEAD 干净树）：

```
scenario                | Save rendered | disabled | form disabled | buttons
ready, no staged edit   | true          | false    | false         | …, save
ready, staged edit      | true          | false    | false         | …, save, discard
ready, read-only scope  | true          | true     | true          | …, save(disabled)
initial load pending    | false         | -        | -             | (none)
503 / no snapshot       | false         | -        | -             | retry
```

token 对照（同一脚本）：

```
2.8.8  .wsc-btn: … background:var(--dsw-alias-accent-primary);color:#fff
2.8.8  undefined tokens: border-subtle, accent-primary
2.21.1 .wsc-btn: … background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)
2.21.1 undefined tokens: (none)
```

### 5.4 当前仍可能"看不到保存按钮"的路径（穷举）

| # | 路径 | 代码 | 是否静默 | 评估 |
|---|---|---|---|---|
| 1 | 快照尚未 ready → 只渲染 `loading` 占位（无表单、无按钮） | `lib/client.js:1525-1527` | 否（有 loading 文案） | 正常是毫秒级；但 bridge 的 `fetch` **没有超时**（`SettingsRoutesBridge.load`），若 settings 路由永久挂起会停在加载态——极端场景，未见报告 |
| 2 | `unavailable`（404/503，无快照）→ 只渲染说明 + Retry（+ 有草稿时 Discard） | `lib/client.js:1530-1540` | 否（显式说明 + 重试） | 设计如此：没有数据就没有可保存的字段 |
| 3 | 整个设置段未挂载：client fiber 因某个 inject 键不存在而 PENDING（#4 同类），或 host 不提供 `settings.section` slot | `inject`（`:1592`） / `:1634` | 是（控制台有 pending 日志） | 本机验证 0.2.2-rc.5 / 0.2.3 五个键都在（api-gateway 注册 `remote.<ns>`；官方 settings-models 同样声明 `remote.credentials`）；0.1.5-rc.3 的 api-gateway 也已按 `remote.<ns>` 安装服务 |
| 4 | 只读（`writable === false`） | `:1499` disabled + `:1572` fieldset disabled | 否（按钮可见但禁用，状态条有 readOnly 提示） | 与"隐藏"无关 |

> 结论：**在 ready 状态下不存在"隐藏 Save"的代码路径或 CSS 路径**；#6 的"没有按钮"已由 2.8.9 的 CSS token 重写消除。

### 5.5 测试证据（干净树实跑）

| 测试 | 断言 |
|---|---|
| `tests/client-behavior.test.js:800` | 卡片 CSS 只允许 DSH 主题已定义的 token；显式禁止 `accent-primary` / `bg-subtle` / `border-subtle` 三个退役 token——**这就是 #6 的回归测试**，注释直接写明 "the Save button lost its background" |
| `tests/client-behavior.test.js:617` | 只读 scope 下 Save **渲染**且 `disabled === true`（不是不渲染） |
| `tests/client-behavior.test.js:723` | 404/503 渲染显式 unavailable 状态 + retry，不渲染假数据控件 |
| `tests/client-behavior.test.js:916` | 保存成功后 Save 仍 focusable（不因 disabled 丢焦点） |
| `tests/client-behavior.test.js:1424` | 空保存也有"已保存"反馈（Save 不再因 `stagedCount === 0` 变灰） |

### 5.6 结论与建议动作

- **已修复（不可见按钮），可关。** 首个修复版本 **2.8.9**（CSS 重写），当前 **2.21.1**。
- 该 issue 只有截图、无版本信息；回复里给升级指引 + 三步确认，并请作者在仍复现时补：插件版本、host 版本、浏览器控制台报错、设置页截图。若升级到 2.21.1 后仍看不到按钮，那会是一个**新问题**（加载/挂载路径），不是本条。

---

## 6. 残余风险与后续建议

1. **#4 同类风险（inject 门控）**：cordis 4 的 inject 是"全有或全无"（`fiber.ts:619-625` 对每个键找不到服务就 INACTIVE），没有 optional 语义。当前 5 个键在 0.2.2-rc.5 / 0.2.3 均存在，0.1.5-rc.3 的 api-gateway 也已安装 `remote.<ns>` 服务，因此暂不构成风险；但任何**裁剪过的 host**（缺 `connection`/`remote`/`remote.credentials`）都会让整张卡消失。建议未来加一个「真实 cordis 激活」回归测试（本报告 §2.4/§3.3 的脚本已可复用），现在仓库只有源码 pin + 假 ctx 测试。
2. **bridge fetch 无超时**（§5.4 第 1 条）：设置路由永久挂起时卡片停在 loading，无重试入口。属极端场景，建议后续给 `SettingsRoutesBridge.load()` 的 fetch 加 `AbortSignal` 超时并落到 unavailable（有 Retry）。本轮只读核对，未改代码。
3. **README 漂移**：`README.md:254` 仍写「0.1.7 无 shim 时设置卡片优雅停用（console.warn 指引）」，与当前代码（routes bridge 自动接管 + 无条件注册）不符；`README.md:255` 的 SettingsForms 描述同样停留在旧线。建议另一轮文档任务修正（不在本任务写范围）。
4. **#6 的"旧卡片"识别**：截图的 key 网格布局属于 ≤2.8.x；当前 2.13+ 卡片每后端一张 `wsc-keyCard`。回复时可用这个差异帮用户自查版本。

---

## 7. 证据命令清单（可复跑）

```bash
# 0) 干净基线
cd /home/ova/dsh/.artifacts/websearch-research/publish-work/repo
git log --oneline -1                      # ebf8284 chore(release): record 2.21.1
git archive HEAD | tar -x -C /tmp/verify-2211
ln -sfn "$PWD/node_modules" /tmp/verify-2211/node_modules

# 1) 全量 + 定点测试（干净树）
cd /tmp/verify-2211
node --test tests/*.test.js                              # 329/329
node --test tests/client-behavior.test.js                # 68/68
node --test tests/lead-20261106.test.js                  # 11/11
node --test --test-name-pattern="save button|theme tokens|unavailable|read-only|rejected credential|legacy connection credentials" tests/client-behavior.test.js

# 2) 历史版本取证
for v in 2.4.0 2.7.2 2.8.3 2.8.8 2.8.9 2.21.1; do
  curl -sS -x http://172.30.66.1:1091 -L -o /tmp/dsh-websearch-$v.tgz \
    "https://registry.npmjs.org/@240xu/dsh-websearch/-/dsh-websearch-$v.tgz"
  mkdir -p /tmp/ver/$v && tar xzf /tmp/dsh-websearch-$v.tgz -C /tmp/ver/$v --strip-components=1
  echo -n "$v inject: "; grep -o 'const inject = \[[^]]*\]' /tmp/ver/$v/lib/client.js | head -1
  echo -n "$v installSettingsSection: "; grep -c installSettingsSection /tmp/ver/$v/lib/index.js
  echo -n "$v accent-primary/button-primary-fill: "; grep -c accent-primary /tmp/ver/$v/lib/client.js; grep -c button-primary-fill /tmp/ver/$v/lib/client.js
done

# 3) #8 / #4 / #6 复现（真实 cordis 4.1.0；脚本在 /tmp/repro，未入库）
node /tmp/repro/repro-issue8.mjs     # 2.8.8 失败 / 2.21.1 通过
node /tmp/repro/repro-issue4.mjs     # 2.8.3 fiber PENDING / 2.21.1 ACTIVE
node /tmp/repro/repro-issue6.mjs     # Save 渲染矩阵 + 主题 token 对照

# 4) #3 真实 ESM 链接复现
mkdir -p /tmp/repro3 && tar xzf /tmp/dsh-websearch-2.4.0.tgz -C /tmp/repro3 --strip-components=1
ln -sfn <repo>/node_modules /tmp/repro3/node_modules
node -e "import('/tmp/repro3/lib/index.js').then(()=>console.log('loaded'),e=>console.log('FAILED:',e.message))"
node -e "import('/tmp/verify-2211/lib/index.js').then(m=>console.log('loaded:',Object.keys(m).join(',')),e=>console.log('FAILED:',e.message))"

# 5) host 侧取证
node -e "import('@deepseek-ai/dsh-settings').then(m=>console.log(Object.keys(m).join(', ')))"
grep -rn "remoteServiceKey" /opt/dsh-0233/node_modules/@deepseek-ai/dsh-api-gateway/lib/client.node.js | head -3
grep -rln "settingsScope" /opt/dsh-0233/node_modules/@deepseek-ai --include=*.js    # 空
grep -rc -- "--dsw-alias-accent-primary:" /opt/dsh-0233/node_modules/@deepseek-ai/dsh-client-ui-theme/src/styles/*.css
```

## 8. 复现脚本说明（未入库，遵守任务写范围）

任务只允许写本文件与 `164-issues-replies.md`，因此三个 fake-host 脚本放在 `/tmp/repro/`：

| 文件 | 作用 |
|---|---|
| `/tmp/repro/harness.mjs` | 用假 `window` 加载 bundled `lib/client.js` UMD 工厂（`window.__ModuleLoader__.load`） |
| `/tmp/repro/repro-issue8.mjs` | 真实 cordis + `remote.credentials` 服务；对照 2.8.8 / 2.21.1 的 key 保存与角标 |
| `/tmp/repro/repro-issue4.mjs` | 真实 cordis + 0.2.x host 服务集（无 settingsScope）；对照 2.8.3 / 2.21.1 的 fiber 状态与段注册 |
| `/tmp/repro/repro-issue6.mjs` | 渲染 2.21.1 卡片在 5 种状态下的 Save 按钮；并对 2.8.8 / 2.21.1 的 CSS token 与 host 主题求差集 |

脚本依赖仓库 `node_modules`（经 `/tmp/repro/node_modules` 符号链接），不需要新增依赖。

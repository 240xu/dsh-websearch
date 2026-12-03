# 192 — 6 个免 Key 后端逐个重测（2026-12-04）

用户问：「每个匿名搜索引擎都验过了?」

诚实的回答曾经是**没有**。之前的可用性判断来自聚合遥测的一行
（`[websearch backends] exa ✓1475ms/8 · ddg ✗8000ms (timeout) …`），
那只说明「这一轮聚合里它没拖后腿」，不等于单独调它真的能返回。

## 1. 方法

```
关闭缓存（cacheEnabled: false）
用从未用过的查询（zq<epoch>x harness），排除缓存命中伪装成成功
直接驱动 BACKENDS[id].search(req, signal, beOpts, hooks)
  —— 即 provider.js:633 的真实调用形态，不走聚合
每次独立 resolveOptions，只开一个后端
```

## 2. 结果

| 后端 | 直连 | 走 HK 代理 | 代码路径 |
|---|---|---|---|
| `exa` | **OK** 5 条 / 0.9 s | 可用 | 已有集成证据 |
| `parallel` | **OK** 5 条 / 1.7 s | 可用 | — |
| `firecrawl` | **OK** 5 条 / 2.4 s | 可用 | — |
| `tinyfish` | **OK** 5 条 / 9.3 s | 可用 | — |
| `ddg` | 超时 10.5 s | HTTP 202 + 挑战页 | **解析器已单独验证** |
| `searxng` | 超时 10.5 s | 200 但拦截页 | **解析器已单独验证** |

**4 可用 / 2 不可用。**

## 3. 修正：firecrawl 不是「必须配 Key」

2.42.0 写的是「免 Key 日限额已耗尽 → 需 Key」。那只是 **2026-12-02 当天**的观测。
本轮免 Key 调用返回 5 条（2.4 s）——**限额按日重置**。

这条错误的代价：可能让用户以为免 Key firecrawl 完全不可用而去配 Key 或关掉它。

## 4. ddg：换代理也绕不过

```
直连            -> ConnectTimeoutError（10.5 s）
HK 代理 1091    -> HTTP 202, 15081 B，正文是 "Select all squares containing a duck" 挑战页
备用出口 22010  -> HTTP 202, 47 处 anomaly，0 个 result__a
备用出口 24300  -> 连不上
```

即 **DDG 对这类出口的 HTML 端点已全面上反爬**。另记一条实现限制：
`DDG_ENDPOINT` 是写死的常量，**没有 baseURL 覆盖项**，无法指到自建镜像。

## 5. SearXNG：公开实例的 JSON API 事实上已不可用

| 实例 | HTTP | 实际内容 |
|---|---|---|
| `searx.be` | 200 | "Verifying your browser…"（Anubis） |
| `search.inetol.net` | 200 | "Security check - Substation" |
| `baresearch.org` | 200 | "Making sure you're not a bot!" |
| `searx.tiekoetter.com` | 429 | 限流 |
| `priv.au` | 429 | 限流 |
| `paulgo.io` / `search.hbubli.cc` | 429 | 限流 |
| `searxng.world` / `searx.stream` | 000 | 连不上 |

**9 个测试里 0 个能拿到 JSON。** 所以 `searxngBaseURL` 的实用价值只剩「指向自建实例」。

## 6. 证明失败在网络而不是代码

绕过网络，把真实形状的 payload 直接喂给后端：

```
searxng（真实 JSON：{results:[{url,title,content}]}）  -> 2 sources
parseDdgHtml（真实 DDG HTML：result__a + result__snippet）-> 2 sources
      uddg 解码 ok / title 去标签 ok / snippet 归属正确
```

顺带发现 `parseDdgHtml` 的正则要求 `class="..."` **双引号**（`/\bclass="[^"]*result__a[^"]*"/i`），
单引号属性会被跳过。DDG 当前输出是双引号，所以不构成缺陷，但值得记下——
将来若 DDG 改输出形式，解析会**静默返回 0 条**而不是报错。

## 7. 教训

- **聚合遥测 ≠ 单后端验证。** 一行 `✗timeout` 可能是出口问题、可能是解析问题、也可能是预算内没来得及；
  只有单独调用 + 分别验证代码路径，才能分清。
- **一次失败不等于恒久失败。** firecrawl 的"日限额"被写成了"需要 Key"，就是拿一次观测当结论。
- **反爬是 2026 年免 Key 搜索的主要死因**，不是网络不可达：DDG 是挑战页、SearXNG 公开实例全是拦截页。
  对这类后端，正确建议是「关掉」或「自建」，而不是「换个代理试试」。

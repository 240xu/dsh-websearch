# 190 — 设置面板 503：把宿主的内部异常当成了拒绝（2.42.2）

用户报错：`设置暂不可用：宿主没有返回配置快照（服务未就绪或路由未挂载）。`

结论：**不是宿主没返回，是本插件自己 503 了**。三条路由（settings / health / history）
在 dsh 0.2.3 上全部不可用。

## 1. 定位

```bash
TOKEN=$(grep -oE 'token=[A-Za-z0-9_-]+' /home/ova/re-agent/dsh-web.url | head -1 | cut -d= -f2)
curl -s -c /tmp/cj -o /dev/null -H 'Host: dsh.sepic.space' "http://127.0.0.1:3080/?token=$TOKEN"
curl -s -b /tmp/cj -H 'Host: dsh.sepic.space' http://127.0.0.1:3080/api/unified-search/settings
# {"ok":false,"error":"admission unavailable"}  HTTP 503
```

`admission unavailable` 是固定串，只出现在 `lib/trust.js` 的 `rejectionBody(503)`——
所以 503 由插件产生，宿主不是肇事者。

修正方向先看宿主是否也在拦（本机实测）：

| 请求 | 响应 | 谁发的 |
|---|---|---|
| `Host: evil.example` | `403 forbidden`（纯文本，仅 `Cache-Control: no-store`） | 宿主 |
| `Host: dsh.sepic.space`，无 cookie | `401 unauthorized`（纯文本） | 宿主 |
| 通过宿主后，插件无 cookie | JSON `{ok:false,...}` | 插件 |

判别法沿用 §13.2：**纯文本 = 宿主，JSON = 插件**。宿主确实在 handler 之前就挡住了
未认证与非可信来源，也就是插件自建围栏在这台宿主上纯属冗余。

## 2. 根因

`lib/trust.js` 调用宿主的 `connection.admit(req)` 复用准入判决。0.2.3 的 cordis 服务隔离在
`admit` 内部读 `connection.authentication` 时按**调用方 fiber** 校验 `inject`：

```
cannot get property "connection.authentication" without inject
```

本插件 `inject = ["web"]`，没有也（不该）有 `authentication`。异常被围栏记成
`admission-error` → 503。

同一台宿主的另一个插件（`@240xu/dsh-message-ops`）日志里明写同一现象：

```
[message-ops] connection.admit unavailable to this plugin fiber
  (cannot get property "connection.authentication" without inject);
  falling back to the loopback/same-origin fence.
```

它选择降级，本插件 2.39 的独立复核把"故障即拒绝"当成加固写进了测试
（`a throwing connection service is a 503, never a bypass`）——**那条测试保护的是一个
在这台宿主上必然触发的死路**。

## 3. 第二个 bug：允许也要被自建围栏复核

`admit` 返回 `{ peer }` 是宿主的**允许**。旧实现只把它记成 `decision = undefined`，
随后仍然进入"只认回环 Host"的结构围栏复核。于是 `--trusted-host` 反代部署
（`https://dsh.sepic.space`，Host 不是回环名）**即使过了宿主鉴权也拿 403**。

即：围栏不是"只在没有宿主服务时兜底"，而是**无论宿主怎么说都要再判一次**，
与模块自己的注释（"the exact admission decision the kernel applies…never weaker"）矛盾。

## 4. 修法

`lib/trust.js`：

1. `admit` **抛错 → 返回 `undefined`（放行）**，不记日志判决、不进结构围栏。
   理由：这是关于调用方的内部故障，不是对请求的判决；且能走到 handler 的请求已过宿主三层围栏。
   同时**不能**退回结构围栏——它要求回环 Host，会把宿主刚放行的 trusted-host 部署 403 掉。
2. `admit` 返回 `{ peer }`（无 `rejection`）**→ 立即放行**，宿主的允许即终局。
3. 形态畸形（布尔、非数字状态）**仍然是 503**：未知形态不能读成允许。

老宿主（无症状的 `connection` 服务）行为不变：结构围栏照旧，经反代访问 403——既有且已记录的限制。

## 5. 端到端验证（真 HTTP，非单测桩）

用真实的 `registerSettingsRoutes` 起一个本地 HTTP server 打请求：

| 场景 | 修复前 | 修复后 |
|---|---|---|
| 0.2.3，admit 抛错，回环 Host | 503 | **200 + 快照** |
| 0.2.3，admit 抛错，trusted-host | 503 | **200 + 快照** |
| 0.2.3，admit 允许 `{peer}`，trusted-host | 403 | **200 + 快照** |
| 0.2.3，admit 拒绝 `{rejection:401}` | 401 | 401 |
| 老宿主，回环 | 200 | 200 |
| 老宿主，trusted-host | 403 | 403 |

## 6. 教训

- **不要替宿主判定内部故障。** 服务隔离报错说明"我读不到"，不说明"这个请求不该放行"。
- **判据冲突比漏判更危险。** 宿主放行 + 插件 503 = 用户看到功能坏掉，且排障时两边互相甩锅；
  JSON/纯文本的判别法（§13.2）是唯一可靠的定位手段。
- **测试也会固化错误。** `never a bypass` 那条断言把"故障即拒绝"写死了，它保护的是一个
  在目标宿主上 100% 触发的死路；改行为时必须连同它的理由一起改写，并把新理由写进测试注释。
- 与 §13 的结论一致：**插件不自建 Host/Origin 围栏；来源信任归宿主**。

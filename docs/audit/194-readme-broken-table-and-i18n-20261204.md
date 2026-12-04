# 194 — README 的坏表格，以及双语结构（2.44.1）

用户反馈：「你写的那个 readme 文档有点不太规范，你自己看看那个表格，是坏的；还有就是英语和中文两种语言选择你做一下」。
两条都成立。

## 1. 表格确实是坏的（两处叠加）

### 1.1 一段说明插在表头与数据行之间

后端表原样：

```
| id | key | endpoint | how it returns | notes |
|---|---|---|---|---|

**Keyless backends (…) are exercised live on every recording run**; the keyed ones …

| `exa` | … |
```

Markdown 只认「表头 + 分隔行 + 数据行」连续出现。中间空行 + 段落把表**截断**：
前半截成了没有数据行的空表，后半截因为缺分隔行退化成普通段落——页面上就是一屏竖线。

### 1.2 单元格里有一个未转义的竖线

```
text blocks "Title:/URL:/Published:/Highlights:|Text:"
```

表格语法里 `|` 就是列分隔符。这一行于是变成 6 列（表头 5 列），整张表对齐崩掉。
**即使 1.1 修好，这行仍然是坏的。**

修法：说明移到表后；`Highlights:|Text:` → `Highlights:/Text:`（比转义 `\|` 更好读）。

### 1.3 为什么之前没发现

我上一版文档改完只做了「字段是否出现」的字符串检查，**没有检查表格结构**。
写 17 个表却从不验证它们能不能渲染——这是检查面的缺口，不是运气问题。

现在门禁会逐行数每张表的列（尊重 `` ` `` 代码段和 `\|` 转义）、要求分隔行存在、
要求至少一行数据、要求表前有空行。破坏实验：把段落插回去 → `line 24: table has no data rows`。

## 2. 双语结构

原 README 是**混排**：`## Install | 安装`、正文中文但后端表全英文、Design/Architecture 纯英文。
混排对两种读者都不友好，也没法切换。

现在：

| 文件 | 语言 | 角色 |
|---|---|---|
| `README.md` | English | npm 默认展示 |
| `README.zh-CN.md` | 简体中文 | 切换入口 |

两份都是**单语**文档，顶部 `[English](README.md) · [简体中文](README.zh-CN.md)` 互相链接。

### 多语言扩展约定

1. 复制 `README.md` → `README.<bcp47-tag>.md`；
2. 在每处切换行加一个链接；
3. 在 `tests/docs-consistency.test.js` 的 `LANGUAGES` 表加一项：`headings`（该语言的章节标题）、
   `patterns`（该语言怎么陈述五个会计数字）、`backendWords`（该语言的量词）、`otherLanguages`。

门禁随后按语言各跑一遍。**新增语言不是"加个文件"，而是"加一份声明"**——否则这门语言的漂移没人管。

## 3. 顺带发现的两个发布问题

### 3.1 相对链接在 npm 上是死链

12 处 `docs/audit/*.md` 相对链接。npm 把相对链接解析到**包页面**（`npmjs.com/package/...`），
而 `docs/` 不在 tarball 里 → 全部 404。已改为 GitHub 绝对地址。

### 3.2 `README.zh-CN.md` 原本不会发布

`package.json` 的 `files` 只有 `README.md`。npm 只会自动带上 `README*`？
不会——只有列表里的文件才进 tarball。若不补，npm 上点「中文」直接 404。
已加入并验证：`npm pack --dry-run` 54 个文件，两份 README 都在。

## 4. 门禁的可证伪性（这次现场验证）

| 破坏 | 结果 |
|---|---|
| 表头与数据行之间插段落 | `en: broken tables: line 24: table has no data rows` |
| `panel edits 27 fields` → 26 | `en: the README's card-editable number (26) disagrees with the schema (27)` |
| 中文版版本钉改成 2.43.9 | `zh-CN: the install example pins 2.43.9 but package.json is 2.44.0` |

三门禁各自独立触发，恢复后 24/24 通过。

## 5. 教训

- **"我写了表格"≠"表格能渲染"**。表格是语法，语法要验证；17 个表一个结构断言都没有，等于没写测试。
- **混排不是双语**。`## Install | 安装` 让两种语言的读者都读到一半不是自己的语言；真正的双语是两份单语文档 + 切换。
- **发布清单要跟着文档结构走**。新增 `README.zh-CN.md` 却不加进 `files`，等于在 npm 上留一个死链接；
  这类问题只有 `npm pack --dry-run` 能发现，本地 `cat` 永远看不出来。
- **相对链接在 npm 上默认是坏的**。凡是 tarball 里没有的路径，必须写成绝对地址。

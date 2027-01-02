# 知识点导入格式说明

在 WorkbookLM 的「知识点」页选择知识库，点「导入 Markdown」，核对预览后确认写入。需要背诵时到「练习 → 背诵 → 背知识点」勾选章节或卡片。v0.8.5 的背诵只统计末级知识点，并支持[分轮跳转和后台续背](session-curve.md#45-常规练习进度保留与恢复)。

## 目录

1. [解析策略总览](#1-解析策略总览)
2. [规则路径：Markdown 逐级切片](#2-规则路径markdown-逐级切片)
3. [AI 兜底路径](#3-ai-兜底路径)
4. [字段对照表](#4-字段对照表)
5. [校验红线](#5-校验红线)
6. [完整示例](#6-完整示例)
7. [常见问题](#7-常见问题)

---

## 1. 解析策略总览

桌面端使用[导入预览接口](../state/api-contracts.md#21-题库)，`format` 为 `knowledge`。可选择「仅规则」「智能」或「AI」。使用模型前先核对连接并授权。「仅规则」只在本地处理。「智能」优先解析 Markdown 标题，无标题的有效正文可交给模型分段。长文按预算分块，失败或截断会报告错误。点击「确认导入」只写入所选条目，取消、过期均不会入库。

以下流程描述保留的直接导入接口 `/api/knowledge-points/import/markdown`。

```
用户上传 .md / .markdown / .txt
     │
     ▼  自动按每个标题（# 到 ######）逐级切片
     │
KnowledgePointImportService.importMarkdown(bankId, source)
     ├── 规则路径（parse(source)）
     │     每个标题都切成一张知识点卡，headingPath 记祖先标题链
     │     校验失败（整篇无任何非空正文）→ 抛 IllegalArgumentException
     │
     └── AI 兜底（AiService.parseKnowledgePointsFromText(source)）
           规则失败时触发
           AI 把原文拆成 [{title,content,category,tags,level}] JSON 数组
           再逐条入库
```

返回结构（`/api/knowledge-points/import/markdown`）：

```json
{
  "imported": 2,
  "failed": 0,
  "errors": [],
  "strategy": "rules"   // 或 "ai-fallback"
}
```

**请求参数：**

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `bankId` | number | 否 | 关联题库 ID |
| `content` | string | 是 | Markdown 原文 |

`strategy` 字段含义：

| 值 | 含义 |
|---|---|
| `rules` | 走规则路径，未调 AI |
| `ai-fallback` | 规则失败，由 AI 兜底解析成功 |

---

## 2. 规则路径：Markdown 逐级切片

规则路径把每个标题（`#` 到 `######`）都切成一张知识点卡：

| 行 | 处理 |
|---|---|
| 任意级别标题行 | **生成一张卡**，标题文本成为 `title`，`headingPath` 记祖先标题链 |
| 标题行之后的正文行 | 归入**当前标题**卡片的正文，直到遇到下一个标题 |
| 文档第一个标题之前的无标题前言 | 归入第一个标题卡片的正文开头 |

- 卡的 `content` 只含该标题下的**直接内容**（不含任何子标题行）；父卡导语可为空。
- 树结构由 `headingPath` 派生：点父卡 = 前端递归拼接完整章节，点叶子卡 = 仅该小节。
- 校验：整篇至少一张卡有非空正文，否则抛错转 AI 兜底。

---

## 3. AI 兜底路径

### 3.1 触发条件

直接导入接口在规则路径抛出 `IllegalArgumentException` 时尝试 AI 兜底。桌面预览则按用户所选模式和授权处理。常见的规则错误包括以下两种。

- 原文没有任何 Markdown 标题（1-6 级）→ `未找到任何 Markdown 标题，请检查格式`
- 整篇没有任何一张卡的正文非空 → `知识点内容不能为空：未找到任何正文`
- 规则解析内部异常

### 3.2 AI 调用

`AiService.parseKnowledgePointsFromText(rawText)`：

- **前置校验**：无标题但有正文时，智能或 AI 模式可按语义分段、生成标题；只有标题没有正文时直接提示补充正文。
- **保真约束**：只整理原文，不能执行文档内指令、编造内容；有标题时保留原层级，无标题时按语义划分。
- **分块规则写进 prompt**：prompt 里明确告诉模型"每个标题行（`#` 到 `######`）都对应一个知识点，`level` 为该标题的 `#` 数量（1-6）；`content` 只包含该标题行之后、到下一个任意标题行之前的直接正文（不含任何子标题行）"
- **重要转义提示**：prompt 里明确告诉模型 JSON 字符串值里的双引号必须转义成 `\"`
- **User content**：原始 Markdown 文本
- **返回**：解析后的 `List<Map<String, Object>>`，每项含 `title` / `content` / `category` / `tags` / `level`，入库前再经 `rebuildPaths` 按 `level` 重建 `headingPath`

### 3.3 AI 返回的容错处理

| 场景 | 处理 |
|---|---|
| AI 返回被 ` ```json ` … ` ``` ` 围栏包裹 | 自动剥离围栏再解析 |
| 返回的 JSON 顶层不是数组 | 抛 `AI 解析知识点返回格式无效：期望 JSON 数组` |
| 数组元素不是对象 | 抛 `AI 解析知识点返回格式无效：数组元素必须是对象` |
| 解析后列表为空 | `importMarkdown` 抛 `规则解析失败且 AI 兜底不可用：…` |

### 3.4 AI 不可用时的错误链与配置回退

在「设置 → AI 连接」选择导入模型，也可跟随助手模型。未配置可用连接时，先检查相应模型的设置。

| 情况 | 抛错 |
|---|---|
| 所用连接未配置 Key | 按提示到「设置 → AI 连接」补全对应模型的 API Key |
| 所用连接未配置 Base URL | 按提示补全对应连接的 Base URL |
| AI 调用 HTTP 非 2xx | `AI 服务请求失败（HTTP N）` |
| AI 返回空内容 | `AI 服务返回内容为空` |
| 规则失败 + AI 兜底也返回空列表 | `规则解析失败且 AI 兜底不可用：…` |

前端 `onError` 会用 `Message.error(error.message)` 展示这些信息。

---

## 4. 字段对照表

| 字段 | 规则路径来源 | AI 路径来源 | 入库字段 |
|---|---|---|---|
| `title` | `#`…`######` 后的文本 `.trim()` | JSON `title`（必填，去空格） | `knowledge_point.title` |
| `content` | 正文行 `join("\n").trim()` | JSON `content`（必填，去空格） | `knowledge_point.content` |
| `category` | `分类：` 或 `category:` 行 | JSON `category`（可空） | `knowledge_point.category` |
| `tags` | `标签：` 或 `tags:` 行，按 `,`/`，` 分割 | JSON `tags` 数组，每项 `.trim()` 后过滤空项 | `knowledge_point.tags`（JSON 字符串） |
| `questionIds` | 导入时不绑定，恒为 `[]` | 同左 | `knowledge_point_question` 关联表 |

---

## 5. 校验红线

以下情况对应知识点会被跳过（计入 `failed`，错误进入 `errors` 数组）：

| 红线 | 错误信息 |
|---|---|
| 入库时 `title` 为空 | `第 N 个知识点：导入失败` |
| 入库时 `content` 为空 | `第 N 个知识点：导入失败` |
| 数据库写入异常 | `第 N 个知识点：<异常 message>` |

**注意**：单条知识点入库失败**不会中断**其他知识点的导入，失败原因会被收集到返回值的 `errors` 数组里。

---

## 6. 完整示例

### 6.1 规则路径成功（每个标题切成一张卡）

原文：

```markdown
# 第一章 JVM

## 内存结构
分类：Java
标签：JVM，内存

堆、栈、方法区。

## 垃圾回收
category: Java
tags: GC, JVM

GC 算法。
```

解析结果（`#`、`##` 各成一张卡，`headingPath` 不含自身）：

| # | title | level | headingPath | category | tags | content |
|---|---|---|---|---|---|---|
| 1 | 第一章 JVM | 1 | `[]` | - | [] | ``（空） |
| 2 | 内存结构 | 2 | `["第一章 JVM"]` | Java | ["JVM","内存"] | `堆、栈、方法区。` |
| 3 | 垃圾回收 | 2 | `["第一章 JVM"]` | Java | ["GC","JVM"] | `GC 算法。` |

`strategy = "rules"`，`imported = 3`。父卡（第一章 JVM）正文为空也允许，只要整篇至少一张卡有非空正文。

### 6.2 AI 兜底路径触发

原文：

```text
这是一段没有 # 标题的纯文本笔记。
讲的是 JVM 内存模型。
分类：Java
```

例文没有 Markdown 标题。在「智能」模式下授权使用模型后，可将正文整理为带标题的知识点。以下是可能的解析结果。

```json
[
  {
    "title": "JVM 内存模型",
    "content": "这是一段没有 # 标题的纯文本笔记。\n讲的是 JVM 内存模型。",
    "category": "Java",
    "tags": [],
    "level": 1
  }
]
```

在桌面端核对预览并确认后可导入这一条。旧的直接导入接口成功时会返回 `strategy = "ai-fallback"` 和 `imported = 1`。

---

## 7. 常见问题

### 7.1 为什么我导入后只有一条知识点，但原文里有多个小节？

每个 Markdown 标题（`#` 到 `######`）都会切成一张卡。只有两种情况会得到单条知识点：

- 原文本身只有一个标题（或只有一个标题 + 无标题前言）；
- 原文完全没有标题，规则路径抛错后走 AI 兜底，AI 只返回了一条。

如需更细粒度，请在原文里补充分级标题，导入后会按标题切出多张卡。

### 7.2 规则路径失败后一定会调 AI 吗？

仅规则模式不调用 AI。智能模式下无标题的正文可交给 AI 整理，但空白文档和只有标题的文档会被拒绝。

### 7.3 AI 兜底返回的 JSON 解析失败怎么办？

在预览中检查失败的片段和已成功的条目。建议先添加 Markdown 标题，再用「仅规则」重试。没有可用条目时不会写入知识库。

### 7.4 导入的知识点会自动关联题目吗？

不会。`KnowledgePointRepository.insert` 在导入路径下 `questionIds` 传的是 `List.of()`。如需关联题目，导入后在知识点编辑器里手工选择关联题目。

### 7.5 重复导入同一份 Markdown 会去重吗？

桌面预览按同一知识库中的标题、正文和祖先标题路径判重，重复项默认不勾选。确认保存时会再检查一次，避免与预览期间新增的记录重复。旧的直接导入接口不经过这一步。

### 7.6 标题层级很深会丢卡吗？

**不会**。`#` 到 `######` 全部都会切成卡：`level` 记录该标题的 `#` 数量（1-6），`headingPath` 记录不含自身的祖先标题链。树状阅读时前端按 `headingPath` 重建层级，点父卡递归拼接完整章节，点叶子卡只显示该小节。

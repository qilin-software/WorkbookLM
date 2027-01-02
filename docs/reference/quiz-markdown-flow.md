# 题库 Markdown 解析与渲染流程

本文说明 WorkbookLM 如何渲染题目、导出 Markdown、判分，以及 AI 助手如何按需读取发送消息时的页面快照。

## 目录

1. [数据流总览](#1-数据流总览)
2. [渲染路径：Markdown + LaTeX → HTML](#2-渲染路径markdown--latex--html)
3. [序列化路径：Tiptap JSON → Markdown](#3-序列化路径tiptap-json--markdown)
4. [题目评分逻辑](#4-题目评分逻辑)
5. [AI 上下文集成](#5-ai-上下文集成)
6. [UI 组件调用关系](#6-ui-组件调用关系)
7. [键盘快捷键一览](#7-键盘快捷键一览)

---

## 1. 数据流总览

```
后端 API (/api/quiz/*, /api/banks/*)
     │
     ▼  JSON (Question[])
     │
     ├──→ 渲染路径（用户可见）
     │     MarkdownContent 组件
     │     ├── renderMarkdownHtml()  →  含 LaTeX 预提取的 markdown-it 渲染
     │     └── ⚡ Mermaid 异步渲染（useEffect）
     │
     └──→ 序列化路径（AI 上下文）
           questionsToMarkdown() / notePageToMarkdown()
           └──→ pageContext.markdown → 本地页面快照 → read_current_page 按需读取
```

**核心文件：**

| 文件 | 职责 |
|------|------|
| `frontend/src/components/markdown/MarkdownRenderer.tsx` | Markdown 字符串 → 安全 HTML（含 LaTeX + Mermaid） |
| `frontend/src/lib/aiContext.ts` | Tiptap JSON / Question 对象 → Markdown 字符串 |
| `frontend/src/lib/quiz.ts` | 答案标准化与判分 |
| `frontend/src/pages/QuizPage.tsx` | 刷题主界面 |
| `frontend/src/pages/BankPage.tsx` | 题库列表 |
| `frontend/src/pages/WrongPage.tsx` | 错题本 |
| `frontend/src/hooks/useRegisterPageContext.ts` | 注册 AI 上下文（防无限重渲染） |
| `frontend/src/lib/pageSnapshot.ts` | 采集已登记的页面内容、选区和资料定位，限制快照长度 |

---

## 2. 渲染路径：Markdown + LaTeX → HTML

### 2.1 MarkdownIt 实例

```ts
const markdown = new MarkdownIt({
  breaks: true,      // 换行符 → <br>
  html: false,       // 禁止原始 HTML
  linkify: true,     // URL 自动转链接
  typographer: true  // 智能引号/省略号
});
```

### 2.2 LaTeX 预提取（`renderMarkdownHtml`）

**正则：**

```ts
const mathPattern = /(?<!\\)\$\$([\s\S]+?)\$\$|(?<!\\)\$([^$\n]+?)\$|(?<!\\)\\\[([\s\S]+?)\\\]|(?<!\\)\\\(([^()\n]+?)\\\)/g;
```

**支持的 4 种 LaTeX 语法：**

| 语法 | 匹配模式 | 显示模式 |
|------|----------|----------|
| `$$...$$` | `$$` 包裹（可跨行） | 块级（display） |
| `$...$` | 单行内 `$` 包裹（不含换行） | 行内（inline） |
| `\[...\]` | `\[` / `\]` 包裹（可跨行） | 块级（display） |
| `\(...\)` | `\(` / `\)` 包裹（不含换行，且**禁止内含括号 `()`**） | 行内（inline） |

**负向后顾 `(?<!\\)`**：防止匹配已转义的 `\$`。

**display / inline 判定：** `$$...$$` 与 `\[...\]` 判为 display；`$...$` 与 `\(...\)` 判为 inline。回填时 display 模式生成的 `<span>` 会额外加 `markdown-math-display` 类名（即 `markdown-math markdown-math-display`），inline 仅 `markdown-math`。

**处理策略——占位符替换（顺序严格）：**

1. 用正则匹配所有 LaTeX 表达式
2. 用 KaTeX `renderToString` 将 LaTeX 转为 HTML（存入 `mathHtml` 数组，display 标志一并保存）
3. 将原文替换为 `DRILL_MATH_PLACEHOLDER_{index}_END`（`{index}` 为无前导零的自然序号，从 0 起）
4. 将占位符文本传给 `markdown.render()` 渲染（避免 markdown-it 误处理 `$`）
5. 对 markdown-it 产物整体执行 `DOMPurify.sanitize()` 消毒
6. 将占位符替换回 KaTeX 生成的 `<span class="markdown-math...">` HTML（用 `html.split(placeholder).join(formula)` 全量替换）

**KaTeX 失败兜底（`renderMath`）：** `renderToString` 设 `throwOnError: false`；若仍抛错，则返回 `<code>{转义后的 latex}</code>`（用 `markdown.utils.escapeHtml` 转义），不静默丢弃，用户可见原始 LaTeX。

### 2.3 安全消毒

双重消毒机制（**串联调用，非分别独立处理同一输入**）：

- **markdown-it 层**：`html: false` 禁止原始 HTML 标签
- **DOMPurify 层**：`DOMPurify.sanitize()` 兜底消毒

实际调用形态为 `DOMPurify.sanitize(markdown.render(source))`——即 markdown-it 先渲染为 HTML 字符串，再对产物整体执行 sanitize。占位符回填的 KaTeX HTML 在 sanitize 之后注入，因此 KaTeX 生成的 `<span>` 不受 DOMPurify 过滤（依赖 markdown-it 的 `html: false` 与 KaTeX 自身输出可控来保证安全）。

### 2.4 Mermaid 图表（客户端异步渲染）

`renderMermaidBlocks(root)` 函数：

1. **`mermaid.initialize` 仅执行一次**（模块级 `mermaidReady` 标志位防重复初始化），配置 `securityLevel: 'strict'`、`theme: 'neutral'`
2. 查找 `pre code.language-mermaid` 元素（markdown-it 渲染的代码块）
3. 调用 `mermaid.render(id, code)` 生成 SVG（`id` 为 `drill-markdown-mermaid-{mermaidId++}`，全局递增）
4. 用 `DOMPurify.sanitize(result.svg, { USE_PROFILES: { svg: true, svgFilters: true } })` 消毒
5. 用 `<div class="markdown-mermaid">` 替换原元素（`codeBlock.parentElement.replaceWith(wrapper)`，替换的是 `<pre>` 父元素而非 `<code>` 本身）
6. 渲染失败时给 **`codeBlock.parentElement`**（即 `<pre>` 元素）添加 `markdown-mermaid-error` CSS 类——注意是给父元素加类，不是给 `<code>` 本身
7. 通过 `useEffect` 的 cleanup 函数（置 `active = false`）中断未完成的异步渲染，防内存泄漏

### 2.5 MarkdownContent 组件

```tsx
export function MarkdownContent({ value = '', className = '', inline = false }: MarkdownContentProps): JSX.Element {
  const rootRef = useRef<HTMLDivElement>(null);
  const html = renderMarkdownHtml(value);

  useEffect(() => {
    if (!rootRef.current) return undefined;   // 守卫：根元素未挂载时不启动 Mermaid
    return renderMermaidBlocks(rootRef.current);
  }, [html]);  // 仅 html 变化时重渲染

  // inline 模式额外加 markdown-content-inline 类名；className 拼接后 .trim() 清空格
  return <div ref={rootRef} className={`markdown-content ${inline ? 'markdown-content-inline' : ''} ${className}`.trim()} dangerouslySetInnerHTML={{ __html: html }} />;
}
```

**`inline` 模式行为：** 仅切换 CSS 类名（`markdown-content-inline`），不改渲染管线或剥离块级元素；调用方据此用样式控制行内/块级排版。

---

## 3. 序列化路径：Tiptap JSON → Markdown

### 3.1 题目 → Markdown（`questionsToMarkdown`）

```ts
export function questionsToMarkdown(questions: Question[] | null | undefined): string
```

每题格式化为：

```markdown
### 题干内容

> 题型：单选
> 标题：本题可选标题

A. 选项 A
B. 选项 B
C. 选项 C

**答案：** A

**解析：**

解析内容（可含 Markdown 和 LaTeX）
```

题型元数据可包含章节、标签和难度。有独立标题时，单独输出 `> 标题` 行。多行选项的续行缩进四个空格。解答题使用「参考答案」，没有答案或解析时省略相应段落。Markdown 可导回题库，结构化 JSON 的字段见[导入说明](import-formats.md#2-json-导入格式)。

**空入参容错：** `questions` 为 `null`/`undefined`/空数组时直接返回空串 `''`，不抛错、不输出 `###`。

多题之间用 `---` 分隔（实际拼接为 `'\n\n---\n\n'`）。

### 3.2 笔记内容 → Markdown（`notePageToMarkdown`）

`notePageToMarkdown` 从 Tiptap JSON 的根节点递归生成 Markdown。段落、标题和代码块从子节点取得正文，标题层级、代码语言等格式来自 `attrs`。公式、图表、附件和已插入的题目直接读取节点属性。

| 节点类型 | 输出格式 | 取值源 | 示例 |
|----------|----------|--------|------|
| `text` | 纯文本 | `node.text` | `"hello"` |
| `hardBreak` | `\n` | — |  |
| `paragraph` | 行内文本（递归 `inlineText`）+ `\n\n` | 子节点 | `一段文字\n\n` |
| `heading` | `#` × level（**clamp 到 1–6，默认 2**）+ 文本 + `\n\n` | `attrs.level` + 子节点 | `## 标题\n\n` |
| `bulletList` | `- item` 逐行（子项走 `inlineText`） | 子节点 | `- 项1\n- 项2\n\n` |
| `orderedList` | `1. item` 逐行（**从 1 起，按数组下标递增**） | 子节点 | `1. 项1\n2. 项2\n\n` |
| `blockquote` | `> text` 逐行（**子项递归 `nodeMarkdown` 处理，支持嵌套**） | 子节点 | `> 引用\n\n` |
| `codeBlock` | `` ```language\ncode\n``` `` | `attrs.language` + 子节点文本 | `` ```js\ncode\n``` `` |
| `mathInline` | `$latex$` | `attrs.latex` | `$E=mc^2$` |
| `mathBlock` | `$$\nlatex\n$$\n\n` | `attrs.latex` |  |
| `mermaidBlock` | `` ```mermaid\ncode\n``` `` | `attrs.code` |  |
| `markdownBlock` | 直接输出原始 Markdown 内容 + `\n\n` | `attrs.markdown` |  |
| `questionBlock` | 调用 `questionMarkdown()` 格式化 + `\n\n` | `attrs.snapshot`（Question 快照） |  |
| `taskList` | 每项带 `- [x]` 或 `- [ ]` | 子项的 `attrs.checked` 和文本 | |
| `table` | Markdown 表格，首行作表头，短行补空单元格 | 单元格的行内文本 | |
| `videoBlock` / `fileBlock` | 视频标题与链接，或附件文件名 | `attrs.title`、`attrs.url`、`attrs.fileName` | |

**未识别类型（`default` 分支）：** 不报错，递归 `nodeMarkdown` 拼接子节点输出。新增节点类型未在 switch 中登记时会被默认透传，不会让整个文档序列化失败。

**最终输出：** `notePageToMarkdown` 对 `nodeMarkdown(page.content)` 产物执行 `.trim()`，去掉首尾空白。

### 3.3 AI 回复插入笔记（`appendMarkdownBlock`）

```ts
export function appendMarkdownBlock(content, markdown): Record<string, unknown>
```

在 Tiptap JSON 文档末尾追加一个 `markdownBlock` 节点（含原始 Markdown 文本），再追加一个空 `paragraph` 节点（方便继续编辑）。

**实现细节：**
- 用展开运算符 `...content` 保留原对象的其他字段（不破坏既有属性）
- `type` 字段若原对象有则保留，否则默认 `'doc'`
- `content.content` 若不是数组则视为空（容错处理，不抛错）
- 新节点顺序：`...existing` → `{ type: 'markdownBlock', attrs: { markdown } }` → `{ type: 'paragraph' }`

---

## 4. 题目评分逻辑

**文件：** `frontend/src/lib/quiz.ts`

### 4.1 答案标准化（`normalizeAnswer`）

```ts
export function normalizeAnswer(value: string | string[]): string
```

处理流程：
1. 字符串按 `,` 分割（或直接使用数组）
2. 每项去空格、转大写
3. **`.filter(Boolean)` 清理空项**（如 `"a,,b"` 的空项被丢弃，而非保留为空字符串）
4. 去重、排序
5. 用 `,` 重新拼接

示例：`"c, a, c"` → `"A,C"`；`"a,,b"` → `"A,B"`

### 4.2 判分（`isAnswerCorrect`）

```ts
export function isAnswerCorrect(type: QuestionType, answer: string, expected?: string | null): boolean | null
```

| 题型 | 前端比较方式 |
|---|---|
| 单选 | 去掉首尾空格，转成大写后比较 |
| 多选 | 两边都用 `normalizeAnswer` 处理，忽略顺序、重复和空项 |
| 填空 | 先做 Unicode NFKC 规范化，去掉首尾空白，合并连续空白并转为小写 |
| 判断 | 将 true、1、对、是、正确等写法归为真，将 false、0、错、否、错误等写法归为假 |

客观题的标准答案为空时返回 `null`，已提交的作答记为「未判分」。解答题走独立评分流程。正式练习的判分与记录以[提交接口](../state/api-contracts.md#22-刷题与错题)为准。

---

## 5. AI 上下文集成

### 5.1 上下文注册流程

1. 主窗口把页面允许读取的内容整理成 `AiPageContext`，用 `useRegisterPageContext` 注册。应用只记录业务页面内能在已登记正文中找到的选区。
2. 发送提问、排队或插话时，`capturePageSnapshot` 把当时的内容、选区、时间和资料位置一并交给本地后端。随后切换页面不会改变已提交的快照。
3. 模型最初收到页面定位提示。启用工具且模型支持工具调用时，可用 `read_current_page` 读取本轮提问的快照。要读取同一轮里已接收的插话快照，需要指定对应的 `requestId`。

### 5.2 各页面上下文内容

| 页面 | `kind` | 登记内容 |
|---|---|---|
| 刷题页 | `quiz` | 当前题目。提交前省略答案和解析，取得判分结果后才加入可用的答案与解析 |
| 题库列表 | `bank` | 优先取勾选题目，未勾选时用列表，最多 20 题，省略答案与解析。未选题库时列出前 20 个题库名称和编号 |
| 新建或编辑题目 | `bank` | 当前草稿，含标题、题面、选项、答案、解析、章节、标签与难度。编辑期间暂停登记题库列表 |
| 错题本 | `wrong` | 优先取勾选项，最多 20 题，包含作答次数与错误次数，省略答案与解析 |
| 笔记本 | `note` | 用 `notePageToMarkdown` 转换当前页面，优先使用当前草稿，标记是否有未保存的改动 |

快照正文上限为 32,000 个 Unicode 码点，选区上限为 2,000 个，所选条目最多 20 个。截短时标记 `truncated`。这里的限制适用于页面快照。模型还可以通过独立启用的资料工具按题号读取已保存的题目，具体范围见[学习资料读取工具](../state/api-contracts.md#324-学习资料读取工具v073v082-接入笔记混合检索)。

### 5.3 防无限重渲染

`useRegisterPageContext` 用 `JSON.stringify(context)` 生成内容键。注册操作只依赖内容键和启用状态，父组件重新创建内容相同的对象时无需再次写入。选区变化时，只有仍持有当前页面注册记录的组件能更新它。页面卸载时移除监听，并检查记录归属，防止清除新页面的上下文。

---

## 6. UI 组件调用关系

### 6.1 MarkdownContent 使用方

| 组件 | 文件 | 用途 | inline 模式 |
|------|------|------|-------------|
| `AiAssistant` | `AiAssistant.tsx` | 渲染 AI 回复的 Markdown | 否 |
| `MarkdownBlockNode` | `editor/MarkdownBlock.tsx` | 编辑器内 Markdown 块预览 | 否 |
| `QuestionBlock` | `editor/QuestionBlock.tsx` | 题目快照的题干、选项、解析 | 选项用 inline |
| `BankPage` | `pages/BankPage.tsx` | 题库列表中的题目题干和选项 | 选项用 inline |
| `QuizPage` | `pages/QuizPage.tsx` | 刷题界面题干、选项、解析 | 选项用 inline |

### 6.2 刷题交互流程

```
QuizPage 组件
     │
     ├── 选择题库或手选题目，从「后台任务」也可恢复已有进度
     ├── 新练习由 POST /api/quiz/sessions 创建，按实际出题顺序保存草稿和判分
     │
     ├── 显示题目
     │   ├── 题干：<MarkdownContent value={question.stem} />
     │   ├── 选项：遍历 options，<MarkdownContent inline value={option.text} />
     │   └── 键盘数字键快速选择（见 §7，实际跟选项数量走）
     │
     ├── 提交答案
     │   ├── POST /api/quiz/sessions/{id}/submit，重启后续答可带 resumeQuestionIds
     │   ├── 显示判分结果。无答案的客观题保存作答并标为未判分
     │   └── 解析：<MarkdownContent value={result.analysis} />
     │
     └── 后续操作
         ├── 添加到笔记（POST /api/notes/pages/{id}/questions/{id}）
         └── AI 讲解（打开独立助手窗口，发送消息时绑定页面快照）
```

**快捷键边界**。提交期间、跳转或返回弹窗打开时、输入法选词时暂停页面快捷键。编辑框保留文本输入，操作按钮保留原生的回车和空格。填空框单独处理第一次回车，退出编辑后才响应提交。连续按住回车不会触发提交。续答的判分与恢复条件见[刷题接口](../state/api-contracts.md#22-刷题与错题)。

---

## 7. 键盘快捷键一览

**刷题页**的默认绑定如下，可在「设置 → 常规 → 快捷键」改绑。底栏提示跟随当前配置与焦点。

| 按键 | 作用 |
|------|------|
| `1` 到 `9` | 按位置选择已有选项。判断题默认使用 `1` 和 `2` |
| `Enter` | 填空框内先结束编辑，再按一次提交。其他题在作答阶段提交，判分后切到下一题。解答题输入框内照常换行 |
| `Ctrl+S` | 页面处于作答状态且焦点已离开编辑框时提交 |
| `↑` / `↓` / `←` / `→` | 按答题卡五列网格切题，未提交也可跳转 |
| `PageUp` / `P`，`PageDown` / `N` | 上一题、下一题 |
| `Ctrl+G` | 按分轮连续题号跳转 |

**全局快捷键（`useGlobalShortcuts` 监听，非 QuizPage）：**

| 按键 | 作用 |
|------|------|
| `Ctrl+J`（默认，可在设置 → 常规 → 快捷键改绑） | 切换 AI 助手开合——由 `useGlobalShortcuts`（`App.tsx` 挂载）按用户绑定统一监听，**不在 QuizPage 的 keydown 处理分支内**，全局可用；底部提示文案跟随当前绑定 |

**Markdown 块编辑器（MarkdownBlock）：**

| 按键 | 作用 |
|------|------|
| `Escape` | 取消编辑 |
| `Ctrl+Enter` / `Cmd+Enter`（默认，动作 id：`editorFinishBlock`，可在设置 → 常规 → 快捷键改绑；公式块 / 图表块共用） | 完成编辑 |

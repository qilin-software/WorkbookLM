# 会话内短周期记忆曲线（刷题与背诵）

刷题和背诵都能在一次练习内安排多轮循环与错题重现。两种模式共用队列算法，分别保存偏好。跨天间隔重复使用独立的[复习方案](review-srs.md)。

前端实现：

- 队列算法与配置：`frontend/src/lib/sessionCurve.ts`
- 曲线设置弹窗见 `frontend/src/components/SessionCurveSettingsModal.tsx`，刷题页见 `frontend/src/pages/QuizPage.tsx`。
- 背题会话：`frontend/src/pages/QuestionStudyPage.tsx`（练习 → 背诵 → 背题）
- 背知识点选材与会话：`frontend/src/pages/knowledge/KnowledgeMemorizePanel.tsx`、`KnowledgeMemorizeSession.tsx`（练习 → 背诵 → 背知识点）
- 设置页的「会话内记忆曲线」卡片与背题、背知识点共用配置。刷题在「练习设置」中单独配置。
- 会话结束排程与顽固项加练：`frontend/src/components/SessionPlanRecommendModal.tsx`
- 实时「今天」：`frontend/src/lib/useToday.ts`（`CalendarPage.tsx` 消费）

---

## 1. 概念模型

一份练习可包含多轮，每轮都可追加额外的重现题。

- **循环轮数（loops）** 决定整份清单重复几轮。刷题默认 1 轮，背诵默认 3 轮。
- **错题重复（strategy）** 支持组末复习、本轮末尾和延迟重现。刷题默认隔 3 题重现，背诵默认每 10 题一组，错题集中到组末复习。
- **额外重复上限（maxRepeats）**：基线轮次之外，单条最多额外重现的次数；0 = 不限（直到会为止）。到限仍未过关标记「本次未记住」，**后续轮次的基线出场仍保留**。
- **过关条件（passStreak）**：连续答对多少次算过关。开启 `skipPassed` 后，过关条目从后续轮次移除（默认关闭：每轮完整循环）。
- **次轮顺序（nextRoundOrder）**：进入下一轮时，未过关条目可选「排到轮首（错题优先）」或「随机」；默认保持原序。

答对/答错同时写入跨天曲线（会 = quality 4，不会 = quality 0）。**以会话最终判定为准**：同一条目首次评分即提交，之后只有当「会/不会」判定翻转时才再补交一次（带 `forceAdvance`），判定不变就不再重复提交——多轮循环不会把一张已判定的卡在同一天反复推远。详见第 5 节。

## 2. 配置项

刷题偏好保存在 `session.quizCurveConfig`，背诵继续使用 `session.curveConfig`。下表列出两种模式的初始值。

| 字段 | 类型/范围 | 默认 | 说明 |
|---|---|---|---|
| `enabled` | boolean | `true` | 总开关；关闭后单轮顺序过一遍，答错不重现 |
| `loops` | 1–10 | 刷题 `1`，背诵 `3` | 循环轮数 |
| `strategy` | `group` / `tail` / `gap` | 刷题 `gap`，背诵 `group` | 组末复习 / 本轮末尾 / 延迟重现 |
| `groupSize` | 2–100 | `10` | `group` 策略的每组题数 |
| `gap` | 1–50 | `3` | `gap` 策略的延迟条目数 |
| `maxRepeats` | 0–999 | `3` | 单条最大额外重现次数；0 = 不限 |
| `passStreak` | 1–10 | `1` | 连对多少次算过关 |
| `skipPassed` | boolean | `false` | 过关后跳过后续轮次 |
| `nextRoundOrder` | `original` / `wrongFirst` / `random` | `original` | 下一轮出场顺序 |

读取时经 `normalizeSessionCurveConfig` 钳位/回退，兼容旧版本字段（缺字段取默认，越界钳位）。

**预设方案**（弹窗一键应用）：

| 预设 | 配置要点 |
|---|---|
| 快速过一遍 | loops=1，strategy=gap |
| 推荐 · 三轮循环 | loops=3，组末复习 |
| 百词斩式 | loops=3，组末复习，**次轮错题优先** |
| 强化 · 五轮循环 | loops=5，maxRepeats=5，次轮错题优先 |

## 3. 队列算法（`sessionCurve.ts`）

### 3.1 数据结构

```ts
CurveEntry { entryId, resourceId, attempt, round }  // attempt=本轮内额外重现序号；round=轮次(0起)
CurveItemState { streak, repeats, done, abandoned, lastRatedEntryId?, lastRoundWrong }
```

- `buildCurveQueue(ids, loops)`：预构建 `ids × loops` 的基线队列（按轮非降序排列）。
- `lastRatedEntryId`：UI 据此判断「**当前这一条**是否已评分」。多轮循环下同一资源每轮都是新的 entry，可逐轮重新评分（不能用资源级 `done` 判断）。

### 3.2 作答推进（`applyCurveAnswer`）

- **答对**后连续答对次数加一。达到 `passStreak` 即过关，开启 `skipPassed` 后跳过该题后续尚未开始的出场。连对不足时在本轮内继续巩固，受 `maxRepeats` 限制。刷题中已有草稿或判分的题不会移除。
- **未判分**只记录作答，不触发过关或额外重现。
- **答错**：`streak` 清零、`lastRoundWrong=true`；`repeats < maxRepeats`（或不限）→ 追加重现条目：
  - `group`：插入所在组末尾（基线条目按 groupSize 分段定位边界）；
  - `tail`：插入本轮末尾；
  - `gap`：`min(当前位置+1+gap, 本轮末尾)`；
  - 最后一轮时「本轮末尾」即整队末尾（插入背诵清单末尾继续重复）。
  - 超上限 → `done + abandoned`，不再额外重复。
- **离开本轮时**按所选策略排列下一轮。刷题时若已提前在下一轮作答或保存草稿，该轮保留已有题序。

### 3.3 兼容边界

- `loops = 1` 且 `strategy = gap` 时与旧版单轮行为完全一致。
- **升级兼容**。沿用此前刷题实际使用的开关、重现间隔、重复上限和过关条件，保持单轮和延迟重现。以后修改背诵偏好不改变刷题设置。
- **定向任务**。日历计划、今日队列与自动开始的练习只安排一轮，仍可按配置追加重现。手动错题再练可以设置多轮。

## 4. 页面与交互

### 4.1 练习页结构

侧栏「练习」两个 Tab：**刷题** ｜ **背诵**；背诵内子切换「背题（题库）｜ 背知识点」。

### 4.2 背题（练习 → 背诵 → 背题）

1. 选择题库，勾选并编排顺序。刷题和背题共用「全选 / 取消全选」按钮，只改变当前筛选范围，补选的题排在已选题之后。
2. 在「练习设置」右侧点击「记忆曲线」打开设置弹窗。摘要显示在按钮旁，窄窗口可悬停查看。保存后从下次新建练习生效。
3. 会话中：进度条显示「第 n / N 题」与蓝色「第 r / R 轮」标签、橙色「第 k 遍」重现标签；题号跳转面板按轮分组，重现条目橙色虚线。

### 4.3 背知识点（练习 → 背诵 → 背知识点）

- 在「练习设置」选择知识库。知识树上方有「全选 / 取消全选」切换按钮，勾选章节可选中整棵子树。
- **只背叶子卡片**。已选数量按末级知识点统计，点击右上角「开始背知识点」进入练习。
- 背诵顺序 = 文档树顺序。「知识点」阅读页保持纯阅读；其深链会话（日历进入）仍工作正常。

### 4.4 刷题（练习 → 刷题）

在「练习设置」右侧点击「记忆曲线」，选择预设或自定义参数。预估题量按所选题数乘以启用的轮数计算，实际题量随重现和过关跳过调整。多轮答题卡按轮分组，题号连续，与快捷键跳转和后台进度一致。每次出题都有独立的 `entryId`，分别记录草稿与判分。创建或恢复后端会话只发送原题清单。

题库页勾选部分题目后点「开始练习」，跳转 `/quiz?bankId=X&questionIds=…&from=bank`；刷题页显示「已选题目：N 题（可继续调整）」并保留选题器供增减；未勾选时仍按整库进入。错题页「错题再练」深链行为不变。

### 4.5 常规练习进度保留与恢复

同一次练习的所有循环轮次共用一个会话。常规刷题和题库手选可分别保存多份会话，索引为 `drill.quiz.sessions.v1`。每份快照保存原题清单、曲线设置、实际答题顺序、判分和当前位置。续答沿用原快照。「重新开始」使用原题序和原配置，从第一轮重新生成清单。返回选题后新建练习才用最新设置。详见 [v0.8.5 功能清单](../state/v0.8.5-features.md)。

背题和背知识点共用 `MemorizeSession.tsx`。背诵卡按轮分组并连续编号，`Ctrl+G` 可以跳到指定位置。若跳到最后一项后评分，仍有漏项时会继续定位未评条目。每次出场独立记录「会 / 不会」，跨天复习按每个资源的最终评分提交。

背题和背知识点分别以 `drill.study.progress.v1` 和 `drill.knowledge.progress.v1` 为前缀保存多份快照，索引后缀均为 `.sessions`。旧版单份快照仍可读取。左上角「返回」时，有未评分的条目可选择保留进度。点击「后台任务」中的卡片可恢复原模式、顺序、曲线和当前条目的揭示状态。「重新开始」只重置当前练习。错题再练和日历、今日队列的定向任务不会覆盖常规进度。

## 5. 会话 ↔ 日历 / 跨天曲线联动

同一次练习可以包含多轮。每次出题都保留自己的草稿和结果，跨天复习根据同一题的判分变化更新。具体场景见[刷题记忆曲线验收](../test/QA_CHECKLIST.md#quiz-curve)和[背诵验收](../test/QA_CHECKLIST.md#memorize-tasks)。

### 5.1 跨天评分以会话最终态为准

- 背诵通过 `submittedRatings` 记录上次评分。刷题通过 `lastRatedEntryId` 找到上次判分，每次作答都单独记录。同一练习中，首次判分即同步跨天曲线，此后只有对错变化才再次同步，改判时设置 `forceAdvance: true`。
- `forceAdvance` 绕过后端「同一天已有主推进 → 只记 extra 练习、不动 `next_review`」的策略（`CompletionSyncService.onItemCompleted`），于是「先判不会、后来又判会」的卡片当天真的被推远；反之重复答对不会反复推远。
- 判「会」后 `ensureNextReviewAfterViewDay` 保证卡片离开当天队列（含查看未来日期的补做场景）。
- 来自日历 / 今日队列的会话（`fromQueue`）本就按补做语义恒定 `forceAdvance`。

### 5.2 顽固项自动加练（会话结束弹窗内）

| 环节 | 行为 |
|---|---|
| 识别 | `deriveStubbornIds(states)`：`abandoned`（重复用尽仍未过关）或 `repeats ≥ STUBBORN_REPEAT_THRESHOLD(2)`，对应 Anki 的 leech、百词斩的「顽固错词」 |
| 呈现 | 「本轮结束后的学习计划」弹窗底部的 **顽固项加练（N）** 卡片，**默认勾选**，展示条目名（最多 6 条，超出显示「等 N 项」） |
| 排程 | 额外生成 2 个计划组「顽固项加练 · 第 1 天 / 第 2 天」= 明天、后天各一轮，独立于用户所选窗口，不受均分影响 |
| 写入 | 与常规候选合并成一次 `/api/study-plans/recommend/session-apply` 提交；顽固项即使不在常规候选里，也会并入 `enroll` 全集（按 `资源类型:id` 去重） |
| 边界 | 取消勾选 → 不产出加练组；只有顽固项时不再写空条目的常规组；「加入学习日历」关闭时卡片内提示排程不会写入；开启 AI 排程时 AI 分组 + 顽固组一并提交 |

背题、背知识点两条会话共用同一套逻辑（`SessionPlanRecommendModal`），日历与今日队列随后即可看到这两天的加练条目。

### 5.3 日历实时「今天」

- `useToday()`（`frontend/src/lib/useToday.ts`）：每 60 秒对齐系统日期，窗口重新聚焦时立即校准一次。
- `CalendarPage` 用它替代原先渲染期一次性取的 `todayYmd()`——今天高亮、逾期红点、`?date=` 是否省略都跟手。
- 跨零点：真实日期前进时失效 `study-plans` / `study-plans-day` / `review-calendar-stats` / `study-today` 缓存；若用户正停留在旧的今天，选中日自动跟随到新的一天；手动翻看其它日期时只刷新数据、不跳转。

## 6. 测试

| 自动化位置 | 覆盖 |
|---|---|
| `frontend/src/lib/sessionCurve.test.ts` | 刷题与背诵设置隔离、旧偏好迁移、队列插入与轮次边界、连对过关、次轮顺序、未判分处理、配置校验与顽固项识别 |
| `frontend/src/components/SessionCurveSettingsModal.test.tsx` | 弹窗渲染、设置重读、预设、保存、题量预估与恢复默认 |
| `frontend/src/components/SessionPlanRecommendModal.stubborn.test.tsx`（4 用例） | 加练卡片默认勾选、提交明天+后天两组并去重并入 enroll 全集、取消勾选后禁止提交、无顽固项不渲染 |
| `frontend/src/pages/knowledge/KnowledgeMemorizeSession.test.tsx`（3 用例） | 首次评分提交、判定翻转才补交（`forceAdvance`）、多轮重复同判定不再提交 |
| `frontend/src/lib/useToday.test.tsx`（2 用例） | 轮询跨零点变更日期、窗口聚焦立即校准 |
| `frontend/src/pages/CalendarPage.midnight.test.tsx`（3 用例） | 打开时高亮今天并加载其队列、跨零点选中日跟随并重新拉数、手动选中其他日期时不被跳转 |
| `frontend/src/pages/BankPage.workspace.test.tsx` BNK-16/16b | 开始练习跳转：无勾选仅 bankId；有勾选携带 questionIds+from=bank |
| `frontend/src/lib/practiceProgress.test.ts` | 刷题 / 背题 / 背知识点进行中进度快照的写入、恢复、损坏容错与清除 |
| `frontend/src/pages/QuizPage.test.tsx` | 筛选范围全选和取消、曲线设置、分轮答题卡与跳转、逐次标红、跨天评分、重启续答和重新开始、定向任务与常规进度隔离 |

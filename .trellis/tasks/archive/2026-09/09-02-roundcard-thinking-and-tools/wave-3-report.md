# 波 3 收工 · 工具摘要纯函数

分支 `tap-fe-w3-toolsummary`。

## 基线

派工单给的基线 `3a5a4ab1c2fb71cad9d089746230e38a53e47dba`
（`plan(task): PRD §1.3 引的是死路——改引流式路，波 1–5 放行`）。动手前
`git log --oneline -1` 确认停在这个 sha 上，工作树干净，之后没有再动过基线。

## 交付

| 文件 | 说明 |
| --- | --- |
| `frontend/src/agent/toolSummary.ts` | 新增。`toolSummary(name, args, lookupChapterName) => string \| null` |
| `frontend/src/agent/toolSummary.test.ts` | 新增。15 条 |

`rounds.ts`、`CollabThread.tsx`、`contract.ts` 一个字没动
（`git log 3a5a4ab..HEAD --name-only` 只列这两个新文件）。模块不 import 任何东西，
不依赖 React。原始 args/result 的 `<pre>`（波 4 / C-U1）没碰。

句式表照 `prd.md` §3 逐条落，没改没加。`read_chapter` 的 0 起半开 → 1 起闭区间
换算只在 `readChapterSummary` 里做了一次（`design.md` §5）。`{章节名}` 由调用方
传 `lookupChapterName` 进来，换不到原样显示 id。

## 判据 5 · 工具摘要不是 JSON

**处置：绿。** commit `f956cdc`。

`read_chapter` 那次调用出 `读取 第三章 第 6–105 段`，摘要里不出现
`paragraph_start` / `paragraph_end` / `chapter_id` / `{`。表里四行各一条测试
（两端 null / 都有 / 只有 start / 只有 end），另加一条把两种写法的**段落集合**
对起来的：首段 `= s + 1`、末段 `= e`、段数 `= e - s`。

### 证伪 A · 摘要改回 `JSON.stringify(args)` → 红 9 条

把 `readChapterSummary` 首行改成 `return JSON.stringify(args);`：

```
FAIL  src/agent/toolSummary.test.ts > 工具摘要 · 判据 5 · 摘要不是 JSON > read_chapter 那次调用出的是句子，不出现 `paragraph_start`
AssertionError: expected '{"chapter_id":"c1","paragraph_start":…' not to contain 'paragraph_start'
Expected: "paragraph_start"
Received: "{"chapter_id":"c1","paragraph_start":5,"paragraph_end":105}"
 ❯ src/agent/toolSummary.test.ts:112:25
```

`Tests  9 failed | 6 passed (15)`。

第一次跑这条证伪时，红的是同一个 `it` 里的 `toBe` 那一行，说的是字符串不相等，
不是判据 5 那句话本身。把「不出现 args 字段名」的断言提到 `toBe` 前面重跑，红的
才是上面这一行。**测的是不是那件事，看红出来的原文，不看它红没红。**

### 证伪 B · `${start + 1}` 改成 `${start}` → 红 5 条

```
FAIL  … > start=s, end=e —— `第 {s+1}–{e} 段`
AssertionError: expected '读取 第三章 第 5–105 段' to be '读取 第三章 第 6–105 段'
 ❯ src/agent/toolSummary.test.ts:30:7

FAIL  … > start=s, end=null —— `第 {s+1} 段起`
AssertionError: expected '读取 第三章 第 5 段起' to be '读取 第三章 第 6 段起'
 ❯ src/agent/toolSummary.test.ts:40:7

FAIL  … > 两种写法覆盖的是同一批段落 —— 印错就是把这组段落说成另一组
AssertionError: expected 5 to be 6
 ❯ src/agent/toolSummary.test.ts:66:19

FAIL  … > 章节名换不到就原样显示 id —— 不留空、不写「未知章节」
AssertionError: expected '读取 01J8ZC 第 5–105 段' to be '读取 01J8ZC 第 6–105 段'
 ❯ src/agent/toolSummary.test.ts:90:7

FAIL  … > read_chapter 那次调用出的是句子，不出现 `paragraph_start`
AssertionError: expected '读取 第三章 第 5–105 段' to be '读取 第三章 第 6–105 段'
 ❯ src/agent/toolSummary.test.ts:116:21
```

`Tests  5 failed | 10 passed (15)`。上面这份行号是在**最终提交的**测试文件上
重跑一次抓的（第一次跑证伪 B 在断言重排之前，那次最后一条报的是 `:110`）。

三次证伪都用 `cp` 从 scratchpad 的备份还原，全程没有 `git checkout <文件>`。

## 判据 6 · 未登记的工具不编话

**处置：绿。** commit `75d7f66`。

未登记的工具名 → `null`；`args` 不是 dict（`null` / `undefined` / 字符串 / 数字 /
布尔 / 数组 / 空数组）→ `null`；都不抛异常。另有一条钉「认不出来时连
`lookupChapterName` 都不调用」——没有半句话要填，就没有理由去查章节名。

### 证伪 C · 给未登记分支加一句兜底 → 红 2 条

`default:` 那一支从 `return null;` 改成 `return "调用了工具";`：

```
FAIL  src/agent/toolSummary.test.ts > 工具摘要 · 判据 6 · 未登记的工具不编话 > 未登记的工具名返回 null，不抛异常
AssertionError: expected '调用了工具' to be null
 ❯ src/agent/toolSummary.test.ts:157:67

FAIL  src/agent/toolSummary.test.ts > 工具摘要 · 判据 6 · 未登记的工具不编话 > 认不出来时连章节名都不去查 —— 没有半句话要填
AssertionError: expected '调用了工具' to be null
 ❯ src/agent/toolSummary.test.ts:176:74
```

`Tests  2 failed | 13 passed (15)`。加了兜底测试就红，判据 6 测的是「不许兜底」
这件事本身，不是「有一条关于未登记工具的断言」。

> 提醒评审：`toolSummary.ts:8` 的注释里出现「调用了工具」四个字，那是在解释
> **为什么不许**这么写，不是兜底文案。grep 这个串会命中它。

## 表外的四处判断（表没写，我按「留空而不是编」定的）

句式表只写了 args 良构时说什么。args 里字段坏掉时表没写，这四处我一律返回
`null`（只显示工具名），理由是同一条：后半句空着和编一句话一样是假装知道。

1. 句式里要原样填的字段缺了、不是字符串、或是空串（`keyword` / `chapter_id` /
   `title_or_id` / `id_or_keyword`）→ `null`。`读取设定卡 · ` 后面空着不是一句话。
2. `paragraph_start` / `paragraph_end` 不是非负整数 → `null`。印一个
   `第 0 段` 这种不存在的段号，比不印更糟。
3. `chapter_ids` 既不是 `null`/`undefined` 也不是数组 → `null`（数不出 `{n}`）；
   是空数组则走「空」那一支，与 `null` 同句。
4. `lookupChapterName` 返回空串按「换不到」处理，落到原样显示 id——空串就是留空，
   而 `design.md` §4.3 写的是不留空。

**这四条如果作者另有主张，改的是这一段和对应测试，不是句式表。**

## 调用方要知道的一件事（波 4）

`ToolTrace.args`（`rounds.ts:34`）存的是**原样 JSON 文本**，不是 dict。
`toolSummary` 收的是**解析之后**的东西，所以波 4 在组件里要先 `JSON.parse`
再递进来；解不开就直接把解析结果（或 `undefined`）递进来，照样走 `null` 那一支，
不必在组件里另写分支。这一条写在 `toolSummary.ts` 的文件头注释里。

## 验证

`npm run verify`（`api:check && typecheck && test:run && build`）：

```
Test Files  41 passed (41)
     Tests  930 passed (930)
✓ built in 1.92s
EXIT=0
```

这棵新建的 worktree 没有 `frontend/node_modules`，先跑了 `npm ci`（exit 0）。

**第一次全量 verify 是红的，11 failed / 916 passed，要说明一下**：红的全落在
`src/agent/margin-panel.test.tsx` 与 `src/variants/*.test.tsx`，症状是
`Test timed out in 5000ms` 和 `Unable to find an accessible element with the
role "complementary"`，一条都不在我动过的文件里。把那 7 个文件单独跑：
`286 passed`，全绿；复跑全量：`927 passed`，全绿。判断是满负载并跑时 jsdom
组件测试撞上 5s 默认超时的抖动，不是这一波引入的。**这批测试对并发敏感，
后面几波看到同一批红，先单跑再下结论。**

## 提交

| commit | 内容 | `git cat-file -e` |
| --- | --- | --- |
| `f956cdc` | 判据 5 · 模块 + read_chapter 四种情况 + 句式表 | 过 |
| `75d7f66` | 判据 6 · 未登记的工具不编话 | 过 |

两条都是跑绿一条判据提交一次，没有攒。`git status --short` 无输出，工作树干净。
`HEAD = 75d7f6600f73b6e8e94b9fe1808c4ab7da441fbe`。

没有合过 `main`，历史是基线 + 这两个 commit。

**并进 `two-roots-integration` 的情况**：`git merge-tree --write-tree HEAD
two-roots-integration` 报一处冲突，在 `frontend/src/test-setup.ts`。
**这处冲突基线上就有**——拿 `3a5a4ab` 对同一个分支跑，冲突文件和三个 blob 完全
一样。我这两个 commit 只碰了两个新文件，没有引入新冲突。

## 没做的

派工单范围内没有留项。

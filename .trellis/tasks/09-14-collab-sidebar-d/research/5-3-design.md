# ⑤-3 设计稿 ·「发问那一刻接着哪条对话」的规则 + 设置里两项

> 只写设计，不写代码。行号：前端一律按主检出 `collab-sidebar-d` 的 `f9ca8e6`；后端与
> `schema.ts` 按游离提交 `064e2b5`（它还不在任何分支上，用 `git show 064e2b5:<路径>` 读）。
> 凡我自己核过的地方写「核过」，凡我没跑起来只读代码得出的写「读代码得出」。

作者 ⑤（2026-09-16）：「现在我决定取消协作的chat与章的绑定关系。……侧边协作栏同步删除按照章
来排序的界面，删除排序选择器，现在只按时间。」排序那一半已经做完（B9-3 `f9ca8e6`）。这一单做
的是另一半：**一条对话不再属于任何章之后，作者按下「发送」的那一刻，这句话进哪条对话。**

---

## 0. 先说三件会决定整篇形状的事实

这三件都是我读代码核过的，不是推断，后面每一节都压在它们上面。

### 0.1 选区在哪一章 ≡ 焦点章，代码里是同一个值

`ManuscriptSelection`（`frontend/src/types.ts:238`）只有四个字段，**没有章 id**：

```ts
export type ManuscriptSelection = {
  from: number;   // 当前这一章的 UTF-16 下标
  to: number;
  text: string;   // 光标（不是选段）时是空串
  paragraphIndex: number;
};
```

它怎么变成「哪一章的选区」：`useContextList`（`VariantAWrite.tsx:2759-2799`）拿
`quotedText(chapterText, selection)` 取字，`chapterText` 来自 `useChapter()`，也就是
`session.chapterId` 那一章；再把结果喂给 `buildContextList(work, { at: { chapterId, beatId },
selection }, …)`。清单里那一条「当前选区」的标题由 `selectionSection`（`contextList.ts:503-533`）
用 `chapterLabel(work, chapter.id)` 印出来，而那个 `chapter` 就是 `focus.at.chapterId`。

**结论：选区所在章不是独立存在的一份数据，它是焦点章本身。** 选区不可能跨章，也不可能落在
焦点章之外——不是因为有谁校验过，而是因为它只在焦点章里被解释。

`types.ts:238` 上那段注释还明说了一件相关的事，得一起记住：

> `from` / `to` 是**当前这一章**的 UTF-16 下标，跨章不成立。今天换章不清它……真要治，治的
> 地方是「换章时连着清掉」，不是这里；那是另一张单子，今天没有判据咬着。

所以换章之后那个 `selection` 是一份**陈的下标**，会被拿去切新章的正文。这是已知的、今天没治
的毛病，这一单**不治它**（不在范围内），但下面的规则因此**一个字都不许读 `selection`**——
读它等于把这个陈掉的东西接进一条新的判定路。规则只读焦点章。

这条同时把作者追认的第 2 点（「上一条 chat 没有选区时，按那一轮的焦点章判断」）变成了一句
恒成立的话：**没有「选区所在章」和「焦点章」分岔的情况，规则永远只需要那一轮的焦点章。**

### 0.2 「上一轮的章」现在真的存得住了，但前端还没在收

**每一轮的焦点，库里早就在存了 —— 不是 ⑤-2 加的。** `round.focus_json` 这一列、`_connect()`
里那句幂等迁移、`save_round` 每一轮各写各的，三样都是 `5653a81`（08-28，`fix(backend): harden
agent conversation boundaries`）加的，在 `f9ca8e6` 上原样活着。核过：

- `backend/collab.py:30-31` 的 `ALTER TABLE round ADD COLUMN focus_json TEXT NOT NULL DEFAULT '{}'`；
- `backend/collab.py:260` 那条 `INSERT INTO round(id,thread_id,created_at,user_message,messages_json,focus_json)`；
- `git log -S` 查这三处（列、迁移、INSERT），**全部指向 `5653a81`**。

`064e2b5` 在这件事上加的只有**读**（核过 `git diff f9ca8e6 064e2b5 -- backend/collab.py`）：

- `load_thread` 的 `SELECT` 带上了 `focus_json`，每一轮的投影里多一个 `"focus"`；
- `AgentRound`（`064e2b5:backend/app.py:417`）有了 `focus: dict[str, Any]` 和 `created_at`；
- 服务端**不再锁**「同一条对话不许换焦点」——`validate_thread_focus` 整个删了，`save_round`
  里那道事务级防守也删了，没有 409 了。

前端这一侧**还没接**：`parseStoredThread`（`rounds.ts:492-545`）从每一轮里挑的是
`id / createdAt / userMessage / contextText / assistantText / assistantTextUnavailable /
toolCalls / segments`，**没有 `focus`**；`Round` 类型（`rounds.ts:85-128`）也没有这一格。
本次会话里发生的轮次走 `buildRounds(messages, sentContexts.current, sentAt.current)`，按发送
顺序配回清单原文和时刻，**没有一份平行的「那一轮发的是哪个焦点」**。

所以这一单要补的第一根线是：**让每一轮都知道自己是哪一章的**，两头各补一段（§7.4）。

### 0.3 「换一条对话」会把 runtime 连同输入框里的字一起卸掉

`CollabThread`（`CollabThread.tsx:296-305`）是按 `threadId` 挂 `key` 的：

```tsx
<PinnedThread key={props.threadId} … />
```

换一条 = 换 key = `PinnedThread` 整个重挂，`draft`（输入框里的字，`:341`）、runtime、
`sentAt` / `sentContexts` 全部清零。而**发消息的唯一口子 `runtime.thread.append` 就在
`PinnedThread` 里边**（裁决 Q3：不许把 runtime 提出来）。

于是「判定结果是新开一条」这件事有一个结构上的麻烦：**要先换条再发，可是一换条，要发的那句
话就没了。**

仓库里已经有一条为这件事修好的路：`pendingAsk`。`session.pendingAsk`（`session.tsx:179`，
类型 `PendingAskTarget = {threadId, text, requestId}`，`types.ts:215`）就是「话对着**哪一条**
拟的 + 话本身」，`PinnedThread` 里那个 effect（`CollabThread.tsx:601-620`）只在
`pendingAsk.threadId === threadId` 时才发，发完叫上层清掉；**没发出去还会落回输入框**：

```ts
void Promise.resolve(result).then((sent) => {
  if (sent || !alive.current) return;
  setDraft((current) => (current.trim() === "" ? ask.text : `${current}\n${ask.text}`));
});
```

**所以「新开一条」不自己造轮子，走 `pendingAsk`**：钉上新的一条 → `askAgainAt({threadId: 新
id, text})` → 新的 `PinnedThread` 挂起来 → 它自己的 effect 把话发出去。这条路已经被
StrictMode 双跑、跨挂载重发两件事各自钉过守卫（`CollabThread.test.tsx`），不用重验一遍。

---

## 1. 状态

### 1.1 今天是什么形状

| 作者眼里 | 代码里 |
|---|---|
| 在某条对话里 | `view.kind === "live"` 且 `activeThreadFor(session.threadPin, 章 id) !== null` |
| 在新对话 | 同上，只是这一条 `roundCount === 0`（`conversation.roundCount`，由 `onConversationState` 报上来） |
| 在历史列表 | `view.kind === "index"` |
| 看某条只读的 | `view.kind === "thread"` —— **作者 2026-09-16 定了「去掉吧」，整层拿掉，见 §12** |
| 还在认接哪条 | `threadPin` 认不出这一章 → `threadId === null`，`CollabThread:287` 画「正在认这一章接着哪一条对话…」 |

`PaneView`（`CollabPane.tsx:34-37`）是那三种视图；`ThreadPin`（`activeThread.ts:30`）是
`{chapterId, threadId}`，住在 `session.threadPin`（`session.tsx:234, 1152`）。

「钉子只管一次到访」是今天的核心规矩（`activeThread.ts:24-28`）：钉的章和眼下这一章对不上，
`activeThreadFor` 就回 `null`，`useResolveThreadPin` 重新去目录里认一条——认的规矩是
`resolveThreadId`（`:77-83`）：目录里**这一章**最后说过话的那条，一条都没有就是
`threadIdForFocus(focus)`。

### 1.2 ⑤ 之后变成什么

**钉子不再带章。**

```ts
export type ThreadPin = { readonly threadId: string };
```

配套地：

- `activeThreadFor(pin, chapterId)` → 收窄成读一格，调用点直接 `session.threadPin?.threadId ?? null`。
- **`useResolveThreadPin` 和 `resolveThreadId` 整个删掉。** 作者 2026-09-16 定了「重开停在历史
  列表上，你自己点」——没有「自动认一条」这回事了，那两个函数存在的唯一理由就是它。
  （第一轮里「重开后按 `list.threads[0]` 自动钉」那一套**作废**。）

> ~~**开页那一下仍然会钉一条，但钉的是一条空的。** 输入框长在 `PinnedThread` 里边
> （`CollabThread:287` 没有 threadId 时那一支**没有输入框**），而作者 09-11 定的是「底栏总是
> 出现」，⑤ 规则 1 又要求在目录上发得出话。所以开页时 mint 一条空的钉上、**视图停在目录**：
> 「什么都没钉」在屏幕上成立（停在目录、第一句开新的一条），在代码里则是「钉着一条还没落库
> 的空对话」——正是 `CollabHistory.tsx:505-515` 那一行「当前」当初（B8-3）就是为这种情况补的。
> 要把这一条也去掉，得先把输入框从 `PinnedThread` 里搬出来，那是另一张单子。~~
>
> **2026-09-17（⑤-3d）作废。** 上面那句「在屏幕上成立」不成立——作者当天就看见了它：开页之后
> 「历史」列表里「今天」底下多了一行「当前无协作记录 · 0 轮 · 当前 · 刚刚」。他问是不是启动时
> 建了一条对话，然后定：
>
> > 「这一个空对话就不应该出现。它的创建应该推迟到出现用户发问之后。在用户发问时，按照逻辑，
> > 如果需要创建再进行创建。」
>
> 「＋ 新对话」照同一个原则（作者答「同意」）。**改成的样子**：`session.threadPin` 只说「哪一条
> **已经建起来**」，开页与「＋ 新对话」都不钉；那条还没建的新对话跑在 `CollabTab` 手上一枚
> **不进会话**的临时 id 上（输入框、「上下文」卡因此照常在），作者的第一句真的发出去那一刻才
> 钉上 = 才建。**不必先把输入框从 `PinnedThread` 里搬出来**——上面那句话把「有没有 id 可跑」和
> 「这条对话存不存在」当成了一件事，分开就够了。

  > `threadIdForFocus` 留着**不是**章绑定的残留，它只是一个稳定的不透明串——空作品里总得有
  > 一个 id 才能发第一句。`activeThread.ts:59` 那句「哪一章从目录里的 `focus` 认，不从 id 里
  > 认」今天照样成立，旧形状的 id（`chapter:<id>`、`chapter:<id>~<ULID>`）因此照样读得回、
  > 接得上。这一点**一个字都不改**。

于是状态表变成：

**视图只剩两种**（`PaneView` 去掉 `{kind:"thread"}`，见 §12）：

| 作者眼里 | 代码里 | 规则怎么看它 |
|---|---|---|
| 在某条对话里 | `view.kind === "live"`，pin 有 id，且这一条 `roundCount > 0` | **处于某对话** → 走第 2/3/4 条规则 |
| 在新对话 | `view.kind === "live"`，pin 有 id，`roundCount === 0` | **不处于某对话** → 就在这一条里说（它本来就是空的，不用再 mint） |
| 在历史列表 | `view.kind === "index"` | **不处于某对话** → 开一条新的（⑤ 原话） |

`inThread = view.kind === "live" && roundCount > 0`。**注意第三行盖过第一行**：进了一条旧对话
（`roundCount > 0`）之后再点「‹ 历史」回目录，此刻按「不在任何具体对话」算，下一句开新的一条
——这正是 ⑤ 那句「在历史列表（不在任何具体对话）中」的字面意思。

「在新对话」和「在某条对话里」的判据是 **`roundCount`**，不是「id 是不是刚 mint 的」——刚点
过「＋ 新对话」和「打开一本一句没说过的书」在作者眼里是同一件事，在服务端也是同一件事（一条
对话在库里「有」是从它第一轮落库开始的，`activeThread.ts:26-28`）。

### 1.3 切章、重开作品、重开页面各停在哪

- **切章**：什么都不动。这是 ⑤ 的全部要点——钉子不再看章，`useResolveThreadPin` 也不再因为
  换章而重跑。今天换一次章就换一条对话，之后换章只是换焦点。
  **规则在发问那一刻判，不在切章那一刻判**（作者追认第 4 点）。
- **重开页面 / 重开作品**：**停在目录上**（`view` 的初值从 `{kind:"live"}` 改成
  `{kind:"index"}`），不自动认任何一条旧对话——作者 2026-09-16：「停在历史列表上，你自己点。」
  `threadPin` 本来就随页面没（React state，`session.tsx:1152`；核过：全仓没有一处把它写进磁盘
  或 `localStorage`），所以不用另外清什么，**要删的是那条自动认的路**（`useResolveThreadPin`）。
  ~~开页时 mint 一条空的钉上，理由见 §1.2 那段引文。~~ **⑤-3d（2026-09-17）：开页什么都不钉**
  ——作者「这一个空对话就不应该出现」，见 §1.2 那段引文底下补的话。
  还要记着 **`chapterId` 重开之后是 `work.chapters[0].id`**（`initialSelection`，
  `session.tsx:1086-1108`）——不是作者上次停的那一章；不过这件事在「重开停在目录」之后已经
  无害了：第一句本来就开新的一条，不跟任何旧轮次比章。

---

## 2. 判定函数

放在 `frontend/src/agent/continuation.ts`，**一条 React 都不含**——同 `settings/panel.ts` 头上
那句话的理由：「界面点得动、判断验不动」。

```ts
/** 这一问进哪儿。 */
export type AskContinuation = "continue" | "new" | "ask";

/** 作者在设置里定的那两项。 */
export type ContinuationSettings = {
  /** 超时分钟数，≥ 0 的整数。 */
  readonly timeoutMinutes: number;
  /** 跨章且超过超时时间时，直接新开（true）还是弹框问（false）。 */
  readonly newThreadOnCrossChapterTimeout: boolean;
};

export type AskSituation = {
  /**
   * 此刻在不在**某条具体对话**里。`false` = 在一条还没说过话的新对话里，或者在历史列表上。
   * 判据是 §1.2 那张表，不是「pin 有没有值」。
   */
  readonly inThread: boolean;
  /** 这条对话**上一轮**的焦点章；`null` = 那一轮没记下焦点（旧包、迁移默认值 `{}`）。 */
  readonly lastChapterId: string | null;
  /** 这条对话上一轮是什么时候（ISO 串）；`null` = 不知道。 */
  readonly lastAskedAt: string | null;
  /** 这一问落在哪一章；`null` = 眼下没有焦点章。 */
  readonly chapterId: string | null;
  /** 现在几点。**由调用方给**，这一层不读时钟——不然它就测不动了。 */
  readonly now: Date;
  readonly settings: ContinuationSettings;
};

export function continuationFor(situation: AskSituation): AskContinuation;
```

### 2.1 全部分支

| # | `inThread` | 上一轮的章 vs 这一问的章 | 距上一轮 | 开关 | 结果 | 出处 |
|---|---|---|---|---|---|---|
| 1 | `false` | — | — | — | `new` | 「在一个新对话或者在历史列表……则在新对话/创建新对话进行」 |
| 2 | `true` | 同章 | — | — | `continue` | 「上一条chat的选区也在本章，则继续使用该对话」 |
| 3 | `true` | 跨章 | **<** 超时 | — | `continue` | 「两条对话之间小于超时时间……则继续使用本对话」 |
| 4 | `true` | 跨章 | ≥ 超时 | 开 | `new` | 追认第 1 点：「开 = 直接新开」 |
| 5 | `true` | 跨章 | ≥ 超时 | 关 | `ask` | 「弹出对话框询问本次是继续在当前对话还是创建新对话」 |

第 1 条的 `new` 有两种落地，界面上不一样、代码里是一件事：**在新对话** = 就用手上这一条（它
本来就是空的，不用再 mint 一个）；**在历史列表** = 真的 mint 一条新的。判定层只说 `new`，
「手上这条已经是空的就别再换一条」是调用层的事（§4），因为只有调用层知道 `roundCount`。

> **这一条替掉 D69 在「话进哪一条」上的去向。** D69（`design.md:416`）里写着「在目录或只读
> 那一条里从输入框发一句……回到正在说的那一条，停在新的那一轮」，`prd.md:62` 是它那条**还没
> 勾过**的验收项。核过：D69 标的是「**B8 新增**」，理由栏是我们自己的话，里面引的作者原话只
> 有 09-11「底栏总是出现」一句——**没有作者定过「在目录上发一句要进正在说的那一条」**。⑤ 的
> 原话（「在历史列表（不在任何具体对话）中，则……创建新对话」）因此直接生效。
>
> D69 剩下的那一半**照旧**：发完回到正在说的那一条、停在新的那一轮（`onComposerSend`，
> `VariantAWrite.tsx:1795-1801`）——只是「正在说的那一条」从此是刚开的那条新的。D69 里
> 「只读那一条」那一半随 §12 一起没了。已在 `design.md` D69、`prd.md:62` 上划线留痕。

### 2.2 边界，逐条写死

| 边界 | 定成什么 | 为什么 |
|---|---|---|
| **距上一轮恰好等于超时** | 算**超时**（走第 4/5 条） | 作者的话是「小于超时时间……则继续使用本对话」。比较写成 `elapsed < timeoutMs → continue`，`>=` 落到超时支。写成 `<=` 就是把作者那句「小于」读成「不大于」。 |
| **超时为 0** | 任何跨章都算超时 | `elapsed >= 0` 恒真。这是一个**有意义**的设置：「跨章就一定换对话」。这条是下面 §8 主张下限取 `ge=0` 而不是 `ge=1` 的全部理由。 |
| **上一轮没有章**（`lastChapterId === null`） | 当作**同章** → `continue` | 判不出「是不是跨章」不该升级成一次打断。这一支真实存在，但比看上去窄：`focus_json` 是 `5653a81`（08-28）加的，那句 `ALTER TABLE` 给**它之前**已经落库的老轮次填的是 `'{}'`，认出来就是 `null`（认法见 `transport.ts:260-263`）；08-28 之后落的每一轮都带着真焦点。所以真正走到这里的，只有 08-28 之前那些老对话被接着说的那一下——而那一刻**不打断**是对的。 |
| **这一问没有章**（`chapterId === null`） | 当作**同章** → `continue` | 同上。另外这一支今天走不到：`CollabThread:280` 在 `focus === null` 时画的是「还没有落在哪一章上」，连输入框都没有。写死它是为了这个纯函数**在它自己的定义域上是全的**，不是为了某个现有路径。 |
| **上一轮的时刻在未来**（`lastAskedAt > now`） | `elapsed` 为负 → `< 超时` → `continue`。**不取绝对值。** | 负的间隔是时钟跳变 / 时区问题，不是「很久以前」。取绝对值会把一次时钟回拨读成「隔了很久」，凭空新开一条。 |
| **上一轮的时刻读不出来**（`lastAskedAt === null` 或 `NaN`） | 当作**没超时** → 跨章也 `continue` | 同「不打断」。`relativeTime`（`collabOutcome.ts:239`）遇到坏串回 `null`，这一侧的写法要和它一致：`Number.isNaN(at.getTime())` 就当没有。 |
| **设置读不回来** | 用 `DEFAULT_CONTINUATION_SETTINGS = { timeoutMinutes: 30, newThreadOnCrossChapterTimeout: true }` | 和后端 `backend/settings.py` 的 `DEFAULT_COLLAB_NEW_THREAD_TIMEOUT_MINUTES = 30` / `…ON_CROSS_CHAPTER_TIMEOUT = True` 是同两个数。前端读不到 Python，所以**两侧各钉一条测试**（§10），不是靠一句注释对齐。 |
| **设置里是坏值**（负数、小数、非数） | 读取侧夹一道：`Number.isInteger(n) && n >= 0 ? n : 30` | 后端今天存 −5 也回 200、读回 −5（CONTROL 实测）。§8 在写入侧补 `ge=0`、在读取侧补兜底，但**前端这一道照样要有**：作者的配置文件是他自己能编辑的一个 JSON。 |

---

## 3. 「上一条 chat 的选区在哪一章」从哪来

**结论：不从选区来，从那一轮的焦点章来；而这两者在代码里本来就是同一个值。** 依据是 §0.1
（`ManuscriptSelection` 没有章、只在焦点章里被解释；`selectionSection` 的标题直接印
`focus.at.chapterId` 的章名）。

所以这一节真正要回答的是：**那一轮的焦点章，发问那一刻从哪儿取得到。** 两种轮次两条路：

### 3.1 库里读回来的轮次

`GET /agent/threads/{id}` 的每一轮现在带 `focus`（`064e2b5` 的 `AgentRound.focus`，
`collab.py:192`）。`ResponseModel` 的 alias 生成器（`backend/response_models.py:9-18`，核过）
把 `created_at` 发成 `createdAt`，而 `focus` 本来就是一个词，发出去还是 `focus`。

要补：`Round` 加一格，`parseStoredThread` 挑这个键。认法照 `parseThreadList`
（`transport.ts:255-263`）那一套，**不另写第二套**：

```ts
const focusRow = typeof focus === "object" && focus !== null ? focus : {};
const chapterId = focusRow.kind === "chapter" && typeof focusRow.id === "string" ? focusRow.id : null;
```

认不出 → `null`，落到 §2.2「上一轮没有章」那一支。

### 3.2 本次会话里发生的轮次

走 `buildRounds(messages, sentContexts.current, sentAt.current)`（`CollabThread.tsx:623`）。
再加一条平行的 ref `sentFocus.current: (string | null)[]`，在 `send` 的 `deliver()` 里和
`sentAt` 同一拍压进去（`CollabThread.tsx:498-503`）：

```ts
sentContexts.current = [...sentContexts.current, params.current.contextText];
sentAt.current       = [...sentAt.current, new Date().toISOString()];
sentFocus.current    = [...sentFocus.current, params.current.focus.id];   // 新增
```

`params` 是那个活引用（`transport.ts:51`，「调用方改它，下一次请求就用新的」），所以这里取到
的是**这一轮真的发出去的那个焦点**，不是渲染时顺手抄的一份。`buildRounds` 按位置配回，和
`createdAt` 一模一样的办法（`rounds.ts:324-342`：少于轮数时多出来的那些是 `null`）。

### 3.3 发问那一刻怎么读到「上一轮」

`rounds = mergeRounds(storedRounds, liveRounds)`（`CollabThread.tsx:627`）已经是合并好、按序
的一整条。「上一轮」= `rounds[rounds.length - 1]`。

**失败的那一轮算数。** 定义是「屏幕上最后那一轮」，不是「最后一轮说成了的」。拿代码说话：

- `deliver()`（`CollabThread.tsx:498-503`）把 `sentContexts` / `sentAt`（以及 §3.2 要加的
  `sentFocus`）压进去**在 `runtime.thread.append(text)` 之前**。所以一轮就算之后失败了，它的
  时刻和焦点也已经记在那个位置上了。
- `buildRounds`（`rounds.ts:349-355`）一见 `role === "user"` 的消息就 `close()` 上一轮、开一轮
  新的。失败不会把那条 user 消息拿走，所以它照样是 `rounds` 里的一条，带着 `question`、带着
  按位置配回的 `createdAt` / `chapterId`；只是 `segments` 是空的，于是 `answer` 是空串、
  `answerUnavailable` 是 `false`、`running` 是 `false`。
- 这一点有现成的守卫钉着（核过）：`CollabThread.test.tsx:1240`「失败挂在最后那一轮上」断言
  「无响应」挂在 `data-round-index="1"` 那一篇上，**而那一篇里问句还在**
  （`within(failed).getByText("那程录事呢？")`）。`CollabThread.tsx:678` 那段注释也明说了：
  「新起一轮，失败那一轮**原样留着**」。

**为什么这么定**：作者那一刻确实在那一章问了一句话，模型没答上来不改变这件事；规则问的是
「这还是不是同一件事」，不是「上次成功了没有」。反过来定（跳过失败轮去找上一条成功的）要让
发问这条路去读 `roundFailure`（`CollabThread.tsx:679`）——那是另一份状态，而且会让「重试」
和「重新问一遍」在规则眼里变成两件事。

**一处已知的不连续，认了**：失败那一轮**不落库**（`save_round` 只在服务端跑成之后才执行），
所以重开之后它就没了，「上一轮」会变成再往前那一条成功的。后果只有一个方向——间隔算得更长、
更容易开新的一条，不会反过来把两件事错并成一条。不值得为它再存一份东西。

`send` 是 `useCallback(…, [onFlushWrites, runtime])`，而 `rounds` 每次渲染都换——所以经一个
**ref**：`lastRoundRef.current = rounds[rounds.length - 1] ?? null`，每次渲染赋值。这和
`VariantAWrite.tsx:1492-1497`（`listRef` / `chapterIdRef` / `noteContextSentRef`）是同一个手法、
同一条理由。

> **为什么不另起一格 `session.lastAsk` 记「上次在哪一章问的、几点」。** 那是第二份真相：它得
> 自己处理重开页面（读不回来）、切换对话（该跟着哪一条）、一轮失败了算不算数。而
> `rounds` 这一份本来就合并了库里和本次的、本来就跟着 `threadId` 重挂、本来就有
> `createdAt`。多一份就是多一处会漂。

---

## 4. 在哪一刻调用

### 4.1 只有一个入口：输入框那一条

`sendFromComposer`（`CollabThread.tsx:728-747`）是输入框唯一的出口，创作页浮在正文底下那一支
和侧栏里画在原地那一支用的是同一个（`:867`、`:877`）。**规则加在它里面，在 `send(text)` 之前。**

**`pendingAsk` 那一条不走规则。** 两条理由，第二条是决定性的：

1. 它是「让 agent 按新原文重出」拟出来的，话里嵌着「现在是：<那一段原文>」，**对着某一条对话
   拟的**（`VariantAWrite.tsx:2394`：`session.askAgainAt({ threadId, text })`）。把它重新路由到
   另一条，等于让 agent 照它读不到的东西作答——正是 `CollabThread.tsx:553-557` 那段注释在防的事。
2. **§4.3 的「新开」就是用 `pendingAsk` 落地的。** 规则要是也管 `pendingAsk`，那就是一个自己
   喂自己的圈。

### 4.2 返回值怎么用 —— 这一格决定了「话还在不在」

`Composer.submit`（`CollabThread.tsx:1020-1033`，核过）：

```ts
const result = onSend(trimmed);
if (result === true) { onTextChange(""); return; }   // 只有 true 才清框
if (result === false) return;                        // 字留着
void result.then((sent) => { if (sent) onTextChange(""); });
```

**「发出去了才清框」已经是现成的规矩**（145-FE 为「写入没存上就不发」改的）。承诺那一支正好
给弹框用：`sendFromComposer` 交回一个 `Promise<boolean>`，弹框期间它一直悬着，**那句话自始至
终就在输入框里**（`CollabThread` 的 `draft`，`:341`）。

于是：

| 判定 | `sendFromComposer` 做什么 | 交回 | 输入框 |
|---|---|---|---|
| `continue` | `send(text)`，原样 | `send` 的结果 | 发出去了才清 |
| `new`，而手上这条本来就是空的 | `send(text)`，原样 | 同上 | 同上 |
| `new`，要真换一条 | 交给上层：`onStartNewThread(text)`（§4.3） | **它交回来的那个 `boolean`，原样** | 它交回 `true` 才清 |
| `ask` → 作者点「继续在当前对话」 | `send(text)` | `send` 的结果 | 发出去了才清 |
| `ask` → 作者点「创建新对话」 | 同「要真换一条」 | 同上，原样交回 | 同上 |
| `ask` → **取消 / Esc / 点遮罩** | 什么都不做 | `false` | **字原样还在** |

最后一行就是本节要回答的那半句：**取消之后话还在框里**，而且不是靠谁特地把它放回去，是靠
「没兑现 `true` 就不清框」这条已经在那儿的规矩。

### 4.3 「新开」怎么在换 runtime 的同时不丢话

因为 §0.3，`sendFromComposer` 自己换不了对话。加一个 prop：

```ts
/**
 * 这一句该另起一条对话。由上层钉新的一条并把话交给它。
 *
 * **交回 `true` = 话真的被接走了**（已经在 `pendingAsk` 里，框可以清）；`false` = 没接走，
 * 这一句还在调用方手上。不传 = 没人接，规则退化成只在本条里说。
 */
onStartNewThread?: (text: string) => boolean;
```

`CollabTab`（`VariantAWrite.tsx:1445`）接：

```ts
onStartNewThread={(text) => {
  // 没有焦点章就 mint 不出 id（`newThreadId` 要一个 focus）。**交回 false，不是静默 return**：
  // 交回 true 会让 `sendFromComposer` 照样清框，而那句话哪儿都没去——作者刚打的字就没了。
  if (focus === null) return false;
  const id = newThreadId(focus);
  session.pinThread({ threadId: id });
  session.askAgainAt({ threadId: id, text });
  setView({ kind: "live" });
  land("top");
  return true;
}}
```

`sendFromComposer` 那一侧**原样交回它**，不许自己写死 `true`：

```ts
if (decision === "new" && needsAnotherThread) return onStartNewThread?.(text) ?? false;
```

> 这一格是这一节里唯一一处「看着不会出事、出事就悄无声息」的地方：`focus === null` 本来就是
> 少见的一支（`CollabThread:280` 在那种时候连输入框都不画），所以它错了也不会有人当场撞见——
> 撞见的是某一次作者打完一句话按下发送，框空了，而话没了。变异 11 守的是它旁边那半件事。

顺序要紧：先 `pinThread` 再 `askAgainAt`。两个都是同一拍里的 setState，新的
`PinnedThread` 挂起来时手上的 `pendingAsk.threadId` 已经等于它自己的 `threadId`，它那个
effect（`:601`）当拍就认得下来。`askAgainAt` 自己还会 `setSurface("write")` 和把「协作」摊开
（`session.tsx:4166-4175`），跟这一下要的正好是同一件事。

**一次只许问一句。** 弹框悬着的时候 `Composer.sendable`（`:1011`）只看
`running / waiting / text`，回车两下会开两个框。加一格 `deciding`，和 `waiting` 一样进
`sendable`；上一问还悬着又来一问时，把上一个承诺先 `settle(false)` 结掉——照
`ExistenceHost` 里 `pending.current` 那一手（`ExistenceHost.tsx:90-93`，注释写着「不然采纳链
会永远挂在半空」）。

### 4.4 这一刻**之外**不许判

作者追认第 4 点：规则在发问那一刻判，不是切章的时候判。落成两条硬约束：

- 换章的 effect 里、`useResolveThreadPin` 里、`view` 变化的 effect 里，**一个字的判定都不许有**；
- 判定函数不读时钟（`now` 是入参），所以它自己也不可能在别的时刻「自己跑起来」。

§10 的变异 5 专门守这一条。

---

## 5. 弹框

### 5.1 用现成的哪一个

仓库里的弹窗是两族（`NameDialog.tsx:13-25` 已经把这件事写清楚了），**不造第三种**：

- **长相**照 `ExistenceHost` 那个确认框（`ExistenceHost.tsx:133-166`）：`role="dialog"` +
  `aria-modal="true"` + 遮罩，`w-[420px]` 的 `rounded-2xl` 白卡，右下角两颗按钮。确认键**不是
  红的**——这一下不毁任何东西，同 `PackagePanel` 的 `SwitchConfirmDialog` 那句理由
  （`PackagePanel.tsx:119-124`）。
- **键盘**照 `NameDialog` / `SettingsModal`：Esc 关、打开时焦点搬进来、关掉时原样还给开框那处、
  Tab 圈在框里（`settings/focusTrap.ts` 那两个函数，同一份）。`ExistenceHost` 那个框**没有**
  键盘这一半，所以只照它的长相、不照它的键盘。
- **「问一句、等一个答案」那套机制**照 `ExistenceHost` 的 gate：`await new Promise<…>(settle
  => …)`，上一问没结掉先 `settle` 掉（`ExistenceHost.tsx:108-118`）。这是仓库里唯一一处已经
  做对了的「异步问作者」，照它抄。

挂在 `CollabTab` 那一层（它已经有 `focus`、`lookupChapterName`、`session`），不挂在
`PinnedThread` 里——换对话那一下 `PinnedThread` 会重挂，框会跟着没。

### 5.2 文案（只用作者屏幕上的词）

屏幕上现有的词：「接着这条说」（`CollabHistory.tsx:925,933`）、「＋ 新对话」
（`CollabPane.tsx` 抬头那颗）、「新对话」（一句没说时的抬头，`CollabPane.tsx:217`）、
「协作」「上下文」。时间用 `relativeTime`（`collabOutcome.ts:239`：「刚刚」「12 分钟前」
「3 小时前」「昨天 21:30」「5 天前」「9月1日」），章名用 `lookupChapterName`。

- 框名（`aria-label`）：`接着哪条对话`
> **按钮用字 2026-09-16 换过一次。** 上一版写的是「接着这条说」/「＋ 新对话」，可「接着这条
> 说」这个词随只读那一层一起从产品里删掉了（§12）——拿一个屏幕上已经不存在的词当按钮名，正是
> D67 要避免的事。改用**作者自己那一句**里的两个词：「继续在当前对话」「创建新对话」（⑤ 原
> 话：「询问本次是继续在当前对话还是创建新对话」）。

- 正文：`这条对话上一次说的是〈{章名}〉，{相对时间}。这一句在〈{当前章名}〉，要继续在当前对话，还是创建新对话？`
  - 章名认不出来（已删的章）时那一半写「一章已经删掉的内容」——照 `CollabHistory.tsx:154`
    的 `DELETED_CHAPTER = "已删除的章"`，用同一个常量，不另写一份。
  - 相对时间回 `null` 时（时刻读不出来）整个从句省掉，不编一个时间。这一支其实走不到——
    §2.2 里时刻读不出来就是 `continue`，根本不会弹框——但文案层不该依赖那件事。
- 左边那颗（次要，白底描边）：`继续在当前对话`
- 右边那颗（主要，深底）：`创建新对话`
- 取消没有按钮：Esc / 点遮罩。和 `NameDialog` 那族一致。

> **弹框上不加「以后都这样，别再问」的勾。** 那个开关设置里已经有了（§6），在框上再放一个入
> 口，就是同一件事的两处写法，而它们迟早会分家。（CONTROL 2026-09-16 按这条推荐定了，不再问
> 作者。）

---

## 6. 设置界面

### 6.1 放在哪一节

`SETTINGS_CATEGORIES`（`settings/panel.ts:61-64`）今天两项：「模型」「作品文件夹」。加第三项：

```ts
export type SettingsCategoryId = "model" | "works" | "collab";

export const COLLAB_CATEGORY_LABEL = "协作";

export const SETTINGS_CATEGORIES: readonly SettingsCategory[] = [
  { id: "model", label: "模型" },
  { id: "works", label: WORKS_CATEGORY_LABEL },
  { id: "collab", label: COLLAB_CATEGORY_LABEL },
];
```

`SettingsModal.tsx:147-152` 加一行 `{active === "collab" && <CollabPanel />}`。左边那列由数组
驱动，加一类就是加一条数据，不是往 JSX 里再嵌一层 if（`panel.ts:37`、`SettingsModal.tsx:148-151`
都写着这条）。

**这一节两个页面上都画**（`scope === "home"` 也画）：它跟着**人**走，不跟着书走——后端存在
用户设置里，`test_collaboration_settings_follow_the_author_not_the_book`
（`064e2b5:backend/tests/test_settings.py:185`）就是钉这件事的。所以它不进
`BOOK_BOUND_ON_HOME` 那一族。

### 6.2 面板

新文件 `frontend/src/settings/CollabPanel.tsx`，形状照 `WorksRootPanel.tsx` 整个抄一遍：
`Loading = loading | ready | failed`、`Notice = saved | failed`、说明在最上面、保存按钮在最下面
一条分隔线下、`role="status"` 那一句。

两个控件：

**用字一律照作者自己的词**：他说的是「超时时间」「超时后对跨章默认开启新的对话」。不另造说法
（同 D67 那条：用字照产品现有的，不换成我们自己的叫法）。

| 控件 | 形状 | `aria-label` / 标签 |
|---|---|---|
| 超时时间 | `<input type="number" min={0} step={1}>` | `超时时间（分钟）` |
| 跨章自动新开 | `<input type="checkbox">` | `跨章超过超时时间时，直接开新对话（不勾就先问一下）` |

标签与说明（都放进 `panel.ts`，和 `WORKS_ROOT_*` 那一族并列）：

```ts
export const COLLAB_TIMEOUT_LABEL = "超时时间（分钟）";
export const COLLAB_CROSS_CHAPTER_LABEL = "跨章超过超时时间时，直接开新对话（不勾就先问一下）";
/** 说明摆在作者动手之前，同 `WORKS_ROOT_EXPLANATION` 的位置。 */
export const COLLAB_EXPLANATION =
  "距上一句超过超时时间、这一句又换了一章时，这句话另起一条对话。";
export const COLLAB_TIMEOUT_PROBLEM = "填一个 0 或更大的整数。";
```

### 6.3 校验

判断是纯函数，放 `panel.ts`（同 `worksRootLocked`、`apiKeyForSave` 那一族）：

```ts
/** 输入框里这串字有什么毛病；`null` = 能存。空串也由它说。 */
export function collabTimeoutProblem(typed: string): string | null;
```

规矩：去掉首尾空白后必须整个是 `/^\d+$/`（**不收** `1.5`、`-5`、`1e3`、`٣`、空串）。有毛病时
保存按钮按不下去，毛病那一句摆在框底下（照 `NameDialog` 的 `showProblem`）。

> 不在这里额外设上限。后端也不设。一个填了 `999999` 的作者要的就是「基本不自动换」，那是个
> 有意义的意图，拦下来只会让他去关掉那个开关——而那两件事不一样。

### 6.4 读写失败

照 `WorksRootPanel` 的四条，一条不改：

- 读不回来 → 面板上一句「没能读到协作设置：{detail}」，控件不画（没有可编辑的东西）；
- 保存失败 → 「没能保存：{detail}」，**输入框里的字一个都不清**；
- 成功那句和失败那句去留不一样（`Notice` 是两种，不是一个字符串）——一句会自己消失的报错，
  作者回头看到的是一块空白，他会把它读成「存上了」（`WorksRootPanel.tsx:43-48`）；
- 保存成功回来的那一份原样用到屏幕上。

### 6.5 这两个值怎么到达发问那一刻

`sendFromComposer` 是一个回调，不是渲染体，**不能在那儿挂 hook**；而且判定不许等一趟网络。

照 `settings/store.ts` 再开一个模块级 store `settings/collabStore.ts`：
`useSyncExternalStore` + `ensureCollabSettings()`（没人问过才问）+ `reloadCollabSettings()`
（面板保存完调）+ 一个**非 hook 的读**：

```ts
/** 手上这一份；还没读回来 / 读砸了就是 §2.2 那两个默认值。判定路走这一条。 */
export function currentContinuationSettings(): ContinuationSettings;
```

`store.ts:98-110` 那段话一字不差地也管这一个：**没有定时器、没有 `focus`/`visibilitychange`
监听、没有轮询**——新的一份是被人写进来的，不是被人反复问出来的。

`test-setup.ts:248-254` 那个 `beforeEach` 里加一句 `resetCollabSettingsStore()`
（`resetModelSettingsStore()` 旁边），理由同那边的注释：模块级的东西活得比一个测试长，不清，
第二个测试拿到的是上一个测试的设置，**那种绿是假的**。

---

## 7. 要拆掉 / 改掉的章绑定

行号按主检出 `f9ca8e6`。**每一处都核过**。

### 7.1 钉子本身

| 位置 | 今天 | 改成 |
|---|---|---|
| `agent/activeThread.ts:30` | `ThreadPin = {chapterId, threadId}` | `{threadId}` |
| `agent/activeThread.ts:38-41` | `activeThreadFor(pin, chapterId)` 比章 | 删掉这个函数，调用点直接读 `pin?.threadId ?? null`。**或者**留一个 `activeThread(pin)` 一格取值——我推荐**删掉**：它存在的全部理由是「比法别写两遍」，不比了就没有理由了 |
| `agent/activeThread.ts:77-83` | `resolveThreadId(list, focus)` 按章筛 | **整个删掉**（连同它那三条测试，`activeThread.test.ts:41-62`）——重开不再自动认一条 |
| `agent/activeThread.ts:96-113` | `useResolveThreadPin` | **整个删掉**；`VariantAWrite.tsx:1468` 那次调用一起删 |
| `agent/activeThread.ts:4` | 还 import 着 `loadThreadList` / `ThreadList` | 跟着删（目录那一份只有 `CollabHistory` 在读了） |
| `session.tsx:1157-1161` | `pinThreadIfUnpinned` 比 `held.chapterId === pin.chapterId` | 「已经钉了就不盖」：`held !== null ? held : pin` |
| `session.tsx:228-234` | `threadPin` 那段注释 | 见 §9 |

### 7.2 两个调用点

| 位置 | 今天 | 改成 |
|---|---|---|
| `variants/VariantAWrite.tsx:1467-1468` | `activeThreadFor(session.threadPin, focus?.id ?? null)` + `useResolveThreadPin(…)` | `session.threadPin?.threadId ?? null`；`useResolveThreadPin` 那一行删掉，换成「没钉就 mint 一条空的钉上」（§1.2） |
| `variants/VariantAWrite.tsx:1718` | `pinThread({ chapterId: focus.id, threadId: newThreadId(focus) })` | `pinThread({ threadId: newThreadId(focus) })` |
| `variants/VariantAWrite.tsx:1967` | `ChangeListTab` 里同一句 | 同上 |

### 7.3 不跳章 —— 作者已拍板，而且连「接着这条说」一起没了

作者 2026-09-16 先定「**不跳**：对话已经不属于任何章，跳过去会把光标从你正在写的地方拉走」；
我追问这颗按钮还有没有价值、要不要连只读那一层一起去掉，作者答「**去掉吧**」。

所以这一节从「改 `onContinue`」变成「**删 `onContinue`**」：目录里点一行就是进这条对话，逐项
清单见 §12。今天那段换章代码（`VariantAWrite.tsx:1753-1773` 的 `setChapterId` / `setParagraph`
/ `setBeatId` 三句）整块删掉，`session.setChapterId` 那条路一个字不改——只是协作栏不再去调它。

`DELETED_CHAPTER` 那个常量**留着**：目录行上仍要写「已删除的章」，弹框文案也用它（§5.2）。

### 7.4 每一轮记住自己是哪一章的（§3 的落地）

| 位置 | 改什么 |
|---|---|
| `agent/rounds.ts:85-128` | `Round` 加 `readonly chapterId: string \| null`（认不出就是 `null`，和 `createdAt` 同一条规矩：**不知道就是 `null`**，不编） |
| `agent/rounds.ts:492-545` | `parseStoredThread` 从 `record.focus` 认，认法照 `transport.ts:255-263`，不另写一套 |
| `agent/rounds.ts:324-342` | `buildRounds` 多收一份 `sentFocus`，按位置配回，少于轮数的是 `null` |
| `agent/CollabThread.tsx:482` 附近 | 加 `sentFocus` ref，在 `deliver()` 里和 `sentAt` 同一拍压进去 |
| `agent/contract.ts:81-96` | `StoredThreadShape` 的每一轮加 `readonly focus: { readonly [key: string]: unknown }`——后端把它改名 / 撤掉，`npm run typecheck` 红，而不是等到「跨章判定从此永远判成同章」才有人发现。**能证伪**：把它改成 `focus_` ，typecheck 必须红 |

### 7.5 B9-2 的「上下文」比对基准 —— **不改**

`VariantAWrite.tsx:1710-1712`：

```ts
const sent = threadId === null ? undefined : session.sentContext[threadId];
const contextBasis = sent !== undefined && focus !== null && sent.chapterId === focus.id ? sent.entries : null;
```

那个 `sent.chapterId === focus.id` 看着像章绑定，其实不是：它问的是**「上一轮和这一轮是不是
同一章」**，和「这条对话属于谁」无关。作者 ④ 的原话是「在本次选区提问与**上次已经完成、且都
为本章**的聊天发生变化时」——正正好就是这一句。

跨章接着说时两轮不同章 → `contextBasis === null` → 折叠态下半段留空。**这是对的**：跨章之后
整张清单本来就换了一个世界，把它算成「变了这几条」是在说假话。

> 这一条列在这里，是因为它是这一单里**最像该改而不该改**的一处。谁要动它，得先把作者 ④ 那
> 句话推翻掉。

### 7.6 旧对话 id 的兼容

**一个字不改**，理由在 §1.2 那段引文里：id 是不透明串，哪一章从目录的 `focus` 认，不从 id 里
拆。`newThreadId` 的三条硬约束（ASCII、没有 `/`、同一章两次不撞，`activeThread.ts:44-60`）继续
成立，它们和章绑定没关系。`activeThread.test.ts:22-39` 那三条守卫原样留着。

---

## 8. 后端

### 8.1 下限取 `ge=0`

`CollaborationSettingsBody`（`064e2b5:backend/app.py:298-300`）今天是光秃秃的 `int`：

```python
class CollaborationSettingsBody(StrictRequest):
    collabNewThreadTimeoutMinutes: int
    collabNewThreadOnCrossChapterTimeout: bool
```

改成：

```python
collabNewThreadTimeoutMinutes: Annotated[int, Field(ge=0)]
```

**为什么是 `ge=0` 不是 `ge=1`**：`0` 是一个有意义、而且**别的值替代不了**的设置——「跨章就一定
换对话」。禁掉它，想要这个行为的作者只能去填 `1`，而 `1` 分钟只是近似，规则会在那一分钟里
悄悄地不成立。反过来，负数没有任何意义：`elapsed >= 负数` 恒真，和 `0` 的行为一模一样，留着
只是给「设置里写着 −5」这种看不懂的状态开一个口子。

⚠️ 改了 `Field` 就是改了 OpenAPI，`frontend/src/api/schema.ts` 要重新生成，判据是
`npm run api:check`（不是「跑没跑过生成」）。

### 8.2 读取侧兜底

`collaboration_settings()`（`064e2b5:backend/settings.py:415-431`）今天只判类型：

```python
timeout if isinstance(timeout, int) and not isinstance(timeout, bool) else DEFAULT_…
```

`−5` 是 `int` 且不是 `bool`，所以**照样回 −5**（CONTROL 实测过，我读代码核到了同一条路）。
加一道：

```python
timeout if isinstance(timeout, int) and not isinstance(timeout, bool) and timeout >= 0 else DEFAULT_…
```

写入侧那道挡的是**以后**存进去的，读取侧这道管的是**已经**存进去的，还有作者自己手改
`~/.config/navelstar/settings.json` 的那种。两道都要。

### 8.3 两条测试

放 `backend/tests/test_settings.py`，接在
`test_collaboration_settings_defaults_and_round_trip`（`:161`）后面：

```python
def test_collaboration_timeout_rejects_a_negative_value(tmp_path, monkeypatch) -> None:
    # PUT -5 → 422，而且磁盘上那一份一个字节都没动（不是「存了又被改回来」）。
    ...
    assert response.status_code == 422
    assert client.get("/settings/collaboration").json()["collabNewThreadTimeoutMinutes"] == 30


def test_collaboration_timeout_falls_back_when_the_stored_value_is_negative(tmp_path, monkeypatch) -> None:
    # 直接往 settings.json 里写 -5（模拟作者手改 / 旧版本存下的），GET 回 30。
    ...
    assert client.get("/settings/collaboration").json()["collabNewThreadTimeoutMinutes"] == 30
```

第一条的第二句断言是承重的：只断 422 的话，「先写进去、再返回 422」照样绿。

---

## 9. 七处过时的注释 / 测试名

`064e2b5` 已经把 `errors.ts` / `errors.test.ts` / `transport.test.ts` 里认 409 那一套改掉了
（核过：`focus_conflict` 这个 kind 整个删了，改成「未知的 409 落到通用失败」）。**下面这七处
它没碰**，全在主检出 `f9ca8e6` 上原样活着。

| # | 位置（`f9ca8e6`） | 今天说的 | 改成 |
|---|---|---|---|
| 1 | `agent/focus.ts:4-9` | 「服务端把同一条 `thread_id` 的焦点当成不可变的……不一样就在流开始之前 409『这条协作已钉在另一个焦点上』。所以焦点里只放不会跟着作者的编辑变的东西」 | 409 那一半整段删（服务端 2026-09-16 起不锁了，每一轮各带各的焦点）。**「焦点里只放不会跟着作者的编辑变的东西」这条结论留着**，理由换成一条今天还成立的：焦点要进 `x-agent-focus` header、要每一轮落库比对得上，把随时能改的标题放进去，同一条对话的历史轮次会印出两个名字 |
| 2 | `agent/focus.ts:11-13` | 「『换焦点＝换脉络』……两个焦点不可能落到同一条脉络上」 | 这一整条不成立了：**一条对话可以跨章**。删掉，换成一句实话——`threadIdForFocus` 今天只剩两个用处（空目录时那一条、`newThreadId` 的前半截），`:15-20` 那段已经写对了一半，把上面这半句并进去 |
| 3 | `agent/focus.test.ts:14` | 用例名：「同一个焦点每次给出同一个 header —— **服务端拿它比对，不稳定就是 409**」 | 「同一个焦点每次给出同一个 header —— 它每一轮都要落库，不稳定就是历史里同一章印成两条」 |
| 4 | `agent/focus.test.ts:23` | 「脉络就锁死了，而且报的错是『钉在另一个焦点上』」 | 「同一条对话的历史轮次会印出两个名字」（和 #1 的新理由同一句话） |
| 5 | `agent/focus.test.ts:33` | 用例名：「**换焦点就是换脉络**：thread id 是焦点的纯函数」 | 「thread id 是焦点的纯函数」——断言本身（同焦点同 id、异焦点异 id）照旧成立，**只删前半句那个已经不成立的结论**。（CONTROL 单子上列的是 `:14` 与 `:23`；`:33` 是我核的时候多找到的一处，同一个毛病，一起改） |
| 6 | `agent/activeThread.ts:59` | 「服务端把 id 当成不透明的串（只要求非空、**同一个 id 不许换焦点**）」 | 「（只要求非空）」。括号后面那句「这一侧从不去拆它：哪一章从目录里的 `focus` 认」原样留着——⑤ 之后它更要紧了 |
| 7 | `agent/transport.ts:100` | 「而 **409** / 422 / 503 要说的是三句完全不同的话——分不出状态码就只能都说成『出错了』」 | 「而 422 / 503 要说的是两句完全不同的话」。（`errors.ts` 那一侧 `064e2b5` 已经改完，这一处是它漏下的） |
| 8 | `agent/margin-panel.test.tsx:307` | 用例名：「焦点头是那个稳定写法，**脉络 id 从焦点算出来**」 | 「焦点头是那个稳定写法，焦点里不许有章的标题」。**断言也要改**：`:316` 的 `expect(sent[0].headers["x-agent-thread-id"]).toBe(\`chapter:${focus.id}\`)` 在 ⑤ 之后只对「空作品第一句」成立，不该继续当成通则钉着——要么限定在那个前提上，要么删掉这一行（另外两条断言：键集是 `["id","kind"]`、`kind === "chapter"`、不含章标题，全部原样留着） |
| 9 | `agent/errors.test.ts:147-148`（`064e2b5` 的 `:152-153`） | 「协作历史读不动时**不**提示作者换焦点」／「这是 **409 与 422 分开**的全部理由」 | 用例名改成「协作历史读不动时不提示作者去改什么」；注释里「409 与 422 分开」改成「这一条和 503 那两条分开的全部理由」。断言（`remedy === null`、message 不含「焦点」）原样留着 |

> 第 5、8、9 三处：CONTROL 单子上给的是七处，我核的时候在同一族里多找到两处（`focus.test.ts:33`
> 的用例名、`margin-panel.test.tsx:316` 的断言本身）。一起列出来，不替作者决定砍哪个。

---

## 10. 测试清单

### 10.1 纯函数（`agent/continuation.test.ts`，新文件）

判定层一条 React 都不含，所以这些用例一个都不用渲染。

| 用例名 | 断言什么 |
|---|---|
| 规则一：不在任何一条对话里，这一句另起一条 | `inThread:false` → `"new"`，跨章与否、隔多久都不看 |
| 规则二：上一轮就在本章，接着这条说 | 同章 → `"continue"`，**哪怕隔了一年**（钉住「同章不看时间」） |
| 规则三：换了章，但刚说过没多久，还是这条 | 跨章 + `elapsed < 超时` → `"continue"` |
| 规则四：换了章又隔得久，开关开着就直接开新的 | 跨章 + 超时 + 开 → `"new"` |
| 规则四的另一半：开关关着就问一下 | 跨章 + 超时 + 关 → `"ask"` |
| 恰好等于超时，算超时 | `elapsed === 超时` → `"new"`（开）/ `"ask"`（关），**不是** `"continue"` |
| 超时填 0：换了章就一定换对话 | `timeoutMinutes:0` + 跨章 + `elapsed:0` → 走超时支 |
| 上一轮不知道是哪一章：当同章，不打断 | `lastChapterId:null` → `"continue"` |
| 这一问没有焦点章：当同章，不打断 | `chapterId:null` → `"continue"` |
| 上一轮的时刻在未来：当成刚刚，不是很久以前 | `lastAskedAt` 比 `now` 晚 → `"continue"`（钉住「不取绝对值」） |
| 上一轮的时刻读不出来：当没超时 | `lastAskedAt:null` / 坏串 → `"continue"` |
| 失败的那一轮也算「上一轮」 | 上一轮 `answer` 空、`segments` 空，照样拿它的章和时刻判（§3.3） |

### 10.2 整条路（`agent/continuation-flow.test.tsx`，新文件；夹具照 `multi-thread.test.tsx`）

**判据一律落在出到线上的那一份上**（`x-agent-thread-id`），不落在界面上——
`multi-thread.test.tsx:19-22` 那句话一字不差地也管这一族：「发给了另一条对话」在界面上可以长
得一模一样。

| 用例名 | 断言什么 |
|---|---|
| 同一章里连着问两句，两句进同一条 | 两次 `POST /agent/chat` 的 `x-agent-thread-id` 相同 |
| 换了章马上再问，还是同一条 | 换章后立刻发 → thread id 不变（这一条同时守「换章本身不换对话」） |
| 目录里点一行，下一句就进那一行 | 点目录里某一行 → 侧栏回到正在说的那一条、停在最底下；接着发一句，`x-agent-thread-id` **就是那一行的 id** |
| 进了一条旧对话，它的提议卡能采纳 | 点进一条带待定提议的旧对话 → 页边提议卡上「应用」按得下去，PATCH 发出去、卡变「已采纳」（只读时代这里是**没有按钮**的） |
| 重开之后停在目录、什么都没钉，第一句开了一条新的 | 重新挂载 → 屏幕上是目录（不是某条对话）；直接发一句 → `x-agent-thread-id` 不等于目录里任何一行 |
| 全页面不再出现「只读」「返回当前」「接着这条说」 | 进目录、点进一条、回目录，全程 `queryByText` 这三个词都是 `null`；`queryByRole("region", { name: "只读的协作记录" })` 也是 `null` |
| 点一行之后「＋ 新对话」按得下去 | 进了一条有轮次的旧对话 → 那颗按钮不再 `disabled`（`newThreadBlocked` 认的是 `roundCount`） |
| 换了章又隔得久，自动开了一条新的 | 桩住时钟（`vi.setSystemTime`），第二次 `POST /agent/chat` 的 thread id **不等于**第一次；**并且那一次请求的 body 里就是作者打的那句话**。只断 id 不同不够——「换了条对话但话没送到」正好也满足它 |
| 开关关掉时那一下会问 | 同上场景 → 屏幕上出现那个框；**在作者答之前一条 `POST /agent/chat` 都没有出去** |
| 框上点「继续在当前对话」 | thread id 和第一句相同 |
| 框上点「创建新对话」 | thread id 不同，**且那一次请求的 body 里是作者打的那句话**（同上一条的理由） |
| 按 Esc 取消：一句都没发，字还在框里 | 没有新的 `POST /agent/chat`；`screen.getByLabelText("对这一章说点什么")` 的 value 还是那句话 |
| 在历史列表上发一句，开的是一条新的 | 先说一句（落一条 thread），点「‹ 历史」进目录，再从底栏发一句 → 第二次的 thread id 不等于第一次，且 body 里是第二句话；发完侧栏回到正在说的那一条（D69 剩下的那一半） |
| 设置读不回来时，照 30 分钟和自动新开来判 | 桩 `GET /settings/collaboration` 回 500；跨章 + 隔 **30** 分钟 → 开了新的一条；跨章 + 隔 **29** 分钟 → 还是这一条。（这一条替掉原来那个只比常量的用例：比常量问的是「这个数写对没有」，这一条问的是「读不回来时整条路照哪个数走」） |
| 「重出」那一句不受规则管 | 跨章 + 超时的场景里点「让 agent 按新原文重出」→ 不弹框，话进的是它拟话时那一条 |
| 切章不触发判定 | 反复换章五次，**一个框都不弹、一条请求都没有**（守 §4.4） |

### 10.3 设置面板（`settings/collab.test.tsx`，新文件；夹具照 `SettingsModal.test.tsx`）

| 用例名 | 断言什么 |
|---|---|
| 读回来什么，屏幕上就是什么 | 桩 `GET /settings/collaboration` 回 `{75, false}` → 框里是 75、勾没勾上 |
| 存下去的是两项一起 | `PUT` 的 body 两个键都在（不是「只发改过的那个」） |
| 填了不是整数就存不下去 | 输入 `1.5` / `-1` / 空 → 保存按钮 `disabled`，屏幕上有那句毛病 |
| 保存失败时框里的字不清 | 桩 `PUT` 回 400 → 那句「没能保存」在，输入框里还是作者填的那串 |
| 读不回来时面板说一声，不画控件 | 桩 `GET` 回 500 → 那句话在，`number` 框不在 |

### 10.4 后端

§8.3 那两条。

### 10.5 变异清单

每一条写「改哪一行 → 改成什么 → 哪条必须红」。按 `mutation-must-land-in-the-gates-layer`：
判定在前端 `continuation.ts`，所以前八条都落在前端；后端那两条落在后端。

| # | 改哪一行 | 改成什么 | 哪条必须红 |
|---|---|---|---|
| 1 | `continuation.ts` 里 `elapsedMs < timeoutMs` 那一句 | `elapsedMs <= timeoutMs` | 10.1「恰好等于超时，算超时」 |
| 2 | `continuation.ts` 里比章那一句 `lastChapterId !== chapterId` | 恒 `false`（永远当同章） | 10.1「规则四」+ 10.2「换了章又隔得久，自动开了一条新的」 |
| 3 | `continuation.ts` 里 `settings.newThreadOnCrossChapterTimeout ? "new" : "ask"` | 恒 `"new"` | 10.1「开关关着就问一下」+ 10.2「开关关掉时那一下会问」 |
| 4 | `continuation.ts` 里 `if (!situation.inThread) return "new"` | `return "continue"` | 10.1「规则一」 |
| 5 | `CollabThread.tsx` 的 `sendFromComposer` 里那次判定 | 整段挪进 `VariantAWrite` 里一个 `useEffect(…, [focus?.id])` | 10.2「切章不触发判定」（守作者追认第 4 点） |
| 6 | `continuation.ts` 里 `lastChapterId === null` 那道兜底 | 改成 `return "new"` | 10.1「上一轮不知道是哪一章：当同章，不打断」 |
| 7 | `sendFromComposer` 里取消那一支 `return false` | `return true` | 10.2「按 Esc 取消：一句都没发，字还在框里」 |
| 8 | `collabStore.ts` 的 `DEFAULT_CONTINUATION_SETTINGS.timeoutMinutes` | `30` → `31` | 10.2「设置读不回来时，照 30 分钟和自动新开来判」（隔 30 分钟那一半） |
| 9 | `backend/app.py` 的 `Field(ge=0)` | 整个去掉 | 8.3 第一条（负数 422） |
| 10 | `backend/settings.py` 的 `and timeout >= 0` | 整个去掉 | 8.3 第二条（坏值退回 30） |
| 11 | `CollabTab` 的 `onStartNewThread` 里那句 `session.askAgainAt({ threadId: id, text })` | 整句删掉（钉了新的一条，但话没交给它） | 10.2「换了章又隔得久，自动开了一条新的」+「框上点『创建新对话』」——**两条都靠新加的那句 body 断言才咬得住**：thread id 照样不同，只是话没了 |
| 12 | `activeThread.ts` 的 `resolveThreadId` | 恢复按章筛（`list.threads.find((entry) => entry.chapterId === focus.id)`）；或等价地把 `chapterId` 放回 `useResolveThreadPin` 的依赖数组 | 10.2「换了章马上再问，还是同一条」 |
| 13 | `collabStore.ts` 的 `DEFAULT_CONTINUATION_SETTINGS.newThreadOnCrossChapterTimeout` | `true` → `false` | 10.2「设置读不回来时，照 30 分钟和自动新开来判」（隔 30 分钟那一半会变成弹框，不是开新的） |
| 14 | 目录行的点击处理里那句 `session.pinThread({ threadId: entry.threadId })` | 整句删掉，只留 `setView({ kind: "live" })`（**点开了但没钉**） | 10.2「目录里点一行，下一句就进那一行」 |
| 15 | `CollabTab` 里开页那一下 | 把「mint 一条空的」改成「`pinThread({ threadId: list.threads[0].threadId })` 并 `setView({kind:"live"})`」（把作废的那套自动认捡回来） | 10.2「重开之后停在目录、什么都没钉，第一句开了一条新的」 |
| 16 | 点一行之后的落点 `land("bottom", entry.threadId)` | 改成 `land("top")` | 10.2「目录里点一行」的落点断言（停在最底下） |
| 17 | `CollabHistory` 里补「当前」那一行的条件（`pendingRow`） | 恒 `false`（不补那一行） | ~~10.2「＋ 新对话之后目录里给这一条补一行「当前」，点它回来」~~ 那一条 ⑤-3d 作废了（见 §12.2）；今天它咬的是「空对话 · 在列表上发第一句」里「列表里这一行显示的是第一句」 |

**⑤-3d 补的四条**（2026-09-17，作者「这一个空对话就不应该出现」）。落点全在前端：「建不建一条对话」
的判定在 `CollabTab`，「那一行画不画、写什么」在 `CollabHistory`。

| # | 改哪一行 | 改成什么 | 哪条必须红 |
|---|---|---|---|
| 18 | `CollabTab` 开页那个 effect 里的 `session.setDraftThreadIfAbsent({ threadId: newThreadId(target) })` | `session.pinThreadIfUnpinned({ … })`（把 ⑤-3c「开页 mint 一条空的**钉上**」捡回来） | 「空对话 · 重开之后：列表里只有存下来的对话，没有『当前无协作记录』那一行」 |
| 19 | `CollabTab` 的 `newThread.onNew` 里那道 `if (pinnedThreadId !== null) { … }` | 换成无条件 `session.pinThread({ threadId: newThreadId(focus) })`（点一下当场建） | 「空对话 · 点『＋ 新对话』：进新对话界面，列表不多一行；不发就退回，列表原样」 |
| 20 | `CollabHistory` 的 `pendingRow` 里 `firstMessage: current.firstMessage` | `firstMessage: null`（发出第一句之后那一行显示成空行） | 「空对话 · 在列表上发第一句：……列表里这一行显示的是第一句」 |
| 21 | `CollabTab` 的 `onComposerSend` 里 `session.pinThreadIfUnpinned({ threadId })` | 整句删掉（**发问了，却没建**） | 「空对话 · 在列表上发第一句：这时才建……」——回列表时那一行根本不在 |
| 22 | `CollabThread` 的 `sendFromComposer` 里 `inThread: !transcriptHidden && roundCountRef.current > 0` | `inThread: roundCountRef.current > 0`（**发问时本该新建却落进旧对话**：在目录上说话被当成「还在那条里」） | `multi-thread.test.tsx`「在目录上从底栏发一句——**开的是一条新的**（⑤ 规则一）」 |

> 21 与 22 是「该建没建」的两种形状，各咬一头：21 是**建的动作没做**（话发出去了，对话没留下），
> 22 是**判断走错**（话落进了手上那条旧的）。只留一条，另一头没人守。
>
> **18 能咬住，靠的是 `CollabHistory` 那一片里不设第二道闸**（见 §12.2 末段）：补行的条件只问「有没有
> 一条建起来的、还不在目录里的对话」，不问它空不空。要是那里再挡一道「空的就不画」，把钉子捡回来
> 也照样全绿——两道等价闸门必须只留一道，留在作者的规则所在的那一层。

> 变异 5 是这一族里唯一守「**什么时候**判」的那一条，14–17 守的是「去掉只读之后那条路还通不
> 通」。少了 5，把判定挪到换章那一刻仍然全绿——而那正好是作者追认第 4 点明说不要的行为。
>
> 变异 8 和 13 是一对：一个守那两个默认里的**数**，一个守那个**开关**，都经同一条行为用例。
> CONTROL 那条「补三条」里的第 13 条原文是「把变异 8 的用例换成行为用例」——那件事我按它做了
> （见 10.2 最后一行、以及变异 8 改过的落点），这里的第 13 条是**另一个默认**的变异，补上它
> 才对得上「补三条」的数；只改用例不新增变异的话，那个开关的默认值没有任何一条守卫咬着。

---

## 11. 作者已拍板（2026-09-16）

**没有待作者拍板的条目了。** 这一节留的是留痕：三句原话，和它们各自推翻了什么。

| # | 作者原话 | 推翻了什么 |
|---|---|---|
| 1 | 「停在历史列表上，你自己点。」 | 第一轮设计稿里「重开后按 `list.threads[0]` 自动钉最近那一条」那一套作废；`useResolveThreadPin` / `resolveThreadId` 连同它们的测试一起删（§7.1） |
| 2 | 「（推荐）不跳。对话已经不属于任何章，跳过去会把光标从你正在写的地方拉走。」 | 09-12 定的「接着这条说：切到那一章，并且接着的就是这一条」（`cc4403e`）；`onContinue` 里那三句换章（§7.3） |
| 3 | （问：「接着这条说」还有没有价值、要不要连只读那一层一起去掉）——「去掉吧」 | D20 / D21 整条路：只读视图、`ReadOnlyProposal`、「历史记录 · 只读」底栏、「返回当前」、「接着这条说」；D69 里「只读那一条」那一半（§12） |

第 3 条的来由（CONTROL 查的提交，我核过）：09-06 `ec3169a` 协作历史上线时这颗按钮叫「切换到该
章继续对话」——那时一条对话锁在一章上，别章的对话只能只读地看，**想接着说必须先切过去，只读
这一层就是因为这把锁才存在的**（`CollabHistory.tsx:41-46` 那段原话写着这件事）；09-12
`cc4403e` 改名「接着这条说」。⑤-2 删了服务端那把锁、作者又定了不跳章，它剩下的唯一作用就是
「把只读看着的那条变成能说话的那条」——而如果点一行本来就进得去，这个作用也没了。

---

## 12. 去掉只读这一层 —— 逐项清单

**改成的样子**：视图只剩两种（正在说的那一条、目录）；**目录里点一行 = 进这条对话**——钉上
它、回到正在说的那一条、停在最底下（今天「接着这条说」用的那个落点，`land("bottom", id)`）；
进去之后能说话、提议卡能采纳能撤回，和正在说的那一条完全一样。

### 12.1 删的

| 文件 | 删什么 | 备注 |
|---|---|---|
| `agent/ReadOnlyProposal.tsx` | **整个文件** | 124 行 |
| `agent/CollabHistory.tsx` | `ReadOnlyThread`（`:745-940`，整个函数）、`opened` 那一支（`:396-420`）、`RowIdentity.switchTo` / `blocked` 两格与 `identify()` 里那两支、`UNKNOWN_FOCUS` 常量 | `DELETED_CHAPTER` **留着**（行上还要写「已删除的章」，弹框文案也用它） |
| `agent/CollabHistory.tsx` 抬头 | `:41-46`（「点开一条原地只读；想接着说另有一个明确动作切到那一章」）、`:61` 那一行里「底下『返回当前』『接着这条说』」、**`:68-83` 整段**（「为什么只读是另一个组件」+ 它点名的两条守卫） | 这段话的前提（一条对话锁在一章上）⑤-2 起就不成立了 |
| `agent/CollabHistory.tsx` import | `ReadOnlyProposal`、`CollabRound`、`roundSteps`、`JumpRail` / `useRoundJumps` / `RailRound`、`loadStoredThread`、`Round` / `StoredThread`、`toolSummary`、`toolDisplayName`、`railResultLine` | **核过：这几个只有 `ReadOnlyThread` 在用**。`roundOutcome`（`:266` 小方块也在用）、`statusesByThread`、`groupByTime`、`inThreadFilter`、`awaitingByThread`、`relativeTime`、`Notice`（`:383` 那一支也在用）**留着** |
| `agent/CollabHistory.tsx` props | `openId`、`onOpen`、`onBack`、`onContinue`、`nowTimeId`、`lookupTimePointTitle`、`lookupCardLabel`、`lookupBeatTitle`、`lookupPlanNodeDescendantCount` | **核过**：后五个只经 `lookups` / `nowTimeId` 流向 `ReadOnlyThread`（`:407`、`:751`、`:833`、`:879`），Directory 一处没用。`lookupChapterName` **留着**（`identify` 要它写章名） |
| `agent/CollabPane.tsx` | `PaneView` 去掉 `{ kind: "thread"; id }` | `isLive` 那一套不变 |
| `variants/VariantAWrite.tsx` | `:1738-1739`（`openId` / `onOpen`）、`:1753-1773` 整个 `onContinue`（含那三句换章）、`:1747-1752` 那五个不再需要的 prop | `onBackToLive`（`:1774-1780`）**留着**：目录里「当前」那一行和「目录没能读回来」那一支都还在用 |

新增一个 prop 顶掉 `onOpen` / `onContinue`：

```ts
/** 目录里点了一行：钉上它、回到正在说的那一条、停在最底下。「当前」那一行不走这里（走 onBackToLive）。 */
onEnter: (threadId: string) => void;
```

`CollabTab` 那一侧：

```ts
onEnter={(threadId) => {
  session.pinThread({ threadId });
  setView({ kind: "live" });
  land("bottom", threadId);   // 落点一个字不改：等那一条报上轮数再落（`CollabPane` 的 `want.thread`）
}}
```

### 12.2 目录里「当前」那一行：**画**

规矩不变：**钉着的那一条不在服务端目录里时补一行「当前」**（`CollabHistory.tsx` 的 `pendingRow`，
B8-3 加的）。~~只是触发得更频繁了……⑤-3 之后每次重开页面都走到——开页 mint 的那条空对话同样不在
目录里~~ —— **2026-09-17（⑤-3d）反过来了**：开页什么都不钉，于是这一支**重开时根本不走到**。今天
走到它的只有一种：作者刚说上第一句、服务端目录还没有这一条。那一行因此**照抄这一条现在的样子**
（轮数、第一句），不再是「0 轮 · 当前无协作记录」。

~~**为什么不是「空的就不画」**：那一行是作者从目录回到那条空对话的**唯一**入口。「＋ 新对话」
在这种时候按不下去（`newThreadBlocked` 要求 `roundCount > 0`，`VariantAWrite.tsx:1538`），不
画就等于把他关在目录里——他必须先点开一条旧的才回得去。代价是重开之后目录顶上多一行「当前 ·
当前无协作记录」；那一行说的是实话，而且点得动。~~

**作废，连同它的代价一起**（作者 2026-09-17：「这一个空对话就不应该出现。」）。那段推理里**「唯一
入口」这个前提今天不成立**：`newThreadBlocked` 第三条改成了「**眼前就是**一条一轮没说的对话才按
不下去」，于是**在目录上「＋ 新对话」按得下去**——那就是作者回到那条还没建的新对话的入口，而且
是他自己会去按的那一颗。

**这一片不另设「空的就不画」那道闸**：空对话不出现是**上游别建**换来的，在这里再挡一道，等于同一
件事两道闸门，上游那道一松（比如有人把开页 mint 并钉捡回来）就没有任何一条测试会红。变异 1 守的
正是这一点。~~变异 17 守它~~ → 变异 17（补行条件恒 `false`）今天咬的是「空对话 · 在列表上发第一句」
那一条里「列表里这一行显示的是第一句」。

### 12.3 测试怎么处置（**逐条写理由，不是为了变绿抹掉**）

统一理由代号 **R = 作者 2026-09-16「去掉吧」，只读这一层整层拿掉**。

| 测试 | 处置 | 理由 |
|---|---|---|
| `collab-history.test.tsx:282`「只读那一片里没有任何可提交的输入，也没有起过一轮」 | 删 | R。它问的是「只读那一片有没有被写」，那一片不存在了 |
| `collab-history.test.tsx:307`「章被删掉的那条照样列出来，切换动作明确不可用并说了为什么」 | **改，不删** | R 只推翻后半句。前半句（删掉的章那条**照样列出来**、写「已删除的章」）是 D23 的承重判据，原样留着；删掉「切换动作不可用」那一半 |
| `collab-history.test.tsx:358`「「接着这条说」之后，活脉络钉的就是那条历史的那一章」 | 改写 | R + 拍板 2。改成「点一行之后，正在说的那一条就是它」，并**加一条反向断言：光标还在原来那一章**（守「不跳章」） |
| `collab-history.test.tsx:610-643`「只读卡 · 长改动『收回』回位（D59）」 | 删 | R（它直接渲染 `ReadOnlyProposal`）。**核过不会净减守卫**：D59 在活卡上另有 `ChangeListPanel.test.tsx:2590`，纯函数另有 `foldAnchor.test.ts` 八条，折叠件另有 `CollabRound.test.tsx:288` |
| `collab-history.test.tsx:644-702`「历史里点进一条（D20 / D21）」两条 | 删，换新 | R。换成 §10.2 里「目录里点一行，下一句就进那一行」「进了一条旧对话，它的提议卡能采纳」 |
| `collab-history.test.tsx:703-742`「只读那两份文件的 import（D21）」 | **收窄保留，不整组删** | 一份文件没了、另一份不再是「只读」，但**目录这一片仍然不该自己发消息**。保留对 `CollabHistory.tsx` 一个文件的检查，禁的名单收窄到 `Composer` / `useAgUiRuntime` / `AssistantRuntimeProvider` / `probeModel`；`ChangeListPanel` / `useSession` / 撤回那一串从名单里去掉（点进去之后要能采纳，那条路本来就该通）。**整组删掉是净减守卫，不采纳** |
| `collab-history.test.tsx:820-833`「从一条只读退回目录，回到点进去之前的位置」 | 删 | R。D60「再进目录回到上次的位置」不受影响，另有 `:1056` 组里那一条守着 |
| `collab-history.test.tsx:1056` 组里「只读那一条点『返回当前』」 | 删 | R |
| 同组「目录里点别的一行：只读那一条停在最底下」 | 改名保留 | 落点逻辑一个字不改，只是到达的是正在说的那一条 |
| 同组「『接着这条说』：等那一条读回来再停到最底下」「『接着这条说』停到底之后内容又长了」 | 改名保留 | 同上。`land("bottom", threadId)` 那道「等这一条报上来再落」和追落点那一套**都不许动**——它们是 B8-5 在真浏览器上抓出来的 |
| 同组「『＋ 新对话』：停在顶上；目录里给这一条新的补一行『当前』，点它回来」 | 保留，**加强** | 现在重开也走这条路。加一条：重开之后目录顶上就有这一行 |
| `collab-history.test.tsx:907` 组 B「摊开历史时从底栏发出去——发给当前这一章」 | 改写 | ⑤ 规则 1：在目录上发一句 = 开一条新的。断言从「发给 live 那条」改成「开了一条新的」 |
| `multi-thread.test.tsx:365`「A5 / A4：『接着这条说』」 | 改写 | R + 拍板 2 |
| `multi-thread.test.tsx:481`「点开只读的一条再发一句」 | 删 | R。它的意图（在别的视图里发一句、发给谁）由 §10.2 那条「在历史列表上发一句，开的是一条新的」接走 |
| `VariantAWrite.test.tsx:4874`、`CollabRound.test.tsx:317`、`ChangeListPanel.test.tsx:2411` / `:2679` | **不动** | 核过：这四处只是**注释**里提到「只读那一条」，没有断言压在它上面 |
| `settings/worksRoot.test.tsx:146`、`txtImport.test.tsx:104` | 不动 | 核过：那里的「只读」是输入框 `readOnly`，和这一层无关 |

---

## 13. 实现分步

**两步。** 每一步各自能验、能停、作者都看得见东西。**实现放哪条分支还在等作者定，这里不假设。**

### 第一步 · 去掉只读 + 点一行即进入（建议先做）

做 §12 全部 + §7.3（不跳章）+ 重开停在目录（§1.3）。**不含**接续规则、不含设置面板。

- 测试：§12.3 那张表全部；§10.2 里「目录里点一行」「进了一条旧对话，它的提议卡能采纳」「重开
  之后停在目录」「全页面不再出现那三个词」「点一行之后＋新对话按得下去」。
- 变异：14、15、16、17。
- **作者在屏幕上看**：进历史，点任一行 → 直接进了那条对话，底下能打字、卡上能点「应用」；
  光标还在他原来那一章；关掉再打开 → 侧栏停在历史列表，顶上一行「当前」。
- 门槛：`npm run verify` 绿。

### 第二步 · 接续规则 + 设置两项

做 §2–§6、§7.4（每一轮记住自己是哪一章）、§8（后端 `ge=0` + 读取侧兜底）、§9（九处过时注释）。

- 测试：§10.1 全部、§10.2 其余、§10.3、§8.3 两条。
- 变异：1–13。
- **作者在屏幕上看**：同一章连着问 → 还在一条里；换章马上问 → 还在一条里；换章又隔久 → 安静
  地开了一条新的；把设置里那个勾去掉再试 → 弹框问「继续在当前对话 / 创建新对话」，按 Esc
  那句话还在输入框里；设置里填 `-1` → 存不下去。
- 门槛：`npm run verify` 绿 + `ruff check backend` + `mypy backend` + `python3 -m pytest backend/tests` 绿；后端动了 `Field` 所以 `npm run api:check` 必须重跑。

### 为什么是这个顺序（CONTROL 建议的是反过来）

CONTROL 建议「规则 + 设置一步，去掉只读 + 点一行即进入一步」。我建议**对调**，两条理由：

1. **少写一遍测试。** 第二步的用例要在「目录 / 一条」这个视图模型上写（「在历史列表上发一句」
   「重开之后第一句」都踩着它）。先做规则，这些用例得先按三视图写一遍，第一步落地时再改一遍。
2. **第一步是第二步的前提。** ⑤ 规则 1 说的「在历史列表（不在任何具体对话）」，只有在「重开
   停在目录、点一行才算进对话」之后才对得上作者说的那个状态；否则「不在任何具体对话」在代码
   里没有一个诚实的落点（今天哪怕在目录上，背后也总钉着一条）。

反过来做也不是不行——两步之间没有代码依赖，只有测试返工。**这一条交 CONTROL 定**，我不自己改
顺序。

---

PLAN-REVISED-2 ⑤-3 设计稿=.trellis/tasks/09-14-collab-sidebar-d/research/5-3-design.md 待作者拍板=0 变异=17 实现分步=2

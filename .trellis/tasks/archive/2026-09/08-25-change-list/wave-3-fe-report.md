# 波 3 前端收工 · Agent Change List 判定层与面板

## 基线

派工单给定基线 `700e58f`。开工时树上 HEAD 已被并发的 be / 评审推到 `644b9a4`，
本波的第一格提交在 `644b9a4` 之上；期间 be 与评审又提交了若干格，我的 15 格与
它们交错落在同一条线上（下表按时间顺序，中间穿插的非我提交已剔除）。

本波没有切换分支、没有 `merge` / `rebase` / `stash` / `reset --hard`，也没有合 `main`。
每一格都用 `git add <逐个明确路径>` 提交。

## 交付

交付 commit：`de03c79 feat(change-list): 补上裁决 Q3 还缺的两个重读时机`

15 格，按提交顺序：

| sha | 标题 | 落的判据 |
| --- | --- | --- |
| `e518afa` | feat(api): 接上变更清单的四条端点 | 传输层 |
| `f8377f1` | feat(change-list): 判定层按自然段比对，不拿整章相等性喊冲突 | 判据 1 |
| `6b08a74` | test(change-list): 段落规则得真的会咬，不止是不误触发 | 判据 13 |
| `e1981ef` | test(change-list): 找不到就说找不到，不许替作者猜落点 | 判据 2、判据 9 |
| `de69ee5` | test(change-list): 不止一处就列出来，不替作者挑一处 | 判据 3 |
| `4903fbe` | test(change-list): 另外三种 kind 的「已变」，和它们各自比的那个字段 | 判据 4（判定层那半） |
| `885cd9f` | feat(agent): 变更清单面板骨架，着色和措辞都不另起一套 | 判据 7、裁决 §七（面板那半） |
| `b313a7b` | feat(agent): 「已变」那一档留三条出路，重出靠说话不靠新端点 | 判据 4（面板那半） |
| `75fe2ac` | feat(agent): 采纳只在写落盘之后才记，收了口的条目不再算判定 | 判据 5 |
| `749e1ca` | feat(agent): 预存的写入失败挡住状态 PATCH | 判据 12 |
| `e0a1d85` | feat(agent): 就地改一改，不产生新版本 | 判据 6 |
| `5e1f79d` | feat(change-list): 说出插入的落点，和时间点上的那份落差 | 判据 10、11a、11b |
| `5d93259` | feat(change-list): 采纳之前先留一个回得去的点 | 判据 8a、8b、8c |
| `fe85da2` | feat(change-list): 把变更清单挂成页边第三个页签 | 挂载 |
| `de03c79` | feat(change-list): 补上裁决 Q3 还缺的两个重读时机 | 裁决 Q3 的第三、第四个时机 |

## 文件清单

这 15 格一共动了 7 个文件，**没有一个在 `backend/**` 下**，
`frontend/src/api/schema.ts` **一个字没碰**、`api:generate` **没跑过**
（可用 `git show --name-only <sha>` 逐格核）。

| 文件 | 说明 |
| --- | --- |
| `frontend/src/changeList.ts`（新，411 行） | 纯判定层。`assess(item, current)` → `ChangeVerdict`；`applyAtOccurrence`、`proposedText` / `withProposedText`、`cardDescriptionKey`。四种 kind 各自的判定都在这里，面板只负责画。 |
| `frontend/src/changeList.test.ts`（新，336 行） | 判定层守卫：判据 1、2、3、9、13，以及另三种 kind 的「已变」和改写读写的键。 |
| `frontend/src/agent/ChangeListPanel.tsx`（新，799 行） | 面板。读两条 GET，画 verdict，落三条出路（应用 / 放弃 / 让 agent 按新原文重出）、就地编辑、采纳前的历史点、状态 PATCH、显式刷新。 |
| `frontend/src/agent/ChangeListPanel.test.tsx`（新，598 行） | 面板守卫：判据 4、5、6、7、8、10、11、12、裁决 §七 面板那半、裁决 Q3 的显式刷新。 |
| `frontend/src/variants/VariantAWrite.tsx`（+145/−3） | 只挂面板：页边协作栏加第三格「变更清单」，`ChangeListTab` 把 `MarginPanel` 才知道的那几件事喂进去。 |
| `frontend/src/api/writes.ts`（**扩围**，+140） | 清单的 4 条端点客户端 + `createHistoryVersion` 扩参。 |
| `frontend/src/api/writes.test.ts`（**扩围**，+134） | 上面这些的守卫，含判据 8a 在传输层那半。 |

### 扩围理由

1. **`frontend/src/api/writes.ts` / `writes.test.ts`** —— 派工单 §「允许动的文件」
   已预先授权，理由照抄：接口是既有形状，另起 `changeListApi.ts` 就分叉了。
   实际照 `listHistoryVersions` 那一套 `request()` + `checked()` 写。
   其中 `createHistoryVersion` 是**扩参**而不是新开一个函数（写入通路规格 §6.6
   「扩它不要 fork 它」）：同一条 `POST /history`，fork 出去就是两份会各自漂的传输层。
2. **`frontend/src/agent/ChangeListPanel.test.tsx`** —— 派工单里已补授权
   （「implement.md 漏列，我在这里补授权」）。裁决 A 限定「扩的只有这一个文件」，
   本波**没有再扩别的测试文件**。

### 没动、但值得点名的

- `frontend/src/api/schema.ts`：后端 worker 的地盘，未手改、未生成。
- `CollabThread.tsx` / `HistoryPanel.tsx` / `session.tsx` / `toolSummary.ts`：
  裁决 Q3、Q10 明令不动，本波一行未改。采纳三条路全部走 `session` 已有的
  `setDraftText` / `updateNode` / `writeCardText`，`flushWork` 用现成的
  `flushCardWrites`（裁决 Q8：它和 `flushMaterialWrites` 是同一个 `queue.flush`）。
- `backend/**`：一个文件都没动。工作树里 `backend/**` 的未提交改动是 be worker 的，
  没碰、没 `checkout`。

---

## 判据 1–13 与反向证伪

体例说明：证伪时的 `file:line` 是**那一格提交当时**的行号（文件后来还在长）。
每条同时给出交付 sha `de03c79` 上的现行行号，Pi 照现行行号能直接找到那句断言。
所有变异都用 `cp` 备份/还原，工作树未留下改动。

### 判据 1 · 不许整章比对

**处置：绿。** `text.replace` 的漂移判定按「锚点所在那一自然段」比，不是整章。
作者在同一章别处添半句、锚点那段一字未动，仍然是 `ready`。

证伪：把 `changeList.ts:188` 的 `if (wasParagraph === nowParagraph)` 改成
`if (wasText === current)`（整章相等性），`changeList.test.ts:45`（现行 `:51`）的原文

```ts
expect(verdict.outcome).toBe("ready");
```

变红：`expected 'drifted' to be 'ready'`。已用 `cp` 备份/还原。

守卫测试：`判定 · 不许整章比对` › `calls it 一致 when another paragraph changed but the anchor's own did not`。

### 判据 13 · 段落规则必须真的会咬（裁决 §六新增）

**处置：绿。** 守判据 1 的反方向：锚点一字未动、但它所在那一段被改写了，仍要判
`drifted`——按命中数它是「找得到且唯一」，「命中 1 处即 ready」会把 new_text splice
进一个 agent 从没见过的语境。第二条守五行表最后半行：`base.text` 里锚点不唯一时
段落信号算不出来，即使当前这一段跟 base 里某一段一模一样也不许倒向 `ready`。

证伪：把 `changeList.ts:188` 的 `if (wasParagraph === nowParagraph)` 改成 `if (true)`
（裁决 §六给的那条变异，「命中 1 处即 ready」），
`changeList.test.ts:98`（现行 `:104`）的原文

```ts
expect(verdict).toMatchObject({
```

变红：`expected ready to match drifted`；`:119`（现行 `:125`）的原文

```ts
expect(verdict.outcome).toBe("drifted");
```

变红：`expected 'ready' to be 'drifted'`。已用 `cp` 备份/还原。

**同一次变异下判据 1 的三条全绿**——裁决 §六 要求的「判据 1 和判据 13 不许由同一条
测试兼任」是真的成立，不是两条断言写在一处。

守卫测试：`判定 · 段落规则真的会咬` › `calls it 已变 when the anchor survived but its own paragraph was rewritten` / `stays 已变 when the anchor is not unique inside base.text`。

### 判据 2 · 0 处走「目标已经找不到」

**处置：绿。** 锚点整段被删 → `{ outcome: "missing", proposed }`，提议内容照给，
作者自己挑地方放。

证伪 ①：`changeList.ts:164` 的 0 次分支改成「追加到章末即 ready」，
`changeList.test.ts:132`（现行 `:138`）的原文

```ts
expect(verdict).toEqual({ outcome: "missing", proposed: "换成这一句" });
```

变红。

证伪 ②：`changeList.ts:161` 去掉 `!exists(base) ||`（五行表第一行），
`:158`（现行 `:164`）的原文

```ts
expect(verdict.outcome).toBe("missing");
```

变红：`expected 'drifted' to be 'missing'`。已用 `cp` 备份/还原。

守卫测试：`判定 · 找不到就说找不到` › `calls it 找不到 when the anchor is gone, and still hands back the proposed wording` / `calls it 找不到 when the chapter did not exist at proposal time`。

### 判据 9 · 不自动择近（裁决 §一「这条最要紧」）

**处置：绿。** 正文里留着一段只差一个字的**很像**的 → 仍然 `missing`，且 verdict 里
**没有 `apply`**。没有 apply 就没有落点；「找最相近的一处」要么把 outcome 抬成
`drifted`、要么挂个 apply 上来，两条路都断在这一行。

证伪：把计划里那条可粘的 `nearestLike` 加回去，
`changeList.test.ts:144`（现行 `:150`）的原文

```ts
expect(verdict.outcome).toBe("missing");
```

变红：`expected 'drifted' to be 'missing'`。已用 `cp` 备份/还原。

**同一次变异下判据 2 那条仍绿**——两条守的不是一回事，判据 9 单独成立。

守卫测试：`判定 · 找不到就说找不到` › `offers no landing spot even when a near-miss is sitting right there`。

### 判据 3 · >1 处列出来，不替作者挑

**处置：绿。** 两处一模一样的锚点 → `ambiguous` 且 `occurrences` 有两条；每一处带够
上下文（`start` 各自对上、`before` 不相同），列位置不是列两个数字；作者挑了第二处，
`applyAtOccurrence` 就落在第二处。

证伪 ①：删掉 `changeList.ts` 里 `hits.length > 1` 那一行（落回取第一处），
`changeList.test.ts:173`（现行 `:179`）的原文

```ts
expect(verdict.outcome).toBe("ambiguous");
```

变红：`expected 'drifted' to be 'ambiguous'`；`:185`（现行 `:191`）跟着红。

证伪 ②：`const hit = hits[index]` 改成 `hits[0]`，`:202`（现行 `:208`）的原文

```ts
expect(picked).toEqual({
```

变红。已用 `cp` 备份/还原。

守卫测试：`判定 · 不止一处就不猜` 三条。

### 判据 4 · 1 处已变：并排 diff 出现，三条出路都在

**处置：绿。** 分两半落地。

**面板那半（`b313a7b`）**：`drifted` 上摆的是三条——仍然应用 / 放弃 /
让 agent 按新原文重出。第三条不能少：没有它，作者只剩「照旧原文硬写进去」和
「白丢一条提议」，而他真正想要的是第三件事。

证伪：删掉「让 agent 按新原文重出」那个按钮，
`ChangeListPanel.test.tsx:163`（现行 `:211`）的原文

```ts
expect(screen.getByRole("button", { name: "让 agent 按新原文重出" })).toBeTruthy();
```

变红（`Unable to find role="button" and name …`）；`:172`（现行 `:220`）的点击那条
同样红。已用 `cp` 备份/还原。

「重出」= 往对话里发一条消息，**不新增端点、不自己造条目**——再要一版只能由 agent
再调一次写工具（后端合同写死了）。测试连带钉住这一点：走完这条路，网络上一次
非 GET 都不许多出来。消息里带上现在的那一段，因为 agent 手上那份 base 已经旧了。

**判定层那半（`4903fbe`）**：`text.replace` 之外的三种 kind 没有锚，比的是 base 里
那一个字段的整体。四条变异各自单独跑红：

- `case "text.insert"` 改走 `assessTextReplace` → `changeList.test.ts:227`（现行 `:233`）
  与 `:242`（现行 `:248`）红。insert 的锚是空串，掉进计数分支就成了「认不出」。
- `assessNodeBody` 的 `str(payload, "description")` 改成 `"text"` → `:262`（现行 `:268`）红。
- 两处 `changedField` 的措辞改成 `null` → `:262`（现行 `:268`）、`:282`（现行 `:288`）红。
- card 的 kind 闸门改成 `cardKind === null`（跟后端一样什么都收）→ `:304`（现行 `:310`）的原文

  ```ts
  expect(verdict).toEqual({ outcome: "unrecognised", kind: "card.description" });
  ```

  变红。**这一条守的是「不跟后端一样赌」**：`target.kind` 不是 concept/relation 时走
  「认不出」，不默认当 relation——赌错了是把改动写到另一张表上。

已用 `cp` 备份/还原。

### 判据 5 · 清单不撒谎

**处置：绿。** 不变量 `adopted ⟹ 真落盘` 这个方向永远成立。写入链是乐观的、没有单笔
完成 promise，所以采纳不去 await 一个不存在的东西，而是看 `saveStatus` 落定：
`saved` 才发 `PATCH status=adopted`，`error` 就不发、条目留 `pending`。
不变量是单向的——只会保守（顶多让作者再点一次），不会撒谎。

证伪：把顺序改成「先标 adopted 再写」，
`ChangeListPanel.test.tsx:246`（现行 `:284`）的原文

```ts
expect(patches(sent)).toHaveLength(0); // 状态一个字都没记
```

变红：`expected [ { …(3) } ] to have a length of +0 but got 1`；
正路那条 `:219`（现行 `:255`）的原文

```ts
expect(seen.applied).toEqual([
```

也一起塌：`expected [] to deeply equal [ { to: 'chapter', …(2) } ]`（写还没发出去）。
已用 `cp` 备份/还原。

连带的两条设计决定，写在实现注释里：
- 写失败时**不拼第二句失败文案**——横条已经把原因说清楚了（写入通路规格 §4.1
  「措辞只在一处组装」）。
- 收了口的条目（`adopted` / `rejected` / `superseded` / `stale`）**不再跑 `assess`**。
  那个函数回答的是「现在应用它会怎样」，对一条已采纳的条目问这个只会得到胡话——
  正文早被这一条自己改过，锚点自然找不到，屏幕上就会出现「已采纳」底下写着
  「目标已经找不到」。

测试里那条 PATCH 的桩**真的记下状态**：条目状态是服务端的事实，重读回来必须能看见
它变了，否则「记上了没有」在测试里根本无从分辨。

守卫测试：`面板 · 清单不许撒谎` 三条。

### 判据 6 · 编辑不产生新版本

**处置：绿。** 一条 `PATCH …/payload` 改的就是这一条，回来的那一条就地换掉本地这一条。
条目数不变、`variantIndex` 不变，后端把 `editedByAuthor` 立起来，面板挂一个「作者已改」。

证伪：把就地替换改成本地 append 一条，
`ChangeListPanel.test.tsx:316`（现行 `:513`）的原文

```ts
expect(screen.getAllByRole("listitem")).toHaveLength(1);
```

变红（条目数变 2）。已用 `cp` 备份/还原。

两条实现决定：
- 本地再 append 一条「作者版」是另一回事——同一个 `variantGroup` 里凭空多出一版，
  而「再要一版」只能由 agent 再调一次写工具（后端合同写死了）。
- 改写**从 agent 的原话开始改**，不是从判定算出来的 `proposed`：后者是「换完之后整段
  长什么样」，拿它当 payload，下一次判定会把整段当成要替换进去的内容。读写走
  `changeList.ts` 的 `proposedText` / `withProposedText`，键名和四条判定读的是同一张表。

### 判据 7 · 着色复用

**处置：绿。** `Marks` 用的三串 class 与 `VersionDiff.tsx:66-71` 逐字相同。同一个应用里
「加了什么、删了什么」只该有一种长相，作者不必在两处各学一遍，而且没有任何东西会
提醒改色的人还有另一处。

证伪：把两串换成另一套颜色（`#e3f2ff` / `#fff0d6`），
`ChangeListPanel.test.tsx:88`（现行 `:166`）的原文

```ts
expect(removed.className).toBe("rounded bg-[#f6e0e0] text-[#9c4c4c] line-through");
```

变红：`expected 'rounded bg-[#fff0d6] text-[#8a5a1f] l…' to be 'rounded bg-[#f6e0…'`。
已用 `cp` 备份/还原。

该测试的锚点与提议**一个字都不重合**（甲乙丙 / 丁戊己）：`diffChars` 是 LCS，字面重合
会让它在中间挑出共用字分块，断言就成了在测 diff 的分块而不是颜色。

### 判据 8 · 采纳前有历史点，且一个 set 只有一个

**处置：绿。** `08-25-history-versions/prd.md:17` 四个自动保存事件的第一条就是
「应用变更集之前」，后端 `history.py:321` 的 `before_apply()` 写好之后全仓没有任何地方
调用它。这一波接上。

**8a（body 是 `{"source":"before-apply"}`，不带 `label`）**——三个 `before-*` 的文案由
后端单点决定（裁决 §九），前端再编一句「应用变更前」就是把同一句话的第二个来源造回来。

现行守卫：`面板 · 动手之前先留一个回得去的点` ›
`saves a before-apply point first, and lets the backend name it`（`ChangeListPanel.test.tsx:347`）：

```ts
expect(body).toEqual({ source: "before-apply" });   // :357
expect("label" in body).toBe(false);                // :359
```

传输层那半在 `writes.test.ts:634` `omits the label key entirely for an automatic before-apply point`：

```ts
expect(sent(spy).body).toEqual({ source: "before-apply" });   // :640
```

**8b（一个 set 一个点，重挂之后还成立）**——判「是不是第一次」用**服务端回来的条目
状态**（这个 set 里有没有 adopted / superseded），不是组件里的一个布尔：布尔跟着重挂
回到 false，同一个 set 就又多一个点。测试里特意重挂一次。
守卫：`keeps one point per change set even across a remount`（`:372`），
断言 `expect(points(sent)).toHaveLength(1);`（`:418`）。

**8c（点没存下来就到此为止）**——不写入、不 PATCH、条目留 `pending`，而且措辞
**点名是历史点**，不含混成一句「保存失败」：这两件事的下一步不一样。
守卫：`does not touch the work at all when the point could not be saved`（`:395`）：

```ts
expect(seen.applied).toHaveLength(0);                                    // :404
expect(seen.flushes).toBe(0);                                           // :405
expect(sent.filter((one) => one.method === "PATCH")).toHaveLength(0);   // :406
expect(screen.queryByText("已采纳")).toBeNull();                          // :407
expect(
  screen.getByText(
    "采纳前要先存一个「应用变更前」的历史点，这一步没成功，所以这一条没有写进作品、也没有记成已采纳。可以再点一次。",
  ),
).toBeTruthy();                                                          // :410-414
```

四条变异，各自单独跑红（已用 `cp` 备份/还原）：

| 变异 | 变红的 |
| --- | --- |
| 去掉 `ensurePoint` 那一步 | 8a / 8b / 8c 三条全红 |
| 失败也继续（`return true`） | 只有 8c 红 |
| 前端自己编 `label` | 只有 8a 红 |
| `writes.ts` 无条件带 `label` | `writes.test.ts:634` 那条红 |

连带的改动：采纳因此老实 await 一次服务端答复（写入通路规格 §6.4），判据 5/12 那三条
测试跟着从同步断言改成 `waitFor`；**点击那一刻读 `saveStatus` 的闸没变**。

### 判据 10 · insert 的落点要说出来（裁决 Q1）

**处置：绿。** `text.insert` 的 `target` 里根本没有第二个位置字段，落点只能是本章末尾。
不写出来，作者只看见一段新文字，不知道它会落在哪儿。

证伪：删掉「将追加到本章末尾」那段 → `面板 · 落点和落差都得说出来` ›
`says where an insert will land`（`ChangeListPanel.test.tsx:419`）的原文

```ts
expect(await screen.findByText("将追加到本章末尾")).toBeTruthy();   // :432
```

变红。已用 `cp` 备份/还原。

### 判据 11a / 11b · 时间点上的那份落差（裁决 Q5）

**处置：绿。** 卡的描述有两份——`concept.description` 是初始那一列，`card_snapshot` 是
逐时间点的覆盖。提议改的、`proposal_base` 存的、写下去的全是**初始那一列**。作者停在
一个有覆盖的时间点上时，采纳完屏幕上那句话不会变，所以采纳前必须把这个落差说出来。

**当且仅当这一刻真有覆盖时才说**：无条件挂着就是一句常驻噪音，真正有落差的那一次
跟着被略过。

两条变异各自单独跑红（已用 `cp` 备份/还原）：

| 变异 | 变红的测试 |
| --- | --- |
| 删掉落差那段 | `warns when the card reads differently at the moment the author is standing in`（`:448`，断言在 `:462`） |
| 落差改成无条件显示 | `keeps quiet when this moment has no override of its own`（`:465`，断言 `expect(screen.queryByText(NOTE)).toBeNull();` 在 `:479`） |

那句话的原文（`ChangeListPanel.test.tsx:445-446` 的 `NOTE`）：

```ts
"这条改的是卡片的初始描述；你现在停在「第三章之后」，那一刻这张卡另有一份描述，屏幕上不会立刻变。"
```

`timePoint` 走面板 prop，**不进 `WorkText`**：判定层不知道作者停在哪一刻，也不该知道
（裁决 Q5 原话）。**没有在前端擦这个影子，也没有动后端。**

### 判据 12 · 预存的写入失败挡住状态 PATCH（裁决 Q9）

**处置：绿。** 按下「应用」那一刻链上就挂着一次没收场的失败：作品那一笔照发，但条目
状态**不记**，条目停在 `pending`，面板把这件事说给作者听。

不能等结果再判——`writeQueue.handleSuccess` 会在下一笔成功时把 `failed` 清掉、接着报
`saved`，骑着那一档记 `adopted` 等于拿别人的成功给这一笔担保。所以这是**点击那一刻的闸**。

不加跨库事务、不加本地补偿状态（`design.md §4.4`，裁决 Q9 原话）：作者按提示再点一次，
那才是真正把两边对齐的路。

证伪 ①：删掉 adopt 里的 `saveStatus === "error"` 那一闸 → PATCH 发了出去，
`ChangeListPanel.test.tsx:269`（现行 `:307`）的原文

```ts
expect(patches(sent)).toHaveLength(0);
```

变红。

证伪 ②：把提示语藏掉 → `:275`（现行 `:313`）的原文

```ts
screen.getByText("这一条已经写进作品了，但清单状态没记上；再点一次采纳会撞上「原文已变」。"),
```

变红（找不到那句话）。已用 `cp` 备份/还原。

守卫测试：`面板 · 清单不许撒谎` › `will not ride a healed chain when the failure was already there`。

---

## 裁决 §七 · 措辞只说到这一段

**处置：绿（两半都落地）。**

**判定层那半**已经在判据 1 的第三条里：verdict 的 `current` / `proposed` 只到这一段为止，
这一层从不产出章级断言（`判定 · 不许整章比对` › `shows only the anchor's own paragraph, never the whole chapter`）。

**面板那半**：`ready` 读作「这一段可以照原样替换」。判定按自然段比、从来没算过整章；
面板替它把话说满，就是拿一句应用无从知道的事去哄作者——同一章别处可能刚被改过。

证伪：改成章级断言「本章未改动，可以直接应用」，
`ChangeListPanel.test.tsx:110`（现行 `:185`）的原文

```ts
expect(await screen.findByText("这一段可以照原样替换")).toBeTruthy();
```

变红（`Unable to find an element with the text: 这一段可以照原样替换`）。
已用 `cp` 备份/还原。

## 裁决 Q3 · 四个重读时机

裁决列了四个：挂载时 / 切回页签时 / 采纳·拒绝·编辑·再要一版之后 / 一个显式的刷新动作。

- 前两个由挂载点的条件渲染兜住：`MarginPanel` 三格是 `a ? … : b ? … : c`，切走就卸掉，
  切回来就是一次重挂 = 一次重拉。`VariantAWrite.tsx` 里写了注释说明**为什么不能改用
  `hidden`**（那会让这条时机失效）。
- 采纳与拒绝本来就跟着 `reload`。
- **缺的两个在 `de03c79` 补上。**

**显式的「刷新」。** 这一格**不轮询**——定时刷新会在作者读到一半时把列表换掉，和
`design.md §5.2` 拒绝「定时存快照」是同一条理由；也没有谁在 agent 刚提完之后推给它
（那要扩 `CollabThread.tsx`，另一个波次）。两条都没有，作者盯着这一格的时候 agent 新提
出来的东西就没有任何一条路能出现在屏幕上，除非他切走再切回来——而那不是一个作者会
想到的动作，它只是恰好触发了重挂。失败那一档里它同时是「再读一次」。

**「再要一版」之后跟一次重读。** 照裁决的时机表办，但它几乎一定是空跑一趟：重出的那
一条要等 agent 再调一次写工具，一轮要等模型往返，这次重读发生在那之前。真正接得住它
的是那个显式的刷新。注释里写明了，**不假装它管用**。

证伪（守卫：`面板 · 作者能自己叫它再读一遍`，读回一条 → 往服务端那份清单里再塞一条 →
点「刷新」→ 新那条必须出现）：

- 把 `onRefresh` 改成空函数 → `ChangeListPanel.test.tsx:596` 的原文

  ```ts
  expect(await screen.findByText("庚辛壬")).toBeTruthy();
  ```

  变红（`Unable to find an element with the text: 庚辛壬`）。
- 把列表那一档的 `{refresh}` 删掉 → `:594` 的原文

  ```ts
  fireEvent.click(screen.getByRole("button", { name: "刷新" }));
  ```

  变红（`Unable to find an accessible element with the role "button"`）。

两次都只红这一条（18 passed 1 failed），还原后 19 passed 0 failed。已用 `cp` 备份/还原。

---

## 已知缺口（请评审按这三条看，别当成漏做）

### 缺口 1 · 「让 agent 按新原文重出」这一波没把话发出去

按钮在、点得动、消息**拟好了**，但**没有替作者发出去**：这一波它只把作者带到页边的
「协作脉络」那一格。

原因：发消息的口子是 `runtime.thread.append`，它在 `CollabThread.tsx` 的 `PinnedThread`
内部，`useAgUiRuntime` 也是在那里本地创建的——组件外没有任何现成的缝。要接上就得给
`CollabThread` 加一个 append/draft prop，而 `CollabThread.tsx` **不在本波允许动的文件里**，
裁决 Q3 又明写「不动 `CollabThread.tsx`」。

权衡过三条路，选了第三条：

1. 静默 no-op —— 按钮点了什么也不发生，等于撒谎；
2. 在 `VariantAWrite.tsx` 里另造一套发消息的 UI —— 那个文件本波的授权是「只挂面板」，
   而且会多出第二处措辞来源（违反规格 §4.1）；
3. **切到「协作脉络」那一格** —— 有真实、可见、方向正确的效果（把作者带到对话前），
   而且**不撒谎**：作者一眼就能看见那句话没有出现在对话里，会自己补发。

选择的理由逐字写在 `ChangeListPanel.tsx` 的 `onAskAgain` prop 文档注释里和
`fe85da2` 的提交信息里。**建议单独派一格小波次**：给 `CollabThread` 加一个 append/draft
入口，把拟好的那句话真正送进对话。

### 缺口 2 · 挂载本身没有测试守卫

`VariantAWrite.tsx` 的第三个页签、`ChangeListTab` 喂进面板的那几个 prop（屏幕上那份
正文、初始描述表、`timePoint`、三条采纳路径、`flushCardWrites`）**没有自动化守卫**——
`VariantAWrite.test.tsx` 不在允许动的文件里，裁决 A 又明写「扩的只有
`ChangeListPanel.test.tsx` 这一个文件，别顺手再扩别的」。

所以派工单 §八 那四种情形是 Pi **手工**要走的，面板上都能真的走一遍：

1. 提议 → 作者改原文 → 采纳
2. 提议 → 作者删掉那段 → 采纳
3. 锚定原文全章出现两次 → 采纳
4. 提议改某描述 → 作者先改了同一处 → 采纳

判定层和面板层各自的守卫是绿的；**接线那一层只有类型检查和手工**。

### 缺口 3 · 裁决 §九 引的行号偏一行（事实是对的）

裁决 §九 说 `label` 在 `schema.ts:1235`。交付 sha 上 `:1235` 是文档注释
`/** HistoryCreate */`，类型开在 `:1236`，`label?: string | null` 在 `:1238`。
**结论没受影响**——`HistoryCreate.label` 确实是 `?`（可省），所以「不带 label 这个键」
是合法请求，判据 8a 成立。只是行号指针差一行，记一笔免得下次照着行号跳错地方。

---

## 一路上没有做的事（逐条对照约束）

- 没跑 `npm run api:generate`；`frontend/src/api/schema.ts` 未手改（`git show --name-only`
  逐格可核，我的 15 格里没有它）。
- `backend/**` 一个文件都没动；工作树里 be worker 的未提交改动没碰、没 `checkout`。
- 没有 `git add -A` / `git add .` / `git commit -a`；每格都是逐路径 add。
- 没有 `merge` / `rebase` / `switch` / `checkout <branch>` / `stash` / `reset --hard`；没合 `main`。
- 证伪实验一律 `cp` 备份/还原，没用 `git checkout <file>`。
- 没起开发服务器做验收，全部走 vitest。
- 没动 `toolSummary.ts`（裁决 Q10）、没动 `CollabThread.tsx` / `HistoryPanel.tsx` /
  `session.tsx`、没在前端擦时间点那个影子（裁决 Q5）、没加跨库事务和本地补偿状态（裁决 Q9）。
- `VariantAWrite.tsx:908-922` 那段过时注释**按裁决 Q6 没改**（「延后不是取消」，
  w7:p1 已记账，本波并完单独派一条小修）。

## 验证

交付 sha `de03c79` 上 `npm run verify` 全绿（负载 6.83，未触发裁决里说的假红）：

```text
api:check   src/api/schema.ts matches the backend's OpenAPI document.
typecheck   （tsc --noEmit，无输出）
test:run    Test Files  49 passed (49)
            Tests       1155 passed (1155)
build       ✓ built
```

每一格提交前都单跑过该格的测试文件并做过证伪，逐格的数字写在各自的提交信息里
（`git log 700e58f..de03c79` 可逐条查）。

---
---

# 补一波 · 挂上了但没有守卫，外加 `ensurePoint` 的两个洞

派工单：`brief-fe-mount-and-point-holes.md`，基线 **`de03c79`**（也就是上面那份报告的
交付 sha）。三格三个 commit。

> 先更正一句：那张单子 §七 说「`wave-3-fe-report.md` 不存在」。它在
> `.trellis/tasks/archive/2026-09/08-25-change-list/wave-3-fe-report.md`，`f6d8372` 提交的，就是上面
> 那一整份。本节是接在它后面的续写，不是重写。

## 三个 commit

| commit | 这一格 |
| --- | --- |
| `7505219` | `test(change-list): 给「变更清单」那一格的接线补上守卫`（判据 1 / 2 / 3） |
| `95b32ef` | `feat(change-list): 「按新原文重出」真的把那句话送进脉络`（判据 4） |
| `285203c` | `fix(change-list): 打点的凭据只认本 set 里的 adopted`（判据 5 / 6 / 7） |

## 一、挂载那 145 行 · 三条守卫（`7505219`）

`VariantAWrite.test.tsx` 这一单准动了（原来的裁决 A 把它挡在外面，那正是上面「缺口 2」
的成因）。三条变异各对应一条守卫，都在 `frontend/src/variants/VariantAWrite.test.tsx`：

| 变异 | 守卫（测试函数名） | 结果 |
| --- | --- | --- |
| `writeCardText(..., nowTimeId, ...)` | `卡片那一条写的是初始那一份，不是作者停着的那一刻` | **红** |
| `chapters[id] = item.text` | `章的正文取屏幕上那一份，作者刚敲的那几个字也算数` | **红** |
| 「变更清单」整格渲染成 `null` | `「变更清单」这一格挂的是清单面板本身` | **红** |

**更正上面「缺口 2」的判断。** 我在 `f6d8372` 里说这一层钉不住、只能手工走——错了。
钉得住：`VariantAWrite.test.tsx` 里本来就有一套挂 `MarginPanel` 的现成脚手架（stub 掉
fetch 之后整棵会话都能渲染），第三格的三条判断都能从屏幕上问出来，不必拖进半个 session。
当时的结论是从「这个文件不在允许清单里」倒推出来的，不是从结构上验过的——
**「不许改」和「钉不住」是两件事，我把它们说成了一件。**

整格摘掉那一条（判据 3）红得最响：同一次变异让 4 条一起红（三条守卫加上后面那条发送口
的守卫），因为面板不在了，什么都问不出来。

## 二、`onAskAgain` 接上发送口（`95b32ef`）· 裁决 Q3 收窄后的形状

w7:p1 把裁决 Q3 收窄了：**为了接上发送口准动 `CollabThread.tsx`；主动推送仍然不做。**
两条不许仍在：不新增端点、不前端造条目；`runtime` 不许提到 `CollabThread.tsx` 外面。

先说那个缺口的真身，它比「没接」更难看：`ChangeListPanelProps.onAskAgain` 是
`(text: string) => void`，`ChangeListTab` 挂的是 `() => void`。**少参数是合法子类型**，
所以拟好的那句话是被静默丢掉的，`tsc` 一个字都不会说。修的第一步就是把
`ChangeListTab` 的这个 prop 拓宽成 `(text, threadId) => void`。

形状（三层，各自的理由都写在源码注释里）：

- `CollabThread.tsx` 导出 `PendingAsk = { id, threadId, text }`，`PinnedThread` 收
  `pendingAsk` / `onPendingAskSent` 两个可选 prop，用一个 `useEffect` 消费它。
  - 走的是**同一个 `send`**，不是第二个 `runtime.thread.append` 调用点——清单原文、
    待写入 flush、失败清除都在 `send` 里，另开一个口子就会漏掉这三件事。
  - 记账按 `id` 不按文本：`send` 的身份每次 render 都变（`onFlushWrites` 是内联的），
    effect 会反复重跑，需要一本账；而按文本去重会把「同一处再点一次重出」当成重复
    ——作者要的恰恰是再来一版。
  - `threadId` 对不上时**留着不发**，不是丢掉。那句话里带着「现在是：<那一段原文>」，
    发进另一章的脉络就是答非所问；而丢掉就是把这一节要修的 bug 又犯一遍。
- `VariantAWrite.tsx` 的 `MarginPanel` 持有 `pendingAsk`。**它非在这一层不可**：
  「切走就卸掉」是上面那份报告自己立的前提（三格是 `a ? … : b ? … : c`），
  拟好那句话的 `ChangeListTab` 在切走的那一刻就卸了，状态放在它里面等于放进卸载里。
- `CollabTab` 只是把这两个 prop 往下透。

守卫：`VariantAWrite.test.tsx` 的
`「让 agent 按新原文重出」把拟好的那句话送进了对话`——从 `/agent/chat` 请求体里把
user 消息捞出来，断言它含**当前那一整段原文**、含改前的字、不含改后的字。
（`stubChangeList` 为此补了两条 agent 路由；`probeModel()` 那次无 body 的 POST 要回 400，
否则输入框是禁用的。）

## 三、`ensurePoint` 跨集的 `superseded` · 修法裁决（`285203c`）

**裁决：去掉 `superseded`，只认 `adopted`；凭据仍旧取自服务端回来的条目状态。**

理由分三段：

1. **为什么 `superseded` 是错的。** `backend/change_set.py` 的 `_group` 按
   `{thread_id, kind, target}` 算 group，里面**没有 set_id、没有 round_id**，docstring
   自己写着这是 cross-change-set；而变更集是**按轮**建的。所以第二节那条路（让 agent
   按新原文再提一版）必然造出同一个 group、不同的 set。采纳其中一轮那条时，
   `update_status` 那条 `UPDATE … WHERE variant_group=? AND id<>?` **不带 set 过滤**，
   会把另一轮 set 里的同组条目连带置成 `superseded`——而那个 set 从来没有打过点。
2. **为什么去掉它不会漏。** 采纳一条时后端先把**这一条自己**置成 `adopted`，置
   `superseded` 的只是同组**别的**条目。所以凡是在某个 set 里真的发生过采纳，那个 set
   里就一定留着一条 `adopted`。`superseded` 认得到而 `adopted` 认不到的情形，只有跨集
   那一份——恰恰是错的那一份。**它加不进任何正确的判断，只加错的。**
3. **为什么不退回成纯 ref。** ref 跟着重挂回到 `false`，同一个 set 就又多一个点；
   `keeps one point per change set even across a remount` 钉的就是这条，也是裁决 3
   明禁的。所以凭据留在服务端事实那一侧，只是把认的范围收到「本 set 内由采纳留下的
   那一份」。

顺带写进注释的一句：`rejected`（放弃不碰作品）和 `stale` 同样不算，**这里不能简化成
`!== "pending"`**。

## 四、`VariantAWrite.tsx` 那句陈旧依据 · 竞态我判成仍然成立

原注释说「写入队列的 `onStatus` 也没有接出来（`session.tsx` 那边挂的是
`ignoreWriteStatus`）」。事实核过了：**`ignoreWriteStatus` 全仓不存在**，只剩这行注释和
`08-25-agent-conversation-tools/research/fe-w2-evidence.md` 在转述它。真实接线是
`session.tsx` 把 `setSaveStatus` 挂在 `onStatus` 上，会话对外暴露 `saveStatus`
——「变更清单」那一格用的就是它。这句依据改掉了。

**结论没跟着改：竞态仍然成立。** 判断的理由换了一条：

- `saveStatus` 是**整条链的档位**，不是这一笔的完成信号。链只有一条、所有槽共用，
  `saved` 的含义是「链空了且当下没挂着失败」——可能是别人那一笔落的。
- 这一刻本来就没有待写入时，档位早已停在 `saved`/`idle`，等它等于没等。
- `ChangeListPanel` 那边敢用它，靠的是「**先见 `saving`、再见落定**」这套两拍判断
  （见 `adopt` 和它下面那个 effect，以及 `STRANDED` 那段注释），而那需要跨几次 render
  去看档位跳变。`onFlushWrites` 是在 `send` 里**同步**调的，没有那个余地；就算硬做，
  也会让这一次发送去等一笔**不相干**的写入。

所以修法照旧：等 `flush()` 返回 Promise，把这个回调改成 async，并把 `CollabThread` 的
`onFlushWrites` 类型放宽成 `() => void | Promise<void>`。这段计划原样留在注释里。

`fe-w2-evidence.md` 里那句转述**没有改**：它是波 2 当时的证据记录，改它等于改历史。
记一笔在这里。

## 五、八条判据的实际结果

| # | 变异 | 要求 | 实际 | 咬住它的 |
| --- | --- | --- | --- | --- |
| 1 | card 分支 `null` → `nowTimeId` | 必红 | **红** 59/1 | `卡片那一条写的是初始那一份，不是作者停着的那一刻` |
| 2 | `drafts[id] ?? item.text` → `item.text` | 必红 | **红** 59/1 | `章的正文取屏幕上那一份，作者刚敲的那几个字也算数` |
| 3 | 「变更清单」整格 → `null` | 必红或说明 | **红** 56/4（钉得住，见第一节） | `「变更清单」这一格挂的是清单面板本身` 等 4 条 |
| 4a | `send(pendingAsk.text)` → `send("")` | 必红 | **红** 59/1 | `「让 agent 按新原文重出」把拟好的那句话送进了对话` |
| 4b | 删掉 `send(...)` 这一行（回到今天的行为） | 必红 | **红** 59/1 | 同上 |
| 5 | 单子里那段可粘复现 | 先红后绿 | 修前 **红** 21/1（`expected [] to have a length of 1`），修后 **绿** 22/0 | `still points in a set whose only settled item was superseded from another set` |
| 6 | `already` 里加 `\|\| one.status === "rejected"` | 必红 | **红** 21/1 | `still points after a discard — rejecting an item writes nothing, so nothing was pointed` |
| 7 | 去掉插入落点那道 `outcome` 闸门 | 必红 | **红** 21/1 | `does not promise a landing spot for an insert whose chapter is gone` |
| 8 | **反向**：`ChangeApply` 加第四种写入目标 | 必须全绿 | **全绿** 304 files / 1162 passed / 0 failed，`tsc --noEmit` 干净 | —— |

判据 8 加的是 `{ to: "nodeTime"; nodeId; timePointId }`：类型（`changeList.ts` 的
`ChangeApply`）、判定（`assess` 的分流加一个 `assessNodeTime`）、`applyToWork`
（`VariantAWrite.tsx` 里多一条 `session.updateNode(..., { timePointId })`）三处一起改对，
**一条测试都没红**——守卫钉的是「这几处不许分叉」，不是写死的那张清单。验完用 `cp` 还原。

所有证伪都改文件后用 `cp` 备份还原，`diff -q` 逐次核过。

## 六、验证

```text
npm run verify   exit 0
api:check        src/api/schema.ts matches the backend's OpenAPI document.
typecheck        （tsc --noEmit，无输出）
test:run         Test Files  49 passed (49)
                 Tests       1162 passed (1162)
build            ✓ built
```

1155 → 1162：**净加 7 条，一条都没变松**（`7505219` +3、`95b32ef` +1、`285203c` +3）。

## 七、上面「已知缺口」那三条的现状

- **缺口 1**（「让 agent 按新原文重出」没把话发出去）—— **已关**，见本节第二节。
  当时选的第三条路（只切格不发）是在裁决 Q3 下能做的最好一版，裁决收窄之后就不必了。
- **缺口 2**（挂载本身没有守卫）—— **已关**，见本节第一节。同时更正当时那句
  「钉不住」的判断：钉得住，当时是把「不许改」当成了「钉不住」。
- **缺口 3**（裁决 §九 引的行号偏一行）—— 不变，只是一条记账。

## 八、这一波同样没做的事

- `backend/**` 一个文件都没动（be 的未提交改动在树上，没碰、没 `checkout`）。
- 没手改 `frontend/src/api/schema.ts`，没跑 `api:generate`。
- 提交一律逐路径 `git add`；没有 `-A` / `.` / `commit -a`。
- 没有 `merge` / `rebase` / `switch` / `checkout <branch>` / `stash` / `reset --hard`；没合 `main`。
- 没起开发服务器；全部走 vitest。
- 没动 `toolSummary.ts`（Q10）；没在前端擦时间点那个影子（Q5）；没加跨库事务或本地
  补偿状态（Q9）；`VariantAWrite.tsx` 里裁决 Q6 点名的那段过时注释仍然没改
  （「延后不是取消」，本波只改了 §六 点名的**另一段**）。
- `runtime` 没有被提到 `CollabThread.tsx` 外面；没新增端点；前端没有自己造条目。

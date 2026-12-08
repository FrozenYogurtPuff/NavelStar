# L0 探针：回答到一半换页，这一轮断不断

> 前端 2026-09-17。只探，不改产品代码、不提交测试。
>
> - **在哪跑的**：`a083cc2` 的游离检出（`git worktree add --detach`，`node_modules` 软链主检出），做完已删掉。主检出里 `frontend/src/**`、`frontend/e2e/**` 一行没动。
> - **两层都探了**：
>   - **组件层**：在 `VariantA` + `SessionProvider` 的真组合上，用一个会记状态的假后端，把第 2 句的 SSE 流压住，再由测试一步步放行。
>   - **浏览器层**：真 `create_app` + 真 uvicorn，只把模型换成一个说到一半会停在闸文件上的脚本模型；加上真 vite（`VITE_API_TARGET` 指过去）和 headless chromium。样例包用 `python -m backend.seed --sample` 造在临时目录里，`NAVELSTAR_CONFIG_HOME` / `XDG_CONFIG_HOME` 隔离。没开作者的 Chrome，没碰 5174 / 8000 / `data/`。
> - **为什么浏览器层也要跑**：组件层只看得到「客户端这一头中止了请求」。「后端断开后还跑不跑完、第二条进不进库」是后端的事，组件层只能假设。组件层按**最乐观**的假设写（后端照常跑完、整轮存下），浏览器层看真后端实际怎么做。
> - **副本里唯一的配置改动**：vite 的 `cacheDir` 指到 scratchpad（附录 D）。`node_modules` 是软链，不改的话浏览器层起的 vite 会和作者 5174 共用 `node_modules/.vite` 这份依赖缓存。
> - **截图**在会话 scratchpad 的 `probe-shots/{control,switch-and-back,stay-away}/NN.png` 下，不进仓库。下文引用时只写 `场景/NN.png`。

## 造出来的那一刻（三个场景共用的前半段）

1. 创作页，第三章「青绫纸」，进到正在说的那一条。
2. 发第 1 句（当场说完、存下），让导航条有两轮可画。
3. 发第 2 句。模型先调 `propose_text_change` 提议 #1（进库），再说「先提一条，」，然后**停住**（组件层是流不再推事件；浏览器层是脚本模型 `await` 闸文件）。
4. 等卡 1 和「先提一条，」都上屏，在输入框里打「还没发出去的这一句」，不发。

**这一刻屏幕上的样子**（浏览器层快照 A，组件层完全一致；截图 `switch-and-back/00.png`）：
- 第 2 轮在，卡 1「待你处理」在，「正在读作品…」在；
- 导航条两根：`第 2 轮：第二句：这一段浆色再想想。 [琥珀点]`；
- 「＋ 新对话」按不下（正在回答）；
- 输入框里是「还没发出去的这一句」；
- 后端：提议 #1 `pending`，存下的轮只有第 1 轮。

**对照组（不换页，直接放行）**：两层都得到完整的一轮——卡 2 上屏、「再提一条，说完了。」上屏、「正在读作品…」消失、导航条第 2 轮带琥珀点、输入框里的字还在。浏览器层后端日志：提议 #2 进库，`save_round … tool_calls=2`（截图 `control/01.png`）。**所以下面的差异都是换页造成的，不是夹具的问题。**

---

## 逐问结论

### 1. 回答中从创作页换到故事计划页，再换回创作页

**浏览器层（真后端）**：
- 点「故事计划」的同一刻，浏览器里那条 `POST /api/agent/chat` 报 `net::ERR_ABORTED`；
- 后端日志同一刻出现 `模型流被打断：…工具返回 1 次后的模型调用：CancelledError`；
- 之后后端再没有提议、没有 `save_round`；
- 换回创作页，进到正在说的那一条：**只剩第 1 轮**（`switch-and-back/04.png`、`05.png`）。

**组件层**：点「故事计划」的同一刻，这条请求的 `AbortSignal` 触发（`client 请求的 AbortSignal 触发了 abort`，与新挂上的协作格去读记录是同一毫秒）。

**这一轮最后是什么样：整轮不见了。**
- 问句、卡 1、说了一半的回答都从屏幕上消失。
- **没有**「无响应」，**没有**「这一轮没有说完」，什么提示都没有。
- 导航条只剩一轮，所以整条收起不画。
- 「＋ 新对话」又按得下了。

### 2. 放行之后，后面那几个事件还收不收得到

**收不到。**
- 浏览器层：开闸时模型早已被取消（闸从没被读到），后端一个事件都没再发。开闸后在创作页等 10 秒，卡 2 没出现；再来回换一次页，还是没有（`switch-and-back/06.png`）；刷新整页之后，后端记录里仍然只有第 1 轮、提议只有 #1（快照 B8 的「后端」；B8 屏幕上进的是开页那条新对话，不作为这一条的证据）。
- 组件层（乐观假设：后端照常推完、整轮存下）：流里的事件都推进去了，但客户端早已中止读取，**屏幕上一个都没变**（B6）。直到**再换一次页**、协作格重挂、重新读记录，完整的第 2 轮（两张卡、整句回答、导航条带琥珀点）才出现（B7）。

### 3. 这一轮里第二条提议（换页期间 / 换回之后才到的）进没进库、有没有卡、导航条有没有

- **第二条：没进库。** 真后端在换页那一刻就取消了这一轮，提议 #2 根本没产生（三次快照里后端的「提议」始终只有一条）。
- **第一条（换页之前就进库的）：进库了，但没有卡。**
  - 那一轮没存下，记录里没有任何一轮带着它的 id，所以哪一页、哪条对话里都画不出它的卡。
  - 可是目录会数它：筛选写着「待你处理 1」，那一行写着「1 条提议没处理」（`stay-away/03.png` 的快照原文 `第3章 青绫纸第一句：先随便问问。当前1 条提议没处理1 轮刚刚`；`switch-and-back/01.png` 上是红点「1」）。作者点进去只看得到第 1 轮，**找不到这张待处理的卡**。
- **导航条**：换页后只剩一轮，整条不画；第 2 轮的琥珀点跟着没了。

### 4. 输入框里没发出去的字，换页回来还在不在

**丢了。**
- 两层都是：换到故事计划页时输入框已经是空的（它换到了侧栏最底下那一个），换回创作页还是空的。
- 对照组不换页时字一直在。

### 5. 换到故事计划页不回来，在那边等说完，再回创作页

**和第 1 问一样，没有任何区别。**
- 浏览器层：
  - 换到故事计划页就中止、后端取消；
  - 在那一页进到正在说的那一条，只有第 1 轮；开闸后等 10 秒没有卡 2，也没有后半句（`stay-away/01.png`、`02.png`）；
  - 回到创作页，目录上「1 条提议没处理」；进去仍只有第 1 轮（`stay-away/03.png`、`04.png`）。
- 组件层（乐观假设）：在故事计划页上一直看不到第 2 轮（那一页的协作格挂上时记录里还没有它，之后没人再读）；回到创作页、协作格重挂时才读回完整的第 2 轮（C3、C4）。

---

## 由此：协作格提到换页之外，是否必须排在 live 自动跨页跳转之前

**是。**

今天在回答途中换一次页，就会：
- 中止这条请求，并让真后端取消这一轮；
- 后面的提议不再产生，这一轮不会存下；
- 换页前已进库的提议变成「目录里算待处理、却没有卡可点」的孤儿；
- 输入框里的字丢掉。

live mode 的「每出一条就跳到一条」，第一次跳到别的页面就会掐断这一轮后面的所有提议。

另外两点：
- **这不是 live 才有的问题**：作者今天手动在回答途中点顶栏换页，就是上面这个结果。
- **只让后端断开后照样跑完也不够**：组件层已经表明，客户端这一头在换页后不会再收事件，要等下一次重挂协作格才读得回来。

---

## 原样输出

### 浏览器层

下面的事件序列里删掉了两类和对话无关的行，别的一行不动：`console.error Failed to load resource … 403 / 400 / 404`（第一次发问之前就有，对照组里一样有），以及开发用悬浮工具 Agentation 的 `Failed to initialize session` 警告。时间是驱动脚本的秒数；后端日志的秒数从后端起步算，两边差一个起步时间。

#### control：事件序列 + 后端日志

```
1.07 setup 后端与 vite 都起来了
2.59 浏览器→请求失败 GET /api/work net::ERR_ABORTED
3.10 操作 进正在说的那一条：返回当前
3.19 浏览器→请求 POST /agent/chat（有体）thread=chapter:c1~01M2QWVHJCRJK7GV1SPS9TS17H
3.19 操作 发送：第一句：先随便问问。
3.26 等 第 1 轮回答：true
3.28 浏览器→请求结束 POST /agent/chat（有体）读完
4.42 浏览器→请求 POST /agent/chat（有体）thread=chapter:c1~01M2QWVHJCRJK7GV1SPS9TS17H
4.51 操作 发送：第二句：这一段浆色再想想。
6.65 等 卡 1：true
6.70 等 「先提一条，」：true
7.59 快照 A. 模型停在闸前：第 2 句已提 1 条、说了「先提一条，」；输入框里打了字没发
7.59 操作 开闸
7.61 浏览器→请求结束 POST /agent/chat（有体）读完
7.67 等 卡 2：true
7.67 等 说完了：true
9.24 快照 Z. 不换页、开闸之后
----- backend log -----
   0.00s  后端起步：端口 18731，包 e2e-control/work.navelstar
   2.26s  模型开始：「第一句：先随」工具返回 0 次后的模型调用
   2.28s  模型正常结束：「第一句：先随」工具返回 0 次后的模型调用
   2.28s  save_round：thread=chapter:c1~01M2QWVHJCRJK7GV1SPS9TS17H user_message='第一句：先随便问问。' tool_calls=0
   4.75s  模型开始：「第二句：这一」工具返回 0 次后的模型调用
   4.81s  模型正常结束：「第二句：这一」工具返回 0 次后的模型调用
   4.85s  提议进库：967fca20-f8c1-4529-b6ac-c7e5e18059ec kind=text.replace position=0
   4.98s  模型开始：「第二句：这一」工具返回 1 次后的模型调用
   5.20s  模型说完「先提一条，」，开始等闸
   6.64s  闸开了（等了 1.0s），提议 #2
   6.64s  模型正常结束：「第二句：这一」工具返回 1 次后的模型调用
   6.64s  提议进库：a9f2e877-be79-4233-ba99-42a326f8bbcb kind=text.replace position=1
   6.64s  模型开始：「第二句：这一」工具返回 2 次后的模型调用
   6.64s  模型正常结束：「第二句：这一」工具返回 2 次后的模型调用
   6.64s  save_round：thread=chapter:c1~01M2QWVHJCRJK7GV1SPS9TS17H user_message='第二句：这一段浆色再' tool_calls=2

exit=0
```

#### control：每个快照（屏幕 DOM + 当时后端库里的状态）

```json
{"t": "7.58", "label": "A. 模型停在闸前：第 2 句已提 1 条、说了「先提一条，」；输入框里打了字没发", "屏幕": {"侧栏视图": "正在说的那一条", "轮": ["第 1 轮 · 刚刚第一句：先随便问问。回复过程 · 1 步第一轮的回答。", "第 2 轮 · 刚刚第二句：这一段浆色再想想。回复过程 · 2 步这一段可以照原样替换待你处理探针提议 #1逐字对照信是用旧年的青绫纸封的。"], "有": {"第2句": true, "先提一条": true, "说完了": false, "卡1": true, "卡2": false, "正在读作品…": true, "无响应": false, "这一轮没有说完": false}, "导航条": ["第 1 轮：第一句：先随便问问。", "第 2 轮：第二句：这一段浆色再想想。 [琥珀点]"], "＋ 新对话按得下": false, "输入框": "还没发出去的这一句"}, "后端": {"提议": ["967fca20-f8c1-4529-b6ac-c7e5e18059ec pending {\"text\":\"浆色也对不上，纸背还有一道暗记\"}"], "存下的轮": ["第一句：先随便问问。 → 第一轮的回答。 · 工具 0"]}, "截图": "probe-shots/control/00.png"}
{"t": "9.23", "label": "Z. 不换页、开闸之后", "屏幕": {"侧栏视图": "正在说的那一条", "轮": ["第 1 轮 · 刚刚第一句：先随便问问。回复过程 · 1 步第一轮的回答。", "第 2 轮 · 刚刚第二句：这一段浆色再想想。回复过程 · 3 步这一段可以照原样替换待你处理探针提议 #1逐字对照信是用旧年的青绫纸封的。"], "有": {"第2句": true, "先提一条": true, "说完了": true, "卡1": true, "卡2": true, "正在读作品…": false, "无响应": false, "这一轮没有说完": false}, "导航条": ["第 1 轮：第一句：先随便问问。", "第 2 轮：第二句：这一段浆色再想想。 [琥珀点]"], "＋ 新对话按得下": true, "输入框": "还没发出去的这一句"}, "后端": {"提议": ["967fca20-f8c1-4529-b6ac-c7e5e18059ec pending {\"text\":\"浆色也对不上，纸背还有一道暗记\"}", "a9f2e877-be79-4233-ba99-42a326f8bbcb pending {\"text\":\"浆色也对不上，墨色也不对\"}"], "存下的轮": ["第一句：先随便问问。 → 第一轮的回答。 · 工具 0", "第二句：这一段浆色再想想。 → 先提一条，再提一条，说完了。 · 工具 2"]}, "截图": "probe-shots/control/01.png"}
```

#### switch-and-back：事件序列 + 后端日志

```
1.09 setup 后端与 vite 都起来了
2.64 浏览器→请求失败 GET /api/work net::ERR_ABORTED
2.96 操作 进正在说的那一条：目录抬头上的「＋ 新对话」
3.02 浏览器→请求 POST /agent/chat（有体）thread=chapter:c1~01M2QWW7NH2Z7N50C42AF3M9E8
3.03 操作 发送：第一句：先随便问问。
3.05 等 第 1 轮回答：true
3.06 浏览器→请求结束 POST /agent/chat（有体）读完
3.60 浏览器→请求 POST /agent/chat（有体）thread=chapter:c1~01M2QWW7NH2Z7N50C42AF3M9E8
3.60 操作 发送：第二句：这一段浆色再想想。
3.66 等 卡 1：true
3.66 等 「先提一条，」：true
4.55 快照 A. 模型停在闸前：第 2 句已提 1 条、说了「先提一条，」；输入框里打了字没发
4.62 浏览器→请求失败 POST /api/agent/chat net::ERR_ABORTED
4.62 操作 换到「故事计划」
6.17 快照 B1. 刚换到故事计划页（没点任何东西）
6.22 操作 进正在说的那一条：目录里「当前」那一行
7.78 快照 B2. 故事计划页上进到正在说的那一条
7.85 操作 换到「创作」
9.40 快照 B3. 刚换回创作页（没点任何东西）
9.46 操作 进正在说的那一条：目录里「当前」那一行
11.02 快照 B4. 创作页上进到正在说的那一条（闸还关着）
11.02 操作 开闸
21.02 等 卡 2（留在创作页不动，最多 10s）：false
24.86 快照 B6. 开闸之后留在创作页不动
25.16 操作 换到「故事计划」
26.91 操作 换到「创作」
27.75 操作 进正在说的那一条：目录里「当前」那一行
37.75 等 卡 2（再来回换一次页之后）：false
39.31 快照 B7. 再来回换一次页之后
39.45 浏览器→请求失败 GET /api/work net::ERR_ABORTED
41.16 操作 刷新后进目录里那一条：目录抬头上的「＋ 新对话」
43.45 快照 B8. 刷新整页之后（开页停在目录，点了一次入口）
----- backend log -----
   0.00s  后端起步：端口 18731，包 e2e-switch-and-back/work.navelstar
   2.27s  模型开始：「第一句：先随」工具返回 0 次后的模型调用
   2.27s  模型正常结束：「第一句：先随」工具返回 0 次后的模型调用
   2.27s  save_round：thread=chapter:c1~01M2QWW7NH2Z7N50C42AF3M9E8 user_message='第一句：先随便问问。' tool_calls=0
   2.83s  模型开始：「第二句：这一」工具返回 0 次后的模型调用
   2.83s  模型正常结束：「第二句：这一」工具返回 0 次后的模型调用
   2.83s  提议进库：a0e78341-9dd4-4df8-a51f-679e5813e0a0 kind=text.replace position=0
   2.83s  模型开始：「第二句：这一」工具返回 1 次后的模型调用
   2.83s  模型说完「先提一条，」，开始等闸
   3.85s  模型流被打断：「第二句：这一」工具返回 1 次后的模型调用：CancelledError

exit=0
```

#### switch-and-back：每个快照（屏幕 DOM + 当时后端库里的状态）

```json
{"t": "4.55", "label": "A. 模型停在闸前：第 2 句已提 1 条、说了「先提一条，」；输入框里打了字没发", "屏幕": {"侧栏视图": "正在说的那一条", "轮": ["第 1 轮 · 刚刚第一句：先随便问问。回复过程 · 1 步第一轮的回答。", "第 2 轮 · 刚刚第二句：这一段浆色再想想。回复过程 · 2 步这一段可以照原样替换待你处理探针提议 #1逐字对照信是用旧年的青绫纸封的。"], "有": {"第2句": true, "先提一条": true, "说完了": false, "卡1": true, "卡2": false, "正在读作品…": true, "无响应": false, "这一轮没有说完": false}, "导航条": ["第 1 轮：第一句：先随便问问。", "第 2 轮：第二句：这一段浆色再想想。 [琥珀点]"], "＋ 新对话按得下": false, "输入框": "还没发出去的这一句"}, "后端": {"提议": ["a0e78341-9dd4-4df8-a51f-679e5813e0a0 pending {\"text\":\"浆色也对不上，纸背还有一道暗记\"}"], "存下的轮": ["第一句：先随便问问。 → 第一轮的回答。 · 工具 0"]}, "截图": "probe-shots/switch-and-back/00.png"}
{"t": "6.16", "label": "B1. 刚换到故事计划页（没点任何东西）", "屏幕": {"侧栏视图": "目录（正在说的那一条藏着）", "轮": ["第 1 轮 · 刚刚第一句：先随便问问。回复过程 · 1 步第一轮的回答。"], "有": {"第2句": false, "先提一条": false, "说完了": false, "卡1": false, "卡2": false, "正在读作品…": false, "无响应": false, "这一轮没有说完": false}, "导航条": [], "＋ 新对话按得下": true, "输入框": ""}, "后端": {"提议": ["a0e78341-9dd4-4df8-a51f-679e5813e0a0 pending {\"text\":\"浆色也对不上，纸背还有一道暗记\"}"], "存下的轮": ["第一句：先随便问问。 → 第一轮的回答。 · 工具 0"]}, "截图": "probe-shots/switch-and-back/01.png"}
{"t": "7.77", "label": "B2. 故事计划页上进到正在说的那一条", "屏幕": {"侧栏视图": "正在说的那一条", "轮": ["第 1 轮 · 刚刚第一句：先随便问问。回复过程 · 1 步第一轮的回答。"], "有": {"第2句": false, "先提一条": false, "说完了": false, "卡1": false, "卡2": false, "正在读作品…": false, "无响应": false, "这一轮没有说完": false}, "导航条": [], "＋ 新对话按得下": true, "输入框": ""}, "后端": {"提议": ["a0e78341-9dd4-4df8-a51f-679e5813e0a0 pending {\"text\":\"浆色也对不上，纸背还有一道暗记\"}"], "存下的轮": ["第一句：先随便问问。 → 第一轮的回答。 · 工具 0"]}, "截图": "probe-shots/switch-and-back/02.png"}
{"t": "9.40", "label": "B3. 刚换回创作页（没点任何东西）", "屏幕": {"侧栏视图": "目录（正在说的那一条藏着）", "轮": ["第 1 轮 · 刚刚第一句：先随便问问。回复过程 · 1 步第一轮的回答。"], "有": {"第2句": false, "先提一条": false, "说完了": false, "卡1": false, "卡2": false, "正在读作品…": false, "无响应": false, "这一轮没有说完": false}, "导航条": [], "＋ 新对话按得下": true, "输入框": ""}, "后端": {"提议": ["a0e78341-9dd4-4df8-a51f-679e5813e0a0 pending {\"text\":\"浆色也对不上，纸背还有一道暗记\"}"], "存下的轮": ["第一句：先随便问问。 → 第一轮的回答。 · 工具 0"]}, "截图": "probe-shots/switch-and-back/03.png"}
{"t": "11.01", "label": "B4. 创作页上进到正在说的那一条（闸还关着）", "屏幕": {"侧栏视图": "正在说的那一条", "轮": ["第 1 轮 · 刚刚第一句：先随便问问。回复过程 · 1 步第一轮的回答。"], "有": {"第2句": false, "先提一条": false, "说完了": false, "卡1": false, "卡2": false, "正在读作品…": false, "无响应": false, "这一轮没有说完": false}, "导航条": [], "＋ 新对话按得下": true, "输入框": ""}, "后端": {"提议": ["a0e78341-9dd4-4df8-a51f-679e5813e0a0 pending {\"text\":\"浆色也对不上，纸背还有一道暗记\"}"], "存下的轮": ["第一句：先随便问问。 → 第一轮的回答。 · 工具 0"]}, "截图": "probe-shots/switch-and-back/04.png"}
{"t": "23.49", "label": "B6. 开闸之后留在创作页不动", "屏幕": {"侧栏视图": "正在说的那一条", "轮": ["第 1 轮 · 刚刚第一句：先随便问问。回复过程 · 1 步第一轮的回答。"], "有": {"第2句": false, "先提一条": false, "说完了": false, "卡1": false, "卡2": false, "正在读作品…": false, "无响应": false, "这一轮没有说完": false}, "导航条": [], "＋ 新对话按得下": true, "输入框": ""}, "后端": {"提议": ["a0e78341-9dd4-4df8-a51f-679e5813e0a0 pending {\"text\":\"浆色也对不上，纸背还有一道暗记\"}"], "存下的轮": ["第一句：先随便问问。 → 第一轮的回答。 · 工具 0"]}, "截图": "probe-shots/switch-and-back/05.png"}
{"t": "39.30", "label": "B7. 再来回换一次页之后", "屏幕": {"侧栏视图": "正在说的那一条", "轮": ["第 1 轮 · 刚刚第一句：先随便问问。回复过程 · 1 步第一轮的回答。"], "有": {"第2句": false, "先提一条": false, "说完了": false, "卡1": false, "卡2": false, "正在读作品…": false, "无响应": false, "这一轮没有说完": false}, "导航条": [], "＋ 新对话按得下": true, "输入框": ""}, "后端": {"提议": ["a0e78341-9dd4-4df8-a51f-679e5813e0a0 pending {\"text\":\"浆色也对不上，纸背还有一道暗记\"}"], "存下的轮": ["第一句：先随便问问。 → 第一轮的回答。 · 工具 0"]}, "截图": "probe-shots/switch-and-back/06.png"}
{"t": "43.39", "label": "B8. 刷新整页之后（开页停在目录，点了一次入口）", "屏幕": {"侧栏视图": "正在说的那一条", "轮": [], "有": {"第2句": false, "先提一条": false, "说完了": false, "卡1": false, "卡2": false, "正在读作品…": false, "无响应": false, "这一轮没有说完": false}, "导航条": [], "＋ 新对话按得下": false, "输入框": ""}, "后端": {"提议": ["a0e78341-9dd4-4df8-a51f-679e5813e0a0 pending {\"text\":\"浆色也对不上，纸背还有一道暗记\"}"], "存下的轮": ["第一句：先随便问问。 → 第一轮的回答。 · 工具 0"]}, "截图": "probe-shots/switch-and-back/07.png"}
```

#### stay-away：事件序列 + 后端日志

```
1.09 setup 后端与 vite 都起来了
2.57 浏览器→请求失败 GET /api/work net::ERR_ABORTED
2.87 操作 进正在说的那一条：目录抬头上的「＋ 新对话」
2.94 浏览器→请求 POST /agent/chat（有体）thread=chapter:c1~01M2QWZ44Q1F5F34KFWM7YCMF1
2.95 操作 发送：第一句：先随便问问。
2.98 等 第 1 轮回答：true
2.98 浏览器→请求结束 POST /agent/chat（有体）读完
3.52 浏览器→请求 POST /agent/chat（有体）thread=chapter:c1~01M2QWZ44Q1F5F34KFWM7YCMF1
3.52 操作 发送：第二句：这一段浆色再想想。
3.58 等 卡 1：true
3.59 等 「先提一条，」：true
4.46 快照 A. 模型停在闸前：第 2 句已提 1 条、说了「先提一条，」；输入框里打了字没发
4.53 浏览器→请求失败 POST /api/agent/chat net::ERR_ABORTED
4.54 操作 换到「故事计划」
6.08 操作 进正在说的那一条：目录里「当前」那一行
7.63 快照 C1. 在故事计划页、进到正在说的那一条（闸还关着）
7.63 操作 开闸
17.63 等 卡 2（在故事计划页上，最多 10s）：false
19.19 快照 C2. 开闸之后留在故事计划页
19.26 操作 换到「创作」
20.81 快照 C3. 回到创作页（没点任何东西）
20.86 操作 进正在说的那一条：目录里「当前」那一行
30.87 等 卡 2（回到创作页之后，最多 10s）：false
32.45 快照 C4. 回到创作页、进到正在说的那一条
----- backend log -----
   0.01s  后端起步：端口 18731，包 e2e-stay-away/work.navelstar
   2.14s  模型开始：「第一句：先随」工具返回 0 次后的模型调用
   2.14s  模型正常结束：「第一句：先随」工具返回 0 次后的模型调用
   2.15s  save_round：thread=chapter:c1~01M2QWZ44Q1F5F34KFWM7YCMF1 user_message='第一句：先随便问问。' tool_calls=0
   2.71s  模型开始：「第二句：这一」工具返回 0 次后的模型调用
   2.71s  模型正常结束：「第二句：这一」工具返回 0 次后的模型调用
   2.72s  提议进库：6fb1033a-d248-433a-b830-e5eaa4151d4d kind=text.replace position=0
   2.72s  模型开始：「第二句：这一」工具返回 1 次后的模型调用
   2.72s  模型说完「先提一条，」，开始等闸
   3.71s  模型流被打断：「第二句：这一」工具返回 1 次后的模型调用：CancelledError

exit=0
```

#### stay-away：每个快照（屏幕 DOM + 当时后端库里的状态）

```json
{"t": "4.45", "label": "A. 模型停在闸前：第 2 句已提 1 条、说了「先提一条，」；输入框里打了字没发", "屏幕": {"侧栏视图": "正在说的那一条", "轮": ["第 1 轮 · 刚刚第一句：先随便问问。回复过程 · 1 步第一轮的回答。", "第 2 轮 · 刚刚第二句：这一段浆色再想想。回复过程 · 2 步这一段可以照原样替换待你处理探针提议 #1逐字对照信是用旧年的青绫纸封的。"], "有": {"第2句": true, "先提一条": true, "说完了": false, "卡1": true, "卡2": false, "正在读作品…": true, "无响应": false, "这一轮没有说完": false}, "导航条": ["第 1 轮：第一句：先随便问问。", "第 2 轮：第二句：这一段浆色再想想。 [琥珀点]"], "＋ 新对话按得下": false, "输入框": "还没发出去的这一句", "目录": "（不在目录上）"}, "后端": {"提议": ["6fb1033a-d248-433a-b830-e5eaa4151d4d pending {\"text\":\"浆色也对不上，纸背还有一道暗记\"}"], "存下的轮": ["第一句：先随便问问。 → 第一轮的回答。 · 工具 0"]}, "截图": "probe-shots/stay-away/00.png"}
{"t": "7.62", "label": "C1. 在故事计划页、进到正在说的那一条（闸还关着）", "屏幕": {"侧栏视图": "正在说的那一条", "轮": ["第 1 轮 · 刚刚第一句：先随便问问。回复过程 · 1 步第一轮的回答。"], "有": {"第2句": false, "先提一条": false, "说完了": false, "卡1": false, "卡2": false, "正在读作品…": false, "无响应": false, "这一轮没有说完": false}, "导航条": [], "＋ 新对话按得下": true, "输入框": "", "目录": "（不在目录上）"}, "后端": {"提议": ["6fb1033a-d248-433a-b830-e5eaa4151d4d pending {\"text\":\"浆色也对不上，纸背还有一道暗记\"}"], "存下的轮": ["第一句：先随便问问。 → 第一轮的回答。 · 工具 0"]}, "截图": "probe-shots/stay-away/01.png"}
{"t": "19.18", "label": "C2. 开闸之后留在故事计划页", "屏幕": {"侧栏视图": "正在说的那一条", "轮": ["第 1 轮 · 刚刚第一句：先随便问问。回复过程 · 1 步第一轮的回答。"], "有": {"第2句": false, "先提一条": false, "说完了": false, "卡1": false, "卡2": false, "正在读作品…": false, "无响应": false, "这一轮没有说完": false}, "导航条": [], "＋ 新对话按得下": true, "输入框": "", "目录": "（不在目录上）"}, "后端": {"提议": ["6fb1033a-d248-433a-b830-e5eaa4151d4d pending {\"text\":\"浆色也对不上，纸背还有一道暗记\"}"], "存下的轮": ["第一句：先随便问问。 → 第一轮的回答。 · 工具 0"]}, "截图": "probe-shots/stay-away/02.png"}
{"t": "20.80", "label": "C3. 回到创作页（没点任何东西）", "屏幕": {"侧栏视图": "目录（正在说的那一条藏着）", "轮": ["第 1 轮 · 刚刚第一句：先随便问问。回复过程 · 1 步第一轮的回答。"], "有": {"第2句": false, "先提一条": false, "说完了": false, "卡1": false, "卡2": false, "正在读作品…": false, "无响应": false, "这一轮没有说完": false}, "导航条": [], "＋ 新对话按得下": true, "输入框": "", "目录": {"筛选": ["待你处理1", "已采纳0", "只讨论0"], "行": ["第3章 青绫纸第一句：先随便问问。当前1 条提议没处理1 轮刚刚"]}}, "后端": {"提议": ["6fb1033a-d248-433a-b830-e5eaa4151d4d pending {\"text\":\"浆色也对不上，纸背还有一道暗记\"}"], "存下的轮": ["第一句：先随便问问。 → 第一轮的回答。 · 工具 0"]}, "截图": "probe-shots/stay-away/03.png"}
{"t": "32.43", "label": "C4. 回到创作页、进到正在说的那一条", "屏幕": {"侧栏视图": "正在说的那一条", "轮": ["第 1 轮 · 刚刚第一句：先随便问问。回复过程 · 1 步第一轮的回答。"], "有": {"第2句": false, "先提一条": false, "说完了": false, "卡1": false, "卡2": false, "正在读作品…": false, "无响应": false, "这一轮没有说完": false}, "导航条": [], "＋ 新对话按得下": true, "输入框": "", "目录": "（不在目录上）"}, "后端": {"提议": ["6fb1033a-d248-433a-b830-e5eaa4151d4d pending {\"text\":\"浆色也对不上，纸背还有一道暗记\"}"], "存下的轮": ["第一句：先随便问问。 → 第一轮的回答。 · 工具 0"]}, "截图": "probe-shots/stay-away/04.png"}
```

### 组件层

vitest 原始结果：`Test Files  1 passed (1)`、`Tests  3 passed (3)`。三条都只记录、不断言结论，所以「passed」只说明探针跑完了。下面的日志删掉了 `change-sets` / `change-items` 那几条重读请求（每次热刷新都有好几条，和问题无关），别的原样保留。

#### control

```json
{"label": "A. 流压住：第 2 句已提 1 条、回答说了前半；输入框里打了字没发", "surface": "write", "threadPin": "chapter:c1~01M2QWHSA0VRE06K9AH56BAE8R", "侧栏视图": "正在说的那一条", "轮数": 2, "轮": ["第 1 轮 · 刚刚第一句：先随便问问。回复过程 · 1 步第一轮的回答。", "第 2 轮 · 刚刚第二句：这一段浆色再想想。回复过程 · 2 步这一段可以照原样替换待你处理逐字对照信是用旧年的青绫纸封的。这种纸只在北衙内库里有，外面仿得再像，浆色也对不上，纸"], "正在说的那一条里有": {"第1句": true, "第1句回答": true, "第2句": true, "第2句前半回答": true, "第2句后半回答": false, "卡1": true, "卡2": false, "卡：正在读": false, "卡：不在清单上": false, "正在读作品…": true, "无响应": false, "这一轮没有说完": false}, "导航条": ["第 1 轮：第一句：先随便问问。", "第 2 轮：第二句：这一段浆色再想想。 [琥珀点]"], "＋ 新对话按得下": false, "输入框": {"值": "还没发出去的这一句", "在正文底下": true}, "网络": {"带体的chat请求": 2, "流被取消": null, "signal已abort": false, "流已关": false}}
{"label": "Z. 不换页、放行到说完之后", "surface": "write", "threadPin": "chapter:c1~01M2QWHSA0VRE06K9AH56BAE8R", "侧栏视图": "正在说的那一条", "轮数": 2, "轮": ["第 1 轮 · 刚刚第一句：先随便问问。回复过程 · 1 步第一轮的回答。", "第 2 轮 · 刚刚第二句：这一段浆色再想想。回复过程 · 3 步这一段可以照原样替换待你处理逐字对照信是用旧年的青绫纸封的。这种纸只在北衙内库里有，外面仿得再像，浆色也对不上，纸"], "正在说的那一条里有": {"第1句": true, "第1句回答": true, "第2句": true, "第2句前半回答": true, "第2句后半回答": true, "卡1": true, "卡2": true, "卡：正在读": false, "卡：不在清单上": false, "正在读作品…": false, "无响应": false, "这一轮没有说完": false}, "导航条": ["第 1 轮：第一句：先随便问问。", "第 2 轮：第二句：这一段浆色再想想。 [琥珀点]"], "＋ 新对话按得下": true, "输入框": {"值": "还没发出去的这一句", "在正文底下": true}, "网络": {"带体的chat请求": 2, "流被取消": null, "signal已abort": false, "流已关": true}}
```

```
   66ms  fetch  GET /api/agent/threads
   66ms  fetch  GET /api/settings/collaboration
   83ms  fetch  GET /api/settings/model
   84ms  fetch  GET /api/agent/threads/chapter%3Ac1~01M2QWHSA0VRE06K9AH56BAE8R
   84ms  server  GET 记录 chapter:c1~01M2QWHSA0VRE06K9AH56BAE8R：存着 0 轮
   84ms  fetch  POST /api/agent/chat
  170ms  fetch  POST /api/agent/chat
  230ms  fetch  POST /api/agent/chat (有体)
  230ms  server  第 1 句当场说完并存下（chapter:c1~01M2QWHSA0VRE06K9AH56BAE8R）
  242ms  等到  第 1 轮回答上屏
  395ms  fetch  POST /api/agent/chat (有体)
  395ms  server  第 2 句的流开了、压住（带 signal：true）
  409ms  等到  第 2 句的流开了
  409ms  server→流  RUN_STARTED 推进去了
  410ms  server  提议 i-1 进库
  410ms  server→流  TOOL_CALL_START 推进去了
  410ms  server→流  TOOL_CALL_ARGS 推进去了
  410ms  server→流  TOOL_CALL_END 推进去了
  410ms  server→流  TOOL_CALL_RESULT 推进去了
  410ms  server→流  TEXT_MESSAGE_START 推进去了
  410ms  server→流  TEXT_MESSAGE_CONTENT 推进去了
  410ms  server→流  TEXT_MESSAGE_END 推进去了
  439ms  等到  卡 1 上屏
  585ms  server  提议 i-2 进库
  586ms  server→流  TOOL_CALL_START 推进去了
  586ms  server→流  TOOL_CALL_ARGS 推进去了
  586ms  server→流  TOOL_CALL_END 推进去了
  586ms  server→流  TOOL_CALL_RESULT 推进去了
  586ms  server  第 2 句这一轮服务端跑完、整轮存下
  586ms  server→流  TEXT_MESSAGE_START 推进去了
  586ms  server→流  TEXT_MESSAGE_CONTENT 推进去了
  586ms  server→流  TEXT_MESSAGE_END 推进去了
  586ms  server→流  RUN_FINISHED 推进去了
  586ms  server→流  close() 成功
  614ms  等到  卡 2 上屏
  616ms  等到  后半回答上屏
```

#### switch-and-back

```json
{"label": "A. 流压住：第 2 句已提 1 条、回答说了前半；输入框里打了字没发", "surface": "write", "threadPin": "chapter:c1~01M2QWHT5NDZQAXH6635X5J0JN", "侧栏视图": "正在说的那一条", "轮数": 2, "轮": ["第 1 轮 · 刚刚第一句：先随便问问。回复过程 · 1 步第一轮的回答。", "第 2 轮 · 刚刚第二句：这一段浆色再想想。回复过程 · 2 步这一段可以照原样替换待你处理逐字对照信是用旧年的青绫纸封的。这种纸只在北衙内库里有，外面仿得再像，浆色也对不上，纸"], "正在说的那一条里有": {"第1句": true, "第1句回答": true, "第2句": true, "第2句前半回答": true, "第2句后半回答": false, "卡1": true, "卡2": false, "卡：正在读": false, "卡：不在清单上": false, "正在读作品…": true, "无响应": false, "这一轮没有说完": false}, "导航条": ["第 1 轮：第一句：先随便问问。", "第 2 轮：第二句：这一段浆色再想想。 [琥珀点]"], "＋ 新对话按得下": false, "输入框": {"值": "还没发出去的这一句", "在正文底下": true}, "网络": {"带体的chat请求": 2, "流被取消": null, "signal已abort": false, "流已关": false}}
{"label": "B1. 刚换到故事计划页（没点任何东西）", "surface": "plan", "threadPin": "chapter:c1~01M2QWHT5NDZQAXH6635X5J0JN", "侧栏视图": "目录（正在说的那一条藏着）", "轮数": 1, "轮": ["第 1 轮第一句：先随便问问。第一轮的回答。"], "正在说的那一条里有": {"第1句": true, "第1句回答": true, "第2句": false, "第2句前半回答": false, "第2句后半回答": false, "卡1": false, "卡2": false, "卡：正在读": false, "卡：不在清单上": false, "正在读作品…": false, "无响应": false, "这一轮没有说完": false}, "导航条": [], "＋ 新对话按得下": true, "输入框": {"值": "", "在正文底下": false}, "网络": {"带体的chat请求": 2, "流被取消": null, "signal已abort": true, "流已关": false}}
{"label": "B2. 故事计划页上进到正在说的那一条", "surface": "plan", "threadPin": "chapter:c1~01M2QWHT5NDZQAXH6635X5J0JN", "侧栏视图": "正在说的那一条", "轮数": 1, "轮": ["第 1 轮第一句：先随便问问。第一轮的回答。"], "正在说的那一条里有": {"第1句": true, "第1句回答": true, "第2句": false, "第2句前半回答": false, "第2句后半回答": false, "卡1": false, "卡2": false, "卡：正在读": false, "卡：不在清单上": false, "正在读作品…": false, "无响应": false, "这一轮没有说完": false}, "导航条": [], "＋ 新对话按得下": true, "输入框": {"值": "", "在正文底下": false}, "网络": {"带体的chat请求": 2, "流被取消": null, "signal已abort": true, "流已关": false}}
{"label": "B3. 刚换回创作页（没点任何东西）", "surface": "write", "threadPin": "chapter:c1~01M2QWHT5NDZQAXH6635X5J0JN", "侧栏视图": "目录（正在说的那一条藏着）", "轮数": 1, "轮": ["第 1 轮第一句：先随便问问。第一轮的回答。"], "正在说的那一条里有": {"第1句": true, "第1句回答": true, "第2句": false, "第2句前半回答": false, "第2句后半回答": false, "卡1": false, "卡2": false, "卡：正在读": false, "卡：不在清单上": false, "正在读作品…": false, "无响应": false, "这一轮没有说完": false}, "导航条": [], "＋ 新对话按得下": true, "输入框": {"值": "", "在正文底下": true}, "网络": {"带体的chat请求": 2, "流被取消": null, "signal已abort": true, "流已关": false}}
{"label": "B4. 创作页上进到正在说的那一条（流仍压着）", "surface": "write", "threadPin": "chapter:c1~01M2QWHT5NDZQAXH6635X5J0JN", "侧栏视图": "正在说的那一条", "轮数": 1, "轮": ["第 1 轮第一句：先随便问问。第一轮的回答。"], "正在说的那一条里有": {"第1句": true, "第1句回答": true, "第2句": false, "第2句前半回答": false, "第2句后半回答": false, "卡1": false, "卡2": false, "卡：正在读": false, "卡：不在清单上": false, "正在读作品…": false, "无响应": false, "这一轮没有说完": false}, "导航条": [], "＋ 新对话按得下": true, "输入框": {"值": "", "在正文底下": true}, "网络": {"带体的chat请求": 2, "流被取消": null, "signal已abort": true, "流已关": false}}
{"label": "B5. 换回之后服务端提了第 2 条（流仍没说完）", "surface": "write", "threadPin": "chapter:c1~01M2QWHT5NDZQAXH6635X5J0JN", "侧栏视图": "正在说的那一条", "轮数": 1, "轮": ["第 1 轮第一句：先随便问问。第一轮的回答。"], "正在说的那一条里有": {"第1句": true, "第1句回答": true, "第2句": false, "第2句前半回答": false, "第2句后半回答": false, "卡1": false, "卡2": false, "卡：正在读": false, "卡：不在清单上": false, "正在读作品…": false, "无响应": false, "这一轮没有说完": false}, "导航条": [], "＋ 新对话按得下": true, "输入框": {"值": "", "在正文底下": true}, "网络": {"带体的chat请求": 2, "流被取消": null, "signal已abort": true, "流已关": false}}
{"label": "B6. 放行到说完之后，留在创作页不动", "surface": "write", "threadPin": "chapter:c1~01M2QWHT5NDZQAXH6635X5J0JN", "侧栏视图": "正在说的那一条", "轮数": 1, "轮": ["第 1 轮第一句：先随便问问。第一轮的回答。"], "正在说的那一条里有": {"第1句": true, "第1句回答": true, "第2句": false, "第2句前半回答": false, "第2句后半回答": false, "卡1": false, "卡2": false, "卡：正在读": false, "卡：不在清单上": false, "正在读作品…": false, "无响应": false, "这一轮没有说完": false}, "导航条": [], "＋ 新对话按得下": true, "输入框": {"值": "", "在正文底下": true}, "网络": {"带体的chat请求": 2, "流被取消": null, "signal已abort": true, "流已关": true}}
{"label": "B7. 说完之后再来回换一次页", "surface": "write", "threadPin": "chapter:c1~01M2QWHT5NDZQAXH6635X5J0JN", "侧栏视图": "正在说的那一条", "轮数": 2, "轮": ["第 1 轮第一句：先随便问问。第一轮的回答。", "第 2 轮第二句：这一段浆色再想想。回复过程 · 2 步这一段可以照原样替换待你处理逐字对照信是用旧年的青绫纸封的。这种纸只在北衙内库里有，外面仿得再像，浆色也对不上，纸背还有一道"], "正在说的那一条里有": {"第1句": true, "第1句回答": true, "第2句": true, "第2句前半回答": true, "第2句后半回答": true, "卡1": true, "卡2": true, "卡：正在读": false, "卡：不在清单上": false, "正在读作品…": false, "无响应": false, "这一轮没有说完": false}, "导航条": ["第 1 轮：第一句：先随便问问。", "第 2 轮：第二句：这一段浆色再想想。 [琥珀点]"], "＋ 新对话按得下": true, "输入框": {"值": "", "在正文底下": true}, "网络": {"带体的chat请求": 2, "流被取消": null, "signal已abort": true, "流已关": true}}
```

```
   20ms  fetch  GET /api/agent/threads
   20ms  fetch  GET /api/settings/collaboration
   30ms  fetch  GET /api/settings/model
   30ms  fetch  GET /api/agent/threads/chapter%3Ac1~01M2QWHT5NDZQAXH6635X5J0JN
   30ms  server  GET 记录 chapter:c1~01M2QWHT5NDZQAXH6635X5J0JN：存着 0 轮
   30ms  fetch  POST /api/agent/chat
   70ms  fetch  POST /api/agent/chat
  112ms  fetch  POST /api/agent/chat (有体)
  112ms  server  第 1 句当场说完并存下（chapter:c1~01M2QWHT5NDZQAXH6635X5J0JN）
  118ms  等到  第 1 轮回答上屏
  266ms  fetch  POST /api/agent/chat (有体)
  266ms  server  第 2 句的流开了、压住（带 signal：true）
  276ms  等到  第 2 句的流开了
  276ms  server→流  RUN_STARTED 推进去了
  276ms  server  提议 i-1 进库
  276ms  server→流  TOOL_CALL_START 推进去了
  276ms  server→流  TOOL_CALL_ARGS 推进去了
  276ms  server→流  TOOL_CALL_END 推进去了
  276ms  server→流  TOOL_CALL_RESULT 推进去了
  276ms  server→流  TEXT_MESSAGE_START 推进去了
  276ms  server→流  TEXT_MESSAGE_CONTENT 推进去了
  276ms  server→流  TEXT_MESSAGE_END 推进去了
  295ms  等到  卡 1 上屏
  460ms  client  请求的 AbortSignal 触发了 abort
  460ms  fetch  GET /api/agent/threads/chapter%3Ac1~01M2QWHT5NDZQAXH6635X5J0JN
  460ms  server  GET 记录 chapter:c1~01M2QWHT5NDZQAXH6635X5J0JN：存着 1 轮
  460ms  fetch  POST /api/agent/chat
  461ms  fetch  GET /api/agent/threads
  869ms  fetch  GET /api/agent/threads/chapter%3Ac1~01M2QWHT5NDZQAXH6635X5J0JN
  869ms  server  GET 记录 chapter:c1~01M2QWHT5NDZQAXH6635X5J0JN：存着 1 轮
  869ms  fetch  POST /api/agent/chat
  869ms  fetch  GET /api/agent/threads
 1256ms  server  提议 i-2 进库
 1256ms  server→流  TOOL_CALL_START 推进去了
 1256ms  server→流  TOOL_CALL_ARGS 推进去了
 1256ms  server→流  TOOL_CALL_END 推进去了
 1256ms  server→流  TOOL_CALL_RESULT 推进去了
 1564ms  server  第 2 句这一轮服务端跑完、整轮存下
 1564ms  server→流  TEXT_MESSAGE_START 推进去了
 1564ms  server→流  TEXT_MESSAGE_CONTENT 推进去了
 1564ms  server→流  TEXT_MESSAGE_END 推进去了
 1564ms  server→流  RUN_FINISHED 推进去了
 1564ms  server→流  close() 成功
 4572ms  没等到  卡 2 上屏（3000ms）
 7590ms  没等到  后半回答上屏（3000ms）
 7941ms  fetch  GET /api/agent/threads/chapter%3Ac1~01M2QWHT5NDZQAXH6635X5J0JN
 7941ms  server  GET 记录 chapter:c1~01M2QWHT5NDZQAXH6635X5J0JN：存着 2 轮
 7941ms  fetch  POST /api/agent/chat
 7941ms  fetch  GET /api/agent/threads
 8349ms  fetch  GET /api/agent/threads/chapter%3Ac1~01M2QWHT5NDZQAXH6635X5J0JN
 8349ms  server  GET 记录 chapter:c1~01M2QWHT5NDZQAXH6635X5J0JN：存着 2 轮
 8349ms  fetch  POST /api/agent/chat
 8350ms  fetch  GET /api/agent/threads
 8429ms  等到  再换一次页后卡 2 上屏
```

#### stay-away

```json
{"label": "A. 流压住：第 2 句已提 1 条、回答说了前半；输入框里打了字没发", "surface": "write", "threadPin": "chapter:c1~01M2QWJ2PNXMHFSH1JDRFTQWT4", "侧栏视图": "正在说的那一条", "轮数": 2, "轮": ["第 1 轮 · 刚刚第一句：先随便问问。回复过程 · 1 步第一轮的回答。", "第 2 轮 · 刚刚第二句：这一段浆色再想想。回复过程 · 2 步这一段可以照原样替换待你处理逐字对照信是用旧年的青绫纸封的。这种纸只在北衙内库里有，外面仿得再像，浆色也对不上，纸"], "正在说的那一条里有": {"第1句": true, "第1句回答": true, "第2句": true, "第2句前半回答": true, "第2句后半回答": false, "卡1": true, "卡2": false, "卡：正在读": false, "卡：不在清单上": false, "正在读作品…": true, "无响应": false, "这一轮没有说完": false}, "导航条": ["第 1 轮：第一句：先随便问问。", "第 2 轮：第二句：这一段浆色再想想。 [琥珀点]"], "＋ 新对话按得下": false, "输入框": {"值": "还没发出去的这一句", "在正文底下": true}, "网络": {"带体的chat请求": 2, "流被取消": null, "signal已abort": false, "流已关": false}}
{"label": "C1. 在故事计划页、进到正在说的那一条（流仍压着）", "surface": "plan", "threadPin": "chapter:c1~01M2QWJ2PNXMHFSH1JDRFTQWT4", "侧栏视图": "正在说的那一条", "轮数": 1, "轮": ["第 1 轮第一句：先随便问问。第一轮的回答。"], "正在说的那一条里有": {"第1句": true, "第1句回答": true, "第2句": false, "第2句前半回答": false, "第2句后半回答": false, "卡1": false, "卡2": false, "卡：正在读": false, "卡：不在清单上": false, "正在读作品…": false, "无响应": false, "这一轮没有说完": false}, "导航条": [], "＋ 新对话按得下": true, "输入框": {"值": "", "在正文底下": false}, "网络": {"带体的chat请求": 2, "流被取消": null, "signal已abort": true, "流已关": false}}
{"label": "C2. 在故事计划页上等服务端说完", "surface": "plan", "threadPin": "chapter:c1~01M2QWJ2PNXMHFSH1JDRFTQWT4", "侧栏视图": "正在说的那一条", "轮数": 1, "轮": ["第 1 轮第一句：先随便问问。第一轮的回答。"], "正在说的那一条里有": {"第1句": true, "第1句回答": true, "第2句": false, "第2句前半回答": false, "第2句后半回答": false, "卡1": false, "卡2": false, "卡：正在读": false, "卡：不在清单上": false, "正在读作品…": false, "无响应": false, "这一轮没有说完": false}, "导航条": [], "＋ 新对话按得下": true, "输入框": {"值": "", "在正文底下": false}, "网络": {"带体的chat请求": 2, "流被取消": null, "signal已abort": true, "流已关": true}}
{"label": "C3. 回到创作页（没点任何东西）", "surface": "write", "threadPin": "chapter:c1~01M2QWJ2PNXMHFSH1JDRFTQWT4", "侧栏视图": "目录（正在说的那一条藏着）", "轮数": 2, "轮": ["第 1 轮第一句：先随便问问。第一轮的回答。", "第 2 轮第二句：这一段浆色再想想。回复过程 · 2 步这一段可以照原样替换待你处理逐字对照信是用旧年的青绫纸封的。这种纸只在北衙内库里有，外面仿得再像，浆色也对不上，纸背还有一道"], "正在说的那一条里有": {"第1句": true, "第1句回答": true, "第2句": true, "第2句前半回答": true, "第2句后半回答": true, "卡1": true, "卡2": true, "卡：正在读": false, "卡：不在清单上": false, "正在读作品…": false, "无响应": false, "这一轮没有说完": false}, "导航条": [], "＋ 新对话按得下": true, "输入框": {"值": "", "在正文底下": true}, "网络": {"带体的chat请求": 2, "流被取消": null, "signal已abort": true, "流已关": true}}
{"label": "C4. 创作页上进到正在说的那一条", "surface": "write", "threadPin": "chapter:c1~01M2QWJ2PNXMHFSH1JDRFTQWT4", "侧栏视图": "正在说的那一条", "轮数": 2, "轮": ["第 1 轮第一句：先随便问问。第一轮的回答。", "第 2 轮第二句：这一段浆色再想想。回复过程 · 2 步这一段可以照原样替换待你处理逐字对照信是用旧年的青绫纸封的。这种纸只在北衙内库里有，外面仿得再像，浆色也对不上，纸背还有一道"], "正在说的那一条里有": {"第1句": true, "第1句回答": true, "第2句": true, "第2句前半回答": true, "第2句后半回答": true, "卡1": true, "卡2": true, "卡：正在读": false, "卡：不在清单上": false, "正在读作品…": false, "无响应": false, "这一轮没有说完": false}, "导航条": ["第 1 轮：第一句：先随便问问。", "第 2 轮：第二句：这一段浆色再想想。 [琥珀点]"], "＋ 新对话按得下": true, "输入框": {"值": "", "在正文底下": true}, "网络": {"带体的chat请求": 2, "流被取消": null, "signal已abort": true, "流已关": true}}
```

```
   13ms  fetch  GET /api/agent/threads
   13ms  fetch  GET /api/settings/collaboration
   20ms  fetch  GET /api/settings/model
   20ms  fetch  GET /api/agent/threads/chapter%3Ac1~01M2QWJ2PNXMHFSH1JDRFTQWT4
   20ms  server  GET 记录 chapter:c1~01M2QWJ2PNXMHFSH1JDRFTQWT4：存着 0 轮
   20ms  fetch  POST /api/agent/chat
   60ms  fetch  POST /api/agent/chat
  100ms  fetch  POST /api/agent/chat (有体)
  100ms  server  第 1 句当场说完并存下（chapter:c1~01M2QWJ2PNXMHFSH1JDRFTQWT4）
  107ms  等到  第 1 轮回答上屏
  251ms  fetch  POST /api/agent/chat (有体)
  251ms  server  第 2 句的流开了、压住（带 signal：true）
  259ms  等到  第 2 句的流开了
  259ms  server→流  RUN_STARTED 推进去了
  259ms  server  提议 i-1 进库
  259ms  server→流  TOOL_CALL_START 推进去了
  259ms  server→流  TOOL_CALL_ARGS 推进去了
  259ms  server→流  TOOL_CALL_END 推进去了
  259ms  server→流  TOOL_CALL_RESULT 推进去了
  259ms  server→流  TEXT_MESSAGE_START 推进去了
  259ms  server→流  TEXT_MESSAGE_CONTENT 推进去了
  259ms  server→流  TEXT_MESSAGE_END 推进去了
  276ms  等到  卡 1 上屏
  434ms  client  请求的 AbortSignal 触发了 abort
  435ms  fetch  GET /api/agent/threads/chapter%3Ac1~01M2QWJ2PNXMHFSH1JDRFTQWT4
  435ms  server  GET 记录 chapter:c1~01M2QWJ2PNXMHFSH1JDRFTQWT4：存着 1 轮
  435ms  fetch  POST /api/agent/chat
  435ms  fetch  GET /api/agent/threads
  802ms  server  提议 i-2 进库
  802ms  server→流  TOOL_CALL_START 推进去了
  802ms  server→流  TOOL_CALL_ARGS 推进去了
  802ms  server→流  TOOL_CALL_END 推进去了
  802ms  server→流  TOOL_CALL_RESULT 推进去了
  802ms  server  第 2 句这一轮服务端跑完、整轮存下
  802ms  server→流  TEXT_MESSAGE_START 推进去了
  802ms  server→流  TEXT_MESSAGE_CONTENT 推进去了
  802ms  server→流  TEXT_MESSAGE_END 推进去了
  802ms  server→流  RUN_FINISHED 推进去了
  802ms  server→流  close() 成功
 3821ms  没等到  故事计划页上卡 2 上屏（3000ms）
 6829ms  没等到  故事计划页上后半回答上屏（3000ms）
 7169ms  fetch  GET /api/agent/threads/chapter%3Ac1~01M2QWJ2PNXMHFSH1JDRFTQWT4
 7169ms  server  GET 记录 chapter:c1~01M2QWJ2PNXMHFSH1JDRFTQWT4：存着 2 轮
 7169ms  fetch  POST /api/agent/chat
 7170ms  fetch  GET /api/agent/threads
 7259ms  等到  创作页上卡 2 上屏
```

---

## 附录（探针代码全文，不进 `frontend/src`）

### A. 组件层探针 `frontend/src/variants/probe-page-switch.test.tsx`（只在游离检出里；运行：`PROBE_OUT=<目录> ./node_modules/.bin/vitest run src/variants/probe-page-switch.test.tsx`）

```tsx
/*
 * L0 探针（不进仓库）：回答到一半换页，这一轮断不断。
 *
 * 假后端记状态：
 * - 第 1 句当场说完、存下（给导航条凑够两轮）；
 * - 第 2 句的流压住，由测试一步步放；
 * - 「服务端」照常把这一轮跑完：提议一出就进库，RUN_FINISHED 时把整轮存下——不管客户端还连没连着。
 *   这是**最乐观**的后端假设；真后端断连后跑不跑完，组件层问不出来。
 *
 * 只观察、不断言结论：每一步把屏幕和网络的样子原样记下来，写到 PROBE_OUT。
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work } from "../fixture";
import { SessionProvider, useSession, type Session } from "../session";
import { enterLiveThread } from "../test-setup";
import { VariantA } from "./VariantA";

const OUT = process.env.PROBE_OUT ?? "/tmp/probe-out";

const Q1 = "第一句：先随便问问。";
const A1 = "第一轮的回答。";
const Q2 = "第二句：这一段浆色再想想。";
const A2_HEAD = "先提一条，";
const A2_TAIL = "再提一条，说完了。";
const CARD1 = "纸背还有一道暗记";
const CARD2 = "墨色也不对";
const UNSENT = "还没发出去的这一句";

function seedChapterText(chapterId: string): string {
  const found = work.chapters.find((item) => item.id === chapterId);
  if (found === undefined) throw new Error(`fixture broken: ${chapterId}`);
  return found.text;
}

function item(id: string, setId: string, position: number, proposed: string): ChangeItemView {
  return {
    id,
    setId,
    position,
    kind: "text.replace",
    target: { chapter_id: "c3", anchor: "浆色也对不上" },
    payload: { text: proposed },
    rationale: "",
    base: { exists: true, chapter_id: "c3", text: seedChapterText("c3") },
    variantGroup: `g-${id}`,
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
}

type Log = { t: number; kind: string; detail: unknown }[];

function headerOf(init: RequestInit | undefined, name: string): string | undefined {
  const headers = init?.headers;
  if (headers === undefined) return undefined;
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  if (Array.isArray(headers)) return headers.find(([key]) => key.toLowerCase() === name)?.[1];
  const record = headers as Record<string, string>;
  const key = Object.keys(record).find((one) => one.toLowerCase() === name);
  return key === undefined ? undefined : record[key];
}

function makeBackend(log: Log, started: number) {
  const now = () => Date.now() - started;
  const sets: ChangeSetView[] = [];
  const items: ChangeItemView[] = [];
  const saved: Record<string, unknown[]> = {};
  const chats: { threadId: string; question: string }[] = [];
  const held: {
    controller: ReadableStreamDefaultController<Uint8Array> | null;
    cancelled: string | null;
    signal: AbortSignal | null;
    abortedAt: number | null;
    threadId: string | null;
    closed: boolean;
  } = { controller: null, cancelled: null, signal: null, abortedAt: null, threadId: null, closed: false };
  const unknown: string[] = [];

  const json = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
  const encode = (event: unknown) => new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      log.push({ t: now(), kind: "fetch", detail: `${method} ${url.replace(/^https?:\/\/[^/]+/, "")}${raw === null ? "" : " (有体)"}` });

      if (url.endsWith("/agent/threads")) {
        return json(
          Object.entries(saved).map(([threadId, rounds]) => ({
            threadId,
            focus: { kind: "chapter", id: "c3" },
            createdAt: "2026-09-17T00:00:00Z",
            updatedAt: "2026-09-17T00:00:00Z",
            roundCount: rounds.length,
            firstMessage: Q1,
          })),
        );
      }
      if (url.includes("/agent/threads/")) {
        const threadId = decodeURIComponent(url.split("/agent/threads/")[1]);
        const rounds = saved[threadId] ?? [];
        log.push({ t: now(), kind: "server", detail: `GET 记录 ${threadId}：存着 ${rounds.length} 轮` });
        return json({ rounds });
      }
      if (url.includes("/agent/chat")) {
        if (raw === null) return json({ detail: "request body must be non-empty JSON" }, 400);
        const threadId = headerOf(init, "x-agent-thread-id") ?? "?";
        const messages = (JSON.parse(raw) as { messages?: { role: string; content: unknown }[] }).messages ?? [];
        const question = String(
          [...messages].reverse().find((one) => one.role === "user")?.content ?? "",
        );
        chats.push({ threadId, question });
        if (chats.length === 1) {
          saved[threadId] = [
            { id: "round-1", userMessage: question, assistantText: A1, toolCalls: [] },
          ];
          log.push({ t: now(), kind: "server", detail: `第 1 句当场说完并存下（${threadId}）` });
          return new Response(
            [
              { type: "RUN_STARTED", threadId, runId: "run-1" },
              { type: "TEXT_MESSAGE_START", messageId: "a1", role: "assistant" },
              { type: "TEXT_MESSAGE_CONTENT", messageId: "a1", delta: A1 },
              { type: "TEXT_MESSAGE_END", messageId: "a1" },
              { type: "RUN_FINISHED", threadId, runId: "run-1" },
            ]
              .map((event) => `data: ${JSON.stringify(event)}\n\n`)
              .join(""),
            { status: 200, headers: { "Content-Type": "text/event-stream" } },
          );
        }
        held.threadId = threadId;
        held.signal = init?.signal ?? null;
        held.signal?.addEventListener("abort", () => {
          held.abortedAt = now();
          log.push({ t: now(), kind: "client", detail: "请求的 AbortSignal 触发了 abort" });
        });
        log.push({ t: now(), kind: "server", detail: `第 2 句的流开了、压住（带 signal：${held.signal !== null}）` });
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            held.controller = controller;
          },
          cancel(reason) {
            held.cancelled = String(reason);
            log.push({ t: now(), kind: "client", detail: `客户端取消了流：${String(reason)}` });
          },
        });
        return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
      }
      if (url.includes("/change-sets/") && url.includes("/items")) {
        const setId = decodeURIComponent(url.split("/change-sets/")[1].split("/items")[0]);
        return json(items.filter((one) => one.setId === setId));
      }
      if (url.includes("/change-sets?threadId=")) {
        const threadId = decodeURIComponent(url.split("threadId=")[1]);
        return json(sets.filter((one) => one.threadId === threadId));
      }
      if (url.endsWith("/change-sets")) return json(sets);
      if (url.endsWith("/change-items")) return json(items);
      if (url.includes("/settings/collaboration")) {
        return json({ collabNewThreadTimeoutMinutes: 60, collabNewThreadOnCrossChapterTimeout: false });
      }
      if (method === "GET") unknown.push(url);
      return json({ revision: 1 });
    }),
  );

  /** 服务端往第 2 句的流里推事件。推之前先做服务端那一侧的副作用（提议进库、整轮存下）。 */
  function emit(events: Record<string, unknown>[], sideEffect?: () => void) {
    sideEffect?.();
    for (const event of events) {
      try {
        held.controller?.enqueue(encode(event));
        log.push({ t: now(), kind: "server→流", detail: `${String(event.type)} 推进去了` });
      } catch (error) {
        log.push({ t: now(), kind: "server→流", detail: `${String(event.type)} 推不进去：${String(error)}` });
      }
    }
  }

  function close() {
    try {
      held.controller?.close();
      held.closed = true;
      log.push({ t: now(), kind: "server→流", detail: "close() 成功" });
    } catch (error) {
      log.push({ t: now(), kind: "server→流", detail: `close() 失败：${String(error)}` });
    }
  }

  function propose(n: 1 | 2) {
    const threadId = held.threadId ?? "?";
    const id = `i-${n}`;
    const setId = "s-2";
    const tc = `tc-${n}`;
    emit(
      [
        { type: "TOOL_CALL_START", toolCallId: tc, toolCallName: "propose_text_change" },
        { type: "TOOL_CALL_ARGS", toolCallId: tc, delta: '{"chapter_id":"c3","anchor":"浆色也对不上"}' },
        { type: "TOOL_CALL_END", toolCallId: tc },
        {
          type: "TOOL_CALL_RESULT",
          messageId: `tm-${n}`,
          toolCallId: tc,
          content: JSON.stringify({
            message: `已记入清单第 ${n} 条`,
            item: { id, setId, position: n - 1, status: "pending" },
          }),
        },
      ],
      () => {
        if (!sets.some((one) => one.id === setId)) {
          sets.push({ id: setId, threadId, roundId: "round-2", createdAt: "2026-09-17T00:00:00Z", status: "pending" });
        }
        items.push(item(id, setId, n - 1, `浆色也对不上，${n === 1 ? CARD1 : CARD2}`));
        log.push({ t: now(), kind: "server", detail: `提议 ${id} 进库` });
      },
    );
  }

  function finishRound2() {
    const threadId = held.threadId ?? "?";
    emit(
      [
        { type: "TEXT_MESSAGE_START", messageId: "a2b", role: "assistant" },
        { type: "TEXT_MESSAGE_CONTENT", messageId: "a2b", delta: A2_TAIL },
        { type: "TEXT_MESSAGE_END", messageId: "a2b" },
        { type: "RUN_FINISHED", threadId, runId: "run-2" },
      ],
      () => {
        saved[threadId] = [
          ...(saved[threadId] ?? []),
          {
            id: "round-2",
            userMessage: Q2,
            assistantText: `${A2_HEAD}${A2_TAIL}`,
            toolCalls: [1, 2].map((n) => ({
              name: "propose_text_change",
              args: {},
              result: { message: `已记入清单第 ${n} 条`, item: { id: `i-${n}` } },
            })),
          },
        ];
        log.push({ t: now(), kind: "server", detail: "第 2 句这一轮服务端跑完、整轮存下" });
      },
    );
    close();
  }

  return { held, chats, unknown, emit, propose, finishRound2 };
}

function render_(): () => Session {
  let captured: Session | null = null;
  function Probe() {
    captured = useSession();
    return null;
  }
  render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
      <Probe />
    </SessionProvider>,
  );
  return () => {
    if (captured === null) throw new Error("session missing");
    return captured;
  };
}

function goToChapter(shortTitle: string) {
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText(shortTitle).closest("button");
  if (row === null) throw new Error(`章名「${shortTitle}」不在一颗按钮里`);
  fireEvent.click(row);
}

async function tick(ms = 30) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

async function switchPage(label: "创作" | "故事计划") {
  await act(async () => {
    fireEvent.click(within(screen.getAllByRole("banner")[0]).getByRole("button", { name: label }));
  });
  await tick();
}

async function ask(text: string) {
  fireEvent.change(screen.getByLabelText("对这一章说点什么"), { target: { value: text } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function snap(label: string, session: () => Session, backend: ReturnType<typeof makeBackend>) {
  const sidebar = screen.queryByRole("complementary", { name: "统一侧边栏" });
  const livePane = sidebar?.querySelector<HTMLElement>('[data-collab-view="live"]') ?? null;
  const liveText = livePane?.textContent ?? "";
  const rounds = livePane
    ? [...livePane.querySelectorAll<HTMLElement>("[data-round-index]")].map((one) =>
        (one.textContent ?? "").replace(/\s+/g, " ").slice(0, 160),
      )
    : [];
  const rail = sidebar
    ? [...sidebar.querySelectorAll<HTMLElement>('[role="option"]')].map(
        (one) => `${one.getAttribute("aria-label")}${one.querySelector("[data-pending-dot]") ? " [琥珀点]" : ""}${one.getAttribute("data-failed") === "true" ? " [失败]" : ""}`,
      )
    : [];
  const box = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="对这一章说点什么"]');
  const newThread = livePane
    ? [...livePane.querySelectorAll<HTMLButtonElement>("button")].find((one) => one.textContent?.includes("＋ 新对话"))
    : undefined;
  const has = (text: string) => liveText.includes(text);
  return {
    label,
    surface: session().surface,
    threadPin: session().threadPin?.threadId ?? null,
    侧栏视图: sidebar === null ? "没有侧栏" : livePane === null ? "没有正在说的那一条" : livePane.hidden ? "目录（正在说的那一条藏着）" : "正在说的那一条",
    轮数: rounds.length,
    轮: rounds,
    正在说的那一条里有: {
      第1句: has(Q1),
      第1句回答: has(A1),
      第2句: has(Q2),
      第2句前半回答: has(A2_HEAD),
      第2句后半回答: has(A2_TAIL),
      卡1: has(CARD1),
      卡2: has(CARD2),
      "卡：正在读": has("这一条正在从变更清单里读出来"),
      "卡：不在清单上": has("这一条提议已经不在变更清单上了"),
      "正在读作品…": has("正在读作品"),
      无响应: has("无响应"),
      这一轮没有说完: has("这一轮没有说完"),
    },
    导航条: rail,
    "＋ 新对话按得下": newThread === undefined ? "不在" : !newThread.disabled,
    输入框: box === null ? "不在" : { 值: box.value, 在正文底下: box.closest("main") !== null },
    网络: {
      带体的chat请求: backend.chats.length,
      流被取消: backend.held.cancelled,
      signal已abort: backend.held.signal?.aborted ?? null,
      流已关: backend.held.closed,
    },
  };
}

async function waitSee(label: string, log: Log, started: number, check: () => boolean, timeout = 3000) {
  try {
    await waitFor(() => {
      if (!check()) throw new Error("还没有");
    }, { timeout });
    log.push({ t: Date.now() - started, kind: "等到", detail: label });
    return true;
  } catch {
    log.push({ t: Date.now() - started, kind: "没等到", detail: `${label}（${timeout}ms）` });
    return false;
  }
}

function liveHas(text: string): boolean {
  const pane = document.querySelector<HTMLElement>('[data-collab-view="live"]');
  return (pane?.textContent ?? "").includes(text);
}

async function prepareHeldRound(log: Log, started: number) {
  const backend = makeBackend(log, started);
  const session = render_();
  goToChapter("青绫纸");
  enterLiveThread();
  await waitFor(() => expect_(screen.queryByLabelText("对这一章说点什么") !== null));
  const snaps: unknown[] = [];

  await ask(Q1);
  await waitSee("第 1 轮回答上屏", log, started, () => liveHas(A1));
  await tick(100);

  await ask(Q2);
  await waitSee("第 2 句的流开了", log, started, () => backend.held.controller !== null);
  backend.emit([{ type: "RUN_STARTED", threadId: backend.held.threadId, runId: "run-2" }]);
  backend.propose(1);
  backend.emit([
    { type: "TEXT_MESSAGE_START", messageId: "a2a", role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId: "a2a", delta: A2_HEAD },
    { type: "TEXT_MESSAGE_END", messageId: "a2a" },
  ]);
  await waitSee("卡 1 上屏", log, started, () => liveHas(CARD1));
  await tick(100);
  fireEvent.change(screen.getByLabelText("对这一章说点什么"), { target: { value: UNSENT } });
  await tick();
  snaps.push(snap("A. 流压住：第 2 句已提 1 条、回答说了前半；输入框里打了字没发", session, backend));
  return { backend, session, snaps };
}

function expect_(ok: boolean) {
  if (!ok) throw new Error("not yet");
}

function dump(name: string, log: Log, snaps: unknown[], backend: ReturnType<typeof makeBackend>) {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(
    `${OUT}/${name}.json`,
    JSON.stringify({ snaps, log, chats: backend.chats, 没桩到的GET: backend.unknown }, null, 2),
  );
}

describe("L0 探针：回答到一半换页", () => {
  it("对照：不换页，放行到说完", async () => {
    const started = Date.now();
    const log: Log = [];
    const { backend, session, snaps } = await prepareHeldRound(log, started);
    backend.propose(2);
    backend.finishRound2();
    await waitSee("卡 2 上屏", log, started, () => liveHas(CARD2));
    await waitSee("后半回答上屏", log, started, () => liveHas(A2_TAIL));
    await tick(300);
    snaps.push(snap("Z. 不换页、放行到说完之后", session, backend));
    dump("control", log, snaps, backend);
  });

  it("换页再换回，然后放行", async () => {
    const started = Date.now();
    const log: Log = [];
    const { backend, session, snaps } = await prepareHeldRound(log, started);

    await switchPage("故事计划");
    snaps.push(snap("B1. 刚换到故事计划页（没点任何东西）", session, backend));
    enterLiveThread();
    await tick(300);
    snaps.push(snap("B2. 故事计划页上进到正在说的那一条", session, backend));

    await switchPage("创作");
    snaps.push(snap("B3. 刚换回创作页（没点任何东西）", session, backend));
    enterLiveThread();
    await tick(300);
    snaps.push(snap("B4. 创作页上进到正在说的那一条（流仍压着）", session, backend));

    backend.propose(2);
    await tick(300);
    snaps.push(snap("B5. 换回之后服务端提了第 2 条（流仍没说完）", session, backend));
    backend.finishRound2();
    await waitSee("卡 2 上屏", log, started, () => liveHas(CARD2));
    await waitSee("后半回答上屏", log, started, () => liveHas(A2_TAIL));
    await tick(300);
    snaps.push(snap("B6. 放行到说完之后，留在创作页不动", session, backend));

    await switchPage("故事计划");
    enterLiveThread();
    await tick(300);
    await switchPage("创作");
    enterLiveThread();
    await waitSee("再换一次页后卡 2 上屏", log, started, () => liveHas(CARD2));
    await tick(300);
    snaps.push(snap("B7. 说完之后再来回换一次页", session, backend));
    dump("switch-and-back", log, snaps, backend);
  });

  it("换到故事计划页不回来，在那边等说完，再回创作页", async () => {
    const started = Date.now();
    const log: Log = [];
    const { backend, session, snaps } = await prepareHeldRound(log, started);

    await switchPage("故事计划");
    enterLiveThread();
    await tick(300);
    snaps.push(snap("C1. 在故事计划页、进到正在说的那一条（流仍压着）", session, backend));

    backend.propose(2);
    backend.finishRound2();
    await waitSee("故事计划页上卡 2 上屏", log, started, () => liveHas(CARD2));
    await waitSee("故事计划页上后半回答上屏", log, started, () => liveHas(A2_TAIL));
    await tick(300);
    snaps.push(snap("C2. 在故事计划页上等服务端说完", session, backend));

    await switchPage("创作");
    snaps.push(snap("C3. 回到创作页（没点任何东西）", session, backend));
    enterLiveThread();
    await waitSee("创作页上卡 2 上屏", log, started, () => liveHas(CARD2));
    await tick(300);
    snaps.push(snap("C4. 创作页上进到正在说的那一条", session, backend));
    dump("stay-away", log, snaps, backend);
  });
});
```

### B. 浏览器层后端启动器 `probe_backend.py`（scratchpad）

```python
"""L0 探针用的后端：真 create_app + 真 uvicorn，只把模型换成一个会在半路停住的脚本模型。

用法：probe_backend.py <仓库根> <包> <端口> <闸文件> <日志>

第 1 句（含「第一句」）：直接回一句话。
第 2 句（含「第二句」）：
  模型第 1 次调用 → 提议 #1（propose_text_change）；
  模型第 2 次调用 → 先说「先提一条，」，然后**等闸文件出现**，再提议 #2；
  模型第 3 次调用 → 「再提一条，说完了。」
每一步、每一次被取消、每一次写提议、每一次 save_round 都记进日志。
"""
from __future__ import annotations

import asyncio
import json
import sys
import time
from pathlib import Path

ROOT, PKG, PORT, GATE, LOG = sys.argv[1], sys.argv[2], int(sys.argv[3]), Path(sys.argv[4]), Path(sys.argv[5])
sys.path.insert(0, ROOT)

import uvicorn  # noqa: E402
from pydantic_ai.messages import ToolReturnPart, UserPromptPart  # noqa: E402
from pydantic_ai.models.function import DeltaToolCall, FunctionModel  # noqa: E402

import backend.agent as agent  # noqa: E402
import backend.agent_tools as tools  # noqa: E402
from backend.app import create_app, startup_package  # noqa: E402

T0 = time.time()


def log(message: str) -> None:
    with LOG.open("a", encoding="utf-8") as handle:
        handle.write(f"{time.time() - T0:7.2f}s  {message}\n")


def proposal(n: int) -> dict[int, DeltaToolCall]:
    return {0: DeltaToolCall(
        name="propose_text_change",
        json_args=json.dumps({
            "chapter_id": "c3",
            "anchored_text": "浆色也对不上",
            "new_text": "浆色也对不上，纸背还有一道暗记" if n == 1 else "浆色也对不上，墨色也不对",
            "rationale": f"探针提议 #{n}",
        }, ensure_ascii=False),
    )}


async def scripted(messages, _info):
    question = ""
    after = 0
    for message in messages:
        for part in getattr(message, "parts", []):
            if isinstance(part, UserPromptPart):
                question = str(part.content)
                after = 0
            elif isinstance(part, ToolReturnPart):
                after += 1
    step = f"「{question[:6]}」工具返回 {after} 次后的模型调用"
    log(f"模型开始：{step}")
    try:
        if "第一句" in question:
            yield "第一轮的回答。"
        elif after == 0:
            yield proposal(1)
        elif after == 1:
            yield "先提一条，"
            log("模型说完「先提一条，」，开始等闸")
            waited = 0.0
            while not GATE.exists():
                await asyncio.sleep(0.1)
                waited += 0.1
                if waited > 180:
                    log("等闸超时 180s")
                    break
            log(f"闸开了（等了 {waited:.1f}s），提议 #2")
            yield proposal(2)
        else:
            yield "再提一条，说完了。"
        log(f"模型正常结束：{step}")
    except BaseException as error:  # noqa: BLE001 — 就是要看到取消
        log(f"模型流被打断：{step}：{type(error).__name__}")
        raise


model = FunctionModel(stream_function=scripted)
agent.configured_model = lambda: model

real_append = tools.append_item


def logged_append(*args, **kwargs):
    item = real_append(*args, **kwargs)
    log(f"提议进库：{item['id']} kind={item['kind']} position={item['position']}")
    return item


tools.append_item = logged_append

real_save = agent.save_round


def logged_save(*args, **kwargs):
    log(f"save_round：thread={kwargs.get('thread_id')} user_message={str(kwargs.get('user_message'))[:10]!r} tool_calls={len(kwargs.get('tool_calls') or [])}")
    return real_save(*args, **kwargs)


agent.save_round = logged_save

log(f"后端起步：端口 {PORT}，包 {PKG}")
uvicorn.run(create_app(startup_package(Path(PKG))), host="127.0.0.1", port=PORT, log_level="warning")
```

### C. 浏览器层驱动 `probe-browser.mjs`（scratchpad；运行：`node probe-browser.mjs control|switch-and-back|stay-away`）

这是最终版。`control`、`switch-and-back` 两个场景是在给快照加「目录」那一格（`snap` 里的 `目录:` 那一段）**之前**跑的，所以它们的快照里没有这一格；`stay-away` 跑的时候已经加上了。除此之外一个字没改。


```js
// L0 探针（浏览器层，不进仓库）：真 uvicorn（脚本模型）+ 真 vite + headless chromium。
// 用法：node probe-browser.mjs <scenario: control|switch-and-back|stay-away>
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const SC = "/private/tmp/claude-501/-Volumes-YumePower-Projects-NavelStarReload/6698feb1-53cc-4d4f-9b38-af4714d54d35/scratchpad";
const TREE = `${SC}/probe-l0`;
const PY = "/Users/froyo/.local/share/mise/installs/python/3.11.15/bin/python3";
const require = createRequire(`${TREE}/frontend/package.json`);
const { chromium } = require("playwright");

const scenario = process.argv[2];
const BACKEND_PORT = 18731;
const VITE_PORT = 18732;
const W = `${SC}/e2e-${scenario}`;
const SHOTS = `${SC}/probe-shots/${scenario}`;
fs.rmSync(W, { recursive: true, force: true });
fs.rmSync(SHOTS, { recursive: true, force: true });
fs.mkdirSync(`${W}/config`, { recursive: true });
fs.mkdirSync(`${W}/xdg`, { recursive: true });
fs.mkdirSync(SHOTS, { recursive: true });
const env = { ...process.env, NAVELSTAR_CONFIG_HOME: `${W}/config`, XDG_CONFIG_HOME: `${W}/xdg` };
const GATE = `${W}/gate`;
const BACKEND_LOG = `${W}/backend-log.txt`;
const T0 = Date.now();
const events = [];
const note = (kind, detail) => {
  const line = { t: ((Date.now() - T0) / 1000).toFixed(2), kind, detail };
  events.push(line);
  console.log(line.t, kind, typeof detail === "string" ? detail : JSON.stringify(detail));
};

const Q1 = "第一句：先随便问问。";
const Q2 = "第二句：这一段浆色再想想。";
const UNSENT = "还没发出去的这一句";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitHttp(url, ms) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.status < 500) return;
    } catch {}
    await sleep(250);
  }
  throw new Error(`等不到 ${url}`);
}

execFileSync(PY, ["-m", "backend.seed", `${W}/work.navelstar`, "--sample"], { cwd: TREE, env });
const backend = spawn(PY, [`${SC}/probe_backend.py`, TREE, `${W}/work.navelstar`, String(BACKEND_PORT), GATE, BACKEND_LOG], {
  cwd: TREE, env, detached: true, stdio: ["ignore", fs.openSync(`${W}/uvicorn.out`, "w"), fs.openSync(`${W}/uvicorn.err`, "w")],
});
const vite = spawn(`${TREE}/frontend/node_modules/.bin/vite`, ["--host", "127.0.0.1", "--port", String(VITE_PORT), "--strictPort"], {
  cwd: `${TREE}/frontend`,
  env: { ...env, VITE_API_TARGET: `http://127.0.0.1:${BACKEND_PORT}`, PROBE_VITE_CACHE: `${SC}/probe-vite-cache` },
  detached: true, stdio: ["ignore", fs.openSync(`${W}/vite.out`, "w"), fs.openSync(`${W}/vite.err`, "w")],
});
const cleanup = () => {
  for (const child of [backend, vite]) {
    try { process.kill(-child.pid, "SIGTERM"); } catch {}
  }
};
process.on("exit", cleanup);

let browser;
try {
  await waitHttp(`http://127.0.0.1:${BACKEND_PORT}/work`, 30_000);
  await waitHttp(`http://127.0.0.1:${VITE_PORT}/`, 60_000);
  note("setup", "后端与 vite 都起来了");

  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  let threadId = null;
  page.on("request", (request) => {
    if (request.url().includes("/api/agent/chat") && request.postData()) {
      threadId = request.headers()["x-agent-thread-id"] ?? threadId;
      note("浏览器→请求", `POST /agent/chat（有体）thread=${threadId}`);
    }
  });
  page.on("requestfailed", (request) => {
    if (request.url().includes("/api/")) note("浏览器→请求失败", `${request.method()} ${new URL(request.url()).pathname} ${request.failure()?.errorText}`);
  });
  page.on("requestfinished", (request) => {
    if (request.url().includes("/api/agent/chat") && request.postData()) note("浏览器→请求结束", "POST /agent/chat（有体）读完");
  });
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") note(`console.${message.type()}`, message.text().slice(0, 300));
  });
  page.on("pageerror", (error) => note("pageerror", String(error).slice(0, 300)));

  await page.goto(`http://127.0.0.1:${VITE_PORT}/`);
  await page.getByRole("complementary", { name: "统一侧边栏" }).waitFor({ timeout: 60_000 });

  const sidebar = () => page.getByRole("complementary", { name: "统一侧边栏" });

  async function enterLive() {
    const back = sidebar().getByRole("button", { name: "返回当前" });
    if (await back.count()) { await back.click(); return "返回当前"; }
    const current = page.locator('[data-collab-scroll="index"] button[aria-current="true"]');
    if (await current.count()) { await current.first().click(); return "目录里「当前」那一行"; }
    const fresh = page.locator('aside[aria-label="统一侧边栏"] button:has-text("＋ 新对话")').filter({ hasNot: page.locator("xx") });
    const all = await fresh.all();
    for (const one of all) {
      const inLive = await one.evaluate((node) => node.closest('[data-collab-view="live"]') !== null);
      if (!inLive) { await one.click(); return "目录抬头上的「＋ 新对话」"; }
    }
    return "（屏幕上已经是正在说的那一条 / 没找到入口）";
  }

  async function switchPage(label) {
    await page.getByRole("banner").first().getByRole("button", { name: label, exact: true }).click();
    note("操作", `换到「${label}」`);
  }

  async function ask(text) {
    const box = page.locator('textarea[aria-label="对这一章说点什么"]');
    await box.fill(text);
    await page.getByRole("button", { name: "发送" }).click();
    note("操作", `发送：${text}`);
  }

  async function backendState() {
    if (threadId === null) return { threadId: null };
    const items = await (await fetch(`http://127.0.0.1:${BACKEND_PORT}/change-items?threadId=${encodeURIComponent(threadId)}`)).json();
    const thread = await (await fetch(`http://127.0.0.1:${BACKEND_PORT}/agent/threads/${encodeURIComponent(threadId)}`)).json();
    return {
      提议: Array.isArray(items) ? items.map((one) => `${one.id} ${one.status} ${JSON.stringify(one.payload)}`) : items,
      存下的轮: Array.isArray(thread.rounds) ? thread.rounds.map((one) => `${one.userMessage} → ${String(one.assistantText).slice(0, 30)} · 工具 ${one.toolCalls?.length ?? 0}`) : thread,
    };
  }

  const snaps = [];
  async function snap(label) {
    const dom = await page.evaluate(() => {
      const sidebar = document.querySelector('aside[aria-label="统一侧边栏"]');
      const livePane = sidebar?.querySelector('[data-collab-view="live"]') ?? null;
      const liveText = livePane?.textContent ?? "";
      const has = (text) => liveText.includes(text);
      const box = document.querySelector('textarea[aria-label="对这一章说点什么"]');
      const newThread = livePane ? [...livePane.querySelectorAll("button")].find((one) => one.textContent?.includes("＋ 新对话")) : undefined;
      return {
        侧栏视图: sidebar === null ? "没有侧栏" : livePane === null ? "没有正在说的那一条" : livePane.hidden ? "目录（正在说的那一条藏着）" : "正在说的那一条",
        轮: livePane ? [...livePane.querySelectorAll("[data-round-index]")].map((one) => (one.textContent ?? "").replace(/\s+/g, " ").slice(0, 70)) : [],
        有: {
          第2句: has("第二句"), 先提一条: has("先提一条"), 说完了: has("再提一条，说完了"),
          卡1: has("纸背还有一道暗记"), 卡2: has("墨色也不对"),
          "正在读作品…": has("正在读作品"), 无响应: has("无响应"), 这一轮没有说完: has("这一轮没有说完"),
        },
        导航条: sidebar ? [...sidebar.querySelectorAll('[role="option"]')].map((one) => `${one.getAttribute("aria-label")}${one.querySelector("[data-pending-dot]") ? " [琥珀点]" : ""}${one.getAttribute("data-failed") === "true" ? " [失败]" : ""}`) : [],
        "＋ 新对话按得下": newThread === undefined ? "不在" : !newThread.disabled,
        输入框: box === null ? "不在" : box.value,
        目录: (() => {
          const index = sidebar?.querySelector('[data-collab-scroll="index"]');
          const filters = sidebar ? [...sidebar.querySelectorAll('[role="group"][aria-label="筛选"] button')].map((one) => (one.textContent ?? "").replace(/\s+/g, " ")) : [];
          return index ? { 筛选: filters, 行: [...index.querySelectorAll("button")].map((one) => (one.textContent ?? "").replace(/\s+/g, " ").slice(0, 60)) } : "（不在目录上）";
        })(),
      };
    });
    const shot = `${SHOTS}/${String(snaps.length).padStart(2, "0")}.png`;
    await page.screenshot({ path: shot });
    const entry = { t: ((Date.now() - T0) / 1000).toFixed(2), label, surfaceUrl: page.url(), dom, 后端: await backendState(), 截图: shot };
    snaps.push(entry);
    note("快照", label);
    return entry;
  }

  const live = page.locator('[data-collab-view="live"]');
  const liveHas = async (text, ms) => {
    try {
      await page.waitForFunction((needle) => (document.querySelector('[data-collab-view="live"]')?.textContent ?? "").includes(needle), text, { timeout: ms });
      return true;
    } catch { return false; }
  };

  // 起步：第三章、进正在说的那一条。
  await page.locator('aside').first().getByText("青绫纸", { exact: true }).click();
  note("操作", `进正在说的那一条：${await enterLive()}`);
  await page.locator('textarea[aria-label="对这一章说点什么"]').waitFor({ timeout: 20_000 });

  await ask(Q1);
  note("等", `第 1 轮回答：${await liveHas("第一轮的回答", 20_000)}`);
  await sleep(500);
  await ask(Q2);
  note("等", `卡 1：${await liveHas("纸背还有一道暗记", 20_000)}`);
  note("等", `「先提一条，」：${await liveHas("先提一条", 20_000)}`);
  await sleep(800);
  await page.locator('textarea[aria-label="对这一章说点什么"]').fill(UNSENT);
  await snap("A. 模型停在闸前：第 2 句已提 1 条、说了「先提一条，」；输入框里打了字没发");

  if (scenario === "control") {
    fs.writeFileSync(GATE, "go");
    note("操作", "开闸");
    note("等", `卡 2：${await liveHas("墨色也不对", 20_000)}`);
    note("等", `说完了：${await liveHas("再提一条，说完了", 20_000)}`);
    await sleep(1500);
    await snap("Z. 不换页、开闸之后");
  }

  if (scenario === "switch-and-back") {
    await switchPage("故事计划");
    await sleep(1500);
    await snap("B1. 刚换到故事计划页（没点任何东西）");
    note("操作", `进正在说的那一条：${await enterLive()}`);
    await sleep(1500);
    await snap("B2. 故事计划页上进到正在说的那一条");
    await switchPage("创作");
    await sleep(1500);
    await snap("B3. 刚换回创作页（没点任何东西）");
    note("操作", `进正在说的那一条：${await enterLive()}`);
    await sleep(1500);
    await snap("B4. 创作页上进到正在说的那一条（闸还关着）");
    fs.writeFileSync(GATE, "go");
    note("操作", "开闸");
    note("等", `卡 2（留在创作页不动，最多 10s）：${await liveHas("墨色也不对", 10_000)}`);
    await sleep(1500);
    await snap("B6. 开闸之后留在创作页不动");
    await switchPage("故事计划");
    await sleep(800);
    await enterLive();
    await sleep(800);
    await switchPage("创作");
    await sleep(800);
    note("操作", `进正在说的那一条：${await enterLive()}`);
    note("等", `卡 2（再来回换一次页之后）：${await liveHas("墨色也不对", 10_000)}`);
    await sleep(1500);
    await snap("B7. 再来回换一次页之后");
    await page.reload();
    await page.getByRole("complementary", { name: "统一侧边栏" }).waitFor({ timeout: 60_000 });
    await sleep(1500);
    await page.locator('aside').first().getByText("青绫纸", { exact: true }).click();
    note("操作", `刷新后进目录里那一条：${await enterLive()}`);
    await sleep(2000);
    await snap("B8. 刷新整页之后（开页停在目录，点了一次入口）");
  }

  if (scenario === "stay-away") {
    await switchPage("故事计划");
    await sleep(1500);
    note("操作", `进正在说的那一条：${await enterLive()}`);
    await sleep(1500);
    await snap("C1. 在故事计划页、进到正在说的那一条（闸还关着）");
    fs.writeFileSync(GATE, "go");
    note("操作", "开闸");
    note("等", `卡 2（在故事计划页上，最多 10s）：${await liveHas("墨色也不对", 10_000)}`);
    await sleep(1500);
    await snap("C2. 开闸之后留在故事计划页");
    await switchPage("创作");
    await sleep(1500);
    await snap("C3. 回到创作页（没点任何东西）");
    note("操作", `进正在说的那一条：${await enterLive()}`);
    note("等", `卡 2（回到创作页之后，最多 10s）：${await liveHas("墨色也不对", 10_000)}`);
    await sleep(1500);
    await snap("C4. 回到创作页、进到正在说的那一条");
  }

  await sleep(1000);
  const backendLog = fs.existsSync(BACKEND_LOG) ? fs.readFileSync(BACKEND_LOG, "utf8") : "(没有)";
  fs.writeFileSync(`${W}/result.json`, JSON.stringify({ scenario, snaps, events, backendLog }, null, 2));
  console.log("----- backend log -----\n" + backendLog);
} finally {
  await browser?.close();
  cleanup();
}
```

### D. 游离检出里 `frontend/vite.config.ts` 的唯一改动

```diff
diff --git a/frontend/vite.config.ts b/frontend/vite.config.ts
index c4dc96a..ec8c85d 100644
--- a/frontend/vite.config.ts
+++ b/frontend/vite.config.ts
@@ -4,6 +4,7 @@ import tailwindcss from "@tailwindcss/vite";
 
 export default defineConfig({
   plugins: [react(), tailwindcss()],
+  cacheDir: process.env.PROBE_VITE_CACHE ?? "node_modules/.vite",
   server: {
     // 黄金合同 contracts/projection-golden.json 在仓库根，而 vite 的 root 是
     // frontend/——默认的 fs.allow 到 frontend/ 为止（package-lock.json 在这里），
```

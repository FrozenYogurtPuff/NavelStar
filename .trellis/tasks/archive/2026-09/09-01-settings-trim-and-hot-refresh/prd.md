# 设置面板收敛与模型列表热刷新

作者试用合并原型后给的 7 条设置面反馈里的 5 条（另 2 条见
`.trellis/tasks/archive/2026-09/09-01-provider-profiles`）。基线 `the-agent-proposes` = `26ba9cd`。

## Goal

这个面板对作者来说**话太多**。他连着三次说「删掉解释部分」。同时他发现了一个真 bug：
在设置里配好模型之后，右下角的选择器要**整页刷新**才认得那个新模型。

所以这个任务两件事：**把界面上的字收掉**，**把那条不刷新就不同步的漏修在源头上**。

- A1 删三处解释性文字（其中一处是半照做，见下）
- A2 key 的「已配置」从一行字换成看得见的形状
- A3 眼睛图标 —— **不做，作者本人撤回了**（留痕见下）
- A4 模型列表热刷新 —— **bug，不是设计**

## 非目标

- **不碰 `backend/settings.py:74 masked_key()` 的遮蔽。** 后端永远不回明文，这次不开任何例外。
- **不动后端 `hint` 字段。** 前端这一版不显示它，不等于它没用了。
- 不重构 `ModelPanel` / `AgentPicker` 的其余部分。这次只动被点名的地方。

---

## A1 · 删掉三处解释性文字

### A1.1 面板顶部那段灰底说明 —— 整段删

`ModelPanel.tsx:133-135` 那个 `<p>`，渲染的是 `panel.ts:175 storageNote(configPath)`：
「Base URL、API key、启用哪些模型跟这台机器走，明文存在……；这本书选中的模型与 thinking
effort 跟这本书走……」。**整段删掉。**

**这一删要记下的代价（作者已知情并坚持，不重新问）**：这句话是界面上**唯一**告诉作者
「你的 key 是明文存在磁盘上的哪个文件里」的地方。删掉它，安全行为一个字没变
（key 仍然只存在 `0600` 的用户级配置文件、仍然不进作品包），但**这条知情告知没有了**。
作者说了三次要删，这是他的选择，记在这儿是为了下一个人不必重新猜为什么没有这句话。

`configPath` 字段**照旧从后端返回、照旧解析**，跟 `hint` 一样：这一版不显示 ≠ 它没用。

### A1.2 API key 输入框下面那段 —— 整段删

`ModelPanel.tsx:188-190`：「输进来的 key 只会随这一次保存发给本机后端；这一侧不留任何
副本。清空并保存＝删掉已存的那一份。」**整段删。**

**不要顺手把 `OTHER_PROVIDER_KEY_NOTE` 一起删了**（`:184-186`，换址提示那一条）。
它不是解释性文字，它是一条**只在特定状态下出现的警告**：换了 Base URL 又没重填 key 时，
预告「保存会把上一把 key 清掉」。删掉它作者会带着上一个服务商的 key 认为自己配好了。

### A1.3 「已保存。」 —— 半照做

`ModelPanel.tsx:260-267` 那个 `<p role="status">` 是**共用槽**：`notice` 既装「已保存。」，
也装「没能保存：<detail>」。整段删会把报错一起哑掉。

所以：**成功那句短暂出现后自己消失，失败那句留着不动。**

- 保存成功 → 「已保存。」出现，几秒后自己消失。
- 保存失败 → 「没能保存：…」**留在那儿**，不自动消失。
- `ModelPanel.tsx:206-211` 那个 `fetching.state === "failed"` 的 `role="status"` 是**另一个槽**
  （拉模型列表失败时原样显示后端那句 `reason`）。**不要碰它。**

---

## A2 · key 状态从一行字换成形状

作者第 1 条前半 + 第 4 条合并：「不需要在这里显示」。

- 删掉输入框右边的 `<span>{keyStatusLabel(...)}</span>`（`ModelPanel.tsx:169-171`），
  就是那个「已配置 · …f9eb」。
- **已配置时**：输入框里显示一串**圆点占位**（作者原话「黑色dotted字符」），
  取代现在的 placeholder「留空则不改动已存的那一份」。「有没有配过」从此用看得见的
  形状表示，不用再写一行字。
- **未配置时**：保持现在的空态提示。

### 这一条有两处必须一起想清楚，否则会做出互相打架的界面

1. **`value` 仍然永远不许被填。** 圆点是 **placeholder**（或等价的纯展示层），
   **不是 `value`**。`ModelPanel.tsx:157-162` 那段注释说的就是这件事：一个「看起来已经
   填好了」的输入框，作者按保存时会把占位串当成真 key 存回去。圆点不许改变这一点。
   它也不是明文的任何一部分 —— 圆点的**个数不许**跟真 key 的长度有关。

2. **换址提示出现时，圆点不许消失。** `ModelPanel.test.tsx:337-342` 那条测试原本的理由是
   「那时屏幕上『已配置 · …cdef』还挂着，只有这句话能说清那个『已配置』指的是上一个
   服务商」。标签删掉之后，**承担「看起来已配置」这个信号的就是圆点**。圆点消失 +
   换址提示同时出现，作者会读成两个互相矛盾的说法。那条测试要跟着改成断言圆点，
   **理由一并改写**，不要只把断言换掉、把注释留在原地。

`panel.ts:104 keyStatusLabel()` 与它在 `panel.test.ts:39-47` 的三条测试**保留**：
它是前端这一侧唯一把遮蔽契约写成代码的地方，和后端 `hint` 同样是「这一版不显示」而不是
「不要了」。

---

## A3 · 眼睛图标：不做，作者自己撤回

作者原始提议：「建议加个眼睛图标，API key 可以随时点开看，防止用户忘记自己的 key」。

冲突摆给他之后他答的是「**那不做这一点了**」——要看到**已存的**那把 key，就得让后端回
明文，而这会推翻他自己定的「界面上任何地方都不许显示明文」。

所以：

- **不加眼睛图标。**
- **`backend/settings.py:74` 的遮蔽一个字不改，后端不开任何回明文的例外。**
- 这一条留在这里，是因为**下一个人会重新提一遍**。理由不在「我们懒得做」，
  在于它和一条作者自己定的、且是他把作品包发给别人这件事的由来的约束**正面冲突**。

---

## A4 · 模型列表不热刷新（bug）

作者：「设置里配置好之后，这里不支持热刷新，需要手动刷新才能使用。」
指的是右下 `AgentPicker` 的「这本书用哪个模型」下拉。

### 根因（已定位，不用再查）

- `AgentPicker.tsx:34-42` —— `useEffect(..., [])`，依赖数组是空的，
  **只在挂载时读一次** `fetchModelSettings()`，之后再不读第二次。
- `ModelPanel.tsx:122` —— 保存后确实重读了一遍，但只灌进**它自己**的 state。

两个组件各自去后端读一遍，中间**没有任何通道**。所以设置面板里是新的、选择器里是旧的，
只有整页刷新才对上。

### 怎么修

**修在共同来源上**——一份设置、一个订阅者列表，或等价物。

**不许**在 `AgentPicker` 上补轮询、补 focus 重读、补定时器、补 `key` 强制重挂。
那些是把影子擦掉，不是修漏：真正的漏是「同一份状态存在两个副本且不通消息」，
补刷新只是缩短两份副本不一致的时间窗。

实现形状由实现者定，但有两个约束是这棵树的形状给的，绕不开：

- **`SettingsModal` 挂在两个地方**（`variants/VariantA.tsx:277` 和
  `agent/CollabThread.tsx:223`），而 `AgentPicker` 挂在 `agent/CollabThread.tsx:219`。
  走 React context 的话 provider 必须坐得比这两处都高。
- **不要把设置塞进 `session.tsx` 那个 `SessionContext`。** 它是「作品」的上下文，
  而设置**不是作品内容**（design 8.3）——`api/settings.ts:8-11` 那段注释专门写了
  这条路上不许出现 `/work`。把设置挂进 session 等于把这条刚划清的线又抹掉。

### 判据（写成能咬人的形状）

**在不刷新页面的前提下**：面板里勾上一个新模型 → 保存 → **选择器的选项里必须立刻出现它**。

- 这需要一条把 `ModelPanel` 和 `AgentPicker` **渲染在同一棵树里**的测试，
  不是各自单独渲染。
- **证伪**：把共同来源退回成「两次独立 fetch」，**这条测试必须红**。
  写不出红的组合就是测试写歪了，重写测试，不要迁就。
- 不是「加一个关于刷新的断言」。

---

## 安全约束（原样，不许被这次的收敛磨掉）

- API key **绝不写入 `.navelstar` 作品包**，因此也绝不会进历史版本快照。
- key 回给前端时必须遮蔽（只回「已配置」或末四位），**不回明文**——包括刚存进去那一次。
- 任何日志、错误信息、协作记录里都不许出现 key。
- **没配 key 时不许回落到环境变量 `OPENAI_API_KEY`。** 设 `OPENAI_API_KEY=leaked`、
  配置留空，出去的请求不许带 `leaked`。
- 前端同样受约束：**界面上任何位置不出明文**，不写进任何本地缓存或作品包。

作者会把作品包发给别人——这是这条约束的由来，不是洁癖。

**A1 和 A2 都是在删界面上的字。删字不许把上面任何一条的行为一起删掉。**

## Acceptance Criteria

- [x] A1.1 `storageNote` 那段 `<p>` 不再渲染；`configPath` 仍然从后端返回并被解析。 （2026-09-13 核过勾上：`frontend/src/settings/ModelPanel.test.tsx`::「面板上既没有那条真实路径，也没有那句退路」，`expect(document.body.textContent).not.toContain("跟这台机器走")`；后半句 `frontend/src/api/settings.test.ts`::「`configPath` 给了就照原样解析出来」，`expect(result.ok === true && result.settings.configPath).toBe(WELL_FORMED.configPath)`——解析器里把 `configPath` 摘掉（`api/settings.ts` 那一行改成 `null`），这条红。`ModelPanel.test.tsx` 这个文件由下面 A2 / A1.3 那两条变异证过会红。）
- [x] A1.2 key 输入框下面那段 `<p>` 不再渲染；`OTHER_PROVIDER_KEY_NOTE` **仍然**在 （2026-09-13 核过勾上：`ModelPanel.test.tsx`::「面板上没有它」，`expect(document.body.textContent).not.toContain(DELETED)`；「**`OTHER_PROVIDER_KEY_NOTE` 没有跟着一起被删**」，改了 Base URL 之后 `expect(screen.getByText(OTHER_PROVIDER_KEY_NOTE)).toBeInTheDocument()`。）
      「换了 Base URL 且没重填 key 且已配置」时出现。
- [x] A1.3 保存成功后「已保存。」出现且**自己消失**；保存失败那句**不消失**； （2026-09-13 核过勾上：`ModelPanel.test.tsx` 的 `describe("A1.3 一个槽，两种去留")`——「成功那句「已保存。」自己消失」`expect(screen.queryByText("已保存。")).not.toBeInTheDocument()`；「失败那句「没能保存：…」**不**消失，而且身上一个定时器都没有」`expect(vi.getTimerCount()).toBe(0)`；「拉取失败那个槽行为不变：原样显示，也不会自己消失」。在 `73b009a` 的游离树里让失败那句也排一个定时器 → 失败那两条红。）
      `fetching.state === "failed"` 那个槽行为不变。
- [x] A2 已配置时输入框显示圆点占位、右侧不再有「已配置 · …」标签；未配置时保持空态提示。 （2026-09-13 核过勾上：`ModelPanel.test.tsx`::「已配置：圆点挂在 placeholder 上，`value` 仍然是空的」`expect(input).toHaveAttribute("placeholder", KEY_CONFIGURED_PLACEHOLDER)`；「旁边那个「已配置 · …」标签整个没有了」`expect(screen.queryByText(/已配置/)).not.toBeInTheDocument()`；「没配过 key：还是那句空态提示，不是圆点」`expect(input).toHaveAttribute("placeholder", KEY_EMPTY_PLACEHOLDER)`。把圆点填进 `value` → 红 4 条，含第一条与第三条。）
- [x] A2 圆点是 placeholder 不是 `value`：已配置时**不碰**输入框直接保存，发出去的 （2026-09-13 核过勾上：`ModelPanel.test.tsx`::「不碰输入框直接保存 → 发出去的 `apiKey` 还是 `null`，尤其不是那串圆点」，`await waitFor(() => expect(savedKey(calls)).toBeNull())` 与 `expect(savedKey(calls)).not.toBe(KEY_CONFIGURED_PLACEHOLDER)`。）
      `apiKey` 仍然是 `null`（不是圆点串）。**这一条要有测试。**
- [x] A2 圆点个数与真 key 长度无关。 （2026-09-13 核过勾上：`ModelPanel.test.tsx`::「圆点个数与那把 key 的长度无关：hint 换一个长度，串还是同一串」，hint 换成长得多的一份之后仍 `toHaveAttribute("placeholder", KEY_CONFIGURED_PLACEHOLDER)`，且 `expect(document.body.textContent).not.toContain("0123456789abcdef")`。）
- [x] A2 换址提示出现时圆点仍在（`ModelPanel.test.tsx:337-342` 改断言并改理由）。 （2026-09-13 核过勾上：今天这两样同时在场的断言住在另一条里——`ModelPanel.test.tsx`::「面板上那句提示是**常驻**的，不是一闪而过」，`expect(screen.getByText(OTHER_PROVIDER_KEY_NOTE)).toBeInTheDocument()` 紧跟着 `expect(screen.getByLabelText("API key")).toHaveAttribute("placeholder", KEY_CONFIGURED_PLACEHOLDER)`，理由也改写了（那条注释「**理由跟着 A2 换了一半。**」）。原文点的 `:337-342` 那一条今天只断言提示还在。）
- [x] A3 没有眼睛图标；`backend/settings.py:74` 未被修改（`git diff` 为空）。 （2026-09-13 核过勾上：前半句 `ModelPanel.test.tsx`::「key 输入框是 password，而且没有任何东西能把它翻出来」，`toHaveAttribute("type", "password")`，并逐个问 `/显示/`、`/查看/`、`/眼睛/`、`/明文/`、`/show/i`、`/reveal/i` 都 `queryByRole("button", { name })` 不到。后半句：那三行 `masked_key` 从本任务基线 `26ba9cd` 到 `73b009a` 一个字节没动（`git log -L '/^def masked_key/,+3:backend/settings.py' 26ba9cd..HEAD` 为空），只是上面加了代码、行号从 `:72-74` 挪到 `:226-228`；它的行为由后端 `backend/tests/test_settings.py::test_settings_use_override_home_and_mask_key` 钉着（`assert body["profiles"][0]["apiKey"] == {"configured": True, "hint": "…1234"}`），在游离树里让 `masked_key` 回明文 → 这条红，另红 2 条。）
- [x] A4 不刷新页面：面板勾新模型并保存 → 选择器选项里立刻出现它。 （2026-09-13 核过勾上：`frontend/src/settings/hotRefresh.test.tsx`::「手填一个模型 → 保存 → 选择器里立刻有它」，面板和选择器挂在同一棵树里，`await waitFor(() => expect(options()).toContain(SHOWN(NEW_MODEL)))`。）
- [x] A4 **证伪跑过**：退回成两次独立 fetch，上一条测试变红，红的 `file:line` 贴在收工消息里。 （2026-09-13 照原文跑过：在 `73b009a` 的游离树里把 `settings/store.ts` 的 `useModelSettings` 退回成每个组件自己 `fetchModelSettings()` 一遍、存进自己的 `useState`，彼此不通消息 → 红在 **`frontend/src/settings/hotRefresh.test.tsx:200`**（上一条的 `expect(options()).toContain(SHOWN(NEW_MODEL))`），同一次还红 `:217`（取消勾选那一条）、`:320`（「两个组件挂在一棵树上，也只读一次」）。还原后逐字节一致。）
- [x] `AgentPicker` 里没有轮询 / 定时器 / focus 重读。 （2026-09-13 核过勾上：`hotRefresh.test.tsx` 的 `describe("A4 `AgentPicker` 里没有轮询 / 定时器 / focus 重读")`——「挂上之后不排定时器、不装 focus/visibilitychange 监听」`expect(listened).not.toContain("focus")` 与 `expect(interval).not.toHaveBeenCalled()`；「只挂着不动它，就不会再发第二次读」`expect(reads).toHaveLength(after)`。这个文件由上一格那条证伪变异证过会红。）
- [x] 安全约束回归：`OPENAI_API_KEY=leaked` + 配置留空 → 出站请求不带 `leaked`。 （2026-09-13 核过勾上，引的是后端那一层：`backend/tests/test_settings.py::test_empty_key_never_reads_environment`，`monkeypatch.setenv("OPENAI_API_KEY", "leaked")` 之后 `assert model.provider.client.api_key == "-"`。在游离树里让 `safe_api_key` 没配 key 时回落到 `OPENAI_API_KEY` → 这条红，同一次另红 6 条（含 `test_keyless_profile_model_fetch_never_uses_environment_key`）。）
- [x] 前端 `npm run verify` 全绿（`api:check` / `tsc` / `vitest` / `build`）。 （2026-09-13 在 `73b009a` 上真跑：导出树原样 `npm run verify` → 四步都过，vitest **89 个文件 / 2476 条全绿**。）

## 分工

前端实现 Claude，前端评审 Pi。**这个任务后端不动代码**——A3 明确要求
`backend/settings.py` 零改动，收工时用 `git diff` 自证。

## 作者已批准（2026-09-02）

作者按件批准本任务：**激活，开工，前端实现走 Claude。**

排期：**这个任务排在任务 B 的波 3 之前**。B 的波 3 要复用这里的两样东西——
A4 的共同来源（切档后模型列表同步是同一个问题）和 A2 的 key 状态组件
（keyless 档案要第三种显示「无需」）。先落地才不会造出第二套。

# design · 多套 provider 档案与快速切换

基线 `the-agent-proposes` = `26ba9cd`。读这份之前先读 `prd.md`。

## 1. 现在磁盘上是什么形状

`backend/settings.py` 写出去的用户级文件（`_write()` 第 57 行，`0600`，整份重写）：

```json
{
  "version": 1,
  "provider": { "baseUrl": "...", "apiKey": "..." },
  "enabledModels": ["gpt-4o"],
  "availableModels": ["gpt-4o", "..."],
  "availableModelsBaseUrl": "..."
}
```

**五个键里有四个是 provider 作用域的，只有一个真是全局的（`version`）。**
这是这次设计的全部要点。

- `provider` —— 显然是。
- `enabledModels` —— 语义上是「**我在这个服务商这里**启用了哪些模型」。
  现在放在全局，是因为只有一套 provider，看不出区别。
- `availableModels` + `availableModelsBaseUrl` —— **这两个键放在一起，本身就是一份
  手搓的、只有一个槽位的档案作用域。** `model_view()` 第 90-95 行那个判断
  （`provider.baseUrl == availableModelsBaseUrl` 才交出 `availableModels`，否则交空数组）
  做的正是「这份缓存属于哪一套 provider」。多档之后它不该再作为独立的顶层键存在，
  应该内化成「档案自己的 availableModels」。

**推论**：这次不是「把 `provider` 变成一个列表」，是**把这四个键整体搬进档案里**。
只搬 `provider` 而把 `enabledModels` 留在全局，作者从 OpenAI 切到本地 Ollama 时
会看到一份 OpenAI 的启用模型列表——而界面上没有任何地方说它是旧的。

## 2. 目标形状

```json
{
  "version": 2,
  "activeProfile": "<id>",
  "profiles": [
    {
      "id": "<稳定、不来自 baseUrl 也不来自名字>",
      "name": "OpenAI",
      "baseUrl": "https://api.openai.com/v1",
      "apiKey": "sk-...",
      "enabledModels": ["gpt-4o"],
      "availableModels": ["gpt-4o", "..."],
      "availableModelsBaseUrl": "https://api.openai.com/v1"
    }
  ]
}
```

### 2.1 `id` 为什么必须独立于 `baseUrl` 和 `name`

PRD P2 里那条：**两个档案完全可以指着同一个 baseUrl 而拿着不同的 key**
（同一家服务商的两个账号，这正是作者要多档的理由之一）。

所以：
- **不许**用 baseUrl 当档案身份 —— 会把两个账号并成一个。
- **不许**用 name 当档案身份 —— 作者改个名字，key 的归属就跟着变了。
- `activeProfile` 存 `id`，不存下标 —— 删掉一个档案会让下标整体前移，
  「当前用哪一套」会静默指向另一套。

### 2.2 `availableModelsBaseUrl` 为什么留在档案里而不是删掉

它在档案内部仍然有用：作者可以改**同一个档案**的 baseUrl（换地址），
这时那份 available 缓存就过期了。`model_view()` 现有那条判断原样保留，
只是作用域从全局收进档案。**这是收窄，不是新机制。**

## 3. 迁移

### 3.1 在**读**的时候升，不在写的时候升

`_read()`（第 40 行）之后加一层归一：读到 `version: 1` 的形状 → 就地升成 `version: 2`
的**内存表示**，不立刻写盘。写盘发生在下一次正常的写路径上。

理由：
- **幂等。** 读多少次都一样，不产生「升级写」这种半路状态。
- **只读路径不写盘。** `GET /settings/model`、`configured_model()` 都只读；
  让一次读去改作者的文件，是在他没有按任何按钮的情况下动他的磁盘。
- 一次性迁移脚本要挑时机跑、要处理「跑到一半崩了」，读侧归一没有这两个问题。

### 3.2 旧 → 新的映射

| 旧 | 新 |
| --- | --- |
| `provider.{baseUrl, apiKey}` | `profiles[0].{baseUrl, apiKey}` |
| `enabledModels` | `profiles[0].enabledModels` |
| `availableModels` / `availableModelsBaseUrl` | `profiles[0].` 同名字段 |
| （无） | `profiles[0].id` = 新生成；`profiles[0].name` = 一个默认名 |
| （无） | `activeProfile` = `profiles[0].id` |

**作者机器上就有一份真的，里面有他的真 key。** 迁移的判据不是「不报错」，
是「**key 还在、启用模型还在、读得出来**」。

### 3.3 坏文件不许升成一份「看起来正常的空配置」

`_read()` 现在对 JSON 解析失败一律回 `{}`（第 43-44 行）。归一层不许把
「`provider` 是个字符串」「`profiles` 不是列表」「`activeProfile` 指向一个不存在的 id」
这类半截形状悄悄补成一份空配置。

这个失败形状前端已经栽过一次并写在了 `frontend/src/api/settings.ts:117-128`：
一份畸形响应变成一份**看起来完全正常的空设置**，作者每一处都以为是自己还没填，
于是重新填一遍、保存，**把真正存着的那份覆盖掉**。后端这一侧同样不许。

具体：`activeProfile` 指向不存在的 id → 回退到第一个档案并**在响应里说出来**，
不是静默换一个。`profiles` 整个读不出来 → 走已有的失败路径，不是交一份空的。

## 4. 写路径 —— 这次最容易做错的地方

`_write()` 是**整份重写**。现在有两条写路，两条都会重写整个文件：

- `write_provider()`（第 112 行）—— 重写五个键，保留 `availableModels`。
- `save_available_models()`（第 99 行）—— 重写五个键，保留 `provider` 和 `enabledModels`。

多档之后，**每一条写路都必须保住其余 N-1 个档案**。
`save_available_models()` 尤其危险：它现在保留的是「那一个 provider」，
改成多档时最自然的写法就是保留「当前那个档案」——**其余档案连同它们的 key 一起没了**。

这正是 r4 在 `08-30-project-settings` 里报出 F2 的那一类形状：
一条**看起来在保留、实际只保留了它认识的那部分**的写路。

**判据写成能咬人的形状**：配两个档案，各自有不同的 key；
对档案 A 做一次「拉模型列表」（走 `save_available_models`）；
**档案 B 的 key 必须一个字节都没变**。把写路改成只保留当前档案，这条测试必须红。

## 5. key 的不变量按档案各算一份

现在是 `settings.py:117-118`：

```python
same_base = isinstance(old_base, str) and old_base.rstrip("/") == base_url.rstrip("/")
saved_key = provider.get("apiKey", "") if api_key is None and same_base else (api_key or "")
```

多档之后 `old_base` 取的是**被写的那个档案自己的** baseUrl，不是全局的。三条一起成立：

1. **改档案 P 的 baseUrl 而不给新 key → 清掉 P 的 key。**（原不变量，作用域收进档案）
2. **切换 `activeProfile` → 一把 key 都不动。** 切换只写 `activeProfile` 这一个字段，
   不碰任何 `profiles[*].apiKey`。
3. **写档案 P 不许碰档案 Q 的任何字段。**

第 2 条是多档新增的，也是最容易被「顺手统一一下」磨掉的：
把切换实现成「读出当前档案 → 写回整个文件」很自然，而只要写回时少带一个字段，
就等于在作者只是切了个档的时候清掉了别处的 key。

**三条各要一个证伪**，不是三条共用一个「关于 key 的断言」。

## 6. HTTP 面

现有四条路由（`app.py:373 / 378 / 383 / 414`）。这次的形状变化：

- `GET /settings/model` —— 要交出 N 个档案。**N 份 key 全部遮蔽**
  （`masked_key()` 逐档案调用），一份明文都不许出现，**包括刚存进去那一次**。
- `PUT /settings/provider` —— 现在是「写那一个 provider」，要变成「写某一个档案」，
  请求体里要带档案身份。
- **切换当前档案**是一个新动作。它和「写档案内容」语义不同（切换不改任何档案的内容），
  合成一条路由会让「切换」这条路带着一整份档案体，而那份档案体里有 `apiKey` 字段——
  等于每切一次档就要求前端发一次 key。**前端根本没有明文可发**（它只有遮蔽串）。
  所以切换要走自己的入口，只发 id。
- `POST /settings/provider/models` —— `app.py:388-395` 那段读 `user_settings().get("provider")`
  的逻辑要改成读对应档案。**第 392 行那条 `apiKey is None and not same_base` 的拦截
  见 §7。**

- **删除档案**也是一个新动作（作者 2026-09-04 裁定补进波 2）。
  `DELETE /settings/provider/profiles/{profileId}`，不带请求体。
  路径上多一层 `profiles/` 是为了不和 `/settings/provider/active`、
  `/settings/provider/models` 这两条字面路径撞——否则 `DELETE /settings/provider/active`
  会被路由成「删掉 id 叫 active 的档案」。
  语义三条：
  1. **删掉的是哪一个，别的档案一字节不动**（和 §4、§5 同一条隔离不变量），
     被删那一份的 key 从磁盘上真的消失。
  2. **删的是当前档案 → 指针挪到剩下的第一个**，并在响应里把新的 `activeProfile`
     说出来（前端不必再拉一次 `/settings/model`）。这是一次真的选择，不是 §3.3
     那个回落——所以删完 `activeProfileFallback` 必须仍是 `false`。
  3. **最后一个档案删不掉**，回 `{"saved": false, "reason": "至少要留一个档案"}`。
     下游每条读路径都假设「有且恰好有一个当前档案」，而 `profiles: []` 正是
     `normalize_user_settings` 认定为损坏、原样退回的那个形状。
     找不到这个 id 同样回 `{"saved": false, ...}`，且磁盘一字节不动。

`schema.ts` 由 `npm run api:generate` 生成，**不许手改**（`api:check` 会红）。

## 7. keyless：作者已裁定并进本任务（2026-09-02）

`08-30-project-settings/design.md` 8.6.1 那条延后的真 bug：首次配置一个新地址时
`same_base` 必然 False，于是不需要 key 的服务商（Ollama / vLLM）在 `apiKey: null` 下
恒回「这个地址还没有密钥」且**零网络请求**，只有 `apiKey: ""` 走得通。

作者的界面方向（原话）：

> 不提供 key 直接留空不就好了？或者旁边有个勾 无需key，点击后 key 栏 disabled，
> 看你的需要设计吧

**选勾，不选留空。** 因为「留空」在这条线上不是一个能表达意思的动作。

`apiKey` 在契约上是三态（`api/settings.ts`，后端消费在 `settings.py:117-118`）：

| 送上来 | 意思 |
| --- | --- |
| `null` | 不动磁盘上的值 |
| `""` | 显式清空 |
| 非空 | 覆盖 |

**「作者没碰这个输入框」送的就是 `null`。** 所以一个空的输入框同时是两句话：
「我没动」和「这档不需要 key」。让这两件事共用一个表示，等于要求后端从一个
**没有区别的输入**里读出区别——读不出来，只能猜，而猜错的那一半是静默的。

勾之所以更稳，正是因为它把这两件事拆成了两个字段。

### 7.1 `keyless` 是落盘的档案属性，不是界面上的一个开关状态

每个档案多一个 `keyless: boolean`（默认 `false`），跟档案一起进 `settings.json`。

**不能只做成前端状态。** 后端要分的是「这档故意不要 key」和「这档还没配 key」：
后者应该继续报未配置并拒绝出站，前者是一个**已经配好的**档案。这个区别只有落盘
才活得过一次重启——做成界面状态，作者关掉应用再打开，Ollama 那档就变回「没配好」。

### 7.2 勾上就清 key，不是「留着但不用」

`keyless: true` 落盘时**无条件清掉该档案的 `apiKey`**，不管本次请求的三态送的是哪个。

理由是硬约束的第三、第四条：一份留在磁盘上、界面上没有任何入口能看见、作者自己
也不记得的 key，正是他把作品包发给别人时最容易漏掉的东西。**「无需 key」必须意味着
真的没有 key**，不是「有但不发」。

代价说清楚：取消勾选之后那一档回到「未配置」，作者要重新输一次。这是有意的——
我们在他勾上的那一刻就把它毁了，没有能力也不应该把它变回来。

### 7.3 和 §5 那条不变量怎么共存

§5 第 1 条是「改档案 P 的 baseUrl 而不给新 key → 清掉 P 的 key」。两条不冲突，
因为它们是同一句话的两半。把不变量写成它真正的形式：

> **档案 P 磁盘上的 `apiKey`，要么不存在，要么属于 P 磁盘上的 `baseUrl`。**

- `keyless: false` —— 靠 §5 第 1 条维持：换址不给新 key 就清掉，落到「不存在」那一支。
- `keyless: true` —— `apiKey` 恒不存在，永远就在「不存在」那一支上。换址是个 no-op，
  **不是把不变量豁免了，是它已经满足了。**

所以写路径**不需要为 keyless 开一条绕过 §5 的分支**。顺序是：先按 §5 算出
`saved_key`，再让 `keyless` 把它覆盖成空。一条路，两步，后一步单调地更严格。
这个顺序不能反——反过来写成「keyless 时跳过 §5」，就等于在 keyless 这一支上
把不变量关掉了，而将来有人把 keyless 改成可保留 key 时，缺口是静默的。

### 7.4 `app.py:392` 那条拦截改成有条件

今天是 `apiKey is None and not same_base` → 恒回「这个地址还没有密钥」，零网络请求。

改成：该档案 `keyless` 为真时**放过**，照常去拉模型列表（不带 key）。
`keyless` 为假时**行为一个字不变**——一个真的需要 key 的档案，没 key 就该被拦住，
那条拦截存在是有理由的。

**这一对必须各有一个证伪，且不能共用一条：**

| 判据 | 证伪 |
| --- | --- |
| keyless 档案能拉到模型列表 | 删掉 keyless 那一支 → 必须红 |
| 非 keyless 且无 key 的档案仍被拦住、零网络请求 | 把拦截整个删掉 → 必须红 |

只写第一条的话，「把拦截删干净」会让它变绿——那正是这个任务要防的形状。

### 7.5 出站请求

`settings.py` 那句 `api_key=key or "-"`（守卫已在，`test_settings.py:52` 钉着）
在 keyless 档案上照常生效：没有 key 就是 `"-"`，**不会去读 `OPENAI_API_KEY`**。
这条守卫本来就是按「key 为空」写的，keyless 只是让「空」变成常态，不需要新逻辑。
但要新增一条**按档案**的证伪：`OPENAI_API_KEY=leaked` + 当前档案 keyless →
出站不带 `leaked`。

## 8. 前端

- 档案列表 + 「当前用哪一套」的切换控件落在 `ModelPanel.tsx`。
- **`AgentPicker` 的启用模型列表要跟着切换变，且不刷新页面。** 这和任务 A 的 A4 是
  同一个共同来源问题：A4 修的是「保存后不同步」，这里是「切档后不同步」。
  **A4 先落地，这里复用它的共同来源**，不要再造第二套。
- 明文约束不变：界面上任何位置不出明文，key 输入框的 `value` 永远不被回填，
  切换档案不许把某一档的 key 显示出来。
- **「无需 key」勾选框**（§7）落在每个档案的 key 那一栏旁边。勾上时输入框 `disabled`。
  勾的当前值**来自后端返回的 `keyless`**，不是本地状态——它是落盘属性（§7.1）。
- **key 状态有第三种显示。** 任务 A 的 A2 把「已配置 / 未配置」换成了点阵占位形状；
  keyless 档案既不是「已配置」也不是「未配置」，显示「无需」。
  **A 先落地，这里复用 A2 那个组件，不要再造一个。**

## 9. 这本书的模型：切档之后可能不在池子里

`agent.model` 仍然只是一个模型名（PRD P5，跟书走这条不变）。
切换档案之后这本书钉的模型可能不在新档案的启用池里。

**现有行为已经对了，照搬**：后端 `configured_model()` 抛 `ModelUnavailableError`
（`settings.py:162/186`），前端 `AgentPicker.tsx:48-50` 照实列出并标「（本机未启用）」。

**不许在切档时替作者挑一个能用的模型。** 那会让这本书在他毫不知情的情况下换掉模型，
下一次打开只会发现风格变了却找不到原因——这条理由已经写在 `AgentPicker.tsx:22-25`。

## 10. 兼容与回滚

**作者已认单向迁移（2026-09-02）**：波 2 第一次写盘之后他机器上那份配置就是
`version: 2`，回不到旧代码。下面这些仍然要做——认了代价不等于可以不做防护，
它只是意味着「回不去」这件事本身不再是拦路的。

- **降级**：`_write()` 整份重写，老代码读到 `version: 2` 会认不出 `provider` 键，
  于是 `model_view()` 交出一份空 provider。**这不是数据丢失**（文件还在），
  但作者会看到「什么都没配」。作者在跑 `two-roots-integration` 的实例，
  合并节奏由 CONTROL 调度——**新后端 + 老前端、或反过来，都不许出现在作者机器上**。
  这一条写在这儿是要在 implement 里排出落地顺序，不是让实现者临场判断。
- **回滚**：`version: 1` 的文件在读侧被归一，不被就地改写；只要没发生过一次写盘，
  回滚到旧代码就是无损的。**第一次写盘之后不再无损** —— 所以迁移做成读侧归一
  这件事本身就是回滚窗口。

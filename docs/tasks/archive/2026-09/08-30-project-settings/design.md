# 技术设计：项目设置与模型配置

本文是父 [`design.md`](../08-25-the-agent-proposes/design.md) 的**第 8 节**，编号沿用父文档的续号，
只在这里展开。父文档第 1–7 节的约定（包内文件布局、投影、工具面、变更清单、历史版本、命名）全部继续有效。

实测依据：[`research/pydantic-ai-provider-probe.md`](./research/pydantic-ai-provider-probe.md)

## 8.1 两个落点，靠文件边界分开

```
~/.config/navelstar/settings.json        ← 用户级：base_url / api_key / 启用池   跟机器走
<pkg>.navelstar/
  work.sqlite3                           ← 作品内容。还原会整体替换它
  settings.json                          ← 作品级：选中的模型 + reasoning effort  跟书走
  collab.sqlite3                         ← 协作记录。不随还原回退
  history/                               ← 快照。只装 work.sqlite3 的副本
  derived/
```

**为什么作品级偏好不进 `work.sqlite3`**：`backend/history.py:233 restore_version()` 的原话是
"replace only work.sqlite3 and clear derived"。放进去 = 还原到昨天会把模型选择一起回退。
这和「协作记录不随还原回退」是同一条道理，也用同一种手段保证：**放在另一个文件里，让还原根本碰不到它**，
而不是在还原逻辑里写一段「记得保留模型设置」。后者迟早会被下一个人漏掉。

顺带：`history/` 只装 `work.sqlite3` 的 `VACUUM INTO` 副本，所以**包级 `settings.json` 也不进快照**——
这正好也是 key 不进快照的第二重保障（第一重是 key 根本不在包里）。

## 8.2 用户级配置文件

- 路径：`${NAVELSTAR_CONFIG_HOME}` → `${XDG_CONFIG_HOME}/navelstar` → `~/.config/navelstar`，文件 `settings.json`。
- **`NAVELSTAR_CONFIG_HOME` 这个覆写口不是可选项**：没有它，测试就会去写真实用户目录，
  于是「key 存对了没有」这类断言要么不敢写、要么污染开发者的机器。有了它，测试跑在 tmp 里，守卫才敢真的读文件。
- 权限 `0600`，创建时就设，不依赖 umask。
- 格式 JSON，明文。**不做钥匙串/加密**：第一版加密只会把 key 换个地方放（解密密钥还得存在同一台机器上），
  却要引入平台分支和新依赖。`~/.aws/credentials`、`~/.npmrc` 是同一套取舍。面板上如实写明它存在哪个文件。
- 多个作品共享这一份，无需迁移逻辑：它本来就是「这台机器怎么连模型服务」。

```jsonc
// ~/.config/navelstar/settings.json
{
  "version": 1,
  "provider": { "baseUrl": "https://api.example.com/v1", "apiKey": "sk-..." },
  "enabledModels": ["gpt-5.2", "qwen3-max"]
}
```

```jsonc
// <pkg>.navelstar/settings.json
{ "version": 1, "agent": { "model": "gpt-5.2", "reasoningEffort": "medium" } }
```

两个文件都要能**缺失、能是空对象、能是坏 JSON** 而不让应用起不来——坏 JSON 时按「未配置」处理并在设置面板里说清楚，
而不是 500。这跟父 design 1.0A 对协作记录的处置是同一个取舍方向：**喂给人看的那条路要容错**。

### 8.2.1 第五条硬约束：磁盘上的 key 永远属于磁盘上的那个 baseUrl

**2026-08-30 裁定。** 前四条硬约束（不进作品包 / 回前端必遮蔽 / 日志与错误里不出现 / 不回落读 `OPENAI_API_KEY`）
管的都是「key 存在哪儿、给不给看」。它们四条全部成立，仍然漏掉了这一条——它管的是**「key 发给谁」**。

漏法是实跑验出来的，不是读代码想出来的：存了服务商 A 的 key 之后，
`POST /settings/provider/models {baseUrl: B}`（体内不带 `apiKey`），**B 收到了 `Bearer <A 的 key>`**。
`app.py:390` 的 `request_key = body.apiKey if body.apiKey is not None else saved_key` 对 `body.baseUrl` 零校验。

**不变量**：配置文件里的 `provider.apiKey` 是 `provider.baseUrl` 那一家的凭据，任何时刻都不许指向别家。
由此两条实现约束，**必须成对成立**：

1. **写入侧**：`write_provider` 换址而不给新 key，**必须清 key，不是保留**。
   `settings.py:112` 现在的 `saved_key = provider.get("apiKey","") if api_key is None else api_key`
   会把旧 key 原样留下、同时把 `baseUrl` 更新成 B，磁盘上变成「B 的地址配着 A 的 key」。
2. **出网侧**：回落使用已存 key 的前提是 `body.baseUrl == 磁盘上的 baseUrl`；不等就不回落。

**只做第 2 条会自愈成通过**：第 1 条不做，磁盘状态本身就已经变成「B 配 A 的 key」，
第 2 条的比对下一次就**通过**，照样发出去。这不是两条独立的防线，是一条不变量的两半。

因此守卫也必须是两条，各自能指认一个被改坏的实现——只测出网侧会漏掉自愈路径。
序列判据写死：`PUT /settings/provider {baseUrl: B, apiKey: null}` 之后
再 `POST /settings/provider/models {baseUrl: B}`，**断言出网的 `api_key` 不是 A 的那把**。

回落路径同样要过 `safe_key`——遮蔽不能只覆盖两个消费者里的一个。

#### `null` 与 `""` 是两个不同的值 —— 这条契约是承重的

这条不变量的直接后果：请求体里 `apiKey` 的三种取值必须被区别对待，**不许合并**。

| 请求体里的 `apiKey` | 含义 | 后端行为 |
| --- | --- | --- |
| `null` / 字段缺失 | 「我没给，用盘上那把」 | 只在 `body.baseUrl == 盘上的 baseUrl` 时回落；不等就**不出网** |
| `""` | 「这个地址明确没有密钥」 | 写侧把盘上那把清掉；出网侧照发（`safe_api_key` 兜成 `-`） |
| 非空字符串 | 「用这把」 | 直接用 |

**前端不许把「输入框是空的」一律发成 `null`。** 空输入框有两种意思——「我懒得重填，用之前那把」
和「这家根本不需要 key」——在界面上长得一模一样，发出去必须不一样。
`panel.ts` 的 `apiKeyForProvider` 已经按这条实现：换址且没碰 key 时发 `""` 而不是 `null`
（守卫在 `panel.test.ts:147`）。

**但这条契约现在只闭合了一半**：换址走得通，**首次配置一个 keyless 地址走不通**——见 8.6.1。

**这条的由来跟前四条同一个**：作者会把作品包发给别人，也会在面板里换服务商试用。
「换个地址试试」是最自然的第一个动作，不该是把上一家的凭据递给下一家的动作。

## 8.3 后端接口

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| `GET` | `/settings/model` | 合并视图：用户级（key 已遮蔽）+ 作品级 + 本机启用池 |
| `PUT` | `/settings/provider` | 写用户级 base_url / api_key / 启用池 |
| `POST` | `/settings/provider/models` | 向服务商拉模型列表（**会真的走网络**） |
| `PUT` | `/settings/agent` | 写作品级 model + reasoningEffort |

- 三个写接口**都不返回 `revision`**，也不 bump `work.revision`：设置不是作品内容，
  不该让前端以为作品变了而去重载。新路由要进 `backend/tests/test_contract.py:164` 的白名单（那是个全等集合，漏了会红）。
- `POST /settings/provider/models` 单独成一条、不塞进 `PUT` 里：拉列表是**有网络副作用、会慢、会失败**的动作，
  和「保存配置」的成功语义完全不同。合在一起会逼出「保存成功但列表没拉到算不算成功」这种没法回答的状态。
- key 的返回形状固定为 `{"configured": true, "hint": "…f4a2"}`（末四位），**永不回明文，刚写入那次也不回显**。
  一旦存在一条能吐明文的路径，就会有人复用它。
- **`POST /settings/provider/models` 的 key 回落受 8.2.1 约束**：请求体不带 `apiKey` 时才回落到已存 key，
  且仅当 `body.baseUrl` 与磁盘上的 `baseUrl` 相同。这条不是接口细节，是那条不变量的出网侧。

## 8.4 模型怎么构造（替换 `backend/agent.py:93 configured_model()`）

现在：`os.getenv("NAVELSTAR_AGENT_MODEL") or os.getenv("OPENAI_MODEL")` → 返回字符串。
改成：读两个配置文件，返回**构造好的 `OpenAIChatModel` 对象**（或 `None`）。

```
OpenAIChatModel(work_settings.model,
                provider=OpenAIProvider(base_url=user.baseUrl, api_key=user.apiKey or "-"))
```

- `api_key or "-"`：实测 `api_key=""` 直接抛 `OpenAIError`，而**省略 `api_key` 会让 SDK 回落读环境变量
  `OPENAI_API_KEY`**。Ollama / vLLM 不需要 key，但也不能因此省略参数——否则会在一台恰好设了该环境变量的机器上
  悄悄用别人的额度，而界面显示「未配置」。占位符是显式的、可断言的。
- **环境变量作为配置来源就此退场**。`NAVELSTAR_AGENT_MODEL` / `OPENAI_MODEL` 不再被读取；
  `backend/tests/test_agent.py:63` 那两行 `monkeypatch.delenv` 要跟着改，否则它会变成一个测不到东西的仪式。

### 停用态有三种，不要合并成一种

| 情形 | HTTP | code | 前端表现 |
| --- | --- | --- | --- |
| 完全没配（没 base_url 或没选模型） | 503 | `model_not_configured` | **既有停用态原样保留**，文案里加「去设置里配」按钮 |
| 配了，但作品包指定的模型不在本机启用池 | 503 | `model_unavailable`（**新码**） | 停用并提示「这本书指定的模型本机没有，去设置里选」 |
| 配了、模型也在，但服务商拒了 | 既有失败路径 | 不变 | 不变 |

**新码不复用 `model_not_configured`**：`frontend/src/agent/errors.ts:73` 与 `transport.ts:163` 已经有测试钉住
「503 + 这个码 = 没配」。让第二种情形也走这个码，等于让已交付的验收测试对一个它从没见过的情况自动变绿——
那就是个不能红的守卫。

**Q1 已拍板 2026-08-30：B。** `model_unavailable` 确定新增。**绝不静默换一个模型替作者写书**——
作品包里记着的模型名是作者的一个决定，换机器不是把它作废的理由。停用的代价是作者少写十分钟，
静默换模型的代价是作者不知道这一章是谁写的。

## 8.5 thinking effort

- 落点：`dispatch_request(model_settings=OpenAIChatModelSettings(openai_reasoning_effort=...))`（实测形参存在）。
- SDK 允许七档 `none|minimal|low|medium|high|xhigh|max`。**界面只出 `low / medium / high` 三档 + 「不指定」**：
  作者要的是「想深一点还是快一点」，七档只会让人停下来研究档位差别。不指定 = 不传这个键。

### 不支持时怎么办 —— **Q3 已拍板：C，但收窄**（2026-08-30）

先照发；**只有明确指向 `reasoning_effort` 这个参数的错误**才自动去掉该键重试一次，
并按 `(baseUrl, model)` 记住「这个模型不支持」。

~~之后把控件标成「此模型不支持」。~~ **2026-09-01 作者裁决：删掉这句承诺，不做。**
删的理由留在这儿，因为它比这句话本身有用：

1. **后端没有任何读路把那份记忆交出来。** `_EFFORT_UNSUPPORTED` 是模块级的
   `set[tuple[baseUrl, model]]`，没有接口读它，前端永远看不见——这句承诺在后端没有出口。
2. **补出口也救不了它。** 判据是文本匹配。一次误判会把那个 `(baseUrl, model)` 的档位
   **永久静默禁掉，直到重启后端**；而作者看到的「变灰」本身也可能就是误判变出来的。
   把一个可能错的判断做成一个看得见、且改不回来的状态，比不做更糟。
3. 原型阶段**不为一个看不见的状态开跨层通道**。

**换成控件旁一句常驻说明**（`panel.ts` 的 `EFFORT_APPLIES_NOTE`，跟 `storageNote` 同一套做法）：

> 只有推理模型认这个档位（o 系列 / GPT-5 / R1 之类）；普通模型会忽略它。

**这句话是这次裁决的全部价值**：作者对着 GPT-4o 选「高」这件事仍然会发生，
换掉的是「悄悄骗他」变成「事先说明白」。所以它必须**常驻**——等他选完再说，跟原来那条一样晚。
守卫钉的就是这个：`AgentPicker.test.tsx` 四种状态下都断言它在，改成有条件渲染有两条会红。

**重试与记忆的行为一个字不动**：Q3「只对指名道姓 `reasoning_effort` 的错误重试一次」继续有效，
评审 r4 实测证过 `model_not_found` 只发一次请求。这次只删承诺、加说明。

**其余错误一律当作真错误原样往上抛，不重试。** 模型名不存在、401、配额耗尽、服务端 500——
这些都不是「档位不支持」，去键重试既救不了它们，还会把一次失败变成两次请求、把真原因换成一句更晚更含糊的报错。

判据写在实现里要能落地：重试的触发条件是**错误内容指认了 `reasoning_effort`**，不是「状态码是 400」。
把条件写成后者，就等于让任何一个 400 都触发第二次请求——那正是这条裁决要挡的。

**能证伪的检验**（评审必做）：造一个「模型名不存在」的 400 → 必须**原样报错**，并且**只出现一次请求**。
计数请求次数，不要只看报错文案对不对：文案对而悄悄发了两次，是这条裁决坏掉的典型样子。

## 8.6 模型列表：拉不到必须能手填

```
POST /settings/provider/models  → { "models": [...] }              成功
                                → { "error": "...", "reason": "…" } 失败，附可读原因
```

- 用 `OpenAIProvider(...).client.models.list()`（实测 `AsyncOpenAI` 自带），不手写 HTTP、不加新依赖。
- 超时要短（建议 10s）：一个转圈不停的设置面板比一句「拉不到」更糟。
- **失败不是终点**：面板永远有「手动添加模型名」的输入框，不是只在失败后才出现的补救 UI。
  很多自建服务压根不实现 `/models`。
- 失败原因要区分「域名不通 / 401 / 超时 / 返回的不是列表」，四种给四句人话。**原因文本里不许出现 key。**
- **第五种原因（2026-08-30 随 8.2.1 补）**：`body.baseUrl` 与磁盘上的 `baseUrl` 不同且请求体没带 key
  → 不回落、不出网，直接回「这个地址还没有密钥，请先填写」。回 401 是错的：真原因不是服务商拒绝，是我们没给。
  形状不变（仍是 `{models:[], error:"model_list_failed", reason:…}`），前端逐字显示 `reason`，无需改动。

### 8.6.1 keyless 服务商目前走不通 —— 延后项（2026-09-01 裁定）

`design.md:113` 把 **Ollama / vLLM 不需要 key** 列为支持场景。但第五种原因的拦截条件是
`body.apiKey is None and not same_base`，而**首次配置一个新地址时 `same_base` 必然是 `False`**
（盘上还没有那个 baseUrl）。评审 r4 实测（全新安装、无 `settings.json`）：

```
POST {"baseUrl": "http://localhost:11434/v1"}                → 这个地址还没有密钥，请先填写   网络请求数 = 0
POST {"baseUrl": "http://localhost:11434/v1", "apiKey": null} → 这个地址还没有密钥，请先填写   网络请求数 = 0
POST {"baseUrl": "http://localhost:11434/v1", "apiKey": ""}   → {"models": ["llama3"]}       ← 只有这条能通
```

也就是说：keyless 用户只有在前端明确发 `""` 时才拉得到模型列表，
否则只能瞎编一把 key 填进去。这是真 bug，也是批准 8.2.1 那条拦截时没想到的一面。

**裁定：延后到集成验收之后，不是取消。** 两条理由：
原型验收跑的是带 key 的服务商，keyless 不挡验收路径；
而修法**跨前后端两层**（前端要知道何时发 `""`，后端要放过「盘上压根没有 key」的情形），
现在只改一层会留下半个契约。

修的时候两条路选一条，**倾向第 2 条**：

1. 前端在首次配置一个新地址时发 `""` 而不是 `null`；
2. 后端让拦截放过「磁盘上压根没有已存 key」的情形——`saved_key` 为空时不拦，
   因为此时**没有任何 key 可泄**。

第 2 条更贴 8.2.1 的本意：那条约束要挡的是**把上一个服务商的 key 送到新地址**，
不是挡「一个没有 key 的地址」。第 1 条把判断塞给前端，等于让两层各存一份同样的规则。

**同批延后的两条小的**（r4 附带，都不影响正确性，只影响作者看到的那句话）：

- 作者填错域名**又**没填 key 时，reason 1 会抢在 reason 5 前面——他看到的是「还没有密钥」而不是「连不上」。
- 服务商回 200 但正文是 HTML（自建服务的反代常这样）→ 现在落到 reason 5「无法连接」，
  但按 8.6 的语义它更该是 reason 2「返回的不是模型列表」——它明明连上了。

## 8.7 前端形状

- `SettingsModal`：左侧分类列表 + 右侧面板，`createPortal` 到 `document.body`，
  与 `VariantA.tsx:262` 的 `HistoryPanel` 同一套上层模态框做法。入口是 `VariantA.tsx:253` 那个现在什么都不做的按钮。
- **左侧第一版只有「模型」一项**，但列表由数组驱动，加一项是加数据不是改结构。
  **不预置灰掉的「外观 / 导出」占位** —— 空分类比没有分类更像 bug。
- 面板顶部一句常驻说明：哪一半跟机器走、哪一半跟书走，并写出用户级文件的实际路径。
- 对话框右下侧栏：模型下拉（**列本机启用池，即设置里勾选启用的那些；Q2 已确认 2026-08-30**）+ effort 下拉。
  选中即写 `PUT /settings/agent`——选择器的数据源是用户级启用池，选中的结果落到作品包。
- 停用态里的「去设置里配」直接打开本模态框并定位到「模型」分类。

## 8.8 与波 3 / 波 4 的关系

**本任务不是波 3，也不解锁波 3。** 三者互不依赖：

- 波 3 变更清单（`08-25-change-list`）—— **从未开工，仍是 planning**。本任务不碰它的任何文件。
- 波 4 结构类工具 —— **延后，不是取消**。本任务不改变那个断点。
- 本任务只换掉「模型从哪来」，对话回路本身（波 2，已交付）形状不变。

排期上可以在波 3 之前做完，因为它换的是配置来源，不是对话协议。

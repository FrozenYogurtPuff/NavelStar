# 多套 provider 档案与快速切换

作者试用合并原型后 7 条设置面反馈里的最后一条。基线 `the-agent-proposes` = `26ba9cd`。
轻量的那 5 条在 `.trellis/tasks/archive/2026-09/09-01-settings-trim-and-hot-refresh`。

## Goal

作者原话：「允许配置多套 provider 方案，可以快速切换。或者在不同情况下选择使用不同
provider 的不同模型。」

**只做前一半**，后一半延后（见下，是延后不是取消）。

- 存 N 套「名字 + baseUrl + apiKey + 启用模型」。
- 面板上能切「当前用哪一套」，**全局生效**。
- 这本书存的仍然是**一个模型名**（跟书走这条不变）。

## 范围：为什么只做前一半

查过并已告诉作者：**现在全应用只有一个 AI 调用点**
（`backend/agent.py:129` → `backend/settings.py:173 configured_model()`）。
所以「在不同情况下用不同 provider 的不同模型」今天**没有第二个「情况」可绑**——
「情况」这个维度在代码里还不存在，现在定下来的任何切分方式都是猜的。

作者据此选择：**只做「档案 + 快速切换」。**

## 延后项：按用途绑不同 provider / 模型

**延后到出现第二个 AI 调用点之后**——那时才知道该按什么维度分（按调用点？按任务类型？
按书？按章节？）。今天定，等于在唯一一个调用点上凭空发明一套分类。

**这一段是延后，不是取消。内容原样保留，不许简写成一句「暂不支持」。**
作者要的完整意思是：同一时间存在多个 provider 配置，并且**不同的用途自动落到不同的
配置上**，而不是每次手动切。第二个调用点出现时，重新回到这段话，不要重新问一遍作者。

---

## 必须成立的事

### P1 · 档案是一等的，不是「一个 provider 加几个备份」

一个档案 = `{名字, baseUrl, apiKey, 启用模型}`。四个字段绑在一起。

**这一条的反面是这次最容易做错的地方**：现在磁盘上 `enabledModels` 是**全局一份**
（`settings.py:86 / :103 / :182`），而它在语义上**属于某个 baseUrl**——
「我在这个服务商这里启用了哪些模型」。做成多档而 `enabledModels` 留在全局，
作者从 OpenAI 切到本地 Ollama，会看到一份 OpenAI 的启用模型列表。

同理 `availableModels` 也属于某个 baseUrl——现在靠一个额外的
`availableModelsBaseUrl` 键把它和 baseUrl 拴在一起（`settings.py:90-95` 那个判断）。
**那个键本身就是一份手搓的、只有一个槽位的档案作用域。** 多档之后它不该再单独存在。

### P2 · key 的不变量按**每个档案**各算一份

原话：「磁盘上的 key 永远属于磁盘上的那个 baseUrl。换址而不给新 key，**必须清 key，
不是保留**。」现在实现在 `settings.py:117-118` 那个 `same_base` 判断里，**全局一条**。

多档之后它是**每个档案内部**的不变量：

- 改档案 P 的 baseUrl 而不给新 key → **清掉 P 的 key**。
- 切换「当前用哪一套」→ **一把 key 都不动，也不搬家**。
- 写档案 P **不许碰**档案 Q 的 key。

**注意一个新出现的形状**：两个档案完全可以指着**同一个 baseUrl** 而拿着不同的 key
（同一家服务商的两个账号，作者要的正是这种）。所以不变量必须钉在**档案身份**上，
不能钉在 baseUrl 上——「baseUrl 相同就是同一套」在多档下是错的。

### P3 · 配置文件要迁移，且不许把作者机器上那份弄丢

现在是单份 `provider: {baseUrl, apiKey}` + 全局 `enabledModels` / `availableModels` /
`availableModelsBaseUrl`，带 `version: 1`。**作者机器上就有一份真的**，里面有他的真 key。

升级不能把它弄丢，也不能把它升成一份「看起来正常的空配置」——那比报错更糟，
作者会重新填一遍然后保存，把真的那份覆盖掉（这个失败形状在
`frontend/src/api/settings.ts:117-128` 已经栽过一次，写在那儿了）。

### P4 · 安全约束每一档都要成立

- API key **绝不写入 `.navelstar` 作品包**，因此也绝不会进历史版本快照。
- key 回给前端时必须遮蔽（只回「已配置」或末四位），**不回明文**——包括刚存进去那一次。
- 任何日志、错误信息、协作记录里都不许出现 key。
- **不偷环境变量**：设 `OPENAI_API_KEY=leaked`、配置留空，出去的请求不许带 `leaked`。
- 前端同样受约束：界面上任何位置不出明文，不写进任何本地缓存或作品包。

作者会把作品包发给别人——这是这条约束的由来，不是洁癖。

**多档之后这些每一档都要成立，不是「当前那一档成立就行」。**
遮蔽要对每一档做；不偷环境变量要在「当前档案没有 key」时也成立；
`GET /settings/model` 回 N 个档案时，N 份 key 一个都不许以明文出现。

### P5 · 这本书存的还是一个模型名

跟书走这条不变（design 8.3）。**由此产生一个必须照实呈现、不许自作主张的后果**：
切换档案之后，这本书钉住的模型可能不在新档案的启用池里。

现有行为已经对了，**照搬，不要"顺手改好"**：
- 后端 `configured_model()` 抛 `ModelUnavailableError`（`settings.py:162/186`）。
- 前端 `AgentPicker.tsx:48-50` 把它照实列出来并标「（本机未启用）」。

**不许在切档案时替作者挑一个能用的模型。** 那会让这本书在他毫不知情的情况下换掉模型，
下一次打开只会发现风格变了却找不到原因。

---

## D1 · 作者已裁定：并进本任务（2026-09-02）

原来的问题是「keyless 档案要不要在这个任务里一起修好」。作者答：**并进来。**

`08-30-project-settings` 的评审 r4 报过一条已裁定延后的 bug（记在那个任务的
`design.md` 8.6.1）：首次配置一个新地址时 `same_base` 必然 False，于是不需要 key 的
服务商（Ollama / vLLM）在 `apiKey: null` 下恒回「这个地址还没有密钥」且零网络请求，
只有 `apiKey: ""` 走得通。

当时判「不挡验收路径」所以延后，是对的——**但多档把这个判断的前提改掉了**：
「一个云服务商 + 一个本地 Ollama」正是作者要多档的典型理由。一个切换功能，
如果它的两档里有一档存不进去，等于生下来就是坏的。

### 作者给的界面方向

> 不提供 key 直接留空不就好了？或者旁边有个勾 无需key，点击后 key 栏 disabled，
> 看你的需要设计吧

最后半句把设计权交下来了。**选勾，不选留空**，理由和完整设计在 `design.md` §7。
一句话：`apiKey` 是三态（`null` 不动 / `""` 清空 / 非空覆盖），而「作者没碰这个输入框」
送的就是 `null`——所以空输入框同时是「我没动」和「这档不需要 key」两句话。
让它们共用一个表示，等于要求后端从一个没有区别的输入里读出区别。
勾把这两件事拆成两个字段。

## Acceptance Criteria

- [x] 能存 N 套档案，每套 `{名字, baseUrl, apiKey, 启用模型}`。（2026-09-13 核过勾上：`backend/tests/test_settings.py::test_writing_profile_preserves_other_profile_fields`，直接断言 `backend/tests/test_settings.py:793-805`；游离树把 `write_provider` 的 profile 定位改为固定首档后，断言于 `backend/tests/test_settings.py:802` 真实红。）
- [ ] 面板上能切当前档案，切换后全局生效（后端 `configured_model()` 用的是新那套）。（作废：作者推翻“当前档案”模型，改为多个档案同时启用并使用 `provider:model`，见 `overturned.md` §一第 1 条。）
- [ ] 切换档案后，`AgentPicker` 的启用模型列表跟着变（不刷新页面，判据同任务 A 的 A4）。（作废：作者推翻“当前档案”模型，改为多个档案同时启用并使用 `provider:model`，见 `overturned.md` §一第 1 条。）
- [x] 改档案 P 的 baseUrl 而不给新 key → P 的 key 被清掉。**证伪：留着不清，测试必须红。**（2026-09-13 核过勾上：`backend/tests/test_settings.py::test_switching_base_url_without_key_clears_old_key`，直接断言 `backend/tests/test_settings.py:998-1004`；游离树去掉 `same_base` 条件后，断言于 `backend/tests/test_settings.py:1004` 真实红。）
- [x] 写档案 P 不改动档案 Q 的任何字段（key 尤其）。**证伪：让写路串档，测试必须红。**（2026-09-13 核过勾上：`backend/tests/test_settings.py::test_writing_profile_preserves_other_profile_fields`，直接断言 `backend/tests/test_settings.py:793-805`；游离树把 `write_provider` 的 profile 定位改为固定首档后，断言于 `backend/tests/test_settings.py:802` 真实红。）
- [x] 两个档案指同一个 baseUrl、各自不同的 key，互不干扰。（2026-09-13 核过勾上：`backend/tests/test_settings.py::test_profiles_same_base_url_keep_distinct_keys`，直接断言 `backend/tests/test_settings.py:807-815`；该测试文件已有独立 profile 隔离变异红。）
- [x] 迁移：一份真实的旧格式文件（有 key、有 enabledModels、有 availableModels）
      升上来之后，key 还在、启用模型还在、`GET /settings/model` 读得出来。（2026-09-13 核过勾上：`backend/tests/test_settings.py::test_normalize_legacy_provider_settings_preserves_provider_data_and_is_idempotent`，喂入真实 v1 `provider`/`enabledModels`/`availableModels`，直接断言归一化后的 key、启用/可用模型与版本，出处 `backend/tests/test_settings.py:1096-1117`。）
- [x] 迁移是幂等的：连续升两次结果一样。（2026-09-13 核过勾上：`backend/tests/test_settings.py::test_normalize_legacy_provider_settings_preserves_provider_data_and_is_idempotent`，第二次归一化结果与第一次相同，出处 `backend/tests/test_settings.py:1096-1117`；该测试文件已有迁移变异红。）
- [x] 旧格式文件**损坏 / 半截**时不产出一份「看起来正常的空配置」。（2026-09-13 核过勾上：`backend/tests/test_settings.py::test_damaged_settings_is_previewed_without_moving_then_backed_up_on_write`，直接断言 `backend/tests/test_settings.py:340-373`；该测试文件已有损坏文件守卫变异红。）
- [x] 遮蔽：`GET /settings/model` 的响应里，N 份 key **一份明文都没有**。（2026-09-13 核过勾上：`backend/tests/test_settings.py::test_model_settings_masks_every_profile_key_in_response`，直接断言 `backend/tests/test_settings.py:818-829`；该测试文件已有 key 遮蔽守卫变异红。）
- [x] 不偷环境变量：`OPENAI_API_KEY=leaked` + 当前档案无 key → 出站不带 `leaked`。（2026-09-13 核过勾上：`backend/tests/test_settings.py::test_empty_key_never_reads_environment`，直接断言 `backend/tests/test_settings.py:271-280`；该测试文件已有环境变量隔离守卫变异红。）
- [x] key 不进作品包、不进历史版本快照（每一档都验）。（2026-09-13 核过勾上：`backend/tests/test_package_transfer.py::test_export_and_history_never_contain_any_provider_profile_key`，直接扫描导出包与 history snapshot；`backend/tests/test_package_transfer.py:29-56` 的设置写入变异真实红。）
- [ ] 切档案导致这本书的模型不在启用池 → 照实标「（本机未启用）」，**不自动换模型**。（作废：作者推翻“当前档案”模型，改为多个档案同时启用并使用 `provider:model`，见 `overturned.md` §一第 1 条。）
- [x] 勾上「无需 key」保存 → 该档案磁盘上的 `apiKey` 被**清掉**，原来有 key 也一样。
      **证伪：保留原 key，测试必须红。**（2026-09-13 核过勾上：`backend/tests/test_settings.py:681-689` 的 `test_keyless_save_clears_existing_key_without_base_url_change`；把 `if keyless: saved_key = ""` 改为不可达条件后，测试真实红在 `backend/tests/test_settings.py:689`。）
- [x] keyless 档案能拉到模型列表（不带 key）。**证伪：删掉 keyless 那一支，测试必须红。**（2026-09-13 核过勾上：`backend/tests/test_settings.py::test_keyless_profile_never_sends_stored_key_from_disk`，真实 v2 磁盘档案带 keyless 与旧 key，直接断言请求使用 `-`，出处 `backend/tests/test_settings.py:941-968`；游离树删除 keyless 分支后，断言于 `backend/tests/test_settings.py:967` 真实红。）
- [x] 非 keyless 且无 key 的档案**仍然**被拦住且零网络请求。
      **证伪：把拦截整个删掉，测试必须红。**（与上一条各自能红，不许共用一条）（2026-09-13 核过勾上：`backend/tests/test_settings.py::test_non_keyless_profile_without_key_is_blocked_before_network_request`，直接断言 `backend/tests/test_settings.py:832-860`；游离树删除拦截后，断言于 `backend/tests/test_settings.py:856-859` 真实红。）
- [x] `OPENAI_API_KEY=leaked` + 当前档案 keyless → 出站不带 `leaked`。（2026-09-13 核过勾上：`backend/tests/test_settings.py::test_keyless_profile_model_fetch_never_uses_environment_key`，直接断言请求 key 不是环境变量值，出处 `backend/tests/test_settings.py:919-930`；该测试文件已有环境变量隔离变异红。）
- [x] `keyless` 活过重启：写完读回来仍然是 true。（2026-09-13 核过勾上：`test_keyless_profile_survives_app_restart`，直接断言 `backend/tests/test_settings.py:971-980`；该测试文件的变异红见 `backend/tests/test_settings.py:681-690`。）
- [x] 界面上 keyless 档案的 key 输入框 `disabled`，且不显示任何 key 形状。（转 FE：界面 disabled 与掩码呈现需浏览器验收。）（2026-09-13 149-FE 核过勾上：`frontend/src/settings/profiles.test.tsx` 的 `describe("判据 4：勾上「无需 key」，那一格锁上，屏幕上不出现任何 key 形状")`::「勾上之后输入框 disabled，且一个圆点都没有」，勾之前 `expect(keyInput()).not.toBeDisabled()`、勾之后 `await waitFor(() => expect(keyInput()).toBeDisabled())`；圆点那一半另见 `frontend/src/settings/panel.test.ts`::「**勾了「无需」之后那一格里一个圆点都没有**」。变异：`ModelPanel.tsx` 的 `disabled={keyless}` 改成 `false` → 判据 4 那两条红。）
- [x] 后端 `ruff` / `mypy` / 全量 `pytest` 绿；前端 `npm run verify` 全绿。（2026-09-13 核过勾上：调度员在游离树里对 `2d478ff` 串行跑——后端 `ruff check backend` 全过、`python3 -m pytest backend/tests`（HOME / 配置 / 作品目录全隔离）646 passed、`mypy` 0 错；前端 `npm run verify` 89 个文件 / 2495 条全过、typecheck 与 build 通过；浏览器整链 `npm run e2e` 两遍各 7 过。过程性条款，无代码可变异。）

## 分工

后端实现 Pi，后端评审 Claude；前端实现 Claude，前端评审 Pi。**不许互换。**
评审只报不改，返工回原实现者。

## 边界

- **不许合 `main`**（`main` 现在是 `d035e74`，动它要作者点头）。
- 改完要能重新合进 `two-roots-integration`（作者在跑那个分支的实例，现在是 `9965ead`）。
  合并由 CONTROL 调度。
- **单向迁移作者已认**（2026-09-02）：波 2 第一次写盘之后，他机器上那份配置就是
  `version: 2`，回不到旧代码。这是他点头之后的既定代价，不是待确认项。
- 作者已按件批准本任务：**四波全跑完**。

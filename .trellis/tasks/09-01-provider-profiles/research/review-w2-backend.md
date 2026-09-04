# 复核 · 波 2 后端写路径与切换入口

**基线 commit = `3141edec11d5f69b8ea17b5c45bda71df1ebc106`**（`tap-be-w2-profiles-write` 唯一一个
高出 `the-agent-proposes` 的提交；分叉点 `3a5a4ab`）。评审只报不改：下面每一条的变异实验都
已还原（`git checkout HEAD -- <file>`），工作区在写这份报告前是 clean 的。

复跑基线（从 worktree 根）：`python3 -m pytest backend/tests -q` **221 passed** ·
`python3 -m ruff check backend` All checks passed · `python3 -m mypy backend` 38 files, no issues。

---

## 摘要

**实现本身没找到错。** 波 2 清单六项都落地了，三条验证命令全绿。

问题全在守卫上：`implement.md` 波 2 那一段把判据写成了「**证伪：让 X 发生，测试必须红**」，
我把六个 X 逐个做出来重跑，**四个全绿**——也就是说这四条判据现在不存在，或者绿在别的原因上。
另外两条判据根本没有对应测试。

咬得住的三条（变异后确实红了，不用动）：写档 P 不碰 Q、切换不动任何 key、换址不给新 key 就清。

---

## A · 判据咬不住（代码是对的，缺的是守卫）

### A1 · `save_available_models` 的跨档隔离没有守卫

`design.md` §4 点名这条是「这次最容易做错的」，判据原文：
「配两个档案各自不同 key；对档案 A 拉一次模型列表；**档案 B 的 key 必须一个字节都没变**。
把写路改成只保留当前档案，这条测试必须红。」

**变异**：`backend/settings.py:238` 改成 `_write(user_settings_path(), _canonical_settings(existing, [target]))`
（写路只保留刚写的那一档）。
**结果**：221 passed，全绿。一整份其余档案连同它们的 key 被丢掉，没有任何测试发现。

要补的测试：两档各自有 key → 对 A 走 `POST /settings/provider/models` → 读磁盘，
断言 B 的 `apiKey` 与写入时逐字节相同。

### A2 · keyless 那一支没有守卫

判据原文：「keyless 档案能拉到模型列表（不带 key）。**证伪：删掉 keyless 那一支 → 红。**」

**变异**：`backend/app.py:413` 去掉 `and not keyless`，`backend/app.py:415` 改回
`request_key = body.apiKey if body.apiKey is not None else saved_key`（即整个 keyless 分支不存在）。
**结果**：221 passed，全绿。

注意反面那条**是**有守卫的：`test_models_on_new_base_url_do_not_use_old_key`
（`backend/tests/test_settings.py:411`）钉住了「非 keyless 且无 key → 被拦住且零网络请求」。
`implement.md` 明说这两条**不许共用一条测试**，所以补的是新的一条：
keyless 档案 → `POST /settings/provider/models` → 拿到模型列表，且 `AsyncOpenAI` 收到的
`api_key` 是 `-`、`models.list` 被调用了一次。

### A3 · 「N 份 key 一份明文都没有」没有守卫

判据原文：「`GET /settings/model` 的响应里 N 份 key 一份明文都没有，**包括刚存进去那一次**。」

**变异**：`backend/settings.py:177` 改成 `"apiKey": item.get("apiKey"),`（逐档遮蔽整个去掉，
把明文 key 直接放进 HTTP 响应）。
**结果**：221 passed，全绿。

`GET /settings/model` 是 `response_model=None`（`app.py` 里用 `responses={200: ...}` 只描述契约），
所以 Pydantic 不会在运行时挡住这个形状——只能靠测试。

要补的测试：存两档各自不同的 key → `GET /settings/model` → 断言响应正文里两个明文串
**一个都不出现**（对整份 JSON 文本做 `not in`，不要只查某个字段），且每档
`apiKey` 都是 `{"configured": ..., "hint": ...}` 形状。

### A4 · keyless 清 key 的断言绿在别的原因上

判据原文：「勾上 keyless 保存 → 该档案磁盘上的 key **被清掉**，原来有 key 也一样。
**证伪：保留原 key → 红。**」

`test_settings.py:317` 确实断言了 `changed["apiKey"] == ""`，但**它证明不了 keyless 做了事**：
同一次请求（`test_settings.py:313`）把 baseUrl 从 `http://same` 改成了 `http://changed`，
于是 `same_base` 为假，`settings.py:252` 本来就会把 key 算成空。

**变异**：`backend/settings.py:253` 的 `if keyless:` 短路掉（keyless 不再清 key）。
**结果**：221 passed，全绿。

要补的测试：**baseUrl 保持不变**、`apiKey: null`、`keyless: true` → 磁盘上该档 `apiKey` 变空。
这样 `same_base` 为真，唯一能让 key 变空的就是 keyless 那一支。

---

## B · 判据没有对应测试

### B1 · `OPENAI_API_KEY=leaked` + 当前档 keyless → 出站不带 `leaked`

代码路径是对的（`app.py:415` 送 `None` → `safe_api_key` 回 `-`），但没有测试。
现有 `test_empty_key_never_reads_environment`（`test_settings.py:57`）走的是
「`apiKey: ""` 的旧形状 + `configured_model()`」，不覆盖 keyless 档案的拉列表路径。

补法参照 `test_models_after_switch_without_key_never_send_old_key`（`test_settings.py:391`）：
`monkeypatch.setenv("OPENAI_API_KEY", "leaked")`，keyless 档案拉列表，断言
`seen["api_key"] == "-"` 且 `all("leaked" not in repr(v) for v in seen.values())`。

### B2 · `keyless` 活过重启只验到磁盘，没验读回来

判据原文：「`keyless` 活过重启：写完读回来仍然是 `True`。」
现在只有 `test_settings.py:317` 读磁盘 JSON。`GET /settings/model` 返回的
`profiles[].keyless`（`settings.py:183` 产出、`response_models.py:174` 声明）没有任何断言。

补法：写完之后新起一个 `TestClient(create_app(package))`，`GET /settings/model`，
断言对应档案的 `keyless` 是 `True`。

---

## C · 施工纪律（A4 的假绿就是从这儿来的）

`implement.md` 波 2 写死了两条：

- 「**判据每条各自能红，不许共用一个「关于 key 的断言」**」
- 「**每跑绿一条判据就提交一次。**」

现在是一个 `test_profile_writes_switching_and_keyless_are_isolated`
（`test_settings.py:299-318`）把写隔离、切换、keyless 三件事打包在一起，一个 commit 收尾。
A4 之所以是假绿，正是因为「改 baseUrl」和「勾 keyless」被压在同一次请求里，
断言分不清 key 是被谁清掉的。

返工时把这个测试拆开，每条判据一个测试函数、一个原因。

---

## D · `model_view()` 少交了一个字段（波 2 的 HTTP 面）

`design.md` §3.3 要求：`activeProfile` 指向一个不存在的 id 时，**回退到第一个档案并「在响应里说出来」，
不是静默换一个**。理由写在同一段：一份畸形配置悄悄变成「看起来完全正常」的样子，
作者会以为是自己还没填，重新填一遍保存，**把真正存着的那份覆盖掉**。

归一层这一半做了：`settings.py:93-98` 在回退时打了 `activeProfileFallback: True`，
`test_normalize_damaged_profile_shapes_are_not_silently_empty` 也钉住了它。

但它**停在内存里**：`model_view()`（`settings.py:162-198`）没把它往外交，
`ModelSettingsResponse`（`response_models.py:178-187`）也没有这个字段。
前端拿到的仍然是一个静默换过档的响应。波 2 的清单第 4 项是「`model_view()` 交出 N 个档案」，
这个字段属于同一个交付面，补在这里。

---

## E · 不在这轮范围，留给作者裁定（**不要动手**）

1. **没有删除档案的入口。** 波 3 的 `ModelPanel` 要「档案列表 + 新建 / 删除 / 切换」。
   新建能靠 `PUT /settings/provider` 带一个新 `profileId` 走通（`settings.py:245-247`），
   **删除没有路**，`design.md` §6 也没写这条路由。等作者/CONTROL 说了再加。
2. **`frontend/src/api/schema.ts` 未重生成**，现在不含 `/settings/provider/active`，
   `npm run api:check` 是红的。这是波 3 的活（`implement.md` 波 3 第 5 项，且明说不许手改）。

---

## 返工完成的判定

每条补完都要**先把对应变异做出来看它红**，再还原、跑绿，再提交。全部做完时：

```bash
python3 -m pytest backend/tests -q
python3 -m ruff check backend
python3 -m mypy backend
```

三条全绿，且 A1–A4 四个变异逐个做出来时**各自至少有一条测试红**。

---

# r2 · 复核返工（基线 commit = `227f405d551e7d7ad9dba795e0aa480668aec911`）

七个提交（`063680e`…`227f405`）逐条对上了。复跑：`pytest` **230 passed** ·
`ruff` All checks passed · `mypy` 38 files, no issues。改动只落在 `backend/`，
评审报告没被改也没被提交。**A1 A3 A4 B1 B2 D 六条这次都咬得住**，
拆开的三条（切换、写档隔离、同 baseUrl 双 key）也各自能红：

| 变异 | 红的测试 |
| --- | --- |
| `save_available_models` 只保留当前档 | `test_model_list_for_profile_preserves_other_profile_key` |
| `profiles[].apiKey` 回明文 | `test_model_settings_masks_every_profile_key_in_response` |
| `if keyless: saved_key = ""` 短路 | `test_keyless_save_clears_existing_key_without_base_url_change` |
| `keyless` 不落盘 | 上一条 + `test_keyless_profile_survives_app_restart` |
| 去掉 `safe_api_key()` 包装 | `test_keyless_profile_model_fetch_never_uses_environment_key` 等 8 条 |
| `model_view()` 不交 `activeProfileFallback` | `test_model_view_reports_active_profile_fallback` |
| 切换顺手清 key | `test_switching_profiles_does_not_change_any_key` |
| 写档 P 只保留 P | `test_writing_profile_preserves_other_profile_fields` 等 3 条 |

## R2-1 · A2 仍然假绿（唯一一条要返工的）

`test_keyless_profile_can_fetch_models_without_key`（`backend/tests/test_settings.py:383`）
**证明不了 keyless 那一支做了事**。

**变异**：`backend/app.py:413` 去掉 `and not keyless`，`app.py:415` 改回
`request_key = body.apiKey if body.apiKey is not None else saved_key`（keyless 分支整个不存在）。
**结果**：**230 passed，全绿**。我做了两次，第二次用 `git diff --stat` 确认过补丁真落在文件里
（`backend/app.py | 4 ++--`）。

原因和 A4 是同一类：测试先 `PUT` 把该档存到 `http://ollama/v1`，再拿
**同一个** `http://ollama/v1` 去 `POST /settings/provider/models`，于是 `same_base` 为真——
`app.py:413` 那条拦截根本没走到，`request_key` 落到 `saved_key`（keyless 已经把它清成 `""`），
`safe_api_key("")` 照样回 `-`。**删掉整个 keyless 分支，这条路依然通。**

而 keyless 这个 bug 的原始形状（`08-30-project-settings/design.md` 8.6.1、本任务 `design.md` §7）
写得很清楚：**首次配置一个新地址时 `same_base` 必然 False**，Ollama / vLLM 在 `apiKey: null` 下
恒回「这个地址还没有密钥」且零网络请求。也就是说，**只有 `same_base` 为假时，
`not keyless` 才是唯一能放行的那一项**。

**改法**：让请求的 baseUrl 和该档案盘上那个不一样（或者该档案还没有 baseUrl），
把测试逼进 `same_base` 为假的那条路。判据不变：keyless 档案拿得到模型列表、
`AsyncOpenAI` 收到的 `api_key` 是 `-`、`models.list` 真被调用过一次。
改完必须验证：**把 `and not keyless` 和 `None if keyless else` 两处删掉，这条测试红。**

`test_keyless_profile_model_fetch_never_uses_environment_key`（`test_settings.py:403`）
是同一个 same-base 摆法，一起改成 `same_base` 为假的场景——它现在钉住的是
`safe_api_key()` 包装，不是 keyless。

对照组已经有了、不要动：`test_models_on_new_base_url_do_not_use_old_key`
钉住「非 keyless + 无 key + 新地址 → 拦住且零网络请求」。R2-1 改完之后，
这两条才真正是 `implement.md` 要求的「各自能红、不许共用一条」。

---

# r3 · 复核返工（基线 commit = 278f289c 之后的 HEAD）

## r2 验收：过了

`278f289` 之后我把全部判据重跑了一遍变异（每条都先 `git diff --numstat` 确认补丁真落在文件里，
再跑 `python3 -m pytest backend/tests -q`，跑完 `git checkout HEAD -- backend/` 还原）：

| 变异 | 红的测试 |
|---|---|
| `save_available_models` 只保留当前档 | `test_model_list_for_profile_preserves_other_profile_key` |
| `profiles[].apiKey` 回明文 | `test_model_settings_masks_every_profile_key_in_response` |
| `if keyless: saved_key = ""` 短路 | `test_keyless_save_clears_existing_key_without_base_url_change` |
| `keyless` 不落盘 | 上面那条 + `test_keyless_profile_survives_app_restart` + 2 条 |
| 去掉 `safe_api_key()` 包装 | 8 条 |
| `model_view()` 不交 `activeProfileFallback` | `test_model_view_reports_active_profile_fallback` |
| 切换顺手清 key | `test_switching_profiles_does_not_change_any_key` |
| 写档案 P 只保留 P | `test_writing_profile_preserves_other_profile_fields` + 2 条 |
| 拦截整个删掉（对照组） | `test_models_on_new_base_url_do_not_use_old_key` |
| `and not keyless` 删掉 | `test_keyless_profile_can_fetch_models_without_key` + `..._never_uses_environment_key` |

R2-1 修好了。`pytest 230 passed` / `ruff` / `mypy 38 files` 全绿。

## R3-1 · `request_key = None if keyless else …` 这半边没有守卫（P4 级）

`app.py` 那条 keyless 分支是两半：

```python
if body.apiKey is None and not same_base and not keyless:   # 半边 A：放行
    return {...拦住...}
request_key = None if keyless else (...)                     # 半边 B：不带 key
```

**半边 A 现在咬得住**（上表最后一行）。**半边 B 单独删掉，230 全绿——没有任何测试红。**

半边 B 不是冗余的。`design.md` §7.4 写死了「该档案 `keyless` 为真时放过，照常去拉模型列表
（**不带 key**）」——「放过」是半边 A，「不带 key」是半边 B。现在只有前半句有守卫。

**这不是理论洞。** 我实测过一个 `implement.md` 第 28 行自己就承认的输入形状——
**手写的 `settings.json`**（「一份手写的 `keyless: true` 读回来仍是 `True`」）：

```json
{"version": 2, "activeProfile": "ollama",
 "profiles": [{"id": "ollama", "name": "Ollama", "baseUrl": "http://ollama/v1",
               "apiKey": "sk-stored", "keyless": true, "enabledModels": []}]}
```

对这一档 `POST /settings/provider/models`（同址即可，走不到半边 A）：

- 当前 HEAD：`AsyncOpenAI` 收到 `api_key='-'`。**对。**
- 只删半边 B：`AsyncOpenAI` 收到 `api_key='sk-stored'`。**盘上的 key 上了线。**

写路径（`if keyless: saved_key = ""`）保证不了这件事——它只管**自己写下去**的那些档案。
盘上的文件可以来自手写、来自旧版本、来自将来某个别的写入口。半边 B 是**读路径**上
「keyless 档案绝不带 key 出去」这条 P4 不变量的最后一道，它必须自己有守卫。

**改法**：新增一条测试，直接把上面那份 `settings.json` 写进 `NAVELSTAR_CONFIG_HOME`
（不要用 `PUT /settings/provider` 造这个状态——写路径会把 key 清掉，造不出来），
起 app，`POST /settings/provider/models`，断言 `AsyncOpenAI` 收到的 `api_key` 是 `-`
且整个 kwargs 的 `repr` 里没有 `sk-stored`。

**验收（你改完自己先跑一遍）**：把 `app.py` 的 `request_key = None if keyless else (...)`
改回 `request_key = body.apiKey if body.apiKey is not None else saved_key`，
**这条新测试必须红**；改回来必须绿。别忘了 `git diff --numstat` 确认补丁真落在文件里再跑。

范围：只动 `backend/tests/test_settings.py`。`backend/app.py` 和 `backend/settings.py`
**一个字都不要改**——半边 B 的实现本来就是对的，缺的只是守卫。

## R3-1 验收：过了（`7f49beb`，只动 `backend/tests/test_settings.py`，+30）

新测试 `test_keyless_profile_never_sends_stored_key_from_disk`。我自己重跑了变异
（每次先 `git diff --numstat` 确认补丁落地，跑完 `git checkout HEAD -- backend/` 还原）：

| 变异 | 红的测试 |
|---|---|
| 只删半边 B（`None if keyless else`） | `test_keyless_profile_never_sends_stored_key_from_disk` |
| 只删半边 A（`and not keyless`） | `test_keyless_profile_can_fetch_models_without_key`、`..._never_uses_environment_key` |
| 两半都删 | 上面三条一起红 |

两半各自能红、互不替代。`pytest 231 passed` / `ruff All checks passed` /
`mypy Success: no issues found in 38 source files`。

**波 2 的判据到此全部有咬得住的守卫。** 剩下 E 段两条（删除档案的路由、`schema.ts` 重生成）
仍然是作者裁定项，没有派工。

## E-1 已裁定并落地（作者 2026-09-04 指示，`6a5a9ba`）

我先查了 `main` 和 `two-roots-integration`：两边都没有删除档案的入口
（`main` 连 `/settings/provider` 这组路由都还没有；`two-roots-integration` 有波 1 的归一层
和四条老路由，但没有 `/settings/provider/active`，更没有删除）。作者让我直接补，
所以这一条**是我写的，不是 pi**——评审只报不改那条纪律在这一条上是作者点头破的例。

`DELETE /settings/provider/profiles/{profileId}`，语义写进了 `design.md` §6。
守卫逐条做过变异（先 `git diff --numstat` 确认补丁落地，跑完还原）：

| 变异 | 红的测试 |
|---|---|
| 删除路径其实没删 | `test_deleting_a_profile_keeps_every_other_profile_intact` + 2 条 |
| 删除顺手清掉别人的 key | `test_deleting_a_profile_keeps_every_other_profile_intact` |
| 删掉当前档但指针不动 | `test_deleting_the_active_profile_moves_the_pointer` |
| 每次删除都把指针拨回第一个 | `test_deleting_another_profile_leaves_the_active_one_selected` |
| 去掉「至少留一个」的拦截 | `test_last_profile_cannot_be_deleted` |
| 去掉「找不到这个档案」的拦截 | `test_deleting_an_unknown_profile_changes_nothing` |

`pytest 237 passed` / `ruff` / `mypy 38 files`。

E-2（`schema.ts` 重生成）仍然是波 3 的活，且现在多了一条路要生成。

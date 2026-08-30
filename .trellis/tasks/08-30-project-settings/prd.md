# 项目设置与模型配置

父任务：[`08-25-the-agent-proposes`](../08-25-the-agent-proposes/prd.md)
共享合同：父 [`design.md`](../08-25-the-agent-proposes/design.md)（本任务新增第 8 节，见本任务 `design.md`）
实测：[`research/pydantic-ai-provider-probe.md`](./research/pydantic-ai-provider-probe.md)

## Goal

把「用哪个模型」从环境变量搬进界面：顶栏「⚙ 项目设置」打开一个左侧分类、右侧面板的模态框，
首批只做**模型配置**（Base URL、API key、自动获取模型列表、勾选启用哪几个），
并在对话框右下侧栏给出**当前这本书用哪个模型、thinking effort 多大**的选择。

这不是界面微调。它把已交付的「未配置模型 = 正常停用」从一条死路变成一条有去处的路。

## 技术前提（作者印象有误，此处以实测为准）

这个栈里**没有 Vercel AI SDK**。后端 `pydantic-ai-slim[openai,ag-ui]==2.34.0`，前端
`@assistant-ui/react` + `@assistant-ui/react-ag-ui`，两边走 AG-UI 协议。对应关系与实测结论见
[`research/pydantic-ai-provider-probe.md`](./research/pydantic-ai-provider-probe.md)。**依赖一行不改。**

## Requirements

### 配置分两层（作者已拍板，不再讨论）

| 内容 | 落点 | 跟谁走 |
| --- | --- | --- |
| 服务商 / Base URL / API key / 启用哪些模型 | 用户级配置文件 | 跟**这台机器**走 |
| 这本书用哪个模型、thinking effort 多大 | `.navelstar` 包内 | 跟**这本书**走 |

- 设置界面必须**当面讲清**哪一半跟书走、哪一半跟机器走。不是脚注，是面板上写着的。
- 作品级偏好**不放 `work.sqlite3`**：`restore_version()` 只替换 `work.sqlite3`，放进去会让「还原到昨天」
  把模型选择一起回退。还原的既定范围是正文/计划/时间/设定/资料，与「协作记录不随还原回退」同理，
  **靠文件边界保证，不靠逻辑记得**。

### 服务商（第一版只做一条路）

- **只做 OpenAI 兼容**：一个 Base URL + 一个 key 打天下（官方 OpenAI、国内各家、OpenRouter、Ollama、vLLM）。
  不内置 Anthropic / Google / Groq 各家官方 provider。
- **自动获取模型列表**：调服务商的 `GET {base_url}/models`（用依赖里已有的 SDK 客户端，不手写 HTTP）。
- **拉不到必须能手填模型名降级**，不能把作者卡死在一个转圈的列表里。
- **勾选启用的模型（可多个）**，构成本机的「启用池」。

### 对话面

- 对话框右下侧栏可选**模型**与 **thinking effort**；选中结果存进作品包。
- thinking effort 映射到 OpenAI 兼容的 `reasoning_effort`；并非所有兼容服务都支持，
  不支持时**只对指认该参数的错误去键重试一次**，其余错误原样抛出、不重试（已拍板，见 `design.md` 8.5）。

### 必须保住的既有语义

- **「未配置模型 = 正常的停用状态」不能丢。** 现在没配就 `503 model_not_configured` + 对话面优雅停用，
  写作与历史版本不受连累——那是已交付的验收项。有了设置入口之后，停用态**多一条「去设置里配」的去路**，
  而不是变成报错。`503 model_not_configured` 的错误码与文案契约**不改**。
- `x-agent-focus` / `x-agent-now-time-id` 契约不破。
- 设置的读写**不改 `work.revision`**，不让前端把它当成作品内容变了。

## 安全约束（硬要求）

作者会把 `.navelstar` 发给别人。以下每条都要有能踩红的守卫，不是写在文档里的自觉：

- **API key 绝不写入 `.navelstar` 作品包**，因此也绝不进历史版本快照。
- **key 回给前端时必须遮蔽**：只回「已配置」与末四位，不回明文——**包括刚存进去那一次也不回显**。
- 任何日志、错误信息、协作记录里都不许出现 key。
- **没配 key 时不许回落到环境变量 `OPENAI_API_KEY`**：实测省略 `api_key` 会让 SDK 去读环境变量，
  那等于悄悄用上这台机器上别人留的额度，而作者看到的界面显示「未配置」。详见实测记录。

## Acceptance Criteria

- [ ] 顶栏「⚙ 项目设置」打开模态框；左侧分类、右侧面板；点分类右侧换面板。
- [ ] 模型面板能填 Base URL 与 API key，点「获取模型列表」能列出模型并勾选多个。
- [ ] 服务商拉不通（域名错、401、超时）时：面板给出可读的失败原因，**并且仍可手填模型名**完成配置。
- [ ] 面板上有一句话讲明白：Base URL/key/启用池跟这台机器走，选中的模型与 effort 跟这本书走。
- [ ] 对话框右下能选模型与 thinking effort；重开作品后仍是上次选的。
- [ ] **把包发给别人**：`grep -r` 整个 `.navelstar` 目录（含 `history/` 下所有快照）**找不到 key 的任何片段**。
      该守卫必须被验证过能红——把 key 故意写进包内任一文件，测试变红。
- [ ] `GET` 配置接口返回的 key 字段只有「已配置 + 末四位」，明文不出现在任何响应体里。
- [ ] 环境里存在 `OPENAI_API_KEY` 但配置里没填 key 时：界面显示未配置，**且不会拿环境变量去发请求**。
- [ ] 完全没配模型时：仍然是 `503 model_not_configured` 的老停用态，文案里多一个「去设置里配」的入口；
      写作、历史版本、导入导出照常。该守卫必须被验证过能红。
- [ ] 作品包里指定的模型不在本机启用池里时：返回 `503 model_unavailable`，界面提示「这本书指定的模型本机没有，去设置里选」。
      **绝不静默换成另一个模型**；写作与历史版本不受影响。
- [ ] 服务商返回「模型名不存在」的 400 时：**原样报错，且只发出一次请求**——去键重试只属于指认 `reasoning_effort` 的那一种错误。
- [ ] 后端 `ruff` / `mypy` 干净，`npm run verify` 全绿，新增路由已进 `test_contract.py` 的白名单。

## Out of Scope

- 各家官方 provider（Anthropic / Google / Groq…）——第一版只做 OpenAI 兼容那一条。
- 「模型」之外的设置分类（外观、导出、快捷键…）——结构留着，内容不做。
- 多套服务商并存、按作品切换服务商。
- key 的系统钥匙串/加密存储——第一版是本机 `0600` 文件，理由见 `design.md` 8.2。
- 用量统计、计费、额度提醒。

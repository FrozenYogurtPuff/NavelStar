# 实测：pydantic-ai 2.34.0 能不能撑起「界面里配模型」

日期：2026-08-30 · 环境：本树 `the-agent-proposes`，`pydantic-ai-slim[openai,ag-ui]==2.34.0`，`openai==3.5.0`
方式：直接 import 打签名，不看文档、不凭记忆。上一轮的教训是「测量工具坏了会看起来像被测对象坏了」，
所以这里每条都记了**当时跑的是什么**。

## 结论速览

| 问题 | 结论 |
| --- | --- |
| 模型能不能逐请求换（而不是进程启动时定死） | **能**，现在就是 |
| 能不能自定义 Base URL + key | **能**，一行 |
| thinking effort 能不能透传 | **能**，`model_settings` 已是 `dispatch_request` 的形参 |
| 自动获取模型列表要不要手写 HTTP | **不要**，SDK 客户端自带 `.models.list()` |
| 空 key 会怎样 | **会炸；而省略 key 会去读环境变量**——这条最要命，见下 |

## 1 · 模型是逐请求传的

`backend/agent.py` 里 `AGUIAdapter.dispatch_request(..., model=model, ...)`——`model` 本来就是每次请求现算的，
`_get_agent()` 建的 `Agent(defer_model_check=True, ...)` 不绑模型。
**所以把配置来源从环境变量换成配置文件，不需要动 agent 的构造，也不需要重启进程。**

## 2 · `dispatch_request` 的形参（实测打印）

```
request, agent, message_history, deferred_tool_results, conversation_id, run_id,
model, instructions, deps, output_type, model_settings, usage_limits, usage,
metadata, infer_name, toolsets, capabilities, on_complete, on_cancel,
manage_system_prompt, allowed_file_url_schemes, allowed_file_url_force_download,
allow_uploaded_files, kwargs
```

`model_settings` 在。thinking effort 不需要绕路。

## 3 · 自定义服务商 = 一行

```
OpenAIChatModel(model_name, provider=..., profile=..., settings=...)
OpenAIProvider(base_url=..., api_key=..., openai_client=..., http_client=...)
```

`model=` 传字符串时走默认 provider（读环境变量）；传 `OpenAIChatModel` 对象时走我们给的 provider。
**改动面就是把 `configured_model()` 从「返回模型名字符串」换成「返回构造好的模型对象」。**

## 4 · thinking effort 的落点

`OpenAIChatModelSettings` 有 `openai_reasoning_effort`（`ModelSettings` 基类里**没有**，是 OpenAI 专有键）。
取值实测自 `openai.types.shared.reasoning_effort.ReasoningEffort`：

```
'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | None
```

界面不必把七档全摆出来（见 design 8.5）。

## 5 · 模型列表不用手写 HTTP

简报里写「pydantic-ai 不提供自动获取模型列表，得自己去打 `GET {base_url}/models`」——前半句对，后半句可以省。
实测 `OpenAIProvider(...).client` 就是 `AsyncOpenAI`，`hasattr(client.models, "list")` 为真，
`client.base_url` 正确带上了 `/v1/`。用它就少一条自己维护的 HTTP + 解析路径，且零新依赖。

## 6 · 空 key 会炸，省略 key 会偷偷读环境变量 ← 这条影响 PRD 验收

实测三种写法：

| 写法 | 结果 |
| --- | --- |
| `OpenAIProvider(base_url=..., api_key="dummy")` | 正常 |
| `OpenAIProvider(base_url=..., api_key="")` | **抛 `OpenAIError: Missing credentials...`** |
| `OpenAIProvider(base_url=...)`（省略） | **接受——然后 SDK 去读环境变量 `OPENAI_API_KEY`** |

后果：Ollama / vLLM 这类不需要 key 的服务，如果实现时图省事写成「没填 key 就不传」，
就会在一台恰好设了 `OPENAI_API_KEY` 的机器上**悄悄用别人的额度**，而界面显示「未配置」。

**定规**：配置里没有 key 时传显式占位符（如 `"-"`），**永不省略、永不回落环境变量**。
PRD 验收里那条「环境里有 `OPENAI_API_KEY` 但配置没填时不会拿它去发请求」就是钉这个的。

## 没测的

- 真的连一个 OpenAI 兼容服务打通对话——本轮不许动实现代码，留给实现波次的第一步。
- 各家兼容服务对 `reasoning_effort` 的实际接受度——正是 Q3 要拍板的原因。

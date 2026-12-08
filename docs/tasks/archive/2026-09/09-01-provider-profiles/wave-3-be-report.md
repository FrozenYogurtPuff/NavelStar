# Provider Profiles · 波 3 后端合同（给前端）

- 后端基线：`af1734d`（波 1/波 2 provider 后端已在此树存在）
- 本文件是波 3 前端实现唯一应依据的后端/JSON 合同。
- 字段名以下按实际 JSON/OpenAPI 名称书写：Pydantic snake_case 字段经项目 alias 输出 camelCase。
- key 的明文只允许出现在一次 PUT 请求体中；任何 GET/响应/日志/错误/模型列表请求都不回或不带明文 key。

## 1. `GET /settings/model`

```text
GET /settings/model
```

- 无 body、无 query 参数。
- 响应：`200 ModelSettingsResponse`。
- 当前旧的顶层投影仍保留，供已有 `AgentPicker` 使用；波 3 应优先消费 `profiles` 和 `activeProfile`。

顶层字段：

| 字段 | 类型 | 语义 |
| --- | --- | --- |
| `baseUrl` | `string` | 当前 active profile 的 base URL。 |
| `apiKey` | `MaskedApiKey` | 当前 active profile 的遮蔽 key。 |
| `enabledModels` | `string[]` | 当前 active profile 的启用模型池。 |
| `availableModels` | `string[]` | 当前 active profile、且缓存 URL 与当前 base URL 相同的可用模型列表；缓存失配时为空。 |
| `model` | `string \| null` | 作品级模型名，跟作品走，不随切档自动替换。 |
| `reasoningEffort` | `string \| null` | 作品级 effort。 |
| `configPath` | `string` | 用户级 settings.json 路径。 |
| `profiles` | `ProviderProfileView[]` | 所有 provider 档案；每一档的 key 都已遮蔽。 |
| `activeProfile` | `string \| null` | 当前档案 ID，不是数组下标。 |
| `activeProfileFallback` | `boolean` | 读到的 `activeProfile` 不存在时，归一层回退到 `profiles[0]` 并在响应中显式为 true；正常切换/正常读取为 false。 |

## 2. `ProviderProfileView` / `MaskedApiKey`

```json
{
  "id": "stable-profile-id",
  "name": "OpenAI",
  "baseUrl": "https://api.openai.com/v1",
  "apiKey": { "configured": true, "hint": "…1234" },
  "enabledModels": ["gpt-4o"],
  "availableModels": ["gpt-4o", "gpt-4.1"],
  "keyless": false
}
```

### `ProviderProfileView`

| 字段 | 类型 | 语义 |
| --- | --- | --- |
| `id` | `string` | 稳定档案身份。不要用数组下标、name 或 baseUrl 代替；同 baseUrl 的不同账号必须能共存。 |
| `name` | `string` | 作者看到的档案名。改名不改变档案身份或 key 归属。 |
| `baseUrl` | `string` | 该档案自己的服务商地址。 |
| `apiKey` | `MaskedApiKey` | 该档案自己的 key 状态；永远不是明文。 |
| `enabledModels` | `string[]` | 属于该档案/baseUrl 的启用模型池。切档后 AgentPicker 应换用这份。 |
| `availableModels` | `string[]` | 属于该档案的最近模型列表缓存；只有缓存 base URL 与该档案当前 base URL 相同才非空。 |
| `keyless` | `boolean` | 落盘的“无需 key”属性；不是一次渲染的临时 UI 状态。 |

### `MaskedApiKey`

| 字段 | 类型 | 语义 |
| --- | --- | --- |
| `configured` | `boolean` | 该档案磁盘上是否有非空 key。 |
| `hint` | `string \| null` | 长度至少 5 时为 `…` 加末四位；短 key 返回 null。前端只能显示，不能把它作为 apiKey 回发。 |

## 3. `PUT /settings/provider`

```text
PUT /settings/provider
Content-Type: application/json
```

请求体实际字段：

```json
{
  "profileId": "profile-a",
  "name": "OpenAI",
  "baseUrl": "https://api.openai.com/v1",
  "apiKey": null,
  "enabledModels": ["gpt-4o"],
  "keyless": false
}
```

| 字段 | 类型 | 语义 |
| --- | --- | --- |
| `profileId` | `string \| null` | 有值：写该 ID 的档案；若该 ID 尚不存在则创建新档案。空/缺省：写当前 active 档案（不创建新档案）。 |
| `name` | `string \| null` | 有值时更新档案名；新档案有值时作为名称，否则默认“新档案”。已有档案缺省时保持原名。 |
| `baseUrl` | `string` | 要写入该档案的地址。换址判定在该档案内部完成。 |
| `apiKey` | `string \| null` | **三态**：`null` = 不动该档案已有 key；`""` = 显式清空；非空字符串 = 覆盖该档案 key。没有明文的前端不得把遮蔽 hint 当作这里的值。 |
| `enabledModels` | `string[]` | 完整替换该档案的启用模型池；不影响其他档案。 |
| `keyless` | `boolean` | `true`：该档案无需 key，并且无条件清空该档案磁盘上的 `apiKey`，即使本次 `apiKey` 是 null 或非空；`false`：按 apiKey 三态和换址不变量处理。该属性落盘并跨重启保留。 |

成功响应：

```json
{"saved": true}
```

失败响应沿项目通用错误合同返回；请求只影响目标档案，不修改作品 revision。

### profileId 的新建/修改

- `profileId` 有值且不存在：创建该 ID 的新档案，然后写入 name/baseUrl/key/enabledModels/keyless。
- `profileId` 有值且已存在：修改该档案，其他档案的每个字段（尤其 apiKey）必须保持不变。
- `profileId` 缺省或 null：修改当前 active 档案，不新建。
- `profileId` 不应使用数组位置；前端保存和切换都应持有稳定 ID。

## 4. `PUT /settings/provider/active`

```text
PUT /settings/provider/active
Content-Type: application/json

{"activeProfile": "profile-b"}
```

- 请求体只有 `activeProfile: string`。
- 成功：`200 {"saved": true}`。
- ID 不存在：`200 {"saved": false}`，磁盘不变。
- 切换只写 active 指针；不会改动任何 profile 的 name/baseUrl/apiKey/enabledModels/availableModels/keyless。
- 切换后应重新消费 `GET /settings/model` 返回的当前顶层 `baseUrl`/`enabledModels` 和 `profiles` 数据；不要自动替作品级 `model` 挑一个新值。

## 5. `DELETE /settings/provider/profiles/{profile_id}`

```text
DELETE /settings/provider/profiles/{profile_id}
```

- 无 body。
- 成功删除非当前档：

```json
{"saved": true, "activeProfile": "当前仍然有效的 id"}
```

- 删除当前档：只删该档，其他档案字节不动；active 指针移动到剩余档案列表中的第一个，并在响应中返回新的 `activeProfile`。这是一次真实删除后的选择，`GET /settings/model` 的 `activeProfileFallback` 应为 `false`。
- 删除最后一个档案：

```json
{"saved": false, "reason": "至少要留一个档案"}
```

磁盘不变。
- 删除不存在的 ID：`{"saved": false, "reason": "找不到这个档案"}`，磁盘不变。
- 被删档案的 key 必须从磁盘消失；响应、日志中不得出现该 key 明文。

## 6. `POST /settings/provider/models`

虽然波 3 主要消费档案列表，此端点用于“拉模型列表”按钮：

```json
{
  "profileId": "profile-a",
  "baseUrl": "https://api.example/v1",
  "apiKey": null,
  "enabledModels": [],
  "keyless": false
}
```

- `profileId` 有值时针对该档案；缺省时针对 active 档案。
- 成功：`200 {"models": ["..."]}`，并将 availableModels 写回目标档案；不得丢掉其他档案。
- 服务商返回异常或非列表：`200 {"models": [], "error": "model_list_failed", "reason": "给作者看的中文原因"}`。
- 非 keyless 档案：若请求 apiKey 为 null、且请求 baseUrl 与档案已存 baseUrl 不同，没有 key 可用时拦截，零网络请求。
- keyless 档案：即使请求 baseUrl 是新地址，也放行拉列表；出站 `api_key` 为 `"-"`，不带存盘 key，也不读取 `OPENAI_API_KEY`。
- `keyless` 为 false 时，已有 key 在同 baseUrl 且请求 apiKey=null 会复用该档案自己的 key；换地址则旧 key 不复用。

## 7. `keyless` 行为总结

### 落盘后的读侧

- `GET /settings/model` 的对应 `profiles[].keyless` 为 true，重启后仍为 true。
- `model_view` 对每档独立遮蔽 key；keyless 档案即使磁盘被手工留下旧 key，读模型列表时也不会把它发出去。
- keyless 是档案属性，不是当前页面临时勾选；切换档案或重启不丢失。

### 落盘后的写侧

- `PUT /settings/provider` 的 `keyless:true` 无条件把目标档案 `apiKey` 写成空字符串；这一步发生在三态 key 计算之后。
- 取消 keyless（`keyless:false`）不会恢复曾被清掉的旧 key；若 `apiKey:null` 且地址不变，保持当前（已空）key，因而进入非 keyless 未配置状态；作者需重新输入 key。
- 改档案 P 的 baseUrl 且不提供新 key，只清 P 的 key；档案 Q 完全不受影响。

## 8. 前端必须记住的三处易错点

1. **最容易错的一处：`apiKey:null` 不是“无需 key”。** 它表示作者没有碰该输入框、保持磁盘值；“无需 key”必须用 `keyless:true` 单独表达。勾上 keyless 时即使请求体同时带非空 apiKey，后端也会清掉磁盘 key。
2. `activeProfile` 是稳定 ID，不是下标；切换只发 ID，不要把某一档的遮蔽 hint 当成 key 再 PUT。
3. `base`/enabled/available 都按档案作用域；保存或拉模型列表时不能把其他档案连同 key 一起覆盖掉。

## 9. OpenAPI 对照

现有生成 schema 已包含：

- `PUT /settings/provider`
- `PUT /settings/provider/active`
- `DELETE /settings/provider/profiles/{profile_id}`
- `POST /settings/provider/models`
- `GET /settings/model`

请求/响应模型对应：`ProviderSettingsBody`、`ActiveProfileBody`、`ProviderProfileView`、`MaskedApiKey`、`ModelSettingsResponse`、`SettingsSavedResponse`、`ProfileDeletedResponse`、`ProviderModelsResponse`。前端完成波 3 后若 API 形状变化，只能通过 `npm run api:generate` 更新 `frontend/src/api/schema.ts`，禁止手改。

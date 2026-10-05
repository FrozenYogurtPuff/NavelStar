/**
 * 一档服务商说的是哪种协议（作者 2026-10-05：「需要支持 anthropic 格式的 api，在编辑 provider 的时候加个 endpoint
 * 格式选项，可以选择是哪种类型的协议」）。
 *
 * **手写的，先占着。** 后端那一半（真按 Anthropic 协议去跑）和这一侧同时在做，`schema.ts` 里还没有这一格；后端合进来
 * 之后换成生成的类型，这个文件跟着删。形状照接口约定写死：档案多一格 `protocol: "openai" | "anthropic"`，旧档案后端
 * 读出来是 `"openai"`；`PUT /settings/provider` 和 `POST /settings/provider/models` 的请求体各多一格**可选**的
 * `protocol`（不给 = 保留原值，新建默认 `"openai"`）。
 */
export type ProviderProtocol = "openai" | "anthropic";

/** 界面上两颗切换的先后。`openai` 在前：它是缺省的那一种，也是绝大多数服务商说的那一种。 */
export const PROVIDER_PROTOCOLS: readonly ProviderProtocol[] = ["openai", "anthropic"];

/** 后端没说是哪种时（老后端不回这一格），界面上按它显示。 */
export const DEFAULT_PROTOCOL: ProviderProtocol = "openai";

export function isProviderProtocol(value: unknown): value is ProviderProtocol {
  return value === "openai" || value === "anthropic";
}

import type { components } from "./schema";

/**
 * 一档服务商说的是哪种协议（作者 2026-10-05：「需要支持 anthropic 格式的 api，在编辑 provider 的时候加个 endpoint
 * 格式选项，可以选择是哪种类型的协议」）。
 *
 * ~~手写的，先占着，后端合进来之后整个文件删掉~~ —— 后端那一半合进来了（`acf5efa`），类型换成生成的（下面这一行）。
 * **文件留着**，因为还有两样是生成的类型给不了的：类型在运行时不存在，而界面要一张「有哪几种、先后怎么排」的表，
 * 解析回包要在运行时认这一格是不是认得的那几种。
 */
export type ProviderProtocol = components["schemas"]["ProviderProfileView"]["protocol"];

/*
  认得的那几种，**和生成的类型逐个对齐**：`satisfies` 让后端多一种（少一个键）或少一种（多一个键）时 tsc 当场红，
  不会悄悄漏认一种、把它的档案整份拒掉。顺序就是界面上那几颗切换的先后：`openai` 在前，它是缺省的那一种；`gemini` 是作者 11-24
  加的第三种（「就是现在有openai的，anthropic的，现在再加一个gemini的」），排在最后。
*/
const KNOWN = { openai: true, anthropic: true, gemini: true } satisfies Record<ProviderProtocol, true>;

export const PROVIDER_PROTOCOLS = Object.keys(KNOWN) as ProviderProtocol[];

export function isProviderProtocol(value: unknown): value is ProviderProtocol {
  return typeof value === "string" && Object.hasOwn(KNOWN, value);
}

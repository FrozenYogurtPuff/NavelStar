/**
 * 「过程」里「交给正文模型写」那一步底下那一段（正文模型第 2 步，单子 order-fe-writer-model 第 2 条；调研 `docs/调研-正文模型与交接-20261026.md` 第三节：
 * 「过程那一栏让作者看得到：交接单、交接包里各块多少字、用的是哪个模型。这一条守的是『给 AI 的东西作者心里有数』」）。
 *
 * 别的工具那一段只看回包（`stepDescription`）；这一步**参数本身就是要给作者看的东西**——对话模型填的交接单和交接笔记——所以参数、回包一起读。
 *
 * 从上往下（收着时露五行，`FoldText`，前五行是最要紧的那几样）：
 *
 * 1. 结果：谁写的（`writer`，没选正文模型时写明用的是对话模型）、写了多少字、记在清单第几条；出错时只有一句「没写成：<后端那句人话>」。
 * 2. 交接包各块多少字（`package`，按后端拼的先后，名字是后端给的屏幕上的词），共多少字。
 * 3. 交接单：写在哪、要完成什么、视点、出场的人、字数、不许写的、要照应的前文。
 * 4. 交接笔记（作者 10-26 改，必填）：思路、要一致的细节、拿不准的。
 *
 * 认不出的格子不写那一行，不编；正文全文（`prose`）不在这里印：那一条提议的卡就在「回复」里。
 */

import { manuscriptCharacterCount } from "../manuscript";
import { namingIds, withoutIds } from "../idLike";
import { charCountLabel } from "../settings/panel";
import { handoffPlace, handoffRef, type LookupChapterName } from "./toolSummary";

/** 工具名（后端 `write_prose`，屏幕上叫「交给正文模型写」）。 */
export const WRITE_PROSE = "write_prose";

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function strings(value: unknown): string[] {
  if (typeof value === "string") return str(value) === null ? [] : [value.trim()];
  return Array.isArray(value) ? value.map(str).filter((one): one is string => one !== null) : [];
}

function parsed(text: string | null): unknown {
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** 这一次交接没写成：回包是 `{error, message}`（`rounds.ts` 的 `hiddenFromAuthor` 只放这一种出错的进「过程」）。回后端那句人话，没出错回 `null`。 */
export function handoffFailure(result: string | null): string | null {
  const value = parsed(result);
  return isObject(value) && typeof value.error === "string" ? str(value.message) : null;
}

/** 谁写的：「正文模型：写字那一家 · prose-pro」；没选正文模型时「正文模型：没选，用这一轮的对话模型写（…）」。 */
function writerLine(writer: unknown): string | null {
  if (!isObject(writer) || typeof writer.usesChatModel !== "boolean") return null;
  const which = [str(writer.profileName), str(writer.model)].filter((one): one is string => one !== null).join(" · ");
  if (writer.usesChatModel) return `正文模型：没选，用这一轮的对话模型写${which === "" ? "" : `（${which}）`}`;
  return which === "" ? null : `正文模型：${which}`;
}

/** 写了多少字、记在清单第几条（后端那一句「已记入清单第 N 条」原样取出来，后面跟着的提醒不要）。 */
function outcomeLine(result: Json): string | null {
  const prose = typeof result.prose === "string" ? result.prose : null;
  const written = prose === null ? null : `写了 ${charCountLabel(manuscriptCharacterCount(prose, 0, prose.length))}`;
  const message = str(result.message);
  const recorded = message === null ? null : (/已记入清单第\s*\d+\s*条/.exec(message)?.[0] ?? null);
  const parts = [written, recorded].filter((one): one is string => one !== null);
  return parts.length === 0 ? null : parts.join(" · ");
}

/** 交接包各块：「交接包：给正文模型的说明 1000 字、写法要点 2642 字……，共 1.4 万字」。按后端给的先后，一块都认不出就不写。 */
function packageLine(blocks: unknown): string | null {
  if (!Array.isArray(blocks)) return null;
  const known = blocks.flatMap((block) => {
    if (!isObject(block)) return [];
    const label = str(block.label);
    const chars = typeof block.chars === "number" && Number.isFinite(block.chars) ? block.chars : null;
    return label === null || chars === null ? [] : [{ label, chars }];
  });
  if (known.length === 0) return null;
  const total = known.reduce((sum, block) => sum + block.chars, 0);
  return `交接包：${known.map((block) => `${block.label} ${charCountLabel(block.chars)}`).join("、")}，共 ${charCountLabel(total)}`;
}

/** 一格一行：「视点：沈砚」。没有值不写这一行。 */
function row(label: string, value: string | null): string | null {
  return value === null ? null : `${label}：${value}`;
}

/** 一串一行一条：「要一致的细节：」下面「· …」。一条都没有不写。 */
function bullets(label: string, items: readonly string[]): string[] {
  return items.length === 0 ? [] : [`${label}：`, ...items.map((item) => `· ${item}`)];
}

/** 交接单、笔记那几行（参数）。 */
function sheetLines(args: unknown, lookupChapterName: LookupChapterName): (string | null)[] {
  if (!isObject(args)) return [];
  const length = typeof args.length === "number" && Number.isFinite(args.length) && args.length > 0 ? `约 ${Math.round(args.length)} 字` : null;
  const refs = Array.isArray(args.refs)
    ? args.refs.map((ref) => handoffRef(ref, lookupChapterName)).filter((one): one is string => one !== null)
    : [];
  const notes = isObject(args.notes) ? args.notes : {};
  const characters = strings(args.characters);
  const avoid = strings(args.avoid);
  return [
    row("写在哪", handoffPlace(args, lookupChapterName, true)),
    row("要完成什么", str(args.goal)),
    row("视点", str(args.viewpoint)),
    row("出场的人", characters.length === 0 ? null : characters.join("、")),
    row("字数", length),
    row("不许写的", avoid.length === 0 ? null : avoid.join("；")),
    row("要照应的前文", refs.length === 0 ? null : refs.join("；")),
    row("思路", str(notes.approach)),
    ...bullets("要一致的细节", strings(notes.details)),
    ...bullets("拿不准的", strings(notes.open_questions)),
  ];
}

/**
 * 这一步底下那一段。出门前同 `stepDescription`：夹着的编号换成「…」（`withoutIds`），这条对话里还待处理的提议新铸的那一样换成它的名字（`namingIds`）。
 * 一行都没有回 `null`。
 */
export function handoffDescription(
  args: string,
  result: string | null,
  lookupChapterName: LookupChapterName,
  pendingName?: (id: string) => string | undefined,
): string | null {
  const answer = parsed(result);
  const failure = handoffFailure(result);
  const head: (string | null)[] =
    failure !== null
      ? [`没写成：${failure}`]
      : isObject(answer)
        ? [writerLine(answer.writer), outcomeLine(answer), packageLine(answer.package)]
        : [];
  const lines = [...head, ...sheetLines(parsed(args), lookupChapterName)].filter((line): line is string => line !== null);
  if (lines.length === 0) return null;
  const described = lines.join("\n");
  return pendingName === undefined ? withoutIds(described) : namingIds(described, pendingName);
}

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
 * 4. 交接笔记（作者 10-26 改，必填）：思路、要保持一致的细节、拿不准的。
 *
 * 认不出的格子不写那一行，不编；正文全文（`prose`）不在这里印：那一条提议的卡就在「回复」里。
 */

import { manuscriptCharacterCount } from "../manuscript";
import { namingIds, withoutIds } from "../idLike";
import { charCountLabel } from "../settings/panel";
import { handoffPlace, handoffRef, type LookupChapterName } from "./toolSummary";

/**
 * 工具名（后端 `write_prose`，屏幕上叫「交给正文模型写」）。作者 10-26 再改（交接分两段）以后它不在模型手上了：作者批准交接单那一轮里后端替它调一次，
 * 照样记成这一轮里的一次调用（be 单子「10-26 再改」第 3 条），过程那一栏、换指针、用量都走现在这条路。
 */
export const WRITE_PROSE = "write_prose";

/** 写交接单（后端 `draft_handoff`，作者 10-26 再改：先写交接单给作者看、能多轮改，批准了才写）。不是读工具，也不调正文模型。 */
export const DRAFT_HANDOFF = "draft_handoff";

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

/**
 * 交接单的一格（作者看得懂的词）：一段字（`text`，AI 写的换行照原样留着），或者一条一条（`items`：不许写的、要照应的前文、要保持一致的细节、拿不准的）。
 * 「过程」那一步拼成几行字，交接单卡上摆成一格一格（`HandoffCard`）——两处是同一份，不各写一套标签。`key` 是参数里那一格的名字（卡上改哪一格认它）。
 */
export type HandoffRow =
  | { readonly key: string; readonly label: string; readonly text: string }
  | { readonly key: string; readonly label: string; readonly items: readonly string[] };

/** 交接单那几格的标签，按卡上、「过程」里的先后。 */
export const HANDOFF_LABELS = {
  place: "写在哪",
  goal: "要完成什么",
  viewpoint: "视点",
  characters: "出场的人",
  length: "字数",
  avoid: "不许写的",
  refs: "要照应的前文",
  approach: "思路",
  details: "要保持一致的细节",
  open_questions: "拿不准的",
} as const;

/** 「约 300 字」：没给、不是正数就没有。 */
export function lengthLabel(value: unknown): string | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? `约 ${Math.round(value)} 字` : null;
}

/**
 * 交接单（`write_prose` / `draft_handoff` 的参数，也是交接单卡上那一份 `handoff`）摊成几格，没有值的格子不出。交接笔记那三格跟在交接单后面
 * （作者 10-26 改：必填的思路、要保持一致的细节、拿不准的）。
 */
export function handoffRows(sheet: unknown, lookupChapterName: LookupChapterName): HandoffRow[] {
  if (!isObject(sheet)) return [];
  const refs = Array.isArray(sheet.refs)
    ? sheet.refs.map((ref) => handoffRef(ref, lookupChapterName)).filter((one): one is string => one !== null)
    : [];
  const notes = isObject(sheet.notes) ? sheet.notes : {};
  const characters = strings(sheet.characters);
  const avoid = strings(sheet.avoid);
  const one = (key: string, label: string, text: string | null): HandoffRow[] => (text === null ? [] : [{ key, label, text }]);
  const many = (key: string, label: string, items: readonly string[]): HandoffRow[] => (items.length === 0 ? [] : [{ key, label, items }]);
  return [
    ...one("place", HANDOFF_LABELS.place, handoffPlace(sheet, lookupChapterName, true)),
    ...one("goal", HANDOFF_LABELS.goal, str(sheet.goal)),
    ...one("viewpoint", HANDOFF_LABELS.viewpoint, str(sheet.viewpoint)),
    ...one("characters", HANDOFF_LABELS.characters, characters.length === 0 ? null : characters.join("、")),
    ...one("length", HANDOFF_LABELS.length, lengthLabel(sheet.length)),
    // 一条一条（作者 10-27：交接单「为什么内容没有换行？应该有换行」）：~~用「；」拼成一段~~，卡上一条一行。出场的人名字短，照旧拼一行。
    ...many("avoid", HANDOFF_LABELS.avoid, avoid),
    ...many("refs", HANDOFF_LABELS.refs, refs),
    ...one("approach", HANDOFF_LABELS.approach, str(notes.approach)),
    ...many("details", HANDOFF_LABELS.details, strings(notes.details)),
    ...many("open_questions", HANDOFF_LABELS.open_questions, strings(notes.open_questions)),
  ];
}

/**
 * 摘要卡上那一行要点（作者 10-28「重新设计一下交接单卡」；单子 order-fe-handoff-redesign）：「视点 沈砚 · 出场 沈砚、伍长 · 约 300 字」，没填的那样
 * 不出（一样一项，卡上用「 · 」连起来、每一样不从中间折开）。从 `handoffRows` 摊出来的那几格里取，同对话框里那几格是同一份。
 */
export function handoffPoints(rows: readonly HandoffRow[]): string[] {
  return rows.flatMap((row) => {
    if (!("text" in row)) return [];
    if (row.key === "viewpoint") return [`视点 ${row.text}`];
    if (row.key === "characters") return [`出场 ${row.text}`];
    return row.key === "length" ? [row.text] : [];
  });
}

/** 摘要卡上那一行条数：「不许写的 3 条 · 照应前文 2 处 · 细节 2 条 · 拿不准 1 条」，0 条的不出（`handoffRows` 本来就不摊空的那几格）。 */
const COUNTED: Readonly<Record<string, readonly [string, string]>> = {
  avoid: ["不许写的", "条"],
  refs: ["照应前文", "处"],
  details: ["细节", "条"],
  open_questions: ["拿不准", "条"],
};
export function handoffCounts(rows: readonly HandoffRow[]): string[] {
  return rows.flatMap((row) => {
    const counted = COUNTED[row.key];
    return counted === undefined || !("items" in row) ? [] : [`${counted[0]} ${row.items.length} ${counted[1]}`];
  });
}

/**
 * 「过程」里照旧拼成一行的那两格：不许写的、要照应的前文（「a；b」）。卡上 10-27 起一条一行（`handoffRows` 给的是一条一条），「过程」那一步不跟着改（单子
 * order-fe-handoff-card-copy：那一步没有换行的毛病，不用动；收着时只露五行，这两格摊开会把后面几格挤到折下去）。
 */
const JOINED_IN_PROCESS: ReadonlySet<string> = new Set(["avoid", "refs"]);

/** 摊成「过程」里那几行字：一格一行「视点：沈砚」，一条一条的那种先一行「要保持一致的细节：」，下面一条一行「· …」。 */
function sheetLines(args: unknown, lookupChapterName: LookupChapterName): string[] {
  return handoffRows(args, lookupChapterName).flatMap((row) =>
    "text" in row
      ? [`${row.label}：${row.text}`]
      : JOINED_IN_PROCESS.has(row.key)
        ? [`${row.label}：${row.items.join("；")}`]
        : [`${row.label}：`, ...row.items.map((item) => `· ${item}`)],
  );
}

/** 出门前同 `stepDescription`：夹着的编号换成「…」，这条对话里还待处理的提议新铸的那一样换成它的名字。 */
function exitLines(lines: readonly string[], pendingName: ((id: string) => string | undefined) | undefined): string | null {
  if (lines.length === 0) return null;
  const described = lines.join("\n");
  return pendingName === undefined ? withoutIds(described) : namingIds(described, pendingName);
}

/**
 * 写交接单（`draft_handoff`）那一步底下那一段：先一行「交接单第 N 版，等你批准」（回包 `{handoff_id, version, status, message}`；`message` 是说给模型听的，
 * 不印），再是交接单那几格和笔记。交接单的现状（作者改过没有、批准了没有）在卡上，不在这里：这一段说的是 AI 这一次交出去的是什么。
 */
export function draftDescription(
  args: string,
  result: string | null,
  lookupChapterName: LookupChapterName,
  pendingName?: (id: string) => string | undefined,
): string | null {
  const answer = parsed(result);
  const version = isObject(answer) && typeof answer.version === "number" ? answer.version : null;
  const head = version === null ? [] : [`交接单第 ${version} 版，等你批准`];
  return exitLines([...head, ...sheetLines(parsed(args), lookupChapterName)], pendingName);
}

/** 写交接单那一次记下的是哪一张（回包里的 `handoff_id`）。不是写交接单、回包没有这一格回 `null`。 */
export function draftedHandoffId(name: string, result: unknown): string | null {
  if (name !== DRAFT_HANDOFF || !isObject(result)) return null;
  return typeof result.handoff_id === "string" && result.handoff_id !== "" ? result.handoff_id : null;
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
  return exitLines(lines, pendingName);
}

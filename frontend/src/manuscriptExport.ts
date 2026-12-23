import type { Fetched, ManuscriptArtifact, WriteFailure } from "./api/writes";
import { failedLine, failureReason } from "./failureReason";

/**
 * 「导出整书」背后的那点判断：这颗按钮叫什么、成功和失败各说哪一句。一条 React
 * 都不含，理由和 `packages/transfer.ts`、`history/versions.ts` 一样——「失败该说什
 * 么」是能有答案对错的事，埋在组件里就只能靠点一遍界面去验。
 *
 * ## 和「导出作品包」不是同一件事
 *
 * 作品包是 `.zip`，是**备份与搬家**：里面有正文、卡、计划、协作、历史，导回来能还原
 * 出同一部作品。整书是 `.txt`，是**交出去给人读的那一份**：后端 `manuscript_export`
 * 只渲染作品名、卷名、章名和正文，大纲、节拍、id、协作记录一个字都不进去。所以这两
 * 颗按钮不能互相代替，措辞也不共用——把它们说成一件事，作者迟早会拿 `.txt` 当备份。
 */

/** 菜单里那颗按钮。**只有这一份**，改名字只改这里。 */
export const MANUSCRIPT_EXPORT_ACTION = "导出整书";

/**
 * 一次失败的「为什么」。
 *
 * 不复用 `packages/transfer.ts` 里那个同名函数，理由与它自己不复用
 * `history/versions.ts` 那个的理由一字不差：它带 `invalid_package`
 * 「这个包哪里不对」和 `invalid_response`「200 但形状不对」两支，而这条路上两支都
 * 到不了——后端 `export_manuscript_text` 不抛 `PackageError`，回来的也不是 JSON，
 * 没有形状可校验。留一支到不了的分支，下一个人会以为它是活的。
 *
 * 这条路真到得了的是：连不上（没起后端）、`package_not_found`（404，包被挪走或删
 * 了）、`unsupported_schema`（409，包是更新版本的程序写的）。三支都把后端那句中文
 * 原样交出去——它们说的是**作者机器上此刻的那个包**怎么了，他照着能去看。
 */
function reasonOf(failure: WriteFailure): string {
  /*
    单 copy-pass A 段补 2：~~各支各说、兜底「服务返回了错误：{detail}」「服务返回了 {码}：{detail}」~~——并进共用那一份（`failureReason.ts`）：
    `package_not_found` / `unsupported_schema` 那两句中文照旧原样，连不上同各处一句，英文 / 空的说通用一句。
  */
  return failureReason(failure);
}

/**
 * 导完跟作者说什么。
 *
 * 成功那句**把文件名说出来**：这一格里浏览器把文件存到哪儿、叫什么，前端一概看不
 * 见，作者唯一能拿去在下载目录里认的东西就是这个名字。而且它来自后端那次回话
 * （见 `writes.ts` 的 `utf8FilenameOf`），所以这句话顺带也是「存下去的确实是那部
 * 作品」的凭据。
 *
 * 失败那句带「作品没有变」：这条路只读不写，说得出口。
 */
export function manuscriptExportMessage(
  result: Fetched<ManuscriptArtifact>,
): string {
  return result.ok
    ? `已经把整书交给浏览器下载：${result.value.filename}。`
    : `${failedLine("导出整书失败：", reasonOf(result.failure))}作品未改动。`;
}

// ---------------------------------------------------------------------------
// 「导出整书」那个小框（EXPORTUSE）：格式、范围、文件
// ---------------------------------------------------------------------------

export type ManuscriptFormat = "txt" | "docx";
export type ManuscriptFiles = "one" | "chapters";
export type ManuscriptScope = "all" | "volumes" | "range";

/** 框里选的那几样。`volumeIds` 只在选卷时用，`start` / `end` 只在选一段章时用（都是全书里的章号）。 */
export type ManuscriptExportChoice = {
  format: ManuscriptFormat;
  files: ManuscriptFiles;
  scope: ManuscriptScope;
  volumeIds: string[];
  start: number | null;
  end: number | null;
};

/** 缺省：TXT、整本、一个文件——就是原来那一份。 */
export const DEFAULT_MANUSCRIPT_EXPORT: ManuscriptExportChoice = {
  format: "txt",
  files: "one",
  scope: "all",
  volumeIds: [],
  start: null,
  end: null,
};

export const MANUSCRIPT_FORMAT_LABELS: Readonly<Record<ManuscriptFormat, string>> = { txt: "TXT", docx: "Word" };
export const MANUSCRIPT_SCOPE_LABELS: Readonly<Record<ManuscriptScope, string>> = {
  all: "整本",
  volumes: "选卷",
  range: "选章节",
};
export const MANUSCRIPT_FILES_LABELS: Readonly<Record<ManuscriptFiles, string>> = {
  one: "一个文件",
  chapters: "每章一个文件",
};
export const MANUSCRIPT_EXPORT_CONFIRM = "导出";
export const MANUSCRIPT_EXPORT_FILES_NOTE = "每章一个文件时，下载的是 ZIP 压缩包。";

/** 上次选的记在这台电脑的浏览器里（只记这一把钥匙）。 */
export const MANUSCRIPT_EXPORT_KEY = "navelstar.manuscript-export";

function isFormat(value: unknown): value is ManuscriptFormat {
  return value === "txt" || value === "docx";
}
function isFiles(value: unknown): value is ManuscriptFiles {
  return value === "one" || value === "chapters";
}
function isScope(value: unknown): value is ManuscriptScope {
  return value === "all" || value === "volumes" || value === "range";
}
function wholeOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

/** 读上次选的。读不出、被改坏的那几格回缺省，不整份作废。 */
export function loadManuscriptExportChoice(storage: Pick<Storage, "getItem"> | null = safeStorage()): ManuscriptExportChoice {
  let raw: unknown = null;
  try {
    const text = storage?.getItem(MANUSCRIPT_EXPORT_KEY) ?? null;
    raw = text === null ? null : JSON.parse(text);
  } catch {
    raw = null;
  }
  if (typeof raw !== "object" || raw === null) return { ...DEFAULT_MANUSCRIPT_EXPORT };
  const held = raw as Record<string, unknown>;
  return {
    format: isFormat(held.format) ? held.format : DEFAULT_MANUSCRIPT_EXPORT.format,
    files: isFiles(held.files) ? held.files : DEFAULT_MANUSCRIPT_EXPORT.files,
    scope: isScope(held.scope) ? held.scope : DEFAULT_MANUSCRIPT_EXPORT.scope,
    volumeIds: Array.isArray(held.volumeIds) ? held.volumeIds.filter((id): id is string => typeof id === "string") : [],
    start: wholeOrNull(held.start),
    end: wholeOrNull(held.end),
  };
}

export function saveManuscriptExportChoice(
  choice: ManuscriptExportChoice,
  storage: Pick<Storage, "setItem"> | null = safeStorage(),
): void {
  try {
    storage?.setItem(MANUSCRIPT_EXPORT_KEY, JSON.stringify(choice));
  } catch {
    // 存不下（无痕模式、满了）：这一次照导，下次回缺省。
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** 这本书里能选的卷：按排布、带全书卷号，和这一卷里几章、从第几章到第几章（后端 `manuscript_export.arrange` 同一个排法）。 */
export type ExportVolumeRow = { id: string; number: number; title: string; label: string; chapters: number };

export function exportVolumeRows(work: {
  volumes: readonly { id: string; position: number; title: string }[];
  chapters: readonly { volumeId: string | null }[];
}): ExportVolumeRow[] {
  const sorted = [...work.volumes].sort((a, b) => a.position - b.position);
  return sorted.map((volume, index) => {
    const number = index + 1;
    return {
      id: volume.id,
      number,
      title: volume.title,
      label: volume.title === "" ? `第${number}卷` : `第${number}卷 ${volume.title}`,
      chapters: work.chapters.filter((chapter) => chapter.volumeId === volume.id).length,
    };
  });
}

/**
 * 上次选的放到这一本书上：卷只留这本书里还有的；章号夹进 1..总章数；夹不出来的回整段。
 * 这本书没有卷就不能选卷（回整本）；一章都没有不能分章。
 */
export function fitManuscriptExportChoice(
  choice: ManuscriptExportChoice,
  volumes: readonly ExportVolumeRow[],
  chapterCount: number,
): ManuscriptExportChoice {
  const known = new Set(volumes.map((volume) => volume.id));
  const volumeIds = choice.volumeIds.filter((id) => known.has(id));
  const clamp = (value: number | null, fallback: number) =>
    value === null ? fallback : Math.min(Math.max(value, 1), Math.max(chapterCount, 1));
  let start = clamp(choice.start, 1);
  let end = clamp(choice.end, Math.max(chapterCount, 1));
  if (start > end) [start, end] = [1, Math.max(chapterCount, 1)];
  const scope: ManuscriptScope = choice.scope === "volumes" && volumes.length === 0 ? "all" : choice.scope;
  return {
    ...choice,
    scope,
    volumeIds: volumeIds.length > 0 ? volumeIds : volumes.map((volume) => volume.id),
    start,
    end,
  };
}

/** 选的这一份为什么导不了（导出那颗灰着时旁边说的那一句）；导得了是 `null`。 */
export function manuscriptExportProblem(choice: ManuscriptExportChoice, chapterCount: number): string | null {
  if (choice.scope === "volumes" && choice.volumeIds.length === 0) return "至少选一卷";
  if (choice.scope === "range") {
    const { start, end } = choice;
    if (start === null || end === null || start < 1 || end > chapterCount || start > end) {
      return chapterCount === 0 ? "这本书还没有章节" : `章号要在 1 到 ${chapterCount} 之间`;
    }
  }
  if (choice.files === "chapters" && chapterCount === 0) return "这本书还没有章节";
  return null;
}

/**
 * 发给 `GET /export/manuscript` 的查询串。缺省那几格不写：整本、TXT、一个文件发出去就是原来那一条 `/export/manuscript`，一个字不差。
 */
export function manuscriptExportQuery(choice: ManuscriptExportChoice): string {
  const query = new URLSearchParams();
  if (choice.format !== "txt") query.set("format", choice.format);
  if (choice.files !== "one") query.set("files", choice.files);
  if (choice.scope === "volumes") {
    query.set("scope", "volumes");
    for (const id of choice.volumeIds) query.append("volumes", id);
  } else if (choice.scope === "range") {
    query.set("scope", "range");
    query.set("start", String(choice.start));
    query.set("end", String(choice.end));
  }
  const text = query.toString();
  return text === "" ? "" : `?${text}`;
}

/** 后端没说名字时用哪一个（同那条路由 `Content-Disposition` 里 ASCII 的那半）。 */
export function manuscriptFallbackFilename(choice: Pick<ManuscriptExportChoice, "format" | "files">): string {
  if (choice.files === "chapters") return "manuscript.zip";
  return choice.format === "docx" ? "manuscript.docx" : "manuscript.txt";
}

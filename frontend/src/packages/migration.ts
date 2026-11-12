import type { DataArtifact, DataImported, DataImportSummary, Fetched, WriteFailure } from "../api/writes";
import { failedLine, failureReason } from "../failureReason";

/**
 * 「数据迁移」背后的全部判断和字，一条 React 都不含（同 `transfer.ts` 的分法）。
 *
 * 作者 10-11：「加一个迁移功能，在右上角三点中，叫做 数据迁移。……可以全部导出，也可以全部导入，用来升级版本后迁移现有的全部数据。」
 * 起因是作者朋友换版本时手动复制 data 出了事。后端做法和口径在 `backend/data_migration.py` 头上；这里只说给作者听。
 *
 * 屏幕上的几句话都是后端那几件事的转述，哪一件变了这里跟着改：
 *  - 导出的文件里带着全局设置，**连服务商档案的 Key**（作者要「配置」一起搬）；
 *  - 导入是「文件里的赢，这边另有的留着，什么都不删」，同名换下来的在导入前那份全量备份里（`data/迁移备份/`）；
 *  - 设置里的「作品文件夹」不搬：书放进这个版本的作品文件夹。
 */

/** 框和两个入口共用的那个词。**只有这一份**。 */
export const MIGRATION_TITLE = "数据迁移";

export const EXPORT_ALL_TITLE = "导出全部数据";
export const IMPORT_ALL_TITLE = "导入全部数据";
/** 导入那一块的按钮：点了开选文件的框，所以带省略号。 */
export const IMPORT_ALL_ACTION = `${IMPORT_ALL_TITLE}…`;
export const COMMIT_IMPORT_ACTION = "导入";
/** 选文件那个控件说给读屏听的名字。 */
export const CHOOSE_MIGRATION_LABEL = "要导入的数据迁移文件";

export const EXPORT_ALL_EXPLANATION =
  "把这里的全部数据打成一个 .zip：所有的书（连同历史版本和协作记录）、设置、外部技能。换新版本时，在新版本里用「导入全部数据」把它导进去。";

/** 作者填的 AI 服务的 Key 跟着设置一起进了这个文件（`backend/data_migration.py` 的 `_settings_for_export` 只去掉本机那两格）。 */
export const KEY_WARNING = "导出的文件里有你填的 AI 服务的 Key，只留给自己用，别发给别人。";

export const EXPORTING = "正在打包：数据多的话要一会儿，打好了浏览器会开始下载。";

export const IMPORT_ALL_EXPLANATION =
  "把「导出全部数据」存下的 .zip 导进来，换新版本之后用。选好文件会先列出里面有什么，你点「导入」才动手。";

/** 导入那一块写明的三件事（CONTROL 定的），按下去之前就该知道。 */
export const IMPORT_RULES: readonly string[] = [
  "同名的书、设置、技能会换成文件里的；这里另有的书留着，一本都不删。",
  "导入之前会先把现在的数据另存一份，放在 data 里的「迁移备份」文件夹。",
  "「作品文件夹」那一项不搬：书放进这个版本的作品文件夹。",
];

/**
 * 已经发出去的版本里没有「导出全部数据」：下次换版本只能把旧的 data 文件夹压成 zip，或者把整个旧版本文件夹压了（后端两种都认，
 * 后一种只取它底下 `data/` 里的，CONTROL 10-11 补）。
 */
export const LEGACY_HINT = "旧版本里没有这颗按钮的话，也可以把旧版本的 data 文件夹，或者整个旧版本文件夹，压成 .zip 选进来。";

export const STAGING = "正在读这个文件…";
export const IMPORTING = "正在导入：先把现在的数据另存一份，再换进去；数据多的话要一会儿。";

/** 在作品里导入：这一部还有改动没存上（`session.settleWrites` 落定是 `false`）。导入会关掉这一部，带着没存上的东西走不行。 */
export const UNSAVED_BEFORE_IMPORT = "这部作品还有改动没保存成功，先在顶栏「重试保存」，再导入。";

// ---------------------------------------------------------------------------
// 失败怎么说
// ---------------------------------------------------------------------------

/**
 * 一次失败的「为什么」。后端这几条路由的 `detail` 都是给作者看的整句话（`data_migration.py` 里那几句、`works_root_missing`），
 * 原样交出去；只有连不上和没认出来的状态码要这里自己说。
 */
function reasonOf(failure: WriteFailure): string {
  // 单 copy-pass A 段补 2：~~兜底「服务返回了 {码}：{detail}」、别的 detail 原样（英文也上屏）~~——走共用那一份（`failureReason.ts`）：中文原样，英文 / 空的说通用一句。
  return failureReason(failure);
}

/**
 * 导入第二步失败之后，开着的那本书还在不在。后端在换东西之前先关掉开着的那一部（`commit_import` 第 3 步），
 * 之后的失败（`migration_failed` / `migration_incomplete`）书都已经关了：在作品里点的，也得回选书页。之前的那几种（在跑、
 * 作品文件夹不在、备份没写成……）什么都没动，留在原地。
 */
export function closedTheBook(failure: WriteFailure): boolean {
  return failure.kind === "migration_failed" || failure.kind === "migration_incomplete";
}

// ---------------------------------------------------------------------------
// 结果
// ---------------------------------------------------------------------------

export function exportAllOutcome(result: Fetched<DataArtifact>): string {
  return result.ok
    ? `已经交给浏览器下载：${result.value.filename}。`
    : failedLine("导出失败：", reasonOf(result.failure));
}

export function stageFailureMessage(failure: WriteFailure): string {
  return failedLine("读取文件失败：", reasonOf(failure));
}

export function importFailureMessage(failure: WriteFailure): string {
  return failedLine("导入失败：", reasonOf(failure));
}

/** 导入做完说的那一句：几本书、备份在哪（完整路径，作者照着去文件夹里找）。 */
export function importedMessage(done: DataImported): string {
  return `导入好了：${done.books} 本书。导入之前的数据另存在 ${done.backup}。`;
}

// ---------------------------------------------------------------------------
// 摘要
// ---------------------------------------------------------------------------

export function summaryHeadline(summary: DataImportSummary): string {
  if (summary.source === "dataFolder") return "这是旧版本的 data 文件夹压成的 zip。";
  return summary.appVersion === null
    ? "这是「数据迁移」导出的文件。"
    : `这是「数据迁移」导出的文件，来自版本 ${summary.appVersion}。`;
}

/** 同名的那一项后面挂的那几个字。 */
export const REPLACES_MARK = "会换掉这里同名的";

export function summaryBooksTitle(summary: DataImportSummary): string {
  const replaced = summary.books.filter((book) => book.replaces).length;
  if (summary.books.length === 0) return "书：文件里一本都没有。";
  return replaced === 0
    ? `书（${summary.books.length} 本）：`
    : `书（${summary.books.length} 本，其中 ${replaced} 本${REPLACES_MARK}）：`;
}

export function summarySettingsLine(summary: DataImportSummary): string {
  if (!summary.hasSettings) return "设置：文件里没有，这里的设置不变。";
  return `设置：换成文件里的（${summary.profileCount} 个服务商档案），作品文件夹那一项不搬。`;
}

export function summarySkillsLine(summary: DataImportSummary): string {
  if (summary.skills.length === 0) return "外部技能：文件里没有。";
  const names = summary.skills.map((skill) => (skill.replaces ? `${skill.name}（${REPLACES_MARK}）` : skill.name));
  return `外部技能：${names.join("、")}。`;
}

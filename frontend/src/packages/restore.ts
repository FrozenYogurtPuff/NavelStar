import type { BackupBook, BackupCopy, BackupCopyFacts, BackupList } from "../api/backups";
import type { Fetched, PackageName } from "../api/writes";
import { failedLine, failureReason } from "../failureReason";
import { displayPackageName, samePackage } from "./library";
import { formatBytes } from "./transfer";

/**
 * 书架上「从备份恢复」（RESTORE，作者 12-22「全部修改。」清单第 21 条）：框里那几样**算出来的**东西和字。画在 `RestoreDialog.tsx`，
 * 这里一条 React 都不含（同 `bookshelf.ts` 的分法）。后端 `backend/backup_restore.py`。
 *
 * 作者要的：「在书架上选一本、选日期，直接恢复成一本新书」——~~去备份文件夹里找 zip、再走「导入作品包」~~（导入覆盖当前那本）。
 * 两处入口开同一个框：书架上一本书的菜单（停在这一本）、书架头上那一颗（误删的书没有卡片了，只有从这里找得回来）。
 */

/** 两处入口上的字（书架头上那一颗、一本书菜单里那一项）。 */
export const RESTORE_ACTION = "从备份恢复…";
/** 框的抬头。 */
export const RESTORE_TITLE = "从备份恢复";
/** 左边那一栏里书架上已经没有的那一本后面的标记。 */
export const NOT_ON_SHELF = "书架上没有";
/** 备份文件夹里一份都没有。 */
export const NO_BACKUPS = "备份文件夹里还没有备份。";
export const LOADING = "正在读取…";
/** 名字那一格的标签。 */
export const RESTORE_NAME_LABEL = "恢复为";
/** 名字那一格底下那一句：恢复成新书，不碰现有的。 */
export const RESTORE_HINT = "恢复为一部新作品，不会覆盖现有作品。";
export const RESTORE_CONFIRM = "恢复";
export const RESTORING = "正在恢复…";
export const CANCEL = "取消";
/** 两栏的读屏名字。 */
export const BOOKS_LABEL = "备份里的作品";
export const COPIES_LABEL = "备份时间";
/** 书架上一本书那颗「⋯」的读屏名字。 */
export function bookMenuLabel(title: string): string {
  return `「${title}」的更多操作`;
}

/** 从一本书的菜单打开、它还没备份过（备份文件夹里没有认它的那一份）。 */
export function neverBackedUpNote(title: string): string {
  return `「${title}」还没有备份。`;
}

/** 恢复成了：书架上那一句（新书那张卡同时在眼前亮一下）。 */
export function restoredNotice(name: string): string {
  return `已恢复为「${displayPackageName(name)}」。`;
}

export function restoreFailureMessage(result: Fetched<PackageName>): string | null {
  if (result.ok) return null;
  // 400：名字那一格没挡住的（`packageNameProblem` 挡在前面）——detail 是英文内部话，不上屏。别的后端那句是给作者看的中文，原样用。
  if (result.failure.kind === "http_400") return failedLine("恢复失败：", "服务未接受这个名称。");
  return failedLine("恢复失败：", failureReason(result.failure));
}

export function listFailureMessage(result: Fetched<BackupList>): string | null {
  if (result.ok) return null;
  return failedLine("读取备份失败：", failureReason(result.failure));
}

/** 点中一份读不出来（坏了、比这个程序新……）：后端那句原样，不加前缀（它就是在说这一份怎么了）。 */
export function factsFailureMessage(result: Fetched<BackupCopyFacts>): string | null {
  if (result.ok) return null;
  return failureReason(result.failure);
}

/** 框打开时停在哪一本：从一本书的菜单打开的停在认它的那一本（`shelfName`）；书架头上打开的停在第一本。 */
export function initialFolder(list: BackupList, shelfName: string | null): string | null {
  if (shelfName !== null) {
    const mine = list.books.find((book) => book.shelfName !== null && samePackage(book.shelfName, shelfName));
    return mine === undefined ? null : mine.folder;
  }
  return list.books.length === 0 ? null : list.books[0].folder;
}

const pad = (value: number) => String(value).padStart(2, "0");

/** 名字的默认值：「<书名>（<月>-<日> 备份）」，月日是那一份文件名上的日子。 */
export function defaultRestoreName(book: BackupBook, copy: BackupCopy): string {
  const [, month, day] = copy.day.split("-");
  return `${book.title}（${month}-${day} 备份）`;
}

/** 右边一行：日期、时间（按这台电脑的本地时间；今年的不写年份）。 */
export function copyMoment(copy: BackupCopy, now: Date): string {
  const then = new Date(copy.at);
  if (Number.isNaN(then.getTime())) return copy.day;
  const clock = `${pad(then.getHours())}:${pad(then.getMinutes())}`;
  const date = then.getFullYear() === now.getFullYear()
    ? `${then.getMonth() + 1}月${then.getDate()}日`
    : `${then.getFullYear()}年${then.getMonth() + 1}月${then.getDate()}日`;
  return `${date} ${clock}`;
}

export function copySize(copy: BackupCopy): string {
  return formatBytes(copy.bytes);
}

/** 点中一份之后那一行：「2 卷 · 12 章 · 35120 字」（字数同书架上那个数）。 */
export function factsLine(facts: BackupCopyFacts): string {
  return `${facts.volumeCount} 卷 · ${facts.chapterCount} 章 · ${facts.wordCount} 字`;
}

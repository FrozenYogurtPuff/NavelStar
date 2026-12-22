import type { Fetched, PackageName } from "./writes";
import { request } from "./writes";

/**
 * 书架上「从备份恢复」（RESTORE，后端 `backend/backup_restore.py`）的三条路：备份文件夹里有哪几本、各几份（`GET /packages/backups`），
 * 一份里有什么（`GET /packages/backups/copy`），恢复成一本新书（`POST /packages/restore`）。判断和字在 `packages/restore.ts`。
 */

/** 一本的一份：`file` 原样交回恢复那一条；`day` 是文件名上的日子（`YYYY-MM-DD`）；`at` 是备份那一刻（UTC，`Z` 结尾）；`bytes` 是 zip 多大。 */
export type BackupCopy = { file: string; day: string; at: string; bytes: number };

/** 备份文件夹里认得的一本。`shelfName`：书架上认它的那一本（盘上名字，带后缀），书架上没有是 `null`。`copies` 新的在前。 */
export type BackupBook = { folder: string; title: string; shelfName: string | null; copies: BackupCopy[] };

/** `off` 没设备份文件夹、`missing` 找不到（`detail` 是后端给作者看的那一句）、`ok`。 */
export type BackupList = { state: "off" | "missing" | "ok"; detail: string | null; books: BackupBook[] };

export type BackupCopyFacts = { title: string; volumeCount: number; chapterCount: number; wordCount: number };

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function isCopy(value: unknown): value is BackupCopy {
  const one = record(value);
  return one !== null && typeof one.file === "string" && typeof one.day === "string" && typeof one.at === "string" && typeof one.bytes === "number";
}

function isBook(value: unknown): value is BackupBook {
  const one = record(value);
  return (
    one !== null &&
    typeof one.folder === "string" &&
    typeof one.title === "string" &&
    (one.shelfName === null || typeof one.shelfName === "string") &&
    Array.isArray(one.copies) &&
    one.copies.every(isCopy)
  );
}

function isList(value: unknown): value is BackupList {
  const one = record(value);
  return (
    one !== null &&
    (one.state === "off" || one.state === "missing" || one.state === "ok") &&
    (one.detail === null || typeof one.detail === "string") &&
    Array.isArray(one.books) &&
    one.books.every(isBook)
  );
}

function isFacts(value: unknown): value is BackupCopyFacts {
  const one = record(value);
  return (
    one !== null &&
    typeof one.title === "string" &&
    typeof one.volumeCount === "number" &&
    typeof one.chapterCount === "number" &&
    typeof one.wordCount === "number"
  );
}

function isName(value: unknown): value is PackageName {
  const one = record(value);
  return one !== null && typeof one.name === "string";
}

function shaped<T>(answered: Awaited<ReturnType<typeof request>>, guard: (value: unknown) => value is T, what: string): Fetched<T> {
  if (!answered.ok) return answered;
  if (!guard(answered.payload)) return { ok: false, failure: { kind: "invalid_response", detail: `${what}的响应形状不对。` } };
  return { ok: true, value: answered.payload };
}

export async function fetchBackups(): Promise<Fetched<BackupList>> {
  return shaped(await request("/packages/backups", "GET"), isList, "备份列表");
}

export async function fetchBackupCopy(folder: string, file: string): Promise<Fetched<BackupCopyFacts>> {
  const query = new URLSearchParams({ folder, file });
  return shaped(await request(`/packages/backups/copy?${query.toString()}`, "GET"), isFacts, "备份内容");
}

/** 恢复成一本新书：`name` 不带后缀（同新建作品），原样送出去、不 trim。回的是新书的盘上名字（带后缀）。 */
export async function restoreBackup(folder: string, file: string, name: string): Promise<Fetched<PackageName>> {
  return shaped(await request("/packages/restore", "POST", { folder, file, name }), isName, "从备份恢复");
}

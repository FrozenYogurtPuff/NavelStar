/**
 * 没存上的正文在浏览器里留底（EXP-BATCH2 单 4 · M1，作者 11-03 批）：关页 / 刷新的时候还有字没进包，下次打开这本书提示找回。
 *
 * - **放 localStorage**（全球 96.9%）：一章一条，`{text, base, at}`——`text` 是屏幕上那一份，`base` 是留底那一刻这一章存好了的那一份（找回时拿它判
 *   「这一章后来在别处改过没有」，改过就不往上贴），`at` 是什么时候。整本书一个键（`navelstar:unsaved:<包名>`），书和书互不相干。
 * - **读写都包 try/catch**：存不下（隐私模式、满了、被禁）就当没有，绝不挡作者打字；读到坏的当没有。
 * - 30k 字的一章一份大约 60–90 KB（UTF-16），留底的只有没存上的那几章，一般就一两章。
 */

export type ChapterBackup = { readonly text: string; readonly base: string; readonly at: string };
export type BookBackups = Readonly<Record<string, ChapterBackup>>;

export const backupKey = (bookKey: string): string => `navelstar:unsaved:${bookKey}`;

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

const isBackup = (value: unknown): value is ChapterBackup =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as ChapterBackup).text === "string" &&
  typeof (value as ChapterBackup).base === "string" &&
  typeof (value as ChapterBackup).at === "string";

/** 这本书留着的那几章。读不出来、坏了：当没有。 */
export function readBackups(bookKey: string): BookBackups {
  try {
    const raw = storage()?.getItem(backupKey(bookKey));
    if (raw === null || raw === undefined) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return {};
    return Object.fromEntries(Object.entries(parsed).filter(([, one]) => isBackup(one))) as BookBackups;
  } catch {
    return {};
  }
}

/** 整本书那一份换成这一份（空的就删掉那个键）。存不下就算了。 */
export function writeBackups(bookKey: string, backups: BookBackups): void {
  try {
    const store = storage();
    if (store === null) return;
    if (Object.keys(backups).length === 0) store.removeItem(backupKey(bookKey));
    else store.setItem(backupKey(bookKey), JSON.stringify(backups));
  } catch {
    // 存不下（满了、被禁）：不挡作者打字，屏幕上的字照旧在，写入链照旧在重试。
  }
}

/** 找回 / 不要了之后把这几章的留底清掉。 */
export function dropBackups(bookKey: string, chapterIds: readonly string[]): void {
  const held = readBackups(bookKey);
  const rest = Object.fromEntries(Object.entries(held).filter(([id]) => !chapterIds.includes(id)));
  writeBackups(bookKey, rest);
}

/**
 * 打开这本书时，留着的每一章怎么办：
 * - `recoverable`：这一章还在，存好的那一份就是留底时的那一份（`base`）——留底的字直接贴回去不会盖掉别处写的；
 * - `changed`：这一章还在，可后来在别处改过（存好的那一份已经不是 `base`）——不往上贴，只给作者看那段字、自己复制；
 * - 这一章不在了、或者留底的字和存好的一样（其实存上了）：不提，顺手清掉。
 */
export type BackupOffer = { chapterId: string; backup: ChapterBackup; kind: "recoverable" | "changed" };

export function backupOffers(backups: BookBackups, savedText: (chapterId: string) => string | undefined): BackupOffer[] {
  const offers: BackupOffer[] = [];
  for (const [chapterId, backup] of Object.entries(backups)) {
    const saved = savedText(chapterId);
    if (saved === undefined || saved === backup.text) continue;
    offers.push({ chapterId, backup, kind: saved === backup.base ? "recoverable" : "changed" });
  }
  return offers;
}

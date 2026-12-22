import { displayPackageName, samePackage } from "./library";

/**
 * 书架上那几样**算出来的**东西：封面什么颜色、书下面那两行小字怎么说。
 *
 * 作者 2026-09-12：「换成一个轻度拟物的书架，上面的作品就是书，然后书架最后一个空元素是添加按钮，
 * 点击可以新建作品。」画在 `WorkHome.tsx`；这里一条 React 都不含（同 `library.ts` 的分法：界面点
 * 得动、判断验不动）。
 */

/** `GET /packages` 的 `details` 里一本的概况（136-BE）。 */
export type BookDetail = {
  /** 磁盘上的名字，带后缀——和 `packages` 里那一串是同一种。 */
  name: string;
  title: string;
  /**
   * 章数、字数。**读不出这一本（包坏了）时是 `null`**（136-BE：坏掉的那一本 `title` 是名字去掉后缀，
   * 这三样都是 `null`）——书架上照样画出这一本，只是下面那一行说「读不出」，不画成空白。
   */
  chapterCount: number | null;
  wordCount: number | null;
  /** ISO 时间串（UTC，以 `Z` 结尾）；读不到就是 `null`。 */
  updatedAt: string | null;
  /**
   * 上次备份（EXP-BATCH46 第 1 条，后端 `auto_backup.backup_status`）：`off` 没设备份文件夹（不画这一行）、`missing` 备份文件夹找不到、
   * `never` 还没备份过、`done` 带时间。后端不给（老后端）当 `off`。
   */
  backup: BackupState;
};

/**
 * `failure`（BACKUP2 第 5 条）：最近一次没备成的原因（后端 `auto_backup._reason` 那几句，同「立即备份」），之后备成了就没有。老后端不给。
 */
export type BackupState =
  | { state: "off" }
  | { state: "missing"; failure?: string }
  | { state: "never"; failure?: string }
  | { state: "done"; at: string; failure?: string };

function backupStateOf(value: unknown): BackupState {
  if (typeof value !== "object" || value === null) return { state: "off" };
  const held = value as { state?: unknown; at?: unknown; failure?: unknown };
  const failure = typeof held.failure === "string" && held.failure.trim() !== "" ? { failure: held.failure } : {};
  if (held.state === "done" && typeof held.at === "string") return { state: "done", at: held.at, ...failure };
  if (held.state === "missing" || held.state === "never") return { state: held.state, ...failure };
  return { state: "off" };
}

/** 读不出章数和字数的那一本（包坏了），书下面那一行说这一句——不画成空白，作者得知道不是「零」。 */
export const BOOK_UNREADABLE = "读不出章数和字数";

/**
 * 从名单那次回话里把 `details` 读出来。**浅读，读不懂的那一条跳过**：书架有名字就画得出来，概况只是
 * 书下面那两行小字，一条形状不对的概况不该把整个书架拖成「读不回来」。回话里压根没有 `details`
 * （136-BE 之前的后端）就是一条都没有。
 */
export function bookDetailsOf(value: unknown): BookDetail[] {
  if (typeof value !== "object" || value === null) return [];
  const raw = (value as { details?: unknown }).details;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((row: unknown): BookDetail[] => {
    if (typeof row !== "object" || row === null) return [];
    const one = row as Record<string, unknown>;
    if (typeof one.name !== "string" || typeof one.title !== "string") return [];
    // 数或者 `null`（读不出）；别的形状就是读不懂，这一条跳过。
    const countOf = (field: unknown): number | null | undefined =>
      typeof field === "number" ? field : field === null ? null : undefined;
    const chapterCount = countOf(one.chapterCount);
    const wordCount = countOf(one.wordCount);
    if (chapterCount === undefined || wordCount === undefined) return [];
    const updatedAt = typeof one.updatedAt === "string" ? one.updatedAt : null;
    return [{ name: one.name, title: one.title, chapterCount, wordCount, updatedAt, backup: backupStateOf(one.backup) }];
  });
}

/** 封面底色（深）和印在上面的书名的字色（浅）。 */
export type CoverTone = { base: string; ink: string };

/**
 * 几种沉稳的书封色：墨绿、黛蓝、赭石、暗红、橄榄、灰紫、茶褐、石青。**没有一种是刺眼的饱和色**
 * （调度端 136），字色都是和页面纸色（`#f7f3ec` 那一族）同一家的米白。
 */
export const COVER_TONES: readonly CoverTone[] = [
  { base: "#2f4f4a", ink: "#efe6cf" },
  { base: "#2e4057", ink: "#ece3cd" },
  { base: "#8a5a3b", ink: "#f5ead6" },
  { base: "#7a3b3b", ink: "#f3e6d3" },
  { base: "#5b6340", ink: "#f1ead5" },
  { base: "#574a62", ink: "#efe6d8" },
  { base: "#6b5443", ink: "#f2e8d6" },
  { base: "#3d5a66", ink: "#eee6d2" },
];

/**
 * 这一本书的封面颜色。**稳定**：同一本书永远同一个颜色——调度端 136：「别用随机数」。
 *
 * **按包名算，不按书名算**（调度端写的是「从书名稳定地算出来」，这里改了一处，理由写明）：书名是
 * 作者随时会改的一个字段，按它算的话改一次名封面就换一次颜色，作者会以为那是另一本书；包名（磁盘上
 * 那个目录名）才是这一本书的身份。先过 `displayPackageName`（去后缀、NFC 归一），带不带后缀、
 * macOS 那两种字节写法都落到同一个颜色上。
 *
 * 怎么算：FNV-1a 32 位，逐个 UTF-16 码元混进去，取模落到上面那张色表里。不追求「均匀」，只要求
 * 「同一个输入永远同一个输出」和「一样的书不会因为别的书多了一本就换色」——所以只看它自己的名字，
 * 不看它在书架上排第几。
 */
export function coverTone(packageName: string): CoverTone {
  const key = displayPackageName(packageName);
  let hash = 0x811c9dc5;
  for (let index = 0; index < key.length; index += 1) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return COVER_TONES[hash % COVER_TONES.length];
}

/** 「N 章 · M 字」。字数是后端给的那个数（和全书别处同一个数字数的函数），这里不再数一遍。 */
export function chapterWordLine(chapterCount: number, wordCount: number): string {
  return `${chapterCount} 章 · ${wordCount} 字`;
}

const DAY = 86_400_000;

/**
 * 「x 天前改过」。**按本地的日历日数，不按 24 小时数**：昨晚十一点改的，今早看是「昨天」，不是「今天」。
 * 一个月以上改说月、一年以上改说年——「400 天前」要作者自己去除。读不到时间就是 `null`，那一行不画。
 * 比现在还晚（两台机器的钟对不上）当成「今天」。
 */
export function updatedLine(updatedAt: string | null, now: Date): string | null {
  if (updatedAt === null) return null;
  const then = new Date(updatedAt);
  if (Number.isNaN(then.getTime())) return null;
  const startOfDay = (moment: Date) =>
    new Date(moment.getFullYear(), moment.getMonth(), moment.getDate()).getTime();
  const days = Math.round((startOfDay(now) - startOfDay(then)) / DAY);
  if (days <= 0) return "今天改过";
  if (days === 1) return "昨天改过";
  if (days < 30) return `${days} 天前改过`;
  if (days < 365) return `${Math.floor(days / 30)} 个月前改过`;
  return `${Math.floor(days / 365)} 年前改过`;
}

/** 书架上的一本。 */
/** 书架上那一行里的时刻：今天、昨天只写时分；今年写月日；更早带年份。按这台电脑的本地时间。 */
function backupMoment(then: Date, now: Date): string {
  const startOfDay = (moment: Date) => new Date(moment.getFullYear(), moment.getMonth(), moment.getDate()).getTime();
  const clock = `${String(then.getHours()).padStart(2, "0")}:${String(then.getMinutes()).padStart(2, "0")}`;
  const days = Math.round((startOfDay(now) - startOfDay(then)) / DAY);
  if (days <= 0) return `今天 ${clock}`;
  if (days === 1) return `昨天 ${clock}`;
  if (then.getFullYear() === now.getFullYear()) return `${then.getMonth() + 1}月${then.getDate()}日 ${clock}`;
  return `${then.getFullYear()}年${then.getMonth() + 1}月${then.getDate()}日`;
}

/**
 * 书下面「上次备份」那一行（EXP-BATCH46 第 1 条）。没设备份文件夹不画（`null`）；设了找不到照实说，不弹框、不拦写作。
 */
export function backupLine(backup: BackupState, now: Date): string | null {
  if (backup.state === "off") return null;
  if (backup.state === "missing") return BACKUP_FOLDER_MISSING;
  if (backup.state === "never") return NEVER_BACKED_UP;
  const then = new Date(backup.at);
  if (Number.isNaN(then.getTime())) return null;
  return `上次备份：${backupMoment(then, now)}`;
}

/**
 * 最近一次没备成（BACKUP2 第 5 条）：「上次备份」那一行下面另起一行照实说，原因（后端 `_reason` 那几句）去掉句末的句号接在后面；
 * ~~只进日志、照旧写「上次备份：…」~~。备成过的写「之后备份失败：…」，没备成过的写「备份失败：…」。下一次备成就没了（`null`）。
 * 备份文件夹找不到时不说（那一行已经说了找不到，没备成就是因为它）。~~接在同一行后面~~：书下面那一栏只有封面宽，同一行里这半句整个被截掉，
 * 作者不悬停就看不见没备成。
 */
export function backupFailureLine(backup: BackupState): string | null {
  if (backup.state === "off" || backup.state === "missing" || backup.failure === undefined) return null;
  const reason = backup.failure.replace(/[。.]$/u, "");
  return backup.state === "never" ? `${BACKUP_FAILED}：${reason}` : `之后${BACKUP_FAILED}：${reason}`;
}

export const BACKUP_FAILED = "备份失败";

export const BACKUP_FOLDER_MISSING = "备份文件夹找不到";
export const NEVER_BACKED_UP = "还没备份过";

/**
 * 没设备份文件夹时，书架上**整体**说的那一句（SHELFSEARCHBOLD 第 1 条，作者 12-09 批）。~~没设就什么都不说~~（BACKUP 交活时留给作者定的那一条）：
 * 作者不知道有这件事，就不会去设。只说一遍、不在每本书下面各说一遍（一排书重复同一句）；书架上一本书都没有时也说。
 * 不弹框、不拦打开书、关不掉，设了就没了。设了但找不到不说这一句：那时每本书下面照旧是「备份文件夹找不到」（`backupLine`）。
 */
export const BACKUP_UNSET_NOTICE = "未设置备份文件夹。设置后，作品有改动时自动备份。";
/**
 * 没设备份文件夹时「从备份恢复…」灰着，旁边那几个字（RESTORE：「用现有那句『未设置备份文件夹』的说法」）。~~每小时~~（BACKUP2 起按内容比对、停笔
 * 10 分钟就补，不是每小时）：上面那一句跟着改了。
 */
export const BACKUP_UNSET_REASON = "未设置备份文件夹";
/** 那一句后面那颗按钮上的字。 */
export const BACKUP_UNSET_ACTION = "设置";
/**
 * 那颗按钮的读屏名字：带上「备份文件夹」。只叫「设置」就和书架右上角那颗「设置」同名，读屏分不出、测试也找不准；屏幕上的「设置」两个字包在名字里
 * （看得见的字是名字的一部分，语音控制说「设置」也点得到）。
 */
export const BACKUP_UNSET_ACTION_LABEL = "设置备份文件夹";

/**
 * 书架上要不要说那一句：后端回的 `effective`（`GET /settings/backup-root`）是空串＝没设（后端 `settings.backup_root()` 判的：没填、或者填的全是空白）。
 * 还没读回来、读不回来（`null`）不说——不知道就不提醒，免得设过了的人在读回来之前看见一闪。不按 `details[].backup` 判：书架上一本书都没有时
 * `details` 是空的，那时也要说。
 */
export function backupUnset(root: { effective: string } | null): boolean {
  return root !== null && root.effective === "";
}

export type ShelfBook = {
  /** 磁盘上的名字（带后缀）：`select` 要的就是它。 */
  name: string;
  /** 印在封面上、书下面第一行的那个名字。 */
  title: string;
  /** 「N 章 · M 字」；读不出就是 `BOOK_UNREADABLE`；没有概况（136-BE 之前的后端）就是 `null`。 */
  facts: string | null;
  /** 「x 天前改过」；读不到就是 `null`。 */
  updated: string | null;
  /** 「上次备份：…」/「还没备份过」/「备份文件夹找不到」；没设备份文件夹是 `null`（不画）。 */
  backup: string | null;
  /** 最近一次没备成：「之后备份失败：…」/「备份失败：…」，另起一行（`backupFailureLine`）；没有是 `null`。 */
  backupFailure: string | null;
};

/**
 * 名单里的每一个名字配上它那一条概况。**顺序照名单**（后端排好的，书架不自己排）。没有概况的那一本
 * 只有名字——书名退回去后缀的包名，两行小字不画。概况里的书名是空的也退回包名：封面上印一片空白，
 * 作者认不出那是哪一本。
 */
export function shelfBooks(
  roster: readonly string[],
  details: readonly BookDetail[],
  now: Date,
): ShelfBook[] {
  return roster.map((name) => {
    const detail = details.find((one) => samePackage(one.name, name));
    if (detail === undefined) {
      return { name, title: displayPackageName(name), facts: null, updated: null, backup: null, backupFailure: null };
    }
    return {
      name,
      title: detail.title.trim() === "" ? displayPackageName(name) : detail.title,
      facts:
        detail.chapterCount === null || detail.wordCount === null
          ? BOOK_UNREADABLE
          : chapterWordLine(detail.chapterCount, detail.wordCount),
      updated: updatedLine(detail.updatedAt, now),
      backup: backupLine(detail.backup, now),
      backupFailure: backupFailureLine(detail.backup),
    };
  });
}

/** 这一本书说给读屏听的名字：书名，再加上那两行小字（有的话）。 */
export function bookAccessibleName(book: ShelfBook): string {
  return [book.title, book.facts, book.updated, book.backup, book.backupFailure]
    .filter((part): part is string => part !== null)
    .join("，");
}

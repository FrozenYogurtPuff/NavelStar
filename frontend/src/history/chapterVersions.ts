import type {
  ChapterHistoryDetail,
  ChapterHistoryEntry,
  Fetched,
  WriteResult,
} from "../api/writes";
import { diffChars, type DiffPart } from "../diff";
import { manuscriptCharacterCount } from "../manuscript";
import { clockLabel, groupVersions, reasonOf, type VersionGroups } from "./versions";

/**
 * 「这一章的历史」背后的全部判断，一条 React 都不含——和 `versions.ts` 同一个分法、
 * 同一个理由：界面点得动、判断验不动。
 *
 * ## 这一格要回答的三个问题
 *
 *  1. **有哪些份。** 每一份是什么时候、叫什么、那时这一章多少字。
 *  2. **那一份和现在差在哪。** 一段字符级对照。
 *  3. **把这一章拿回来。** 动手前有确认，确认里说清现在的多少字会被覆盖。
 *
 * ## 为什么和 `versions.ts` 分成两个文件
 *
 * 作品级那一面管的是**整部书**：存一份、还原整包、`beforeRestoreId` 让还原本身可撤
 * 销。这一面管的是**一章正文**，没有「存一份」，也没有专门的还原端点。两边共用的是
 * 时钟、分组、失败措辞、还有一行叫什么——那些直接从 `versions.ts` 借（`clockLabel` /
 * `groupVersions` / `reasonOf`，还有 `versionTitle`，那一个由 `ChapterHistoryPanel.tsx`
 * 自己 import），一份都没有抄第二遍。不共用的是每一条行文，因为说的不是同一件事。
 *
 * ## 「拿回这一章」为什么不是一个新端点
 *
 * 它就是**一次普通的正文修改**：取回那一份的 `text`，拿 `saveChapterText` 原样写回
 * 去。这不是省事，是这件事本来的形状——走正文那条路，这一次覆盖自己也会进历史
 * （下一次 `session` / `before-*` 存档会照到它），所以作者换错了还能再换回来。
 * 专门开一条 `POST /chapters/{id}/history/{v}/restore` 会绕开正文那条路：它不经过
 * 写入队列、不经过 `chapter.version`，也就不产生「覆盖之前的样子」这份可回头的记录，
 * 而作者只会在需要回头的那一天才发现没得回头。
 */

// ---------------------------------------------------------------------------
// 一行
// ---------------------------------------------------------------------------

/**
 * 列表行。就是后端那一条，外加一个 `id`。
 *
 * `id` 是 `versionId` 的别名，加它只为一件事：`groupVersions` 认 `{id, createdAt,
 * source}`，补上这个键就能直接复用作品级那份分组与排序，而不是在这里再写一遍
 * 「手动的在上、自动的在下、各自新的在前、时间读不出来的沉底」。
 */
export type ChapterVersionRow = ChapterHistoryEntry & { id: string };

export function chapterVersionRow(entry: ChapterHistoryEntry): ChapterVersionRow {
  return { ...entry, id: entry.versionId };
}

/*
 * 一行叫什么：**直接用 `versions.ts` 的 `versionTitle`**（`ChapterHistoryPanel.tsx`
 * 自己 import），这里没有第二个标题函数。
 *
 * 这一处曾经有过一个，显示的是后端随每条记录存下来的 `label`，理由写成「服务端那份
 * 更诚实」。那条裁决是反的，三件事各自成立：
 *
 *  1. **两边只有一种对不上，不是两种。** `before-apply` / `before-import` /
 *     `before-restore` 三种，后端 `history.py:434/438/442` 写的和 `AUTOMATIC_REASON`
 *     一个字不差；只有 `session` 分岔（后端「会话开始前」，这边「当天第一次改动前」）。
 *  2. **分岔的那一种，后端那句是错的。** `history.py:415` 的 docstring 是
 *     "Create at most one session snapshot per UTC day"——一天一份，不是一次会话一份；
 *     作者书上那四条 `session` 落在四个不同的日子。所以「当天第一次改动前」才是真话。
 *  3. **翻译 `source` 修得了已经存下来的行，显示 `label` 修不了。** 作者库里那四条的
 *     `label` 已经是「会话开始前」，后端哪天把那句改对，同一张列表里就会永远并排出现
 *     两句话；翻译 `source` 则是改一处、所有历史行一起跟着变。
 *
 * 所以这一格和作品级那一面走同一个函数——两张面板对同一条存档说同一句，是结构上就
 * 只有一句，不是两处各自维护、靠人记得同步。
 */

/**
 * 一行右边那句话：那时这一章是什么状况。
 *
 * 三种状况，**一种都不许吞成「没有变化」**：
 *  - `readable === false`：那份存档文件本身读不出来（损坏、或者已经不在磁盘上）。
 *    后端在这种时候把 `presence` 也置成 `absent`，所以这一支必须先判，否则会被下面
 *    那一支说成「那时还没有这一章」——那是句假话，它可能好好地在里面躺着。
 *  - `presence === "absent"`：存档读得出来，里面确实没有这一章。
 *  - 其余：present，报字数。`length` 是后端拿 `manuscript_character_count` 算的，
 *    和前端 `manuscriptCharacterCount` 同一把尺（都不计空白）。
 */
export function chapterVersionState(row: ChapterVersionRow): string {
  if (!row.readable) return "这个存档读不出来";
  if (row.presence === "absent") return "那时还没有这一章";
  return `${row.length ?? 0} 字`;
}

/** 一行显示成什么时刻。和作品级那一面同一个时钟。 */
export function chapterVersionClock(row: ChapterVersionRow, now: Date): string {
  return clockLabel(row.createdAt, now);
}

// ---------------------------------------------------------------------------
// 问题一：有哪些份
// ---------------------------------------------------------------------------

export type ChapterHistoryView =
  | { state: "loading" }
  | { state: "unavailable"; message: string }
  /** 这部书一次存档都没有过。**没有列表可画。** */
  | { state: "empty"; message: string }
  | {
      state: "ready";
      groups: VersionGroups<ChapterVersionRow>;
      /**
       * 列表照画，但顶上还得有一句话——`null` 表示不用。
       *
       * 有值的那一种是：存档一份不少，可这一章在里面一次都没出现过。
       */
      notice: string | null;
    };

/**
 * 列表这一屏该显示什么。`null` 表示还没回来。
 *
 * **`empty` 和「每一条都 absent」是两件事，这是这一格最容易写错的地方。**
 * 「这一章一次历史都没有」（书里根本没存过档）和「这一章在每个存档里都不在场」
 * （存了五份，这一章是这五份之后才写下的）在屏幕上必须不一样：后者要照画那五行，
 * 让作者看见存档是有的、只是都比这一章早。两个都渲染成一片空白，作者会以为存档丢了。
 *
 * 这一支之所以必须专门写，是因为后端**不用 404 表达「没有这一章」**：
 * `GET /chapters/cZZ/history` 回 200 加一整张 `presence:"absent"` 的清单
 * （实测见 `api/writes.ts` 那两个函数上的注释）。也就是说「章不存在」和「章比存档新」
 * 在线上是同一个回包——这里也就不该、也没法把它们分开说，两种都是「这一章不在里面」。
 */
export function chapterHistoryView(
  load: Fetched<ChapterHistoryEntry[]> | null,
): ChapterHistoryView {
  if (load === null) return { state: "loading" };
  if (!load.ok) {
    return {
      state: "unavailable",
      message: `这一章的历史暂时读不出来：${reasonOf(load.failure)}。你照常写，写入不受影响。`,
    };
  }

  const rows = load.value.map(chapterVersionRow);
  if (rows.length === 0) {
    return {
      state: "empty",
      message: "这部书还没有存下任何一份存档，所以这一章也还没有旧的样子可看。",
    };
  }

  return { state: "ready", groups: groupVersions(rows), notice: noticeFor(rows) };
}

function noticeFor(rows: readonly ChapterVersionRow[]): string | null {
  if (rows.some((row) => row.presence === "present")) return null;

  const unreadable = rows.filter((row) => !row.readable).length;
  if (unreadable === rows.length) {
    return `这 ${rows.length} 份存档一份都读不出来，看不到这一章从前的样子。`;
  }
  if (unreadable === 0) {
    return `这一章在这 ${rows.length} 份存档里都不在场——它们都存在这一章写下之前。`;
  }
  return `这 ${rows.length} 份存档里都没有这一章：${unreadable} 份读不出来，其余的存下时还没有这一章。`;
}

/** 折叠条上那句话。和作品级那面分开写：那边数的是整部书的存档，这边数的是这一章的行。 */
export function chapterAutomaticSummary(count: number): string {
  return `自动存下的（${count} 份）`;
}

// ---------------------------------------------------------------------------
// 问题二：那一份和现在差在哪
// ---------------------------------------------------------------------------

export type ChapterCompareView =
  | { state: "loading" }
  | { state: "unavailable"; message: string }
  /** 那一份里没有可对照的正文，而且理由要说准。 */
  | { state: "nothing"; message: string }
  | {
      state: "ready";
      /**
       * 那一份的正文，原样。
       *
       * 摆在这里是为了让「拿回这一章」只能从**这一支**取到正文：上面三支都判过了
       * 「读不出来 / 那时没有 / 没带正文」，能走到 `ready` 的才有东西可写回去。界面
       * 层因此不必再判一遍那三种——判第二遍就是第二份会各自漂的判断。
       */
      text: string;
      /** `diffChars(那一份, 现在)`。`removed` 是那时有、现在没了的。 */
      parts: DiffPart[];
      changed: boolean;
      /** 「那时 14 字，现在 291 字」。 */
      summary: string;
    };

/**
 * 一份历史和现在的稿子差在哪。
 *
 * **对照的方向是「那一份 → 现在」**，和设定卡的版本对照（`variants/VersionDiff.tsx`
 * 的 `diffChars(previous.text, now)`）一模一样：绿色是现在多出来的，删除线是那时有、
 * 后来没了的。用的也是同一对底色（`diff.ts` 的 `markClass`，全仓唯一一处写着那两串
 * 颜色的地方）。这一格没有新造第二种 diff 观感。
 *
 * 两个字数都在这里现算，不用回包里的 `length`：一句话里的两个数必须是同一把尺量的，
 * 而「现在」这一边服务端根本没算过——它是屏幕上的草稿。尺就是 `manuscriptCharacterCount`
 * （不计空白），后端的 `length` 用的也是它的同源实现。
 */
export function chapterCompareView(
  load: Fetched<ChapterHistoryDetail> | null,
  currentText: string,
): ChapterCompareView {
  if (load === null) return { state: "loading" };
  if (!load.ok) {
    if (load.failure.kind === "not_found") {
      return {
        state: "nothing",
        message: "这一份刚刚被自动清理掉了，已经看不到了。列表马上会刷新。",
      };
    }
    return {
      state: "unavailable",
      message: `读不出这一份：${reasonOf(load.failure)}。你的稿子没有变。`,
    };
  }

  const detail = load.value;
  // 顺序和 `chapterVersionState` 一致，理由也一样：读不出来的那一种后端同时置了
  // `presence: "absent"`，先判 `presence` 会把它说成「那时还没有这一章」。
  if (!detail.readable) {
    return {
      state: "nothing",
      message: "这个存档读不出来，看不到这一章那时的样子。你的稿子没有变。",
    };
  }
  if (detail.presence === "absent") {
    return {
      state: "nothing",
      message: "那时还没有这一章，所以没有可对照的正文。",
    };
  }
  if (detail.text === null) {
    // 契约上 present 就该带正文。真出现了要如实说，不能拿空串去 diff——那会画成
    // 「整章都是新写的」，一句假话。
    return {
      state: "nothing",
      message: "这一份里没有回这一章的正文，读不出来。",
    };
  }

  const parts = diffChars(detail.text, currentText);
  return {
    state: "ready",
    text: detail.text,
    parts,
    changed: parts.some((part) => part.kind !== "same"),
    summary: `那时 ${countOf(detail.text)} 字，现在 ${countOf(currentText)} 字。`,
  };
}

function countOf(text: string): number {
  return manuscriptCharacterCount(text, 0, text.length);
}

// ---------------------------------------------------------------------------
// 问题三：拿回这一章
// ---------------------------------------------------------------------------

export type ChapterRestoreConfirm = {
  prompt: string;
  /** **必须说清覆盖掉的是多少字。**没有这一句，确认框等于没问。 */
  cost: string;
  reassurance: string;
};

/**
 * 确认框该说什么。
 *
 * 三句话缺一不可：换回哪一刻的、现在的多少字会没、以及这一下不是单向门。第二句是
 * 作者真正要判断的那一句——「覆盖」两个字在正文上是有分量的，而屏幕上正躺着的可能
 * 是他刚写完还没存的一段。所以数的是**屏幕上这一份**（含草稿），不是服务端那一份。
 */
export function chapterRestoreConfirmView(
  versionText: string,
  currentText: string,
  clock: string,
): ChapterRestoreConfirm {
  return {
    prompt: `要把这一章换回${clock}存下的那一份吗？`,
    cost: `现在这一章的 ${countOf(currentText)} 字会被整段覆盖，换成那一份的 ${countOf(versionText)} 字。`,
    reassurance: CHAPTER_RESTORE_REASSURANCE,
  };
}

/**
 * 「不是单向门」那一句。
 *
 * 它成立的原因就是上面文件头写的那条：拿回来走的是 `saveChapterText`，是一次普通的
 * 正文修改，所以覆盖之前的样子会跟着下一份存档一起留下。**这句话和那个实现绑死**
 * ——哪天有人改成专门的还原端点，这句话就会变成假的。
 */
export const CHAPTER_RESTORE_REASSURANCE =
  "换回去和你自己改一次正文没有区别：这一下本身也会留在历史里，之后还能再换回来。";

export function chapterRestoreOutcomeMessage(
  result: WriteResult,
  clock: string,
): string {
  if (result.ok) {
    return `已经把这一章换回${clock}存下的那一份。这一次覆盖本身也留在历史里，还能再换回来。`;
  }
  if (result.failure.kind === "not_found") {
    return "这一章已经不在了，没能换回去。";
  }
  return `没能换回去：${reasonOf(result.failure)}。这一章一个字都没动。`;
}

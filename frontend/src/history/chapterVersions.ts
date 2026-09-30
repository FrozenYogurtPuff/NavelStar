import type { ChapterHistoryDetail, Fetched, WriteResult } from "../api/writes";
import { manuscriptCharacterCount } from "../manuscript";
import { reasonOf } from "./versions";

/**
 * 「只拿回这一章」背后的判断，一条 React 都不含——和 `versions.ts` 同一个分法、同一个理由：界面点得动、判断验不动。
 *
 * ## 从「本章历史」搬过来的那一半（2026-09-30，H2b）
 *
 * 这个文件从前是「本章历史」那具右侧抽屉的全部判断：有哪些份、那一份和现在差在哪、把这一章拿回来。作者 09-30：「删除
 * 正文区右上角的本章历史，只保留「历史版本」按钮」——抽屉拆了，它的三样本事并进了作品级那一张面板：
 *
 *  1. ~~有哪些份~~ → 面板的「本章」筛选（`versions.ts` 的 `historyTimeline`，按摘要里的 `chapterIds`）；
 *  2. ~~那一份和现在差在哪~~ → 详情里点开那一章看逐字对照、「和当前比」（`historyChanges.ts`，**对照由后端算**——这里
 *     从前那份前端 `diffChars` 过 4000² 就整段标删整段标加，长章不能这样）；
 *  3. **把这一章拿回来** → 留在这里：面板上那颗「只拿回这一章」。
 *
 * ## 「拿回这一章」为什么不是一个新端点
 *
 * 它就是**一次普通的正文修改**：取回那一份的 `text`，拿 `saveChapterText` 原样写回去。这不是省事，是这件事本来的形状——
 * 走正文那条路，这一次覆盖自己也会进历史（下一次 `session` / `before-*` 存档会照到它），所以作者换错了还能再换回来。
 * 专门开一条 `POST /chapters/{id}/history/{v}/restore` 会绕开正文那条路：它不经过写入队列、不经过 `chapter.version`，也就
 * 不产生「覆盖之前的样子」这份可回头的记录，而作者只会在需要回头的那一天才发现没得回头。**只写这一章**：别的章一个请求
 * 都不发。
 */

// ---------------------------------------------------------------------------
// 那一份里有没有这一章
// ---------------------------------------------------------------------------

export type ChapterTakeBackView =
  | { state: "loading" }
  | { state: "unavailable"; message: string }
  /** 那一份里拿不出这一章的正文，而且理由要说准。「只拿回这一章」那颗按钮不出，换成这一句。 */
  | { state: "nothing"; message: string }
  | {
      state: "ready";
      /**
       * 那一份的正文，原样。
       *
       * 摆在这里是为了让「拿回这一章」只能从**这一支**取到正文：上面三支都判过了「读不出来 / 那时没有 / 没带正文」，能
       * 走到 `ready` 的才有东西可写回去。界面层因此不必再判一遍那三种——判第二遍就是第二份会各自漂的判断。
       */
      text: string;
    };

/**
 * 那一份里这一章是什么样（`GET /chapters/{id}/history/{v}`，原「本章历史」点开一行时取的那一条）。
 *
 * 三种拿不回的状况，**一种都不许吞成「0 字」**：
 *  - `readable === false`：那份存档文件本身读不出来。这一条接口读不出来其实回 404（见 `writes.ts` 那一节），`readable` 总是
 *    `true`；这一格是和原「本章历史」清单那条共用的形状，那条读不出来时把 `presence` 也置成 `absent`——所以真出现了，这一支
 *    必须先判，否则会被下面那一支说成「那时还没有这一章」，那是句假话，它可能好好地在里面躺着。
 *  - `presence === "absent"`：存档读得出来，里面确实没有这一章。
 *  - `present` 却没带正文：契约上不该有；真出现了如实说，不拿空串去写——那会把这一章写成空的。
 *
 * 另外两种是请求本身：404 说成「这一份刚刚被自动清理掉了」——最常见的是这一种；404 也管着「快照文件不在了 / 读不出来」，
 * 那两种这句话说不准。作者碰上它们的路窄，但不是没有：摘要还没算、文件就没了的那一份，列表那一行写着「这一份的文件不在了」，
 * 进不了「本章」；摘要算过之后才丢的那一份，后端照旧给记下的那句摘要（`list_history` 只在「跟哪一份比的」换了才重算），它会
 * 留在「本章」里，走到这句不准的话。别的失败说原因，并明说稿子没有变。
 */
export function chapterTakeBackView(
  load: Fetched<ChapterHistoryDetail> | null,
): ChapterTakeBackView {
  if (load === null) return { state: "loading" };
  if (!load.ok) {
    if (load.failure.kind === "not_found") {
      return {
        state: "nothing",
        message: "这一份刚刚被自动清理掉了，拿不回这一章。列表马上会刷新。",
      };
    }
    return {
      state: "unavailable",
      message: `读不出这一份里的这一章：${reasonOf(load.failure)}。你的稿子没有变。`,
    };
  }

  const detail = load.value;
  if (!detail.readable) {
    return {
      state: "nothing",
      message: "这一份读不出来，拿不回这一章。你的稿子没有变。",
    };
  }
  if (detail.presence === "absent") {
    return { state: "nothing", message: "那时还没有这一章，没有可拿回的正文。" };
  }
  if (detail.text === null) {
    return { state: "nothing", message: "这一份里没有回这一章的正文，读不出来。" };
  }
  return { state: "ready", text: detail.text };
}

function countOf(text: string): number {
  return manuscriptCharacterCount(text, 0, text.length);
}

// ---------------------------------------------------------------------------
// 拿回这一章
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
 * 三句话缺一不可：换回哪一刻的、现在的多少字会没、以及这一下不是单向门。第二句是作者真正要判断的那一句——「覆盖」两个字
 * 在正文上是有分量的，而屏幕上正躺着的可能是他刚写完还没存的一段。所以数的是**屏幕上这一份**（含草稿），不是服务端那一份。
 * 两个字数是同一把尺（`manuscriptCharacterCount`，不数空白）。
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
 * 它成立的原因就是上面文件头写的那条：拿回来走的是 `saveChapterText`，是一次普通的正文修改，所以覆盖之前的样子会跟着下一
 * 份存档一起留下。**这句话和那个实现绑死**——哪天有人改成专门的还原端点，这句话就会变成假的。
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

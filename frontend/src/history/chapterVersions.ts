import type { ChapterHistoryDetail, ChapterTakeBackResponse, Fetched, HistorySource } from "../api/writes";
import { manuscriptCharacterCount } from "../manuscript";
import { failedLine, listedAs, reasonOf, versionTitle } from "./versions";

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
 * ## 「拿回这一章」走后端一趟（EXP-BATCH4 B2，CONTROL 11-06）
 *
 * ~~它就是一次普通的正文修改：取回那一份的 `text`，拿 `saveChapterText` 原样写回去；专门开一条端点会绕开正文那条路~~——正文那条路
 * 不管节拍：拿回以后节拍停在新稿的位置上（exp 第四批 B2：「青绫纸」开头写三段再拿回，「雨停」从下一段中间开始），引到它们的计划节点、
 * 按节拍给 AI 的上下文都跟着指错；旧稿更短时节拍越界。现在一条 `POST /history/{v}/chapters/{id}/take-back`（`writes.ts` 的
 * `takeBackChapter`），后端先读那一份里的这一章、再存「还原前」、再在一个写事务里写正文（`chapter.version` +1，同改正文）和这一章每个节拍
 * 的范围（那一份里有的回那时的范围；之后建的跟着字走、字没了就没落位；之后删的不回来；挪到别章的不动——合同 `contracts/history-take-back.json`）。
 * **只写这一章**。
 *
 * 它不经写入链：发之前这一章还有没落盘的正文 / 节拍改动，排在后面的那一笔会把拿回的盖掉。所以先冲写入链，冲不掉就拦住（`HistoryPanel`
 * 的 `takeBack`，同整本还原那一道 `settleBeforeLeaving`）。
 *
 * ## 写之前先存一份「还原前」（CONTROL 2026-09-30）
 *
 * ~~走正文那条路，这一次覆盖自己也会进历史（下一次 `session` / `before-*` 存档会照到它），所以作者换错了还能再换回来~~——
 * 这句不成立：照到的是覆盖**之后**的样子；覆盖**之前**、当天第一份存档之后写进这一章的字，不在任何一份里。所以拿回之前先存一份
 * 「还原前」（标签后端给，和整本还原打的是同一种），存下了才写；存不下来就不写，稿子一个字不动（同整本还原：存不下来不动作品）。
 * ~~前端先 `POST /history`（`source: "before-restore"`）、再 `PUT` 正文~~：B2 起这一步在后端那一趟里，回包带它的 id（`beforeRestoreId`）。
 * 回执点名那一份在列表里叫什么（`chapterTakeBackOutcomeMessage`）。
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
 * 另外两种是请求本身。**404 不猜原因**（CONTROL 2026-09-30）：这一条接口的 404 管三种——那一份被自动清理掉了、快照文件不在了、
 * 快照读不出来——前端分不出是哪一种，~~「这一份刚刚被自动清理掉了……列表马上会刷新」~~ 在后两种时是假话（列表也不会因此
 * 刷新），所以只说「找不到了」。别的失败说原因。两种都明说稿子没有变。
 */
export function chapterTakeBackView(
  load: Fetched<ChapterHistoryDetail> | null,
): ChapterTakeBackView {
  if (load === null) return { state: "loading" };
  if (!load.ok) {
    if (load.failure.kind === "not_found") {
      return { state: "nothing", message: "找不到此版本，无法恢复当前章。作品未改动。" };
    }
    return {
      state: "unavailable",
      message: `${failedLine("读取此版本中的当前章失败：", reasonOf(load.failure))}作品未改动。`,
    };
  }

  const detail = load.value;
  if (!detail.readable) {
    return {
      state: "nothing",
      message: "此版本无法读取，无法恢复当前章。作品未改动。",
    };
  }
  if (detail.presence === "absent") {
    return { state: "nothing", message: "此版本中还没有这一章，没有可恢复的正文。" };
  }
  if (detail.text === null) {
    return { state: "nothing", message: "此版本中这一章的正文无法读取。" };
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
    prompt: `要将当前章恢复为${clock}保存的版本吗？`,
    cost: `当前章的 ${countOf(currentText)} 字将被整章覆盖，替换为该版本的 ${countOf(versionText)} 字。`,
    reassurance: CHAPTER_RESTORE_REASSURANCE,
  };
}

/**
 * 「不是单向门」那一句。
 *
 * 它成立的原因是文件头写的那一步：**写正文之前先存一份「还原前」**，存不下来就不写。**这句话和那一步绑死**——哪天有人把
 * 那一步拿掉（或者存档失败了照样写），这句话就是假的。B2 起那一步在后端 `take_back.take_back_chapter` 里（先读、再存、再写），守它的是
 * `backend/tests/test_take_back.py`；~~前端变异「不先存档」「存档失败照拿」~~：前端不再存档，没有那两种变异可打。
 *
 * ~~「换回去和你自己改一次正文没有区别：这一下本身也会留在历史里，之后还能再换回来。」~~——前半句说的是「这一下」会进
 * 以后的存档，那救不回被覆盖掉的字；「之后还能再换回来」直到先存一份才是真的（CONTROL 2026-09-30）。
 */
/** 按钮、确认框的确定钮（单 copy-pass B 段「只恢复这一x -> 只恢复当前x」，~~只拿回这一章~~）。 */
export const TAKE_BACK_CHAPTER = "只恢复当前章";
export const CHAPTER_RESTORE_REASSURANCE ="恢复前会先将当前内容保存为版本「还原前」，之后可以再还原回来。";

/**
 * 拿回以后有节拍没落位时，回执里多的那一句（`unplacedBeatIds` 不空；建议字见 be 的 `report-be-history.md`「新出现的屏幕字」末尾）。那一份之后才建的节拍，
 * 它圈的字在那一份里没有了（或者那几段那时归别的节拍），拿回以后范围空着，节拍列表里画成没落位。`titles` 是这几个节拍现在的名字，按先后；
 * 有一个找不到名字（屏幕上那一份里没有它）就只说个数，不点名。
 */
export function unplacedBeatsSentence(titles: readonly (string | null)[]): string {
  if (titles.length === 0) return "";
  const named = titles.every((title) => title !== null && title !== "");
  if (titles.length === 1) return named ? `节拍「${titles[0]}」在该版本中没有对应的正文，未定位。` : "有 1 个节拍在该版本中没有对应的正文，未定位。";
  const names = named ? `：${titles.map((title) => `「${title}」`).join("")}` : "";
  return `有 ${titles.length} 个节拍在该版本中没有对应的正文，未定位${names}。`;
}

/**
 * 拿回之后跟作者说什么（后端一趟，`takeBackChapter`）。~~两步各有各的结果：先存的那一份「还原前」（`POST /history`）、写正文那一下
 * （`PUT /chapters/{id}/text`）~~——B2 起一趟做完，失败时分不出是哪一步（合同 `takeBack.frontendNotes` 第 3 条）：
 *  - 404（那一份 / 那一份里的这一章 / 现在的这一章不在了）：说不在了，一个字没写；
 *  - 别的失败（存「还原前」失败的 5xx、连不上……）：「这一章一个字都没动」；
 *  - 回 200 但回包读不懂（`invalid_response`）：**不说「一个字都没动」**——后端可能已经拿回了，说不准；调用点照成功那样整份重读。
 *
 * 成功那句照整本还原那句的样子（`restoreOutcomeMessage`）：说拿回的是哪一份，再点名「还原前」那一份在列表里叫什么——`beforeRestore` 是
 * 拿回之后重读列表、按 `beforeRestoreId` 找回来的那一行，找不回来（重读失败）就退回不点名的那一句。有节拍没落位，后面接一句（`unplacedBeatsSentence`）。
 */
export function chapterTakeBackOutcomeMessage(
  result: Fetched<ChapterTakeBackResponse>,
  restored: { source: HistorySource; label: string },
  beforeRestore: { createdAt: string; source: HistorySource; label: string } | null,
  unplacedTitles: readonly (string | null)[],
  now: Date,
): string {
  if (!result.ok) {
    if (result.failure.kind === "not_found") return "恢复失败：该版本或这一章已不存在。当前章未改动。";
    if (result.failure.kind === "invalid_response") {
      return `无法确认是否已恢复（${reasonOf(result.failure).replace(/。$/, "")}）；已按作品当前内容重新载入。`;
    }
    return `${failedLine("恢复失败：", reasonOf(result.failure))}当前章未改动。`;
  }
  const target = `已从「${versionTitle(restored)}」恢复当前章`;
  const said =
    beforeRestore === null
      ? `${target}。恢复前的内容已保存为版本，可以再还原回来。`
      : `${target}。恢复前的内容已保存为版本${listedAs(beforeRestore, now)}。`;
  return `${said}${unplacedBeatsSentence(unplacedTitles)}`;
}

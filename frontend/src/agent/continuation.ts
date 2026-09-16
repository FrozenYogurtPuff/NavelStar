/**
 * 「这一句进哪条对话」—— ⑤ 的接续规则。**一条 React 都不含**，同 `settings/panel.ts` 头上
 * 那句话的理由：界面点得动、判断验不动。
 *
 * 作者 2026-09-16 的原话：
 *
 * > 「如果当前侧边协作栏在一个新对话或者在历史列表（不在任何具体对话）中，则在新对话/创建
 * > 新对话进行。若当前处于某对话，且上一条chat的选区也在本章，则继续使用该对话。若当前处于
 * > 某对话，上一条chat选区不在本章，但是两条对话之间小于超时时间……则继续使用本对话。若当前
 * > 处于某对话，上一条chat选区不在本章，且两条对话时间跨度大于超时时间，弹出对话框询问本次
 * > 是继续在当前对话还是创建新对话。」
 *
 * **「上一条 chat 的选区在哪一章」== 那一轮的焦点章**，这两者在代码里本来就是同一个值：
 * `ManuscriptSelection`（`types.ts`）没有章 id，它只在焦点章里被解释（`quotedText` 拿
 * `useChapter()` 的正文切字，`selectionSection` 的标题直接印 `focus.at.chapterId` 的章名）。
 * 所以这一层只收「章」，一个字都不读选区——换章之后那份选区下标是陈的，接进判定就是把一个
 * 已知没治的毛病引到一条新路上。
 */

/** 这一问进哪儿。 */
export type AskContinuation = "continue" | "new" | "ask";

/** 作者在设置里定的那两项。 */
export type ContinuationSettings = {
  /** 超时分钟数，≥ 0 的整数。 */
  readonly timeoutMinutes: number;
  /** 跨章且超过超时时间时，直接新开（`true`）还是弹框问（`false`）。 */
  readonly newThreadOnCrossChapterTimeout: boolean;
};

/**
 * 读不回设置时用的那一份。
 *
 * **和后端 `backend/settings.py` 的 `DEFAULT_COLLAB_NEW_THREAD_TIMEOUT_MINUTES = 30` /
 * `…ON_CROSS_CHAPTER_TIMEOUT = True` 是同两个数。** 前端读不到 Python，所以两侧**各钉一条
 * 行为用例**（这一侧见 `continuation-flow.test.tsx`「设置读不回来时…」），不是靠这句注释对齐。
 */
export const DEFAULT_CONTINUATION_SETTINGS: ContinuationSettings = {
  timeoutMinutes: 30,
  newThreadOnCrossChapterTimeout: true,
};

/**
 * 从设置里读回来的那个分钟数，夹一道。
 *
 * 后端写入侧有 `Field(ge=0)`、读取侧也有兜底了（⑤-3b），**这一道照样要有**：作者的配置文件
 * 是他自己能编辑的一个 JSON，而这一侧拿到什么就照什么算。小数、负数、非数一律退回默认——
 * 不是夹到 0：`0` 在这条规则里是一个**有意义**的设置（「跨章就一定换对话」），把一个坏值
 * 悄悄变成它，等于替作者选了一个他没选过的行为。
 */
export function normalizeTimeoutMinutes(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : DEFAULT_CONTINUATION_SETTINGS.timeoutMinutes;
}

export type AskSituation = {
  /**
   * 此刻在不在**某条具体对话**里。`false` = 在一条还没说过话的新对话里，或者在历史列表上。
   * 判据是 `roundCount > 0 && 视图是正在说的那一条`，不是「钉子有没有值」。
   */
  readonly inThread: boolean;
  /** 这条对话**上一轮**的焦点章；`null` = 那一轮没记下焦点。 */
  readonly lastChapterId: string | null;
  /** 这条对话上一轮是什么时候（ISO 串）；`null` = 不知道。 */
  readonly lastAskedAt: string | null;
  /** 这一问落在哪一章；`null` = 眼下没有焦点章。 */
  readonly chapterId: string | null;
  /** 现在几点。**由调用方给**，这一层不读时钟——不然它就测不动了，也就不可能在别的时刻自己跑起来。 */
  readonly now: Date;
  readonly settings: ContinuationSettings;
};

/**
 * 距上一轮多久（毫秒）；读不出来是 `null`。
 *
 * **不取绝对值**：上一轮的时刻比现在晚（时钟回拨、时区错）时这里是负数，负数 `<` 超时，
 * 于是走「继续」。取绝对值会把一次时钟跳变读成「隔了很久」，凭空给作者开一条新对话。
 *
 * 坏串当「不知道」，和 `relativeTime`（`collabOutcome.ts`）同一个写法：`Number.isNaN`。
 */
function elapsedSince(lastAskedAt: string | null, now: Date): number | null {
  if (lastAskedAt === null) return null;
  const at = new Date(lastAskedAt);
  return Number.isNaN(at.getTime()) ? null : now.getTime() - at.getTime();
}

/**
 * 全部五条分支，外加边界。
 *
 * | # | `inThread` | 上一轮的章 vs 这一问的章 | 距上一轮 | 开关 | 结果 |
 * |---|---|---|---|---|---|
 * | 1 | `false` | — | — | — | `new` |
 * | 2 | `true` | 同章 | — | — | `continue` |
 * | 3 | `true` | 跨章 | **<** 超时 | — | `continue` |
 * | 4 | `true` | 跨章 | ≥ 超时 | 开 | `new` |
 * | 5 | `true` | 跨章 | ≥ 超时 | 关 | `ask` |
 *
 * 边界都写死在下面，逐条有用例：
 *
 * - **恰好等于超时算超时**。作者的话是「小于超时时间……则继续使用本对话」，所以比较是
 *   `elapsed < timeoutMs`；写成 `<=` 就是把「小于」读成「不大于」。
 * - **超时为 0** ⇒ 任何跨章都算超时（`elapsed >= 0` 恒真）。这是个有意义的设置，也正是
 *   后端下限取 `ge=0` 而不是 `ge=1` 的理由。
 * - **判不出来的一律「继续」**（上一轮没有章、这一问没有章、时刻读不出来）：判不出「是不是
 *   另一件事」不该升级成一次打断。
 */
export function continuationFor(situation: AskSituation): AskContinuation {
  const { inThread, lastChapterId, chapterId, lastAskedAt, now, settings } = situation;
  // 规则一：不在任何一条具体对话里（新对话、或者停在历史列表上）——这一句另起一条。
  if (!inThread) return "new";
  // 判不出是不是跨章：当同章，不打断。
  if (lastChapterId === null || chapterId === null) return "continue";
  // 规则二：上一轮就在本章——接着说，**不看隔了多久**。
  if (lastChapterId === chapterId) return "continue";
  const elapsedMs = elapsedSince(lastAskedAt, now);
  // 不知道隔了多久：当没超时。
  if (elapsedMs === null) return "continue";
  // 规则三：跨了章，但还没到超时——还是这一条。
  if (elapsedMs < settings.timeoutMinutes * 60_000) return "continue";
  // 规则四 / 五：跨章又超时——开关说了算。
  return settings.newThreadOnCrossChapterTimeout ? "new" : "ask";
}

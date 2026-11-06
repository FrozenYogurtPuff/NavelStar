import type { ChangeItemView } from "../api/writes";
import type { ChangeApply } from "../changeList";

/**
 * 对一条提议拿的主意。
 *
 * **侧栏那张卡上的按钮和 live 胶囊上的按钮说的是同一件事**（作者 2026-09-23：「顶栏胶囊也会
 * 携带应用、拒绝、基于 xx 修改这种侧边的选项，可以直接在胶囊中进行批阅」），所以两处都走
 * 下面这一个口子，不各写一份。各写一份的下场是：侧栏那一份后来加了「先存一个历史点」，
 * 胶囊那一份没加——在胶囊上点应用，作品照样改了，撤不回来。
 */
export type CardDecision =
  /**
   * `occurrence`：锚点不止一处、作者在卡上指了第几处（「就用这一处」，EXP-BATCH4 P4）——采纳兜底那一道锁照那一处量（`lockOfItem` 的第四格）。
   * 别的「应用」不带。
   */
  | { kind: "adopt"; apply: ChangeApply; occurrence?: number }
  /**
   * 放弃。**点一下就放弃，不带理由**（作者 2026-10-11：「放弃取消可选理由，点击放弃后直接放弃，不再要求填写理由」）。
   * ~~`note`：作者写的那句为什么，空串 = 没写~~——那个框（`RejectNote`，作者 09-23 P2）跟着撤了；已经存下的理由卡上照旧显示。
   */
  | {
      kind: "reject";
      /** 落定那一下回一次成没成（自动模式的替身要知道，`aiDecisions.ts` 的 `rejectForAi`）。卡上、胶囊上都不传，照旧。 */
      onEnd?: (end: AdoptEnd) => void;
    }
  /**
   * 「继续抽卡」（作者 2026-10-11：「改一改」和「在此基础上修改」合并成它）：`text` 是作者写的那句话，可以是空串——空串发
   * `REROLL_DEFAULT`；`lead` 是「使用新版重做」那一句由头。
   */
  | { kind: "revise"; text: string; lead: string }
  | { kind: "undo" }
  /**
   * 「连同它依赖的那几条一起采纳」：「同一处」那一行里接在别人后面、自己单独判成「目标已经找不到」的那一步（它要改的那句话
   * 是前一步写出来的）。`itemIds` 按提议次序，最后一条是它自己。逐条走同一条采纳通路，中途一条不成就停下、说清停在哪一步
   * （`CardHands.adoptTogether`）。卡上那颗按钮和胶囊上的「应用」都是这一个。
   *
   * live 面板的多选「✓」也走它（作者 2026-09-26：「可以多选后进行审核操作」）：`itemIds` 是选中的那几条、按提议次序。
   * 带 `onEnd` 时停下那句话不挂在卡上，交给调的人自己说（面板上那一句），写完 / 停下都回报一次。
   *
   * `onStep`：每写成一条（写进作品、记成已采纳）回报一次**一共写成了几条**——胶囊下面「正在应用 3 / 7」照它走（作者 2026-09-28：
   * 「全部应用按钮，应该在loading动画……时显示进度」）。
   */
  | {
      kind: "adoptTogether";
      itemIds: readonly string[];
      onEnd?: (end: TogetherEnd) => void;
      onStep?: (written: number) => void;
      /**
       * 谁在按：替 AI 按的那只手（`decide_proposals`、全自动替身，`LiveDeckHandle.adopt` 带 `onEnd` 的那一路）是 `"ai"`，别的都是作者。写进作品那一步
       * 要问作者的（挪时间点会让卡的在场区间颠倒，EXP-BATCH3 单 10 · T6），`"ai"` 不问、不替作者确认（合同 `structure-ops.json` 的 `timeMove.aiHand`）。
       * 不给 = 作者。
       */
      by?: AdoptBy;
    };

/** 谁按的「应用」：作者自己，还是替 AI 按的那只手。 */
export type AdoptBy = "author" | "ai";

/**
 * 「一起采纳」走完或停下时交回的那一份。`written` 是真写进作品、记成已采纳的那几条（按次序）；`stop` 是停在
 * `itemIds` 的第几条（从 0 数）、为什么，走完了是 `null`。停下之前写成的不回滚。
 */
/**
 * 「继续抽卡」框里一个字没写、直接按下去时替作者发的那一句（CONTROL 2026-10-11 定，逐字）。照样带 `derivedFromItemId`、照样出新的一版、
 * 并排、采纳一版另一版作废——和写了字的那一下只差这一句话。卡上、胶囊上、多选批量（每一条各发一次）都是这一句。
 */
export const REROLL_DEFAULT = "换一种写法，重新出一版。";

export type TogetherEnd = {
  written: readonly string[];
  /** `code`：停在要作者自己来的那一种上（替 AI 按的那只手，`needs_author`，合同 `no-overwrite.json` 的 `miss.code`）；别的停法不带。 */
  stop: { index: number; why: string; code?: "needs_author" } | null;
};

/**
 * 单条「应用」走完或停下时交回的那一份（`LiveDeckHandle.adopt` 的 `onEnd`）：`ok` = 写进了作品、记成了已采纳；没成时 `why` 是停下那一句
 * （同「一起采纳」停下那一路交出来的 `TogetherEnd.stop.why`，卡上那一句照旧由卡说）。
 */
export type AdoptEnd = { ok: true } | { ok: false; why: string; code?: "needs_author" };

/**
 * 真正去做这几件事的那几只手——面板顶上那一层（`ChangeListPanel` 的 `ItemActions`）持有，
 * 这里只按主意分派。
 */
export type CardHands = {
  adopt: (item: ChangeItemView, apply: ChangeApply, occurrence?: number) => void;
  /** `onEnd`（可选）：落定那一下回一次成没成，同 `adopt` 那一格的 `onEnd`。 */
  discard: (item: ChangeItemView, onEnd?: (end: AdoptEnd) => void) => void;
  /** `null` = 上层没接「继续修改」这条路。 */
  revise: ((item: ChangeItemView, text: string, lead: string) => void) | null;
  undo: (item: ChangeItemView) => void;
  adoptTogether: (
    itemIds: readonly string[],
    onEnd?: (end: TogetherEnd) => void,
    onStep?: (written: number) => void,
    by?: AdoptBy,
  ) => void;
};

/**
 * **批阅一条提议的唯一入口。** 卡上的「应用 / 覆盖应用 / 放弃 / 继续抽卡 / 撤回 / 连同它依赖的那几条一起采纳」和
 * 胶囊上的「应用 / 放弃 / 继续抽卡 / 撤销」都调它。
 *
 * 它薄到只剩一个分派，是故意的：要守的不是这几行，是「两处调的是同一个函数」这件事本身
 * ——判据拿模块探针拦住这一个函数，问两处各调了没有（逐字抄一份的副本拦不住）。
 */
export function decideCard(
  hands: CardHands,
  item: ChangeItemView,
  decision: CardDecision,
): void {
  switch (decision.kind) {
    case "adopt":
      hands.adopt(item, decision.apply, decision.occurrence);
      return;
    case "reject":
      hands.discard(item, decision.onEnd);
      return;
    case "revise":
      hands.revise?.(item, decision.text, decision.lead);
      return;
    case "undo":
      hands.undo(item);
      return;
    case "adoptTogether":
      hands.adoptTogether(decision.itemIds, decision.onEnd, decision.onStep, decision.by);
      return;
  }
}

/**
 * 胶囊上批阅光标停着的那一条要的东西。面板把手上清单里的条目登记上来（`LiveDeckSlot`；卡上那一份
 * 优先，预览开着时 `LiveDeckHost` 兜底登记每一条），胶囊按光标所在的那一条取。
 *
 * 每一只都是一句「调 `decideCard`」：胶囊自己不知道怎么应用、怎么放弃。`null` = 这一条此刻
 * 做不了这件事（有结论了就不能再应用；没采纳也没拒绝、采纳之后又被改过、拒绝之后另一版被采纳了，就撤不回）。
 */
export type LiveDeckHandle = {
  itemId: string;
  /**
   * 这一条是哪一类（`ChangeItemView.kind`）。替 AI 按「应用」的那只手拿它认名单里的类（`adoptRemote.ts`）：那几条后端在工具里自己做了，不再替它按
   * （采纳搬到后端）。早先写下的夹具不带它，就当不在名单里。
   */
  kind?: string;
  /** 面板正等着某一条的结果：这时不许再点第二下。 */
  busy: boolean;
  /**
   * **这一条**按下去到落定之间正在做的那一件：采纳（写进作品、记成已采纳）或者放弃（记成已拒绝）；没在做是 `null`。胶囊 / live 面板
   * 上那一颗按钮照它变成加载态、其余几颗灰掉（作者 2026-09-28：「点击审批按钮应用时，应该有加载动画」）。
   *
   * 和 `busy` 分开：`busy` 是「这个面板手上有一件没完」（不管是哪一条、哪一件），这一格说的是这一条、哪一颗。放弃那一路不占 `busy`
   * （它只发一趟 PATCH、不走采纳链），只在这一格里。
   */
  working: "adopt" | "reject" | null;
  /**
   * 应用这一条。`onEnd`（可选）：落定或停下时回一次 `AdoptEnd`——AI 照作者的话采纳（`decide_proposals`，作者 10-11）要知道成没成、
   * 没成为什么，好报给后端那一次工具调用。胶囊、面板、卡上都不传，照旧。
   */
  adopt: ((onEnd?: (end: AdoptEnd) => void) => void) | null;
  /**
   * 作者在 diff 上改这一条的字还没存上（`proposalEdits.ts`），存上了就能应用：这时 `adopt` 是 `null`（此刻采纳不了，AI 照作者的话采纳也照
   * 这个口径报），胶囊上那颗「应用」照样摆着、灰掉说为什么——不摆的话作者一边打字它一边忽隐忽现，胶囊条上别的按钮跟着挪（CONTROL 10-16）。
   */
  unsaved: boolean;
  /**
   * 锁定（作者 10-21）：这一条动到的东西锁着（`itemLock`）。这时 `adopt` 是 `null`——替 AI 按「应用」的那只手落空（`CANNOT_ADOPT`），
   * 胶囊上那颗「应用」照样摆着、灰掉说「已锁定，解锁后才能应用」，同 `unsaved`。「放弃」照常。
   */
  targetLocked: boolean;
  /**
   * `targetLocked` 时悬停那一句：动到的东西锁着是「已锁定，解锁后才能应用」，只读锁定时是「只读锁定中，换到「允许修改」才能应用」（`ChangeListPanel` 的
   * `lockOfItem`，一处判）。没锁是 `null`。
   */
  lockedTitle: string | null;
  /**
   * 这一条的「应用」就是卡上那颗「覆盖应用」（判成原文已变、照旧给了 `apply`）时是卡上那一句，别的时候 `null`（EXP-BATCH2 单 2 · H1 (c)）。替 AI 按的那只手
   * （`aiDecisions.ts`）看到它就不按，报回去 `needs_author`——作者在提议之后改过这一处，要他自己看过点「覆盖应用」。作者在卡上、胶囊上按照旧。
   * 早先写下的夹具不带它，就当不是。
   */
  needsAuthor?: string | null;
  /** 放弃这一条。`onEnd`（可选）：落定那一下回一次成没成（自动模式的替身放弃，`rejectForAi`）。胶囊、面板、卡上都不传，照旧。 */
  reject: ((onEnd?: (end: AdoptEnd) => void) => void) | null;
  revise: ((text: string) => void) | null;
  undo: (() => void) | null;
  /**
   * 按次序逐条采纳 `itemIds`（live 面板的多选「✓」）：就是「连同它依赖的那几条一起采纳」那一条通路（`adoptTogether`），同一套落定、
   * 重判、冻结规矩，走完 / 停下回报 `onEnd`，每写成一条回报 `onStep`（一共写成了几条）。登记它的那个面板手上有这一段对话的整份
   * 清单，所以随便哪一条的登记都能用。`null` = 那个面板没接这条路。
   */
  adoptTogether:
    | ((itemIds: readonly string[], onEnd: (end: TogetherEnd) => void, onStep?: (written: number) => void) => void)
    | null;
};

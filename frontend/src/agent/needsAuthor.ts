import type { CardCategoryFieldsImpact, ChangeItemView, StoryLineFieldsImpact } from "../api/writes";
import { chainedLock } from "../chainLock";
import { assess, awaitsDecision, type ChangeApply, type ChangeVerdict, type WorkText } from "../changeList";
import { GLOBAL_LOCK_PROPOSAL_TITLE, LOCKED_PROPOSAL_TITLE } from "../lockView";
import { planChains, type PlanChain } from "../planChain";
import { aiDropWhy, dropsAny } from "../settingsDropImpact";
import { needsAuthorWhy } from "../timeMove";
import type { CardDecision } from "./cardDecisions";

/**
 * 替作者按「应用」的那只手（`aiDecisions.ts`：`decide_proposals`、全自动替身）碰上这一条会不会挡下、报 `needs_author`——**一处判**（H1 跟进单
 * order-fe-standin-needs-author）。两处读它：
 * - 全自动替身问下一步之前（`needsAuthorMarks` → `requestAutoStep` 的 `needsAuthor`，合同 `contracts/no-overwrite.json` 的 `autoStep.needsAuthor`）：
 *   三种都带，替身拍板之前就知道这几条要作者自己定，那一步说给作者听。~~只有拍了 adopt、被那只手挡回来，下一步才知道~~。
 * - 面板的 `deckFacts`（`ChangeListPanel.tsx`）→ 登记给那只手的 `LiveDeckHandle.needsAuthor`（那只手看到它就不按、报回去）：**只取原文已变那一种**
 *   （CONTROL 11-07）。另两种那只手照旧按下去、由写的那一步那两道挡，卡上照旧挂「……，这一条没有写进作品、也没有记成已采纳。」。
 *
 * 按 `item + work + 链` 算，**不看卡画没画出来**（协作栏收着、那一轮切到「过程」、合成那一行折着的那几条也算得出）。三种：
 * - 原文已变（EXP-BATCH2 单 2 · H1）：「应用」就是卡上那颗「覆盖应用」——卡上那一句（段号的是 `paragraphDriftNote`，别的是「已经变过 · …」那种 `headline`）；
 * - 挪时间点会让卡的在场区间颠倒（EXP-BATCH3 单 10）：`timeMove.ts` 的 `needsAuthorWhy`，那只手被挡时卡上那一句（按现在的书现算，`WorkText.timeMoveInverts`）；
 * - 改分类的字段表 / 故事线的节点模板会清掉作者填的值（单 11）：`settingsDropImpact.ts` 的 `aiDropWhy`，同上（按现在的书现算的那一份，
 *   `WorkText.settingsDropImpact`；还没问回来、问不到的先不说）。
 *
 * 不是一道闸：真去写的那一下照旧各自挡（颠倒问后端 `TimeMoveHost`、清值问后端 `aiDropRefusal`、名单里的类后端 `adopt._writes`；原文已变是面板那一格）。
 * 这里漏了、过期了，替身拍了 adopt 那只手照样挡，书不会被盖。锁着的（`lockOfItem`）、此刻没有「应用」的（等着前面那几块、前面那一块拒绝了、判不了）不算——那只手报的是另一句。
 * 作者改的字还没存上（面板才知道的 `unsavedEdits`）在面板那一层另判，不在这里。
 */
export function needsAuthorOf(
  item: ChangeItemView,
  work: WorkText,
  chain: PlanChain | undefined,
  verdict: ChangeVerdict = assess(item, work),
): string | null {
  if (!awaitsDecision(item.status)) return null;
  const apply = plainAdoptOf(item, chain, verdict);
  if (apply === null) return null;
  if (lockOfItem(item, work, chain) !== null) return null;
  if (verdict.outcome === "drifted") return verdict.note ?? headline(verdict);
  if (apply.to === "timePointMove") {
    const cards = work.timeMoveInverts?.(apply.id, apply.parentId, apply.afterId) ?? null;
    return cards !== null && cards.length > 0 ? needsAuthorWhy(cards) : null;
  }
  if ((apply.to === "cardCategorySettings" || apply.to === "storyLineSettings") && apply.fields !== undefined) {
    const kind = apply.to === "cardCategorySettings" ? "card_category.settings" : "story_line.settings";
    const impact = dropImpactShape(work.settingsDropImpact?.(kind, apply.id, apply.fields));
    return impact !== null && dropsAny(impact) ? aiDropWhy(impact) : null;
  }
  return null;
}

/** 一条要作者自己定的：哪一条、为什么（合同 `autoStep.needsAuthor.item` 那两格）。 */
export type NeedsAuthorMark = { readonly itemId: string; readonly why: string };

/** 合同 `autoStep.needsAuthor` 的上限：最多几条、`why` 最长几个字（后端照字数量，不是 UTF-16 码元）。 */
export const NEEDS_AUTHOR_MAX_ITEMS = 200;
export const NEEDS_AUTHOR_MAX_WHY = 500;

/**
 * 这条对话这一刻待处理的提议里，那只手会挡下、报 `needs_author` 的那几条（`needsAuthorOf`），按卡的先后。`ordered` 是这条对话的全部条目、
 * 按卡的先后（同面板的 `ordered`：链要整份算，`planChains(ordered, work)`）。超过上限照合同截：前 `NEEDS_AUTHOR_MAX_ITEMS` 条、每句前
 * `NEEDS_AUTHOR_MAX_WHY` 个字。一条都没有回空数组（发请求那一层照合同不带这一格）。
 */
export function needsAuthorMarks(ordered: readonly ChangeItemView[], work: WorkText): NeedsAuthorMark[] {
  const chains = planChains(ordered, work);
  const marks: NeedsAuthorMark[] = [];
  for (const item of ordered) {
    if (marks.length >= NEEDS_AUTHOR_MAX_ITEMS) break;
    const why = needsAuthorOf(item, work, chains.get(item.id));
    if (why !== null) marks.push({ itemId: item.id, why: Array.from(why).slice(0, NEEDS_AUTHOR_MAX_WHY).join("") });
  }
  return marks;
}

/**
 * 这一条此刻按「应用」是不是**照它自己的 `apply` 写一笔**（同卡上那颗「应用」/「覆盖应用」），是就回那一份 `apply`，不是回 `null`：
 * 等着链上前面那几块的（`chainTogetherOf`，那颗是「连同……一起采纳」）、段号链上前面那一块拒绝了的正文提议（`blocked`，卡上红字说为什么）、
 * 判不了的（`missing` / `ambiguous` / `unrecognised`、`drifted` 不给 `apply` 的）都不是。「同一处」里接在别人后面的那一步（`togetherOf`）只在
 * `missing` 时成立，这里本来就回 `null`，不用另看。面板的 `deckFacts` 照它摆「应用」，`needsAuthorOf` 照它判——两处不各写一份。
 */
export function plainAdoptOf(item: ChangeItemView, chain: PlanChain | undefined, verdict: ChangeVerdict): ChangeApply | null {
  if (chainTogetherOf(item, chain, verdict) !== null) return null;
  const blockedText = chain?.of === "blocked" && (item.kind === "text.insert" || item.kind === "text.replace");
  if (blockedText) return null;
  return (verdict.outcome === "ready" || verdict.outcome === "drifted") && verdict.apply !== null ? verdict.apply : null;
}

/** `fields-impact` 回包的那两种形状（`settingsDropImpacts` 存的是原样回包，问不到是 `null`、还没问回来是 `undefined`）。 */
function dropImpactShape(value: unknown): CardCategoryFieldsImpact | StoryLineFieldsImpact | null {
  if (typeof value !== "object" || value === null) return null;
  const one = value as Record<string, unknown>;
  if (!Array.isArray(one.fields) || !Array.isArray(one.options)) return null;
  if (typeof one.cards === "number") return value as CardCategoryFieldsImpact;
  if (typeof one.nodes === "number") return value as StoryLineFieldsImpact;
  return null;
}

/**
 * 一条判定对应的那一句话。**措辞只在这里组装**（写入通路规格 §4.1）。
 *
 * `ready` 的措辞只说到**这一段**：它意味着「这一段可以照原样替换」，不意味着
 * 「这一章没被作者动过」。判定按自然段比，本来就没算过整章——面板替它把话说满，
 * 就是拿一句应用无从知道的事去哄作者。
 *
 * ~~写在 `ChangeListPanel.tsx` 里~~：`needsAuthorOf` 要同一句（H1 跟进单），挪到这里，面板照旧读它。
 */
export function headline(verdict: ChangeVerdict): string {
  switch (verdict.outcome) {
    case "ready":
      // 结构族改的不是「一段」，是一条记录的几个字段——照文本族那句说出去，作者
      // 会去正文里找那一段。两句都只说到它真的做的那件事。
      return verdict.detail.of === "text" ? "这一段可以照原样替换" : "这一条可以照原样应用";
    case "missing":
      // 说得出具体原因的那几种说那一句（时间点落在一个时间点底下，单子 fe-deferred-batch 第 4 条）。
      return verdict.why ?? "目标已经找不到";
    case "ambiguous":
      return "目标不止一处";
    case "drifted":
      // 不给采纳、带着一句理由的那一种（删线时线下有节点、删卷时卷里有章，提议卡 fe-newkinds）：说那一句人话。
      if (verdict.why !== undefined) return verdict.why;
      return verdict.changedField === null
        ? "原文已变"
        : `已经变过 · ${verdict.changedField}`;
    case "unrecognised":
      return "这一条我暂时不认识";
  }
}

/**
 * 挂在待定的新故事线 / 新节点上的那一条（C1 1.2）：它自己对着作者的作品判「找不到」（上级、线还不在书里），链叠得起来，「应用」就是
 * 连同链上那几条一起采纳——次序是链给的拓扑序（线先、上级先、前一个兄弟先），最后是它自己。卡上那颗按钮和胶囊上的「应用」都读这一句。
 *
 * 说段号的正文提议接在同一章前面那一块后面（`planChain.ts` 的段号链，单子 order-be-chained-paragraph-ui）：它对着作者的作品判的是
 * 「原文已变」（`drifted`，段号对着「书 + 前面那几块」算），同样认。
 *
 * ~~写在 `ChangeListPanel.tsx` 里~~：`plainAdoptOf` 要它（H1 跟进单），挪到这里，面板照旧读它。
 */
export function chainTogetherOf(
  item: ChangeItemView,
  chain: PlanChain | undefined,
  verdict: ChangeVerdict,
): Extract<CardDecision, { kind: "adoptTogether" }> | null {
  const waits =
    verdict.outcome === "missing" ||
    verdict.outcome === "unrecognised" ||
    (verdict.outcome === "drifted" && (item.kind === "text.insert" || item.kind === "text.replace"));
  if (chain?.of !== "needs" || !waits) return null;
  return { kind: "adoptTogether", itemIds: [...chain.itemIds, item.id] };
}

/**
 * 锁定（作者 10-21）：这一条此刻能不能应用——不能就回「应用」上悬停那一句，能回 `null`。**两样锁一处判**（卡上、胶囊上、「一次同意」、
 * 「应用选中的 N 条」、替 AI 按的那只手、采纳那一道口子都走这里，不另写一份）：
 * - 它动到的东西锁着（「已锁定，解锁后才能应用」）：认「动到哪几样」用后端同一张表（`itemLock`，`lockTouches.ts`，和 `PROPOSAL_TOUCHES` 对拍）；
 *   正文改动碰到锁着节拍那一截才算，只锁了别的节拍不算。`work.lockState` 缺（夹具）或是 `null`（书里一把锁都没有）就是没锁。排在前面：全局锁定
 *   关掉它照样应用不了，说这一句。
 * - 只读锁定（三个模式里的那一档，作者 10-26；~~全局锁定（只读模式）开关~~，作者 10-21）时（「只读锁定中，换到「允许修改」才能应用」）：每一条都是。
 *
 * 给了 `chain`（段号链上等着前面几块的那一块，`planChain.ts` 的 `needs`）：在叠好的那一份上找它碰到的那几截、换算回书里再量，前面任一块锁着也算锁着
 * （`chainLock.ts`；单子 order-fe-chain-lock-grey）。~~对着此刻的书直接量~~：段号是叠着前面几块数的，量错地方——不相交的节拍错灰、盖住的又不灰。
 * 真去采纳那一道（面板的 `adopt` 里兜底那一句）不给：「连同……」逐条走到它时前面几块已经落下，段号对得上书。
 *
 * ~~写在 `ChangeListPanel.tsx` 里~~：`needsAuthorOf` 要它（锁着的那只手报的是另一句，H1 跟进单），挪到这里，面板照旧读它。
 */
export function lockOfItem(item: ChangeItemView, work: WorkText, chain?: PlanChain, occurrence?: number): string | null {
  const state = work.lockState ?? null;
  // `occurrence`：锚点不止一处、作者指的第几处（EXP-BATCH4 P4）——照那一处量；不给照整张卡量（每一处都锁着才算锁着）。
  if (state !== null && chainedLock(state, item, chain, occurrence) !== null) return LOCKED_PROPOSAL_TITLE;
  if (work.globalLock === true) return GLOBAL_LOCK_PROPOSAL_TITLE;
  return null;
}

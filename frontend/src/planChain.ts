/**
 * 一轮里搭起来的多层计划节点（C1 1.2，共用接口 `spec-c1b-pending-plan.md`）：新节点挂在**这条对话里还待定**的新故事线 / 新节点底下、
 * 排在待定的新节点后面时，它依赖谁、能不能连同那几条一起采纳、依赖的那条拒绝了它该怎么说。
 *
 * ## 只沿三格往上找（口径第 4 条）
 *
 * `plan.node.add` 的 `line_id` / `parent_id` / `after_id` 指到的东西书里没有，就去这份清单里找**铸出那个 id 的那一条**（`story_line.add`
 * / `plan.node.add` 的 payload `id`）。不顺带别的：同一轮里别的新节点、别的线，不在这三格上就不进链。
 *
 * id 是后端在提议那一刻铸的（ULID），一个 id 只认得出铸它的那一条；后端也只放行同一条对话里的引用（口径第 1 条）。所以这里**不按对话
 * 分**——全书那份清单（历史红点）拿来查，查到的也只会是同一条对话里那一条。
 *
 * ## 判定仍然对着作者的作品算
 *
 * 这一层不改 `assess`：一条挂在待定上级底下的新节点，对着作者现在的作品照旧判「目标已经找不到」。这里多做的是**叠一份假想的作品**
 * （依赖的那几条按次序当成已经落下，`overlay`），在那上面把链上每一步、连同它自己再判一遍——每一步都落得下去，才给「连同它依赖的
 * 那几条一起采纳」；哪一步落不下去（落点对不上、线不对），就当没有这条链，照旧是失败。真采纳走 `adoptTogether`，每一步现判、对着
 * 那一刻作者的作品（`ChangeListPanel`），叠出来的这一份只决定「给不给这颗按钮、按什么次序」，和「同一处」那一串同一条规矩。
 *
 * ## 时间点也走这一套（单子 fe-tp-chain）
 *
 * `time.point.add` 的 `after_id` 指到这条对话里待定的新时间点（payload `id`）时，同上：连同排在前面的那几条一起采纳，前一个拒绝了它跟着
 * 失效。**依赖只沿 `after_id` 一格**：时间轴上只有分组能挂下级，新时间点采纳后是时间点，后端不放行 `parent_id` 指到待定的新时间点
 * （CONTROL 10-10 更正，定 A），这里也不认——旧清单里真有那种形状，照旧走自己的判定（「目标已经找不到」）。
 *
 * ## 说段号的正文提议也走这一套
 *
 * 一章分几块写，后一块接在前一块后面：见文件末尾 `paragraphChains`。
 */

import type { ChangeItemView } from "./api/writes";
import {
  assess,
  paragraphTarget,
  paragraphTargetLabel,
  type PlanNodeNow,
  type StoryLineNow,
  type TimePointNow,
  type WorkText,
} from "./changeList";

/**
 * 链上的一步：要先落的那一条（`item`，量锁时要它的 `target`：段号是叠着它前面那几步数的，`chainLock.ts`）、它落下之前的那一份作品（`work`）。
 */
export type ChainStep = { readonly itemId: string; readonly item: ChangeItemView; readonly work: WorkText };

/** 链上这一格是哪一种依赖：所在的线、上级、前一个兄弟。 */
type Field = "line" | "parent" | "after";

export type PlanChain =
  /**
   * 依赖待定的几条、叠起来每一步都落得下去：在它上面点「应用」就是连同这几条一起采纳。
   *
   * `itemIds` 是要先落的那几条，**拓扑序**：故事线先、上级先于下级、前一个兄弟先于后一个（口径第 4 条）；不含它自己。
   * `work` 是这几条都当成落下之后的作品，卡上「改成什么」、live 的绿影拿它画（所属脉络写线名、不是一串 id）。
   * `steps` 是链上每一条落下之前的那一份作品（按 `itemIds` 的次序），live 给它们各画一行绿影要用。
   */
  | { of: "needs"; itemIds: readonly string[]; hint: string; work: WorkText; steps: readonly ChainStep[] }
  /**
   * 依赖的那一条拒绝了（或被替代了、过期了），链上再往下的跟着失效（口径第 5 条），只往下游传、不往上游传（作者 10-10「共进退」）。
   * 采纳不了，卡上说这一句；**状态不自动改**，作者自己拒绝它。
   */
  | {
      of: "blocked";
      why: string;
      /**
       * 只给卡上「改成什么」那一块认名字用：清单上铸出来、书里还没有的线和节点都按提议里那几格摆进去（不管它们待定还是拒绝了），所属
       * 脉络、上级写名字、不写一串 id。**不拿它判能不能采纳**——这一条采纳不了，上面那句话说的就是为什么。
       */
      work: WorkText;
    };

/** 一条依赖：哪一格、指到清单上哪一条。 */
type Ref = { field: Field; item: ChangeItemView };

/**
 * 依赖的那一条不待定了、书里又没有它（三格只查书里没有的，`refsOf`）：怎么说。拒绝 / 替代 / 过期是它从没落下过；记着已采纳、书里却
 * 没有，是落下之后被删了。措辞照卡上状态那一格（作者 09-24：~~已放弃~~ → 已拒绝；CONTROL 10-10 定失效那一句也用「已拒绝」）。
 *
 * **撤回不在这里**：09-23 起撤回是把一条已采纳的提议放回待定（后端 `revert_status`，「撤销后可以再应用」）——撤回之后的 L 就是一条待定的
 * 新故事线，挂在它上面的 A 照常依赖它、在 A 上点应用连 L 一起落（CONTROL 10-10 更正；~~撤回 → 判成落点没了~~）。`reverted` 只剩 09-23
 * 之前写下的旧行，后端当终态（不重开），这里照它说「已撤回」。
 */
const DEAD: Record<Exclude<ChangeItemView["status"], "pending">, string> = {
  rejected: "已拒绝",
  superseded: "已被替代",
  stale: "已过期",
  reverted: "已撤回",
  adopted: "不在了",
};

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function text(source: Record<string, unknown>, key: string): string | null {
  const value = source[key];
  return typeof value === "string" && value !== "" ? value : null;
}

function titleOf(item: ChangeItemView): string {
  return text(record(item.payload), "title") ?? "";
}

/** 这一格说的是哪种关系（「挂在「A」底下」）。`state` 是「待定的」「已拒绝的」这类修饰；没有就空串。 */
function relation(field: Field, title: string, state: string): string {
  switch (field) {
    case "line":
      return `所在的新故事线「${title}」`;
    case "parent":
      return `挂在${state}「${title}」底下`;
    case "after":
      return `排在${state}「${title}」后面`;
  }
}

/**
 * 依赖的那一条不在了：「挂在已拒绝的「B」底下」「所在的新故事线「L」已拒绝」「所在的故事线「L」不在了」「挂在「A」底下，「A」不在了」。
 * 落下过的那条线（采纳后被删了、旧的撤回行）不再叫「新故事线」。
 */
function deadSentence(field: Field, title: string, status: Exclude<ChangeItemView["status"], "pending">): string {
  const dead = DEAD[status];
  if (field === "line") {
    const landedOnce = status === "reverted" || status === "adopted";
    return `所在的${landedOnce ? "" : "新"}故事线「${title}」${dead}`;
  }
  return status === "adopted" ? `${relation(field, title, "")}，「${title}」${dead}` : relation(field, title, `${dead}的`);
}

/** 链上待定的那几条（含撤回之后放回待定的），用的时候按「作者先看见的那一层」说：前一个兄弟、上级、线，挑最近的一格。 */
function hintOf(refs: readonly Ref[]): string {
  for (const field of ["after", "parent", "line"] as const) {
    const ref = refs.find((one) => one.field === field);
    if (ref === undefined) continue;
    return field === "line" ? `${relation("line", titleOf(ref.item), "")}还没采纳` : relation(field, titleOf(ref.item), "待定的");
  }
  return "";
}

/** 假想作品里多出来的那几样：新故事线、新计划节点、新时间点（按 id）。 */
type Shadow = { lines: Map<string, StoryLineNow>; nodes: Map<string, PlanNodeNow>; times: Map<string, TimePointNow> };

function shadow(): Shadow {
  return { lines: new Map(), nodes: new Map(), times: new Map() };
}

function copied(from: Shadow): Shadow {
  return { lines: new Map(from.lines), nodes: new Map(from.nodes), times: new Map(from.times) };
}

/**
 * 依赖的那几条当成已经落下的作品。只盖 `storyLine` / `planNode` / `timePoint` 三张表（新节点、新时间点的落点只问这三张），别的照旧问
 * 作者的作品。
 */
function overlay(work: WorkText, extra: Shadow): WorkText {
  return {
    ...work,
    storyLine: (id) => extra.lines.get(id) ?? work.storyLine(id),
    planNode: (id) => extra.nodes.get(id) ?? work.planNode(id),
    timePoint: (id) => extra.times.get(id) ?? work.timePoint(id),
  };
}

/** 一条新添（故事线 / 节点 / 时间点）在 `work` 上判得成「能照原样应用」，就把它落进假想作品那几张表；判不成回 `false`。 */
function landed(item: ChangeItemView, work: WorkText, extra: Shadow): boolean {
  const verdict = assess(item, work);
  if (verdict.outcome !== "ready" || verdict.apply === null) return false;
  const apply = verdict.apply;
  if (apply.to === "storyLineAdd") {
    // 作用描述、节点模板（C2 B 步）：挂在这条待定新线上的节点，字段值按这条提议里的模板认（同后端「按那条待定线提议里的模板校验」）。
    extra.lines.set(apply.id, {
      id: apply.id,
      title: apply.title,
      color: apply.color,
      afterId: apply.afterId,
      siblings: [],
      nodeCount: 0,
      description: apply.description ?? "",
      fields: apply.fields ?? [],
    });
    return true;
  }
  if (apply.to === "timePointAdd") {
    // 没铸 id 的旧形状认不出谁排在它后面，进不了链（`refsOf` 只认铸出来的 id）。
    if (apply.id === null) return false;
    extra.times.set(apply.id, {
      id: apply.id,
      // 新时间点采纳后一律是时间点（`insertTimeNode("point", …)`）。
      kind: "point",
      title: apply.title,
      description: apply.description,
      parentId: apply.parentId,
      afterId: apply.afterId,
    });
    return true;
  }
  if (apply.to === "planNodeAdd") {
    extra.nodes.set(apply.id, {
      id: apply.id,
      lineId: apply.lineId,
      title: apply.title,
      body: apply.body,
      parentId: apply.parentId,
      afterId: apply.afterId,
      textRefs: [],
      timePointId: null,
      fieldValues: apply.values ?? {},
    });
    return true;
  }
  return false;
}

/** 进链的那几类新添：清单上铸出 id、别的新添能挂在它上面 / 排在它后面的。 */
const CHAINED: ReadonlySet<string> = new Set(["story_line.add", "plan.node.add", "time.point.add"]);
/** 链从哪几类长出来（它自己有依赖）：新计划节点、新时间点。新故事线没有落点依赖（排在书里的线后面）。 */
const DEPENDENT: ReadonlySet<string> = new Set(["plan.node.add", "time.point.add"]);

/**
 * 清单上每一条待定的 `plan.node.add` / `time.point.add` 的链。只有「落点里有一格指到清单上一条新添、而那一条不在书里」的才在表里；别的
 * （落点全在书里、或者指到的东西哪儿都找不到）不在——它们照旧走自己的判定。
 */
export function planChains(items: readonly ChangeItemView[], work: WorkText): ReadonlyMap<string, PlanChain> {
  const minted = new Map<string, ChangeItemView>();
  for (const item of items) {
    if (!CHAINED.has(item.kind)) continue;
    const id = text(record(item.payload), "id");
    if (id !== null && !minted.has(id)) minted.set(id, item);
  }

  /** 这一条的落点里，指到清单上一条新添（书里还没有）的那几格。 */
  const refsOf = (item: ChangeItemView): Ref[] => {
    const target = record(item.target);
    if (item.kind === "time.point.add") {
      // 新时间点只沿 `after_id`：排在一个待定的新时间点后面（见文件头「时间点也走这一套」）。
      const id = text(target, "after_id");
      if (id === null || work.timePoint(id) !== undefined) return [];
      const source = minted.get(id);
      return source === undefined || source.kind !== "time.point.add" ? [] : [{ field: "after", item: source }];
    }
    const found: Ref[] = [];
    for (const [field, key] of [["line", "line_id"], ["parent", "parent_id"], ["after", "after_id"]] as const) {
      const id = text(target, key);
      if (id === null) continue;
      if (field === "line" ? work.storyLine(id) !== undefined : work.planNode(id) !== undefined) continue;
      const source = minted.get(id);
      if (source === undefined) continue;
      if (source.kind !== (field === "line" ? "story_line.add" : "plan.node.add")) continue;
      found.push({ field, item: source });
    }
    return found;
  };

  type Walk = { of: "needs"; itemIds: string[] } | { of: "blocked"; why: string } | null;
  const walked = new Map<string, Walk>();
  /** 往上走一条：要先落的那几条（拓扑序、不含它自己），或者为什么采纳不了。`null` = 它不依赖任何一条待定的新添。 */
  const walk = (item: ChangeItemView, path: ReadonlySet<string>): Walk => {
    const held = walked.get(item.id);
    if (held !== undefined) return held;
    if (path.has(item.id)) return null; // 绕成圈的不认（后端不会给出这种形状），当没有这条链。
    const refs = refsOf(item);
    if (refs.length === 0) {
      walked.set(item.id, null);
      return null;
    }
    const next = new Set(path).add(item.id);
    const order: string[] = [];
    let blocked: string | null = null;
    // 先线、再上级、再前一个兄弟：说「为什么采纳不了」时报最根上的那一格；排次序时上面那几条自然排在前面。
    for (const field of ["line", "parent", "after"] as const) {
      const ref = refs.find((one) => one.field === field);
      if (ref === undefined) continue;
      const title = titleOf(ref.item);
      const status = ref.item.status;
      if (status !== "pending") {
        blocked ??= deadSentence(field, title, status);
        continue;
      }
      const above = DEPENDENT.has(ref.item.kind) ? walk(ref.item, next) : null;
      if (above?.of === "blocked") {
        blocked ??= `${relation(field, title, "")}，「${title}」${above.why}`;
        continue;
      }
      if (above?.of === "needs") order.push(...above.itemIds);
      order.push(ref.item.id);
    }
    const result: Walk =
      blocked !== null ? { of: "blocked", why: blocked } : { of: "needs", itemIds: order.filter((id, at) => order.indexOf(id) === at) };
    walked.set(item.id, result);
    return result;
  };

  const byId = new Map(items.map((item) => [item.id, item]));
  const chains = new Map<string, PlanChain>();
  let named: WorkText | null = null;
  /** 认名字用的那一份（`blocked.work`）：清单上铸出来、书里没有的都摆进去。用到才算。 */
  const namedWork = (): WorkText => {
    if (named !== null) return named;
    const extra = shadow();
    for (const [id, source] of minted) {
      const payload = record(source.payload);
      const target = record(source.target);
      const title = text(payload, "title") ?? "";
      if (source.kind === "story_line.add" && work.storyLine(id) === undefined) {
        extra.lines.set(id, { id, title, color: text(payload, "color") ?? "", afterId: text(target, "after_id"), siblings: [], nodeCount: 0 });
      }
      if (source.kind === "time.point.add" && work.timePoint(id) === undefined) {
        extra.times.set(id, {
          id,
          kind: "point",
          title,
          description: text(payload, "description") ?? "",
          parentId: text(target, "parent_id"),
          afterId: text(target, "after_id"),
        });
      }
      const lineId = text(target, "line_id");
      if (source.kind === "plan.node.add" && lineId !== null && work.planNode(id) === undefined) {
        extra.nodes.set(id, {
          id,
          lineId,
          title,
          body: text(payload, "body") ?? "",
          parentId: text(target, "parent_id"),
          afterId: text(target, "after_id"),
          textRefs: [],
          timePointId: null,
        });
      }
    }
    named = overlay(work, extra);
    return named;
  };
  for (const item of items) {
    if (!DEPENDENT.has(item.kind) || item.status !== "pending") continue;
    const result = walk(item, new Set());
    if (result === null) continue;
    if (result.of === "blocked") {
      chains.set(item.id, { ...result, work: namedWork() });
      continue;
    }
    // 叠一遍：链上每一步、连同它自己，在前面几步都落下之后的作品上判得成「能照原样应用」，才给这条链。
    const extra = shadow();
    const steps: ChainStep[] = [];
    let viable = true;
    for (const id of result.itemIds) {
      const step = byId.get(id);
      const before = overlay(work, copied(extra));
      if (step === undefined || !landed(step, before, extra)) {
        viable = false;
        break;
      }
      steps.push({ itemId: id, item: step, work: before });
    }
    if (!viable) continue;
    const full = overlay(work, extra);
    const own = assess(item, full);
    if (own.outcome !== "ready" || own.apply === null) continue;
    chains.set(item.id, { of: "needs", itemIds: result.itemIds, hint: hintOf(refsOf(item)), work: full, steps });
  }
  for (const [id, chain] of paragraphChains(items, work)) chains.set(id, chain);
  return chains;
}

/*
 * ## 说段号的正文提议也走这一套（单子 order-be-chained-paragraph-ui 第 1 条）
 *
 * 一章分几块写：第二块的段号是对着「书 + 这条对话里排在它前面的待定提议」算的（AI 读正文时后端照先后叠上，`agent_tools._merged_work`）。
 * 第一块还没采纳时，它对着作者的作品判「原文已变」（`head` 对不上或段数不够），可作者什么都没改——它在**等**前面那一块。
 *
 * 认法：排在它前面、同一章、说段号的那几条（待处理的）照先后一条一条判、判得成就落下（同前端采纳那一条路、同后端的叠法），叠完再判它：
 * 照书判不成、叠上就判成 → `needs`（卡上「接在上一步后面」，「连同它依赖的那几条一起采纳」）。还叠不上，再把排在它前面、已经拒绝 / 被替代 /
 * 过期的那几条也叠上试一次：这样才判成 → `blocked`（「接在已拒绝的「在第 6 段后插入」那一条后面」）。都不成的是真漂了，不进表，照旧
 * 「原文已变」。只看同一条对话（传进来的就是一条对话的清单）、只看说段号的那几条：老写法（抄原文当锚点）不进链。
 *
 * 先后：同一轮按 `position`，几轮之间照传进来的先后（卡上的次序可能是 live 排的，`proposalsInCardOrder`；采纳次序要的是提议的先后）。
 */

/** 说段号的正文提议：两类正文、`target` 上恰好一种段号写法（同 `assess` 认的那一路）。 */
function paragraphChapter(item: ChangeItemView): string | null {
  if (item.kind !== "text.insert" && item.kind !== "text.replace") return null;
  const target = record(item.target);
  return paragraphTarget(target) === null ? null : text(target, "chapter_id");
}

/** 这一章换成 `next` 的作品：判定问 `chapters`，拆 / 合那几类问 `manuscript.chapterTexts`，两格一起换。 */
function withChapter(work: WorkText, chapterId: string, next: string): WorkText {
  return {
    ...work,
    chapters: { ...work.chapters, [chapterId]: next },
    manuscript: { ...work.manuscript, chapterTexts: { ...work.manuscript.chapterTexts, [chapterId]: next } },
  };
}

/** 照先后叠：判得成的落下（换成 `apply.text`），判不成的跳过（同作者照先后采纳、那一条不采纳）。交回叠完的作品和落下的那几步。 */
function layered(
  before: readonly ChangeItemView[],
  chapterId: string,
  work: WorkText,
): { work: WorkText; steps: ChainStep[]; landedIds: string[] } {
  let now = work;
  const steps: ChainStep[] = [];
  for (const one of before) {
    const verdict = assess(one, now);
    if (verdict.outcome !== "ready" || verdict.apply === null || verdict.apply.to !== "chapter") continue;
    steps.push({ itemId: one.id, item: one, work: now });
    now = withChapter(now, chapterId, verdict.apply.text);
  }
  return { work: now, steps, landedIds: steps.map((step) => step.itemId) };
}

function landsOn(item: ChangeItemView, work: WorkText): boolean {
  const verdict = assess(item, work);
  return verdict.outcome === "ready" && verdict.apply !== null;
}

function paragraphChains(items: readonly ChangeItemView[], work: WorkText): Map<string, PlanChain> {
  const rounds = new Map<string, ChangeItemView[]>();
  for (const item of items) rounds.set(item.setId, [...(rounds.get(item.setId) ?? []), item]);
  const inOrder = [...rounds.values()].flatMap((round) => [...round].sort((left, right) => left.position - right.position));

  const chains = new Map<string, PlanChain>();
  inOrder.forEach((item, at) => {
    const chapterId = paragraphChapter(item);
    if (chapterId === null || item.status !== "pending" || assess(item, work).outcome !== "drifted") return;
    const before = inOrder.slice(0, at).filter((one) => paragraphChapter(one) === chapterId);

    const pending = layered(before.filter((one) => one.status === "pending"), chapterId, work);
    if (pending.steps.length > 0 && landsOn(item, pending.work)) {
      const hint = pending.steps.length === 1 ? "接在上一步后面" : `接在前 ${pending.steps.length} 步后面`;
      chains.set(item.id, { of: "needs", itemIds: pending.landedIds, hint, work: pending.work, steps: pending.steps });
      return;
    }

    // 落过一次又没了（`adopted`）的那一条书里已经有、或者被删了，不算它没落下。
    const dead = before.filter((one) => one.status !== "pending" && one.status !== "adopted");
    if (dead.length === 0) return;
    const withDead = layered(before.filter((one) => one.status !== "adopted"), chapterId, work);
    if (!landsOn(item, withDead.work)) return;
    const missing = dead.find((one) => withDead.landedIds.includes(one.id));
    if (missing === undefined || missing.status === "pending" || missing.status === "adopted") return;
    const label = paragraphTargetLabel(missing) ?? "前面那一块";
    chains.set(item.id, {
      of: "blocked",
      why: `接在${DEAD[missing.status]}的「${label}」那一条后面：那一条没有落下，这一条的段号对不上，采纳不了`,
      work: withDead.work,
    });
  });
  return chains;
}

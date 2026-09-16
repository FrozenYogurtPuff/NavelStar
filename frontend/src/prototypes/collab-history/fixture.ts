import { useCallback, useState } from "react";
import type { components } from "../../api/schema";
import type { ChangeItemView, ChangeStatus } from "../../api/writes";
import { classifyChatFailure, type ChatFailure } from "../../agent/errors";
import {
  buildRounds,
  parseStoredThread,
  type Round,
  type RoundMessage,
  type RoundMessagePart,
  type StoredThread,
  type ToolTrace,
} from "../../agent/rounds";
import { toolDisplayName } from "../../agent/toolNames";
import {
  basisLines,
  toolSummary,
  type LookupBeatTitle,
  type LookupCardLabel,
  type LookupChapterName,
  type LookupPlanNodeDescendantCount,
  type LookupTimePointTitle,
} from "../../agent/toolSummary";
import { parseThreadList, type ThreadSummary } from "../../agent/transport";
import { work } from "../../fixture";
import { chapterLabel, relationLabel, subtreeOf } from "../../model";

/**
 * 三个原型共用的样例数据。**只有这一份**：A / B / C 画的是同一批脉络、同一批轮次、同一批提议。
 *
 * ## 用的是真类型、走的是真解析
 *
 * 脉络和轮次写成服务端回包的样子（`AgentThread` / `AgentThreadSummary`，`api/schema.ts` 生成的
 * DTO），再过**正式代码里那几个解析函数**：`parseStoredThread`、`parseThreadList`、`buildRounds`。
 * 所以 `Round.tools`、`answer`、`proposedItemId`、`missed` 全是正式代码算出来的，不是这里手填的；
 * 挑中的方向搬进正式界面时，喂给它的就是同一种东西。
 *
 * 书用的是测试那本样例书（`src/fixture.ts` 的 `work`，《巡夜录》），工具摘要里的章名、卡名、
 * 时间点名都从它查。
 *
 * ## 覆盖的情形（BRIEF「fixture 要覆盖的情形」）
 *
 * | 脉络 | 章 | 什么时候 | 里面有什么 |
 * | --- | --- | --- | --- |
 * | `T2` | 第3章 青绫纸 | 今天 | 长轮（3 段思考 + 10 次读工具，8 个读工具全出现，其中 1 次没读到 + 2 条提议：一采纳一拒绝 → 部分采纳）；纯讨论一轮；本次会话里失败的一轮。**当前脉络** |
 * | `T3` | 第3章 青绫纸 | 昨天 | 1 轮，提议建计划节点 → 待你处理 |
 * | `T5` | 第2章 名册 | 昨天 | 空脉络（开了没说话） |
 * | `T4` | 第2章 名册 | 5 天前 | 1 轮，提议改计划节点描述 → 已拒绝 |
 * | `T1` | 第1章 入司 | 6 天前 | **照真实书里 `chapter:c1` 那一轮的形状**：思考→3 读→思考→4 读→长思考→正文→提议改正文→思考→正文；提议已采纳 |
 * | `T6` | 第3章 青绫纸 | 今天 | **约 18 轮的长脉络**（2026-09-14 为 D 的快速跳转导航条加）：问题有长有短，待处理 / 已采纳 / 已拒绝 / 部分采纳 / 只讨论 / 失败都有。D 默认打开它 |
 *
 * 真实那一轮的形状是从 `data/巡夜录.navelstar/collab.sqlite3` **只读**查出来的（段序、工具名和参数、
 * 提议的 target / payload / base），没有向 8000 发请求；文字换成了样例。
 *
 * ## 「部分采纳」是一轮的状态，不是一条的
 *
 * 一条变更条目只有 `pending / adopted / rejected / superseded / stale`，没有「部分」。一轮提议的
 * 几条里有采纳、有拒绝，这一轮才是「部分采纳」——见 `roundOutcome`。
 */

type AgentThreadDto = components["schemas"]["AgentThread"];
type AgentRoundDto = components["schemas"]["AgentRound"];
type AgentSegmentDto = components["schemas"]["AgentSegment"];
type AgentThreadSummaryDto = components["schemas"]["AgentThreadSummary"];

// ---------------------------------------------------------------------------
// 时间
// ---------------------------------------------------------------------------

/** 原型里的「现在」：2026-09-14 15:00（北京）。相对时间都从它算，页面每次打开长得一样。 */
export const PROTO_NOW = "2026-09-14T07:00:00+00:00";
/** 此刻停在哪个时间点——光标在第三章，此刻是「青绫抵司」。工具摘要里的 `at: "now"` 换成它。 */
export const PROTO_NOW_TIME_ID = "t3";

const NOW = new Date(PROTO_NOW);
const DAY = 86_400_000;

function localDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

function daysAgo(iso: string): number {
  return Math.round((localDay(NOW) - localDay(new Date(iso))) / DAY);
}

export type TimeBucket = "今天" | "昨天" | "更早";

export function timeBucket(iso: string): TimeBucket {
  const days = daysAgo(iso);
  return days <= 0 ? "今天" : days === 1 ? "昨天" : "更早";
}

/** 「12 分钟前」「3 小时前」「昨天 21:30」「5 天前」「9月1日」。 */
export function relativeTime(iso: string): string {
  const date = new Date(iso);
  const minutes = Math.round((NOW.getTime() - date.getTime()) / 60_000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const days = daysAgo(iso);
  if (days <= 0) return `${Math.floor(minutes / 60)} 小时前`;
  const hhmm = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  if (days === 1) return `昨天 ${hhmm}`;
  if (days < 7) return `${days} 天前`;
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

// ---------------------------------------------------------------------------
// 查表：工具摘要要的那五个
// ---------------------------------------------------------------------------

/*
 * 正式界面里这五个是 `VariantAWrite.tsx` 组件里的 `useCallback`，import 不出来；这里对着样例书照
 * 同样的口径各写一行（章名走 `chapterLabel`，关系走 `relationLabel`，子节点数走 `subtreeOf`）。
 * **工具摘要本身一个字没抄**——`toolSummary` / `basisLines` / `toolDisplayName` 都是 import 的。
 */
export const lookupChapterName: LookupChapterName = (id) =>
  work.chapters.some((chapter) => chapter.id === id) ? chapterLabel(work, id) : null;

export const lookupBeatTitle: LookupBeatTitle = (id) =>
  work.chapters.flatMap((chapter) => chapter.beats).find((beat) => beat.id === id)?.title ?? null;

export const lookupTimePointTitle: LookupTimePointTitle = (id) =>
  work.timeNodes.find((node) => node.id === id)?.title ?? null;

export const lookupCardLabel: LookupCardLabel = (id) => {
  const concept = work.concepts.find((item) => item.id === id);
  if (concept !== undefined) return { kind: "concept", label: concept.title };
  const relation = work.relations.find((item) => item.id === id);
  if (relation !== undefined) return { kind: "relation", label: relationLabel(work, relation) };
  const node = work.nodes.find((item) => item.id === id);
  if (node !== undefined) return { kind: "plan.node", label: node.title };
  const material = work.materials.find((item) => item.id === id);
  if (material !== undefined) return { kind: "material", label: material.title };
  return null;
};

export const lookupPlanNodeDescendantCount: LookupPlanNodeDescendantCount = (id) => {
  const node = work.nodes.find((item) => item.id === id);
  return node === undefined ? null : subtreeOf(work, node).length - 1;
};

/** 「第3章 青绫纸」。 */
export function chapterName(chapterId: string): string {
  return lookupChapterName(chapterId) ?? "已删除的章";
}

function parsedArgs(tool: ToolTrace): unknown {
  try {
    return JSON.parse(tool.args);
  } catch {
    return null;
  }
}

/**
 * 一次工具调用给作者看的两样：中文名（「读取设定卡」）和人话摘要（「读取设定卡 · 青绫纸」）。
 * 摘要是 `null` 的时候是正式代码认不出这次调用——照正式界面的规矩，只显示中文名，不编一句。
 */
export function toolLine(tool: ToolTrace): { name: string; summary: string | null } {
  return {
    name: toolDisplayName(tool.name),
    summary: toolSummary(
      tool.name,
      parsedArgs(tool),
      lookupChapterName,
      lookupTimePointTitle,
      lookupCardLabel,
      lookupBeatTitle,
      lookupPlanNodeDescendantCount,
      PROTO_NOW_TIME_ID,
    ),
  };
}

/** 这一轮真的读到过的东西（「根据：」那一块的口径，没读到的那次不算）。 */
export function basisOf(round: Round): string[] {
  return basisLines(
    round.tools,
    lookupChapterName,
    lookupTimePointTitle,
    lookupCardLabel,
    lookupBeatTitle,
    lookupPlanNodeDescendantCount,
    PROTO_NOW_TIME_ID,
  );
}

// ---------------------------------------------------------------------------
// 提议
// ---------------------------------------------------------------------------

/** 作者眼里一条提议只有三种样子。`superseded`（被新的顶掉）和 `stale`（原文已变）都算没采纳。 */
export type ProposalState = "pending" | "adopted" | "rejected";
/** 一轮的结果。`none` = 这一轮没提议，只讨论。 */
export type RoundOutcomeState = "none" | "pending" | "adopted" | "rejected" | "partial";

export const PROPOSAL_LABEL: Readonly<Record<ProposalState, string>> = {
  pending: "待你处理",
  adopted: "已采纳",
  rejected: "已拒绝",
};

export const OUTCOME_LABEL: Readonly<Record<RoundOutcomeState, string>> = {
  none: "只讨论",
  pending: "待你处理",
  adopted: "已采纳",
  rejected: "已拒绝",
  partial: "部分采纳",
};

export function proposalState(status: ChangeStatus): ProposalState {
  if (status === "adopted") return "adopted";
  if (status === "pending") return "pending";
  return "rejected";
}

function proposal(
  fields: Pick<ChangeItemView, "id" | "setId" | "position" | "kind" | "rationale" | "status"> & {
    target: ChangeItemView["target"];
    payload: ChangeItemView["payload"];
    base: ChangeItemView["base"];
  },
): ChangeItemView {
  return {
    ...fields,
    variantGroup: `vg-${fields.id}`,
    variantIndex: 0,
    editedByAuthor: false,
  };
}

/** 工具返回里记下的那一条：`{"message": "已记入清单第 N 条", "item": {…}}`，快照里永远是 pending。 */
function recorded(item: ChangeItemView): unknown {
  return { message: `已记入清单第 ${item.position + 1} 条`, item: { ...item, status: "pending" } };
}

// ---------------------------------------------------------------------------
// 造段
// ---------------------------------------------------------------------------

let callSequence = 0;

const think = (text: string): AgentSegmentDto => ({ kind: "thinking", text });
const say = (text: string): AgentSegmentDto => ({ kind: "text", text });

function call(name: string, args: Record<string, unknown>, result: unknown): AgentSegmentDto {
  callSequence += 1;
  return { kind: "tool", name, args, result, callId: `call_${String(callSequence).padStart(3, "0")}` };
}

/** 一轮存下来的样子。`toolCalls` / `assistantText` 照后端的口径从段流派生，不另写。 */
function storedRound(
  id: string,
  createdAt: string,
  userMessage: string,
  contextText: string,
  segments: AgentSegmentDto[],
  focus: Record<string, unknown> = {},
): AgentRoundDto {
  return {
    id,
    createdAt,
    focus,
    userMessage,
    contextText,
    segments,
    toolCalls: segments
      .filter((segment) => segment.kind === "tool")
      .map((segment) => ({ name: segment.name ?? "", args: segment.args ?? null, result: segment.result })),
    assistantText: segments
      .filter((segment) => segment.kind === "text")
      .map((segment) => segment.text ?? "")
      .join(""),
    assistantTextUnavailable: false,
  };
}

function textPart(text: string): RoundMessagePart {
  const part = { type: "text", text };
  return part;
}

const NOW_IS_T1 = { id: "t1", title: "入司夜", order: 2 };
const NOW_IS_T3 = { id: "t3", title: "青绫抵司", order: 5 };

// ---------------------------------------------------------------------------
// T1 · 第1章 入司 · 6 天前 —— 照真实 `chapter:c1` 那一轮的形状
// ---------------------------------------------------------------------------

const T1 = "chapter:c1";
const T1_R1 = "round-c1-1";

const P1 = proposal({
  id: "item-c1-1",
  setId: T1_R1,
  position: 0,
  kind: "text.replace",
  target: { anchor: "沈砚入司的那个晚上没有月亮。", chapter_id: "c1" },
  payload: {
    text:
      "沈砚入司的那个晚上没有月亮。\n\n巡夜司在坊角的旧院里，白日铁锁垂着，入夜才有人。领他进去的是个值夜的老吏，只把案上那盏灯拨亮了些，说：入司先过夜试，三问。不问拳脚，不问来历。\n\n头一问是火。夜漏尽时哪里起火，先报谁。沈砚答：先告左右巡，再告金吾。老吏点头，又问第二句。\n\n第三问问完，老吏把名册推过来：「今夜记你的名。」",
  },
  base: { chapter_id: "c1", exists: true, text: "沈砚入司的那个晚上没有月亮。" },
  rationale:
    "照计划「沈砚入巡夜司」把「夜试」写足：三道试问都落在报火旧例上，来历一笔带过不揭；末句引出「名册」。",
  status: "adopted",
});

const T1_THREAD: AgentThreadDto = {
  threadId: T1,
  focus: { id: "c1", kind: "chapter" },
  rounds: [
    storedRound(
      T1_R1,
      "2026-09-08T11:58:02.760659+00:00",
      "帮我续写",
      "【正在参考】\n- 当前选区：第1章 入司（开篇一句）\n- 计划 · 沈砚入巡夜司\n- 资料 · 唐代巡夜职掌摘录",
      [
        think("作者要续写第一章。先看这一章写到哪了、上下文清单里有什么、此刻在时间轴上的位置。"),
        call("read_chapter", { chapter_id: "c1", paragraph_start: null, paragraph_end: null }, {
          now: NOW_IS_T1,
          found: true,
          chapter: { id: "c1", title: "入司", paragraphs: ["沈砚入司的那个晚上没有月亮。"] },
        }),
        call("read_context_list", { chapter_id: "c1", beat_id: null, selection: null, at: null }, {
          now: { id: null, title: "初始" },
          focus: { chapterId: "c1", beatId: null },
          sections: [{ id: "plan", entries: ["沈砚入巡夜司"] }, { id: "material", entries: ["唐代巡夜职掌摘录"] }],
        }),
        call("read_timeline", { at: null }, {
          now: NOW_IS_T1,
          found: true,
          timeline: [{ id: "t0", title: "三年前" }, { id: "t1", title: "入司夜" }, { id: "t2", title: "名册被点" }],
        }),
        think("这一章只有一句开场。看计划节点，弄清夜试要写到什么程度、哪些事现在不能提。"),
        call("read_plan_node", { title_or_id: "n2" }, { now: NOW_IS_T1, found: true, id: "n2", title: "名册第三十七行" }),
        call("read_plan_node", { title_or_id: "n5" }, { now: NOW_IS_T1, found: true, id: "n5", title: "北衙抄档旧事" }),
        call("read_plan_node", { title_or_id: "n8" }, { now: NOW_IS_T1, found: true, id: "n8", title: "核心诡计 · 青绫辨伪" }),
        call("read_plan_node", { title_or_id: "n1" }, { now: NOW_IS_T1, found: true, id: "n1", title: "沈砚入巡夜司", body: "以夜试入职，不提北衙旧事。" }),
        think(
          "节拍「夜试」占这一章前半，「名册」在后半。计划「沈砚入巡夜司」写死了不提北衙旧事，「北衙抄档旧事」要到第三章以后才露。所以夜试只能考规矩，不能考来历。三道试问都从报火旧例里出：先报谁、文官私第进不进、火灭了记谁的名。人物要克制，答得出来但不多说一个字。结尾让老吏把名册推过来，正好接「名册」那一拍。",
        ),
        say("我先核对了现状：本章只有一句开场，「夜试」还没写；计划写明以夜试入职、不提北衙旧事。下面按这个续写。"),
        call(
          "propose_text_change",
          { chapter_id: "c1", anchored_text: "沈砚入司的那个晚上没有月亮。", new_text: P1.payload.text },
          recorded(P1),
        ),
        think("提议已记入。给作者一段简短说明，提醒它还等着采纳。"),
        say(
          "\n\n已把续写记入变更清单（第 1 条，待你采纳），写足了「夜试」，末句引出「名册」。\n\n这版的处理：\n- 三道试问都落在报火旧例上，不写拳脚；\n- 来历一笔带过，不揭北衙旧事。",
        ),
      ],
    ),
  ],
};

// ---------------------------------------------------------------------------
// T4 · 第2章 名册 · 5 天前 —— 提议被拒
// ---------------------------------------------------------------------------

const T4 = "chapter:c2";
const T4_R1 = "round-c2-1";

const P5 = proposal({
  id: "item-c2-1",
  setId: T4_R1,
  position: 0,
  kind: "plan.node.body",
  target: { node_id: "n7" },
  payload: { description: "只写墨点，不写手；程录事第三章以后才露面。" },
  base: { description: "第三层：只留下痕迹，不给出手的人。" },
  rationale: "程录事到「青绫抵司」才出场，第二章点名会早两章。",
  status: "rejected",
});

const T4_THREAD: AgentThreadDto = {
  threadId: T4,
  focus: { id: "c2", kind: "chapter" },
  rounds: [
    storedRound(
      T4_R1,
      "2026-09-09T13:20:00+00:00",
      "名册第三十七行的墨点，要不要现在就点明是程录事？",
      "【正在参考】\n- 当前选区：第2章 名册\n- 计划 · 墨点是谁点的",
      [
        call("read_setting_card", { title_or_id: "k5" }, {
          found: true,
          id: "k5",
          title: "程录事",
          description: "北衙录事。名册第三十七行的墨点出自他手。",
          existsFrom: "t3",
        }),
        call("read_plan_node", { title_or_id: "n7" }, { found: true, id: "n7", title: "墨点是谁点的" }),
        say(
          "先别点明。程录事到「青绫抵司」才出场，第二章就说出他的名字，会早两章。\n\n我提议把计划节点「墨点是谁点的」的描述改成只留痕迹。",
        ),
        call(
          "propose_description_change",
          { target: { kind: "plan.node", id: "n7" }, description: P5.payload.description },
          recorded(P5),
        ),
      ],
    ),
  ],
};

// ---------------------------------------------------------------------------
// T3 · 第3章 青绫纸（这一章的第一条）· 昨天 —— 待你处理
// ---------------------------------------------------------------------------

const T3 = "chapter:c3";
const T3_R1 = "round-c3-1";

const P4 = proposal({
  id: "item-c3-1",
  setId: T3_R1,
  position: 0,
  kind: "plan.node.add",
  target: { line_id: "l1", parent_id: "n4", after_id: null },
  payload: { id: "n9", title: "火班先到", body: "火班先到，巡夜司后到；沈砚到场时火已压下一半。" },
  base: {},
  rationale: "按报火旧例，火班先到才合理；单独拎出来，第四章好对着写。",
  status: "pending",
});

const T3_THREAD: AgentThreadDto = {
  threadId: T3,
  focus: { id: "c3", kind: "chapter" },
  rounds: [
    storedRound(
      T3_R1,
      "2026-09-13T13:30:00+00:00",
      "南市那场火，火班和巡夜司谁先到比较合理？",
      "【正在参考】\n- 当前选区：第3章 青绫纸 · 南市火光\n- 计划 · 南市放火",
      [
        think("先看计划节点「南市放火」怎么定的，再对一下报火旧例。"),
        call("read_plan_node", { title_or_id: "n4" }, {
          found: true,
          id: "n4",
          title: "南市放火",
          body: "火班先到，巡夜司后到。沈砚必须越界。",
        }),
        call("read_material", { title_or_id: "m1" }, {
          found: true,
          id: "m1",
          title: "唐代巡夜职掌摘录",
          body: "夜漏尽，街使巡行。火起则先告左右巡，再告金吾。",
        }),
        call("read_timeline", { at: "t4" }, { found: true, now: { id: "t4", title: "南市火后", order: 6 } }),
        say(
          "火班先到。按旧例火起先告左右巡、再告金吾，巡夜司是被报过去的，计划里也是这么排的。\n\n我在计划里补了一个节点，把「火班先到」单独拎出来，方便第四章对着写。",
        ),
        call(
          "propose_plan_node_add",
          { title: P4.payload.title, body: P4.payload.body, parent_id: "n4", after_id: null },
          recorded(P4),
        ),
      ],
    ),
  ],
};

// ---------------------------------------------------------------------------
// T2 · 第3章 青绫纸（这一章的第二条）· 今天 —— 当前脉络
// ---------------------------------------------------------------------------

const T2 = "chapter:c3~01K5ZQ8M3N4P5R6S7T8V9W0XYZ";
const T2_R1 = "round-c3b-1";
const T2_R2 = "round-c3b-2";
const T2_CONTEXT =
  "【正在参考】\n- 当前选区：第3章 青绫纸 · 未拆的信\n- 计划 · 青绫私信\n- 设定 · 沈砚（青绫抵司）\n- 资料 · 青绫与笺纸笔记";

const ANCHOR_C3 = "他本不该认得，可三年前他在北衙抄档时摸过同样的一批。";

const P2 = proposal({
  id: "item-c3b-1",
  setId: T2_R1,
  position: 0,
  kind: "text.replace",
  target: { anchor: ANCHOR_C3, chapter_id: "c3" },
  payload: { text: "他本不该认得。可手指一触那层浆色，北衙库房的潮气就回来了。" },
  base: { chapter_id: "c3", exists: true, text: ANCHOR_C3 },
  rationale: "去掉「三年前在北衙抄档」这半句，只写手上的感觉，来历留给后面。",
  status: "adopted",
});

const P3 = proposal({
  id: "item-c3b-2",
  setId: T2_R1,
  position: 1,
  kind: "card.description",
  target: { kind: "concept", id: "k1", at: "t3" },
  payload: { description: "巡夜司夜官。认得这纸，没说从哪儿认得；信还没拆。" },
  base: { description: "巡夜司夜官。已认出青绫纸来自北衙内库，仍未拆信。开始考虑是否越界。" },
  rationale: "设定卡先把答案写死了，和正文的收法对不上。",
  status: "rejected",
});

const T2_THREAD: AgentThreadDto = {
  threadId: T2,
  focus: { id: "c3", kind: "chapter" },
  rounds: [
    storedRound(
      T2_R1,
      "2026-09-14T02:12:00+00:00",
      "这一段沈砚认出青绫纸，写得太像回忆杀了。改克制一点，只写他因纸而记起。",
      T2_CONTEXT,
      [
        think("作者嫌这段像回忆杀。先找全书哪些地方写过青绫纸，别让这里和前后说法打架。"),
        call("search_text", { keyword: "青绫纸" }, {
          found: true,
          hits: [
            { chapterId: "c1", paragraph: 1, excerpt: "沈砚入司的那个晚上没有月亮。" },
            { chapterId: "c3", paragraph: 3, excerpt: "信是用旧年的青绫纸封的。" },
          ],
        }),
        call("read_chapter", { chapter_id: "c3", paragraph_start: 3, paragraph_end: 6 }, {
          now: NOW_IS_T3,
          found: true,
          chapter: { id: "c3", title: "青绫纸", paragraphs: [ANCHOR_C3] },
        }),
        call("read_setting_card", { title_or_id: "k3" }, {
          found: true,
          id: "k3",
          title: "青绫纸",
          description: "北衙内库用纸，浆色难仿。",
        }),
        call("read_setting_card", { title_or_id: "北衙内库" }, { found: false }),
        call("read_card_versions", { title_or_id: "k1", at_ids: ["t0", "t3"] }, {
          found: true,
          id: "k1",
          versions: [
            { at: "t0", description: "巡夜司夜官。三年前曾在北衙抄档，对外从不提起。" },
            { at: "t3", description: "巡夜司夜官。已认出青绫纸来自北衙内库，仍未拆信。" },
          ],
        }),
        think(
          "沈砚在「青绫抵司」这一刻已经认出纸、还没拆信。计划「青绫私信」写的是信只露纸不露字，北衙旧事那条线要到后面才揭。所以这里只能写触觉和气味，不能写抄档的场面。",
        ),
        call("read_plan_node", { title_or_id: "n3" }, { found: true, id: "n3", title: "青绫私信", body: "信只露纸，不露字。沈砚因纸识人。" }),
        call("read_plan_node", { title_or_id: "n5" }, { found: true, id: "n5", title: "北衙抄档旧事", body: "三年前他不该摸到那批青绫纸。" }),
        call("read_material", { title_or_id: "m2" }, {
          found: true,
          id: "m2",
          title: "青绫与笺纸笔记",
          body: "浆色偏青灰，潮后更显。市面仿纸偏白，易辨。",
        }),
        call("read_timeline", { at: "t3" }, { found: true, now: NOW_IS_T3 }),
        call("read_context_list", { chapter_id: "c3", beat_id: "b5", selection: null, at: null }, {
          now: NOW_IS_T3,
          focus: { chapterId: "c3", beatId: "b5" },
          sections: [{ id: "setting", entries: ["沈砚", "青绫纸"] }],
        }),
        think(
          "改法：把「三年前在北衙抄档」整句拿掉，换成手指碰到浆色时的一下迟疑。设定卡里这一刻的描述也收一收，别先把答案写死。",
        ),
        say("原段的问题在「三年前他在北衙抄档时」这半句——它把记忆直接摊开了。我改成只写手上的感觉，来历留给后面。"),
        call(
          "propose_text_change",
          { chapter_id: "c3", anchored_text: ANCHOR_C3, new_text: P2.payload.text },
          recorded(P2),
        ),
        call(
          "propose_description_change",
          { target: { kind: "concept", id: "k1" }, at: "t3", description: P3.payload.description },
          recorded(P3),
        ),
        say("\n\n另外提议把沈砚在「青绫抵司」这一刻的设定描述收一收：只写认得，不写从哪儿认得。两条都在清单里，等你定。"),
      ],
    ),
    storedRound(
      T2_R2,
      "2026-09-14T03:40:00+00:00",
      "第四章要不要马上揭穿信和火是同一只手？",
      T2_CONTEXT,
      [
        say(
          "不建议马上揭穿。前三章的张力就在「读者感觉到、说不出」，第四章说破会提前泄掉。\n\n- 第四章让火先烧起来，沈砚赶到时火班已经在场；\n- 灰里留一角没烧透的青灰色纸边，不解释。\n\n读者会自己连上，第五、六章再让人说出口。",
        ),
      ],
    ),
  ],
};

/**
 * 本次会话里失败的那一轮：作者发出去了，模型报错，一个字没回来。**存不下来**——失败的一轮不进作品包，
 * 只活在这一次打开里——所以它不在上面的 `AgentThreadDto` 里，走的是本次会话那条路（`buildRounds`），
 * 失败那句话由 `classifyChatFailure` 出，和正式界面同一个口径。
 */
const T2_LIVE_FAILED = buildRounds(
  [
    { role: "user", content: [textPart("那就按不揭穿写，先给我列第四章的节拍。")] },
    { role: "assistant", content: [], status: { type: "incomplete" } },
  ] satisfies RoundMessage[],
  [T2_CONTEXT],
).map((round) => ({ ...round, id: "live-c3b-3" }));

const T2_LIVE_FAILURE: ChatFailure = classifyChatFailure(502, {
  error: "model_error",
  detail: "模型服务返回 429：请求太频繁，稍后再试。",
});

// ---------------------------------------------------------------------------
// T6 · 第3章 青绫纸（这一章的第三条）· 今天 —— 约 18 轮的长脉络（D 的快速跳转导航条用）
// ---------------------------------------------------------------------------

/*
 * BRIEF「D · 快速跳转导航条」第 8 条：问题有长有短，混着待处理、已采纳、已拒绝、纯讨论、失败。
 * 17 轮存下来的 + 最后 1 轮本次会话里失败的（失败的存不下来，同 T2）。
 *
 * | 结果 | 轮 |
 * | --- | --- |
 * | 待你处理 | 2、4、6、10、11、12、17 |
 * | 已采纳 | 1、8、13、16 |
 * | 已拒绝 | 3、15 |
 * | 部分采纳 | 5 |
 * | 只讨论 | 7、9、14（7、9 连过程都没有） |
 * | 无响应 | 18 |
 */

const T6 = "chapter:c3~01K60B8Z6Q5R4S3T2V1W0XYZAB";
const T6_CONTEXT =
  "【正在参考】\n- 当前选区：第3章 青绫纸\n- 计划 · 青绫私信、南市放火\n- 设定 · 沈砚、青绫纸";

const pad2 = (n: number) => String(n).padStart(2, "0");
const t6Round = (n: number) => `round-long-${pad2(n)}`;

/** 第 n 轮（从 1 数）什么时候说的：08:05（北京）起，每 21 分钟一轮。 */
function t6At(n: number): string {
  return new Date(Date.UTC(2026, 8, 14, 0, 5 + (n - 1) * 21)).toISOString().replace(".000Z", "+00:00");
}

function t6Text(
  n: number,
  position: number,
  anchor: string,
  text: string,
  rationale: string,
  status: ChangeStatus,
): ChangeItemView {
  return proposal({
    id: `item-long-${pad2(n)}-${position + 1}`,
    setId: t6Round(n),
    position,
    kind: "text.replace",
    target: { anchor, chapter_id: "c3" },
    payload: { text },
    base: { chapter_id: "c3", exists: true, text: anchor },
    rationale,
    status,
  });
}

function proposeText(item: ChangeItemView): AgentSegmentDto {
  return call(
    "propose_text_change",
    { chapter_id: "c3", anchored_text: item.target.anchor, new_text: item.payload.text },
    recorded(item),
  );
}

const readC3 = (from: number, to: number) =>
  call("read_chapter", { chapter_id: "c3", paragraph_start: from, paragraph_end: to }, {
    now: NOW_IS_T3,
    found: true,
    chapter: { id: "c3", title: "青绫纸" },
  });
const readCard = (id: string) => call("read_setting_card", { title_or_id: id }, { found: true, id });
const readNode = (id: string) => call("read_plan_node", { title_or_id: id }, { found: true, id });
const readMaterial = (id: string) => call("read_material", { title_or_id: id }, { found: true, id });
const searchFor = (keyword: string) => call("search_text", { keyword }, { found: true, hits: [] });
const readTimelineAt = (at: string) => call("read_timeline", { at }, { found: true });

const L1 = t6Text(1, 0, "雨停了。", "檐下的水声一滴一滴慢下来，雨停了。", "从声音起，把「停」写成一个被听见的变化。", "adopted");
// 整句换掉：心理独白换成动作，两句一个字都对不上——只有一处改动、既删又增、改掉的远过一半，**该自动
// 改成上下对照**的第二种（CONTROL 2026-09-14：判据二只放过纯追加 / 纯删除，这一种要看得到）。
const L2 = t6Text(
  2,
  0,
  "沈砚心里一遍遍问自己：该不该拆？",
  "他把青绫纸翻过来，又翻回去，指腹压着封口没动。",
  "不写心理独白，用动作让读者读出犹豫。",
  "pending",
);
// 只换一个词：改动卡上**该保持逐字**的那一种（BRIEF「D · 改动卡太碎就改成上下对照」要 fixture 两种都有）。
const L3 = t6Text(3, 0, "伍长应声下去。", "伍长应声退下。", "「退下」比「下去」更像下属对上官。", "rejected");
// 500 多字的重写：长改动（BRIEF「D · 长改动怎么显示」），会进对照。卡默认限高，主按钮「在正文里看」。
const L4 = t6Text(
  4,
  0,
  "雨是后半夜停的。先是檐角的水线断了，接着瓦沟里的水声也稀了下去，一滴，隔很久，又一滴，落在廊下那口积了半缸雨水的石缸里，声音圆而钝，像有人在很远的地方敲一只空碗。巡夜司的廊子很长，从东头的签房一直通到西头的档房，中间隔着七根柱子，每根柱子上挂一盏风灯，灯罩是入秋才新糊的纸，被雨气洇得发软，光也跟着软下来，只照得见柱脚那一小片青砖，再往外就是黑的。院子里的积水映着一点灯影，谁走过去都会把它踩碎，可今夜没有人走过去，签房里的人都睡了，只剩档房还亮着一盏灯。铜铃是在这时候响的。那串铃挂在档房的门楣上，平日里只有风大的时候才动，今夜一丝风也没有，它却自己响了两声，很轻，停一停，又响了一声，像是有人在门里头轻轻碰了它一下。沈砚没有回头。他站在第四根柱子和第五根柱子之间，背对着院子，面朝档房那扇关着的门，手里捏着那封信。信封是青绫纸的，角上已经湿了一块，颜色比别处深。他没有去擦，也没有把它收进袖子里，就那样拿着，好像拿的不是一封信，而是一件迟早要交还给谁的东西。他站的地方正好是两盏灯都照不到的空当，影子落在身后，拖得很长，一直拖到廊沿外面的雨水里。他就这样站了很久，久到石缸里的水声又滴了七八下，久到档房门楣上的铜铃不再响了，久到签房那边换班的伍长咳嗽了一声又走远，他才把信翻过来，看了一眼封口，又翻回去。",
  "雨是后半夜停的。瓦沟里的水声稀下去，一滴，隔很久，又一滴，落进廊下的石缸，像有人在很远的地方敲一只空碗。七盏风灯新糊了纸，被雨气洇得发软，只照得见柱脚那一小片青砖。档房门楣上的铜铃响了两声，停一停，又响了一声——今夜一丝风也没有。沈砚没有回头。他站在两盏灯都照不到的空当里，背对着院子，手里那封信是青绫纸的，角上湿了一块。签房那边换班的伍长咳嗽了一声，又走远了。他把信翻过来，看了一眼封口，又翻回去。",
  "廊下整段收紧：雨声留作底色，铜铃收到一句，站位并进拆信前那一句。",
  "pending",
);
const L5A = t6Text(5, 0, "远处隐约的铜铃声", "远处的铜铃", "铜铃那一段收短，只留声音本身。", "adopted");
// 作者给的反例，一字不差：逐字交错时看不明白，**该自动改成上下对照**的那一种。
const L5B = t6Text(5, 1, "北衙与南衙心照谁都不宣的界限", "两衙之间谁都不提的那条线", "「北衙」第一次出现往后挪，这里先不点名。", "rejected");
const L6 = proposal({
  id: "item-long-06-1",
  setId: t6Round(6),
  position: 0,
  kind: "card.description",
  target: { kind: "concept", id: "k3", at: "t3" },
  payload: { description: "北衙内库用纸，浆色难仿。此刻只露在一封未拆的信上。" },
  base: { description: "一封未拆的信，角已湿。出现在沈砚值夜时。" },
  rationale: "这一刻的描述比正文多走了一步。",
  status: "pending",
});
const L8 = t6Text(8, 0, "火光已经亮了", "南市那头先亮起一片橘红，接着才是锣声", "火先被听见，再被看见，读者和沈砚一起发现。", "adopted");
const L10 = proposal({
  id: "item-long-10-1",
  setId: t6Round(10),
  position: 0,
  kind: "plan.node.body",
  target: { node_id: "n6" },
  payload: { description: "只写到沈砚开口之前。" },
  base: { description: "还没写到。放在结案前夜之后。" },
  rationale: "节点描述把结局写满了。",
  status: "pending",
});
const L11 = t6Text(11, 0, "火班先到", "火班先到，水车轧过青石，一路响到巷口", "火场先被听见。", "pending");
// 大段续写：纯追加、逐字，也是长改动。原文那一段在卡上收成「…未改 N 字…」，只留紧挨着续写的几个字。
const SOUTH_MARKET =
  "南市那头的火是从一家纸铺烧起来的。火班到的时候，铺面已经塌了半边，剩下的半边还在烧，火舌从窗棂里一股一股往外舔，把对街的墙照得通红。围观的人站得很远，有人在喊水，有人在喊邻家的名字，更多的人什么也不喊，只是看。沈砚到的时候，水车刚轧过青石，一路响到巷口。他在巷口停下来，没有再往前走。";
const L12 = t6Text(
  12,
  0,
  SOUTH_MARKET,
  `${SOUTH_MARKET}火是天快亮时才压住的。纸铺只剩一副焦黑的架子，地上的灰积了一寸来厚，风一过就卷起一层，扑在脸上还是热的。沈砚蹲下去，用刀鞘拨开灰堆的边，底下压着一角没有烧透的纸，颜色发青，边上有一道细细的暗纹。他见过这种纹路，就在他袖子里那封信的封口上。他没有把那角纸捡起来，只看了一会儿，又用刀鞘把灰拨回去，盖住了。身后伍长问他看见了什么。他站起来，拍掉衣摆上的灰，说没什么，是纸铺的纸。伍长没有再问。两个人一前一后往巷口走，天边这时才透出一点灰白，谁也没有回头去看那堆灰。`,
  "第三处伏笔放进南市的灰里：一角没烧透的青绫纸。",
  "pending",
);
const L13 = t6Text(13, 0, "「先报火班，再报我。」", "「先报火班，」沈砚说，「再报我。这一句，记档。」", "「记档」让越界有了代价。", "adopted");
const L15 = t6Text(15, 0, "可火光已经亮了。", "可南市那头，火光已经把半条街映红了。", "给结尾一个具体的画面。", "rejected");
const L16 = proposal({
  id: "item-long-16-1",
  setId: t6Round(16),
  position: 0,
  kind: "card.description",
  target: { kind: "concept", id: "k1", at: "t4" },
  payload: { description: "巡夜司夜官。越过了不查私信的界限，已记档。" },
  base: { description: "巡夜司夜官。已认出青绫纸来自北衙内库，仍未拆信。" },
  rationale: "南市火后这一刻，沈砚已经越界。",
  status: "adopted",
});
const L17 = t6Text(
  17,
  0,
  "廊下只剩雨后的滴水和远处隐约的铜铃声。",
  "廊下只剩雨后的滴水。铜铃在很远的地方响了一声，又停了，像有人在等他先开口。",
  "最后一段拉长，把停顿写出来。",
  "pending",
);

const T6_ITEMS: readonly ChangeItemView[] = [L1, L2, L3, L4, L5A, L5B, L6, L8, L10, L11, L12, L13, L15, L16, L17];

const T6_THREAD: AgentThreadDto = {
  threadId: T6,
  focus: { id: "c3", kind: "chapter" },
  rounds: [
    storedRound(t6Round(1), t6At(1), "雨停那一段开头太平了，换个起法？", T6_CONTEXT, [
      think("先看这一拍原文和前后衔接。"),
      readC3(1, 2),
      say("原句只报天气。改成从檐下的水声起，把「停」写成一个被听见的变化。"),
      proposeText(L1),
    ]),
    storedRound(t6Round(2), t6At(2), "沈砚这时候在想什么？我不想写心理独白。", T6_CONTEXT, [
      think("作者不要心理独白。那就只能靠动作和物件让读者读出他在犹豫。"),
      readCard("k1"),
      readC3(2, 3),
      say("把那句心理独白整句换成动作：他把信翻过来又翻回去，没有拆。读者自己会读出犹豫，不必替他说出来。"),
      proposeText(L2),
    ]),
    storedRound(t6Round(3), t6At(3), "伍长那句「报。」改得更像下属一点。", T6_CONTEXT, [
      readC3(5, 6),
      say("只换一个词：「下去」改成「退下」，更像下属。"),
      proposeText(L3),
    ]),
    storedRound(
      t6Round(4),
      t6At(4),
      "我在想第三章的节奏是不是太慢了：从雨停到拆信中间有将近八百字都在写廊下，读者会不会等不及？如果要删，你觉得删哪一段最不伤气氛？",
      T6_CONTEXT,
      [
        searchFor("廊下"),
        readC3(3, 8),
        // 思考正文三种长度之一：**卡在 5 行附近**（约 95 字）。316px 下「过程」页签里一行约 17 字，排出来
        // 刚过 5 行、有展开入口；420px 下一行约 25 字，4 行上下、没有入口——「按实际行数算」就看这一段。
        think(
          "廊下那几段各自在干什么：一段写雨声，一段写铜铃，一段写沈砚站在哪儿。铜铃那段和后面南市的火光有呼应，不能整段删；雨声是这一章的底色，也不能动。能收的只剩沈砚站位那一段，可以并进拆信前那一句。",
        ),
        say(
          "不必删哪一段，把廊下整段收紧就够：\n\n- 雨声那段留着，它是这一章的底色；\n- 铜铃那段收到一句，只留声音；\n- 沈砚站位那段并进拆信前那一句。\n\n这样能省下三百字左右，气氛不断。",
        ),
        proposeText(L4),
      ],
    ),
    storedRound(t6Round(5), t6At(5), "那就把铜铃声那段收短，顺便把「北衙」第一次出现的地方埋得更深。", T6_CONTEXT, [
      readC3(6, 9),
      say("收了铜铃，也把「北衙」往后挪了。"),
      proposeText(L5A),
      proposeText(L5B),
    ]),
    storedRound(t6Round(6), t6At(6), "青绫纸在这一刻的设定描述需要改吗？", T6_CONTEXT, [
      readCard("k3"),
      readTimelineAt("t3"),
      say("这一刻的描述写得比正文多了一步，收一收。"),
      call(
        "propose_description_change",
        { target: { kind: "concept", id: "k3" }, at: "t3", description: L6.payload.description },
        recorded(L6),
      ),
    ]),
    storedRound(t6Round(7), t6At(7), "先不改，往下。", T6_CONTEXT, [
      say("好，接着写南市那一拍。要我先列几个要点吗？"),
    ]),
    storedRound(t6Round(8), t6At(8), "南市火光那一拍，火先从哪儿起？", T6_CONTEXT, [
      readNode("n4"),
      readMaterial("m1"),
      say("火先被听见，再被看见。"),
      proposeText(L8),
    ]),
    storedRound(t6Round(9), t6At(9), "伍长叫什么名字好？", T6_CONTEXT, [
      say("「魏五」。巡夜司里叫排行的多，底层兵更像这样被叫。"),
    ]),
    storedRound(t6Round(10), t6At(10), "「当众揭穿」那个节点的描述写得太满了，收一收。", T6_CONTEXT, [
      readNode("n6"),
      say("「当众揭穿」现在把结局写满了，收成只写到开口之前。"),
      call(
        "propose_description_change",
        { target: { kind: "plan.node", id: "n6" }, description: L10.payload.description },
        recorded(L10),
      ),
    ]),
    storedRound(t6Round(11), t6At(11), "火班到场那几句加一点声音。", T6_CONTEXT, [
      readC3(9, 10),
      say("加了水车和青石的声音。"),
      proposeText(L11),
    ]),
    storedRound(t6Round(12), t6At(12), "信和火是同一只手，这个伏笔现在埋了几处？", T6_CONTEXT, [
      searchFor("青绫"),
      readNode("n8"),
      think("核心诡计要用五次，第三章已经出现两次：信的封纸、廊下那盏灯的灯罩。"),
      readC3(10, 11),
      say("目前埋了两处：\n\n1. 信的封纸；\n2. 廊下灯罩的纸色。\n\n第三处放进南市的灰里：接着火场那一段往下续了一段。"),
      proposeText(L12),
    ]),
    storedRound(t6Round(13), t6At(13), "把沈砚跨过界限那一句写得再狠一点。", T6_CONTEXT, [
      readC3(7, 7),
      say("加一句「记档」，让越界有代价。"),
      proposeText(L13),
    ]),
    storedRound(
      t6Round(14),
      t6At(14),
      "第四章我想换成程录事的视角写一小段，读者会不会因此提前猜到墨点是他点的？如果会，有没有办法只让他出场、不暴露他和名册的关系？",
      T6_CONTEXT,
      [
        // 思考正文三种长度之一：**远超 5 行**（约 320 字）。两种宽度下都有展开入口。短的那种是第 1 轮那句。
        think(
          "先把时间顺序理清楚：程录事这个人到「青绫抵司」才第一次出场，也就是第三章末尾；第四章写的是南市火后，已经在他出场之后，所以换他的视角在时间上没有问题。真正的风险在读者的推理上。第二章那个墨点，读者会一直记着；如果第四章让程录事一出场就和名册、档房、墨迹这些东西沾边，读者会立刻把他和墨点连起来，那么第五章的揭穿就提前泄了。所以要守的是物件，而不是人：他可以出场、可以说话、可以和沈砚打交道，但镜头里不能出现他碰名册，也不能让他对沈砚表现出任何私下的熟悉。他对沈砚的态度写成公事公办，甚至略带轻视，反而能把读者的注意力引开。另外，视角换给他的那一小段最好短，放在火后的混乱里，读者的注意力在火上，不在他身上。",
        ),
        readCard("k5"),
        readTimelineAt("t4"),
        say(
          "可以换。只要守住两条：\n\n- 他出场时手里不碰名册；\n- 他对沈砚的态度写成公事公办，不写认识。\n\n读者会记住这个人，但连不上墨点。",
        ),
      ],
    ),
    storedRound(t6Round(15), t6At(15), "结尾「可火光已经亮了」要不要改成更具体的画面？", T6_CONTEXT, [
      readC3(12, 12),
      say("结尾换成一个具体的画面。"),
      proposeText(L15),
    ]),
    storedRound(t6Round(16), t6At(16), "沈砚在南市火后的设定也同步一下。", T6_CONTEXT, [
      readCard("k1"),
      readTimelineAt("t4"),
      say("南市火后这一刻，沈砚已经越界、记了档，设定跟着改。"),
      call(
        "propose_description_change",
        { target: { kind: "concept", id: "k1" }, at: "t4", description: L16.payload.description },
        recorded(L16),
      ),
    ]),
    storedRound(t6Round(17), t6At(17), "最后一段读起来有点赶，帮我拉长一点。", T6_CONTEXT, [
      readC3(11, 12),
      say("最后一段拉长，把停顿写出来。"),
      proposeText(L17),
    ]),
  ],
};

/** 第 18 轮：本次会话里发的，模型超时，无响应。 */
const T6_LIVE_FAILED = buildRounds(
  [
    { role: "user", content: [textPart("再把这一章整体顺一遍，看看还有哪里不连贯。")] },
    { role: "assistant", content: [], status: { type: "incomplete" } },
  ] satisfies RoundMessage[],
  [T6_CONTEXT],
).map((round) => ({ ...round, id: "live-long-18" }));

const T6_LIVE_FAILURE: ChatFailure = classifyChatFailure(504, {
  error: "model_timeout",
  detail: "模型服务 60 秒内没有回应。",
});

// ---------------------------------------------------------------------------
// T5 · 第2章 名册（这一章的第二条）· 昨天 —— 空脉络
// ---------------------------------------------------------------------------

const T5 = "chapter:c2~01K5ZP2B7C8D9E0F1G2H3J4K5M";

// ---------------------------------------------------------------------------
// 目录与汇总
// ---------------------------------------------------------------------------

/** `GET /agent/threads` 的回包：按 `updatedAt` 倒序（和服务端一样）。 */
const THREAD_LIST_DTO: AgentThreadSummaryDto[] = [
  summaryOf(T6_THREAD, "2026-09-14T00:03:00+00:00"),
  summaryOf(T2_THREAD, "2026-09-14T01:58:00+00:00"),
  summaryOf(T3_THREAD, "2026-09-13T13:28:00+00:00"),
  {
    threadId: T5,
    focus: { id: "c2", kind: "chapter" },
    createdAt: "2026-09-13T01:10:00+00:00",
    updatedAt: "2026-09-13T01:10:00+00:00",
    roundCount: 0,
    firstMessage: null,
  },
  summaryOf(T4_THREAD, "2026-09-09T13:18:00+00:00"),
  summaryOf(T1_THREAD, "2026-09-08T11:56:30+00:00"),
];

function summaryOf(thread: AgentThreadDto, createdAt: string): AgentThreadSummaryDto {
  const last = thread.rounds[thread.rounds.length - 1];
  return {
    threadId: thread.threadId,
    focus: thread.focus,
    createdAt,
    updatedAt: last?.createdAt ?? createdAt,
    roundCount: thread.rounds.length,
    firstMessage: thread.rounds[0]?.userMessage ?? null,
  };
}

/** 一轮，外加正式 `Round` 里没有、但界面要的两样。 */
export type ProtoRound = {
  /** 正式类型：存下来的走 `parseStoredThread`，本次会话的走 `buildRounds`。 */
  readonly round: Round;
  /** 什么时候说的（`AgentRound.createdAt`；`parseStoredThread` 不往 `Round` 上带它，这里另存）。 */
  readonly createdAt: string;
  /** 这一轮失败了（本次会话里的，模型报错）。存下来的轮次永远是 `null`。 */
  readonly failure: ChatFailure | null;
};

export type ProtoThread = {
  /** 目录那一行（`parseThreadList` 认出来的）。 */
  readonly summary: ThreadSummary;
  /** 钉在哪一章。 */
  readonly chapterId: string;
  /** `GET /agent/threads/{id}` 那一份（`parseStoredThread` 认出来的；空脉络是 `absent`）。 */
  readonly stored: StoredThread;
  /** 摊平给界面画的轮次：存下来的在前，本次会话的在后。 */
  readonly rounds: readonly ProtoRound[];
};

const STORED_DTO: Readonly<Record<string, AgentThreadDto>> = {
  [T1]: T1_THREAD,
  [T2]: T2_THREAD,
  [T3]: T3_THREAD,
  [T4]: T4_THREAD,
  [T6]: T6_THREAD,
};

/** 本次会话里发生、存不下来的那几轮（这里只有失败的），接在存下来的后面。 */
const LIVE: Readonly<Record<string, readonly ProtoRound[]>> = {
  [T2]: T2_LIVE_FAILED.map((round) => ({
    round,
    createdAt: "2026-09-14T06:55:00+00:00",
    failure: T2_LIVE_FAILURE,
  })),
  [T6]: T6_LIVE_FAILED.map((round) => ({
    round,
    createdAt: "2026-09-14T06:48:00+00:00",
    failure: T6_LIVE_FAILURE,
  })),
};

function assemble(summary: ThreadSummary): ProtoThread {
  const dto = STORED_DTO[summary.threadId];
  const stored: StoredThread = dto === undefined ? { kind: "absent" } : parseStoredThread(dto);
  const storedRounds: ProtoRound[] =
    stored.kind === "ok" && dto !== undefined
      ? stored.rounds.map((round, index) => ({
          round,
          createdAt: dto.rounds[index]?.createdAt ?? summary.updatedAt,
          failure: null,
        }))
      : [];
  const liveRounds = LIVE[summary.threadId] ?? [];
  return {
    summary,
    chapterId: summary.chapterId ?? "",
    stored,
    rounds: [...storedRounds, ...liveRounds],
  };
}

/** 整本书的协作脉络，目录顺序（最近的在前）。 */
export const PROTO_THREADS: readonly ProtoThread[] = parseThreadList(THREAD_LIST_DTO).map(assemble);

/** 作者此刻正在说的那一条：第三章的第二条（今天）。 */
export const PROTO_CURRENT_THREAD_ID = T2;
/** 光标所在那一章。 */
export const PROTO_CURRENT_CHAPTER_ID = "c3";
/**
 * 那条约 18 轮的长脉络（第三章的第三条）。D 默认打开它，给快速跳转导航条用；A / B / C 仍停在
 * `PROTO_CURRENT_THREAD_ID`，它只是历史里多出来的一行。
 */
export const PROTO_LONG_THREAD_ID = T6;

/** 全书的变更条目（`GET /change-items` 那一份）。 */
export const PROTO_CHANGE_ITEMS: readonly ChangeItemView[] = [P1, P2, P3, P4, P5, ...T6_ITEMS];

export function changeItem(id: string): ChangeItemView | null {
  return PROTO_CHANGE_ITEMS.find((item) => item.id === id) ?? null;
}

export function threadById(threadId: string): ProtoThread | null {
  return PROTO_THREADS.find((thread) => thread.summary.threadId === threadId) ?? null;
}

/** 这一轮提议的那几条，按提议的先后。 */
export function roundProposals(round: Round): ChangeItemView[] {
  return round.tools
    .map((tool) => (tool.proposedItemId === null ? null : changeItem(tool.proposedItemId)))
    .filter((item): item is ChangeItemView => item !== null);
}

/**
 * 一轮的结果：有没有提议、提议的几条落在哪儿。
 *
 * 规矩：一条都没有 → 只讨论；还有一条待处理 → 待你处理；全采纳 → 已采纳；全没采纳 → 已拒绝；
 * 采纳、拒绝都有 → 部分采纳。`stateOf` 默认读条目自己的状态；原型里点了采纳 / 拒绝，传
 * `useProposalStates().stateOf` 进来，结果跟着变。
 */
export function roundOutcome(
  round: Round,
  stateOf: (item: ChangeItemView) => ProposalState = (item) => proposalState(item.status),
): { proposals: ChangeItemView[]; state: RoundOutcomeState } {
  const proposals = roundProposals(round);
  const states = proposals.map(stateOf);
  let state: RoundOutcomeState;
  if (states.length === 0) state = "none";
  else if (states.includes("pending")) state = "pending";
  else if (states.every((one) => one === "adopted")) state = "adopted";
  else if (states.every((one) => one === "rejected")) state = "rejected";
  else state = "partial";
  return { proposals, state };
}

/**
 * 原型里的采纳 / 拒绝：**只改本地状态**，不发请求。每一页一份，刷新就回到 fixture 的样子。
 */
export function useProposalStates(): {
  stateOf: (item: ChangeItemView) => ProposalState;
  setState: (itemId: string, state: ProposalState) => void;
} {
  const [overrides, setOverrides] = useState<Readonly<Record<string, ProposalState>>>({});
  const stateOf = useCallback(
    (item: ChangeItemView) => overrides[item.id] ?? proposalState(item.status),
    [overrides],
  );
  const setState = useCallback(
    (itemId: string, state: ProposalState) =>
      setOverrides((held) => ({ ...held, [itemId]: state })),
    [],
  );
  return { stateOf, setState };
}

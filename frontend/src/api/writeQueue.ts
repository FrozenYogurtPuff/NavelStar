import { useEffect, useRef } from "react";
import { WRITE_DELAY } from "./writeDelay";
import type { WriteFailure, WriteResult } from "./writes";
import { isAscii, serverFailureReason, UNREACHABLE_REASON } from "../failureReason";

/**
 * 全应用**唯一**一条写入链。
 *
 * 规格：`wire-the-writes` 的 `research/write-path-contract.md`（提交 ce867db）。
 * 本文件只实现那份规格里有的东西——第 7 节原话「只建规格里有的东西，别顺手加
 * 功能」。缺了什么先 `ask`，不在这里私自扩。
 *
 * 一条链、一份已确认状态、四个入口。**不是每片一条**（规格第 1 节）：
 *
 *  - 删时间点的回滚跨三片，per-slice 的已确认状态兜不住；
 *  - 正文必须先于变长的节拍范围落库，一条链让这个顺序天然成立；
 *  - 顶栏那颗保存点只能有一个真相来源。
 *
 * 这里不认识任何领域类型。槽知道自己那一片长什么样，变更函数知道改了什么，
 * 链只知道「排队、epoch、防抖、回滚、状态、把失败翻成一句话」。
 */

/** 顶栏那颗点的三档（外加静止）。规格第 5.3 节的状态机。 */
export type WriteStatus = "idle" | "saving" | "saved" | "error";

export type WriteAction = "create" | "update" | "delete" | "reorder" | "move";

/** 失败横条那句话的原料。措辞在本文件一处组装，见 `failureSentence`。 */
export type WriteDescription = {
  /** 作者眼里的那一片：「正文」「节拍」「计划树」「时间轴」「资料」「设定卡」 */
  scope: string;
  /** 这个对象自己的名字，有就给：「第三章」「潜入」「新资料」 */
  subject?: string;
  action: WriteAction;
  /**
   * 这一笔写的是这一项在某个时间点那一刻的哪一格（EXP-BATCH8 单 26 · R6）：设定卡 / 关系卡在某一刻的描述。`name` 是**写那一笔时**那个时间点叫什么
   * （它被删了、接过书以后就从书里没了，横条照这里说），`cell` 是那一格叫什么（「描述」）。时间点不在了（`TIME_POINT_GONE`）时横条和那一块字照它说
   * （`goneWhat`）；别的失败不读它。
   */
  moment?: Moment;
};

/** 见 `WriteDescription.moment`。`name` 空着 = 写那一笔时本地也查不到那个时间点叫什么。 */
export type Moment = { name: string; cell: string };

/**
 * 后端说「这一笔写在的那个时间点不在书里了」的 error 名（EXP-BATCH8 单 26 · R6，be `order-be-card-time-gone`）：设定卡 / 关系卡在某一刻的描述
 * （`PUT /cards/{kind}/{id}/text` 带 `timePointId`）存的时候，那个时间点（不是卡）已经被删了，回 404 带这个名字。卡不在照旧是 `not_found`
 * （两样都不在时后端说卡不在）。~~422 `constraint_violated`~~：和「填错了」分不开，打字那一笔放回合并器一直挂着。
 */
export const TIME_POINT_GONE = "time_point_not_found";

/**
 * 失败之后本地状态怎么办。**默认回滚，`"keep"` 是封装的一个参数，不是绕过封装
 * 的分支**（规格第 5 节）。
 *
 * 判据只有一句：**只有「本地状态本身就是作者亲手打进去的那份劳动」的写入才用
 * `"keep"`**。结构性变更——建、删、移、改属性、重排——一律 `"rollback"`：半个
 * 节点、半棵被删的子树、改了一半的顺序，都比没改更糟。
 *
 * ~~按这条判据全项目只有 `setDraftText` 与 `setBeatRanges` 两处允许 `"keep"`。**卡片一处都没有**：每一个卡片写入都是结构性的。~~
 * 2026-11-03 作者定 D-3（EXP-BATCH2 单 4 · M2）：正文以外那些**打字的格子**（章纲、卷纲、计划节点标题 / 正文、笔记、资料、写作守则、设定描述、各处标题）
 * 也是「作者亲手打进去的那份劳动」，同正文一样 `"keep"`；回滚只留给结构类写入，一格失败不许动别的格（`rollBack` 跳过合并器里还压着 keep 那一种的槽）。
 * 规格 5.1 同一天跟着改了。
 */
export type FailureMode = "rollback" | "keep";

/**
 * 失败之后本地状态**实际**停在哪儿。
 *
 * 前两档就是调用点给的 `mode`。`"landed"` 是第三档，**调用点点不出来**：它只属于
 * 「服务端已经点头、这一笔已经落库，界面这一步才抛出去」的那种收场。分出它来是因为
 * 那时候回滚会让**屏幕比磁盘更旧**，而且那句话得换一句真的——详见 `submit`。
 */
export type LocalOutcome = FailureMode | "landed";

/**
 * 「程序自己抛的」这一档失败的 `kind`。
 *
 * **故意不复用任何一个后端 slug**（`not_found`、`write_busy`、`duplicate_id`… 都是
 * 服务端 `error` 字段里的字）：这一次服务什么都没说，是我们自己的代码抛的。借一个
 * 后端的名字，日后按 kind 分流的人就会把它当成服务端的答复去处理。
 */
export const LOCAL_THROW_KIND = "local_exception";

export type WriteQueueHandlers = {
  /** 每次写入成功后服务端回的 revision。 */
  onRevision: (revision: number) => void;
  /** 顶栏那颗点。 */
  onStatus: (status: WriteStatus) => void;
  /**
   * 失败横条的整句话，已经组装好，直接显示。null 表示把横条收起来。
   *
   * `retryable` 说的是**这一刻链手上还有没有可以重发的东西**——也就是合并器
   * 非空。横条据它决定给不给那颗「重试保存」：`retry()` 发的就是合并器里的
   * 那些，合并器空的时候按下去会静默地什么都不发生，而屏幕上摆着一颗按钮。
   *
   * **不要拿 `outcome` 反推这件事。** 三档没有一档和「有没有东西可发」对得上：
   * `keep` 与 `landed` 都会把项放回合并器（`keepPending`），而 `rollback` 在
   * 别的槽正挂着 keep 失败时合并器同样不会空（见 `rollBack`：它只删 keep 失败
   * 以外的那些）。唯一的判据是 `pending` 本身。收横条时是 `false`。
   */
  onFailure: (message: string | null, retryable: boolean) => void;
  /**
   * 这一页此刻能不能往书里写（EXP-BATCH2 单 4 · H5，作者 11-03 定 D-2）：同一本书在另一个页面里开着，后开的这一页只能看。`false` 时排到的每一笔一个
   * 请求都不发：照回滚那一套把这一页的本地状态放回已确认值（屏幕上打进去的字退回去），算一次失败（`settle` 交回 `false`），**不挂横条、顶栏那颗点
   * 不变红**——那一页顶上那一句已经说了为什么。不给 = 一律能写。
   */
  canSend?: () => boolean;
  /**
   * 打字那一笔（keep）回「找不到」（`not_found`，EXP-BATCH7 单 25 · R5）：它指着的那一样已经不在书里了（AI / 全自动在后端删掉了作者正在打字的那一项，
   * 或者别处删了），这一笔再发多少次都是 404。链把它**扔掉**（不放回合并器、不等重发、不算「还有没存上的」），横条说一次（`goneSentence`），
   * 作者打的字交到这里，由调用方摆出来给作者看一眼、能复制走（`GoneWrite`）。~~放回合并器等重发~~（单 4 M2 带来的）：横条收不掉、关页一直问、
   * 导出 / 导入 / 还原 / 切书全被拦，只有刷新能解开。不给 = 照样扔，字不交出去。
   *
   * 这一笔写在的那个时间点不在了（`TIME_POINT_GONE`，EXP-BATCH8 单 26 · R6）同一套，交出来的那一份带着 `moment`（那一刻叫什么、哪一格）。
   */
  onGone?: (gone: GoneWrite) => void;
  /**
   * 这一笔失败了，可**后端多半已经写了**（BASECHECK F5，`MAYBE_WRITTEN`）：回 200 却读不懂回包（`invalid_response`），或者删的时候两边对的账对不上
   * （`cascade_mismatch`，对账在后端写完以后才做）。链照旧回滚、照旧说没存上；回滚完叫这里，调用方去接一次书，已确认值和屏幕才跟上书里真实的样子——
   * 不接的话这几格的已确认值一直是写之前那一份，作者下一笔保存就弹「内容已过时」。不给 = 不管（同改之前）。
   */
  onMaybeWritten?: (failure: WriteFailure) => void;
  /** 扣着等作者选的那几格变了（多了一格、作者在那一格又打了字、选完了一格，BASECHECK）。给横条和原地那一行画。 */
  onConflicts?: (conflicts: Conflict[]) => void;
};

/** 回不回滚都说「没存上」、可后端多半已经写了的那几种失败（见 `WriteQueueHandlers.onMaybeWritten`）。 */
export const MAYBE_WRITTEN: ReadonlySet<string> = new Set(["invalid_response", "cascade_mismatch"]);

/**
 * 扔掉的那一笔里作者打的字（`WriteQueueHandlers.onGone`）。`key` 是合并器里那一项的键（同一格又扔一次就换成新的那一份），`label` 是横条上说它的那个名字
 * （「计划树「青绫私信」」），`text` 是那一笔要写进去的字（`typedTextOf`）。
 */
export type GoneWrite = {
  key: string;
  label: string;
  text: string;
  /**
   * 不在书里的不是这一项自己，是这一笔写在的那个时间点（EXP-BATCH8 单 26 · R6，`TIME_POINT_GONE`）：那一刻叫什么、哪一格（`WriteDescription.moment`）。
   * 不给 = 这一项自己不在了（单 25，`not_found`）。
   */
  moment?: Moment;
};

/**
 * 那一笔为什么没地方存了——横条（`goneSentence`）和那一块字（`HeldGoneNotices`）共用的那半句。这一项自己不在了：「计划树「青绫私信」已经不在书里了」；
 * 这一笔写在的那个时间点不在了（卡还在）：「设定卡「沈砚」在「青绫抵司」那一刻的描述没地方存了：「青绫抵司」这个时间点已经不在书里了」——说的是时间点，
 * ~~「设定卡「沈砚」已经不在书里了」~~（卡还在，作者回去一看卡好好的）。
 */
export function goneWhat({ label, moment }: Pick<GoneWrite, "label" | "moment">): string {
  if (moment === undefined) return `${label}已经不在书里了`;
  return moment.name === ""
    ? `${label}那一刻的${moment.cell}没地方存了：那个时间点已经不在书里了`
    : `${label}在「${moment.name}」那一刻的${moment.cell}没地方存了：「${moment.name}」这个时间点已经不在书里了`;
}

/**
 * 合并器里那一笔要写进去的字，给作者看的那一份（`GoneWrite.text`）。打字那几格的请求体都是「几格字」：`{body}`、`{description}`、`{title, body}`、
 * `{timePointId, text}`、`{aliases: [...]}`……这里不按哪一格认，取请求体里**字符串那几格**（别名那种字符串数组用「、」接起来），跳过 id 那几格
 * （`id`、`…Id`：`timePointId` 是时刻的 id，不是作者打的字），空的不要，几格之间空一行。不是对象、也不是字符串的交回空串。
 */
export function typedTextOf(merged: unknown): string {
  if (typeof merged === "string") return merged;
  if (merged === null || typeof merged !== "object" || Array.isArray(merged)) return "";
  return Object.entries(merged as Record<string, unknown>)
    .filter(([key]) => key !== "id" && !key.endsWith("Id"))
    .flatMap(([, value]) => {
      if (typeof value === "string") return [value];
      if (Array.isArray(value) && value.every((one) => typeof one === "string")) return [value.join("、")];
      return [];
    })
    .filter((text) => text.trim() !== "")
    .join("\n\n");
}

/**
 * 后端说「这一格在你编辑期间已被其他地方修改」的 error 名（BASECHECK，合同 `contracts/base-check.json`）：这一笔带的底稿（`base`）和库里存着的对不上，
 * 一个字没写；回包 `current` 是那几格库里现在的值。
 */
export const BASE_CHANGED = "base_changed";

/** 一笔保存的底稿 / 库里现在那几格：键是请求体里那几格的名字，值同请求体里那一格的形状（合同 `endpoints[*].base`）。 */
export type BaseCells = Record<string, unknown>;

/**
 * 一笔整格保存要不要带底稿、撞上了怎么办（BASECHECK）。给了就带：发出去那一刻按 `base` 从已确认值里取这一格改之前那一份，放进请求体的 `base`；
 * 后端回 409 `base_changed` 时链**不重发、不回滚**：那一格的已确认值换成回包里库里现在那一份（`adopt`），作者打的字留在屏幕上，扣在链手里等作者选
 * （`WriteQueue.conflicts`）——〔保留我的修改〕拿新的底稿再存一次，〔改用最新内容〕丢掉没存的、屏幕上换成库里那一份（`show`）。没选之前这一格接着打字
 * 也不发。
 */
export type BaseCheck<T, M> = {
  /** 这一格叫什么（原地那一行认它：`chapterText:c3`、`chapterOutline:c3`、`cardText:concept:k1:`……）。同一格两笔（打字那一笔、`:once` 那一笔）同一个。 */
  cell: string;
  /** 横条上怎么说这一格（「「第三章」的章纲」）。 */
  label: string;
  /** 这一笔的底稿：已确认值里这几格（请求体 `base` 的形状）。 */
  base: (confirmed: T, merged: M) => BaseCells;
  /** 回包 `current`（库里现在那几格）落进已确认值。纯函数。 */
  adopt: (confirmed: T, current: BaseCells) => T;
  /** 〔改用最新内容〕：屏幕上这一格换成库里那一份（已确认值这时已经是它了）。 */
  show: (current: BaseCells) => void;
  /**
   * 这一笔存上了（只在后端点头之后调）。给「已确认值不在槽里」的那几格用（设定卡分类的名字 / 模板 / 说明，`session.tsx` 的 `confirmedCategoriesRef`）：
   * 槽的 `confirm` 是纯函数、回滚时也会拿来套，不能在里面推进槽外的东西。
   */
  saved?: (merged: M) => void;
};

/** 扣在链手里、等作者选的那一格（`WriteQueue.conflicts`）。`key` 拿去调 `keepMine` / `takeLatest`；`mine` 是作者打的那一份字（`typedTextOf`）。 */
export type Conflict = {
  key: string;
  cell: string;
  label: string;
  mine: string;
  current: BaseCells;
};

/** 一片的登记：它当下长什么样、怎么放回去、载入时是什么。 */
export type SlotSpec<T> = {
  /**
   * 这一片当下的本地状态。**读 ref，不读 state**——同一 tick 里可能已经改过
   * 好几次。
   *
   * 规格第 2.2 节要求 `register` 收这个字段。本文件的机制目前没有调用它：
   * 已确认值从 `initial` 起步、由 `confirm` 推进，回滚用的是已确认值而不是
   * 当下值。**保留字段而不是删掉**，因为改签名会让 `wire-the-writes` 收编
   * 资料时对不上，而那正是这份规格要避免的分叉。已上报。
   */
  read: () => T;
  /** 回滚：把本地状态放回给定的已确认值。**这是这一片唯一写回滚代码的地方。** */
  restore: (confirmed: T) => void;
  /** 载入时包里的样子。 */
  initial: T;
  /**
   * 这一片的变更函数**接上链了吗**。默认 `true`；只有还没接的槽传 `false`。
   *
   * 一个槽的已确认值是靠它自己的写入推进的。**没接上链的片，已确认值会永远停在
   * 载入那一刻**——本地怎么改都不会推进它。这样的槽如果参与回滚，一次毫不相干的
   * 写入失败（比如资料没存住）就会把作者在这一片上的改动整片打回载入时的样子。
   *
   * 所以 `live: false` 的槽**不参与别人触发的回滚**，而且**根本发不出写入**：
   * `register` 给它的返回类型里没有 `write` / `patch` / `commit`。接上第一个变更
   * 函数的那一波把这里改成 `true` —— 不改就编译不过，忘不掉。
   */
  live?: boolean;
};

export type SlotWriteJob<T> = {
  /** `base`：给了 `baseCheck` 才有，发出去那一刻照已确认值取的这一笔的底稿，原样放进请求体。 */
  send: (base?: BaseCells) => Promise<WriteResult>;
  /**
   * 「改一格 / 换位置 / 排顺序 / 换开关」那几种要主动开（NOWRITE 返工 2）：轮到它时 `confirm` 套出新的一份、照值比和已确认值一样（拖到原处、选回原来那一个），
   * 就不发——同打字那一路（`SlotPatchJob.noChange`）。钉着底稿、这一槽压着 keep 失败、刚碰上「后端多半已经写了」（`maybeWritten`）照发。判在轮到它那一刻：前一笔把 A
   * 挪到 B 还在路上、这一笔又挪回 A，已确认值那时已经是 B，照发。不发也照常收场（`settled` 照调）。**默认不开**：新建、删除、复原、拆合那几种一定改了书，
   * `confirm` 里带副作用的也不许开（它会在判的时候多跑一遍）。
   */
  unlessUnchanged?: boolean;
  /** 带底稿（BASECHECK，见 `BaseCheck`）。不给 = 不带。 */
  baseCheck?: BaseCheck<T, undefined>;
  /** 只有服务端点头后才跑。**纯函数，不许在里面 setState。** */
  confirm: (held: T) => T;
  describe: WriteDescription;
  /** `write` 不接受 `"keep"`，见 `slotWrite` 里的抛错。 */
  failureMode?: FailureMode;
  /** 同 `QueueWriteJob.settled`：四种收场都会调（`session.tsx` 分类清单那几样写入数「还有几笔没落定」）。 */
  settled?: () => void;
  /**
   * 同 `QueueWriteJob.answered`：这一种失败调用方自己向作者交代过了（换字段表会清掉值、作者在框上点了取消，EXP-BATCH4 P2）——照样回滚、算一次失败，
   * 不挂横条。不给 = 一律照常。
   */
  answered?: (failure: WriteFailure) => boolean;
};

export type SlotPatchJob<T, M> = {
  /** 同 key 的编辑互相合并。 */
  key: string;
  merge: (previous: M | undefined) => M;
  /** `base`：同 `SlotWriteJob.send`。 */
  send: (merged: M, base?: BaseCells) => Promise<WriteResult>;
  /** 带底稿（BASECHECK，见 `BaseCheck`）。不给 = 不带。 */
  baseCheck?: BaseCheck<T, M>;
  confirm: (held: T, merged: M) => T;
  /**
   * 这一笔套上去等于什么都没改（NOWRITE）：那就不发。不给 = 拿 `confirm` 套一遍：交回新的一份、照值比和已确认值一样（`sameValue`）才算没改；原样交回
   * 同一个引用的（这一格的已确认值不在槽里）判不了，照发。`confirm` 会顺手换别的格（笔记的最后修改时间）、照值比永远不一样的，自己给。
   */
  noChange?: (held: T, merged: M) => boolean;
  describe: WriteDescription;
  failureMode?: FailureMode;
};

export type Slot<T> = {
  /** 立刻发一次：新建 / 删除 / 改属性这类。 */
  write: (job: SlotWriteJob<T>) => void;
  /** 打字类：按 key 合并 + 防抖，静止后一起发。 */
  patch: <M>(job: SlotPatchJob<T, M>) => void;
  /** 多片写入时，在 `confirm` 里自己推进这一槽的已确认值。 */
  commit: (next: T) => void;
  /**
   * 同 `commit`，但**拿着现在的已确认值改其中一格**。
   *
   * 给「整章落地」用（`session.tsx` 的 `landChapterRows`，提议卡 S6 修）：服务端把一章整个换掉之后，
   * 这一章在已确认值里那一格要换成回包那一份，**别的章那几格一格不许动**。`commit` 做不到——调用方
   * 手上没有已确认值，只能拿本地状态整份拼一个递进去，而本地状态里别的章可能压着还没发出去的字，
   * 拼进去就等于替那几个字打了「已经进包」的包票，下一次回滚照着它放，那几个字就不会重发。
   */
  amend: (change: (confirmed: T) => T) => void;
  /**
   * 后端写了书、读回来的那一份换上来（`session.tsx` 的 `landRemote`，BASECHECK）：同 `commit`，交回换之前那一份；另外替还没发出去的那几笔**钉住底稿**——
   * 这一格换上来的和原来的不一样、作者手上又有一笔排着没发，那一笔就还带原来那一份当底稿，到后端撞上 409，交给作者选。不钉的话，它带着后端刚写的
   * 那一份当底稿发出去，正好照收，把后端刚写的盖掉（采纳设计 4.2 第 4 步那一种）。
   */
  rebase: (next: T) => T;
};

/**
 * 已经登记、但这一片还没有任何写入路径的槽。
 *
 * 它只做一件事：**从载入那一刻起就持有这一片的已确认值与放回它的办法**。没有
 * `write` / `patch` / `commit`——一个发不出写入的槽拿着这些方法，只会让人以为
 * 这一片已经接上了。
 */
export type ReservedSlot = {
  readonly reserved: true;
};

export type QueueWriteJob = {
  send: () => Promise<WriteResult>;
  /**
   * 「换位置」那几种动几槽的要主动开（NOWRITE 返工 2，同 `SlotWriteJob.unlessUnchanged`）：轮到它时交回 `true`（照各槽的已确认值算，这一笔放上去什么都不变）就不发。
   * 哪一槽压着 keep 失败、刚碰上「后端多半已经写了」照发（那时已确认值不可信）。不发也照常收场（`settled` 照调）。不给 = 照发。
   */
  unchanged?: () => boolean;
  /** 多槽形式：无参，自己在里面 `slot.commit(...)`。 */
  confirm: () => void;
  describe: WriteDescription;
  /**
   * 这一笔**落定了**——不管是成了、失败回滚了、抛了，还是排到它时 epoch 已经对不上、根本没发。
   *
   * 给「请求在路上时要把一样东西按住、落定再放开」的调用方用（`session.tsx` 拆章那一路冻结参与的章）。只挂在
   * `confirm` 上放不开：失败不跑 `confirm`；只在 `send` 里放也不够：epoch 对不上时 `send` 压根不跑，按住的东西就
   * 一辈子放不开。所以它在 `submit` 的 `finally` 里调，那是四种收场唯一的汇合处。
   */
  settled?: () => void;
  /**
   * 这一种失败**调用方自己向作者交代**（挪时间点碰上「会颠倒」那一种 409：再弹一次确认框，EXP-BATCH3 单 10 · T6）：照样回滚、照样算一次
   * 失败（`settle` 交回 `false`，采纳那条路不记已采纳），但**不挂横条、顶栏那颗点不变红**——那一句由确认框说，横条再说一遍「没存上」是两处
   * 说法不一，而且书本来就没动（后端拒的时候一个字没写）。回 `false` 照常那一套。不给 = 一律照常。
   */
  answered?: (failure: WriteFailure) => boolean;
};

export type WriteQueue = {
  /**
   * 传 `live: false` 拿到的是 `ReservedSlot`——占着已确认值，但发不出写入，也不
   * 参与别人的回滚。理由见 `SlotSpec.live`。
   */
  register: {
    <T>(spec: SlotSpec<T> & { live: false }): ReservedSlot;
    <T>(spec: SlotSpec<T>): Slot<T>;
  };
  /** 一次写入动到多片时用这个。失败时**所有槽一起回滚**。 */
  write: (job: QueueWriteJob) => void;
  /** 把等在防抖里的全部立刻发出去。 */
  flush: () => void;
  /**
   * **推出去，并且等它落定。** 和 `flush()` 一样先把等在防抖里的全部立刻发出去，再交回一个承诺：
   * 调用这一刻链上挂着的那几笔（刚推出去的，加上还在飞的）全部落定时兑现。兑现值说的是这几笔有没有
   * 全部进包——期间**一次失败都没有**、而且**没有哪一槽还压着 keep 失败**，才是 `true`。承诺不会
   * reject：链本身不 reject（见 `submit` 的 `catch`）。
   *
   * 等的途中世界换过（`resetConfirmed`：还原、换回、导入之后重读）也是 `false`：在途的那几笔作废了、排着的不会再发，一笔都说
   * 不上「进了包」（fe-frozen2 C）。
   *
   * **没东西可等时同步交回 `null`**：合并器是空的、链上没有在飞的、也没有哪一槽压着 keep 失败——
   * 屏幕上的每一个字都已经在包里了。这时候不许凭空多等一拍。
   *
   * 给「要知道那几笔落没落盘」的调用点用：发起协作之前（`CollabThread` 的 `onFlushWrites`，145-FE）；提议卡的采纳、撤回
   * （`ChangeListPanel` 的 `settleWork`，fe-writeq——从前那一处看 `saveStatus` 先见 `saving` 再见落定，回包抢在渲染前面时
   * 永远等不到）。
   * **`flush()` 的签名没改**：它的调用点有的在失焦里、有的在测试的 `act(() => …)` 里，交回一个承诺
   * 在那里反而改了语义（`act` 拿到承诺就当成异步那一种），而它们想说的本来就是「我写完了」，不等。
   */
  settle: () => Promise<boolean> | null;
  /**
   * 这一刻还有没进包的东西没有（EXP-BATCH2 单 4 · M1：关页 / 刷新之前问一声）：合并器里有、链上有在飞的、或者有哪一槽压着 keep 失败。同 `settle` 判
   * 「没东西可等」的那三样，只是不发、不等。
   */
  unsaved: () => boolean;
  /**
   * 把 keep 状态下待发的那些立刻发出去（横条上〔重试保存〕调它）。
   *
   * 与 `flush()` 实现是同一条路径，**但导出两个名字**：调用点想说的是两件事
   * （规格第 5.2 节第 3 条）。失焦时说的是「我写完了」，重试时说的是「刚才
   * 那次没成，再来一次」。
   */
  retry: () => void;
  /**
   * 包被整个换掉了——把链手里一切还指着**换掉之前那个包**的东西作废。
   * **一个请求都不发。**
   *
   * 来源是全局历史版本的「还原」（`the-agent-proposes`）：它整体替换
   * `work.sqlite3`。还原之后，链手里的已确认状态属于**还原前的世界**，而回滚是
   * 「把本地状态放回已确认值」——下一次写入失败就会把还原前的内容写回屏幕，
   * 静默覆盖作者刚还原的东西。四片全部接上链之后，这个洞的爆炸半径是整部作品。
   *
   * 调用顺序是**先 `resetConfirmed()`，再逐槽 `commit` 新值**：这个函数只负责
   * 拆掉旧世界的引线，新世界的已确认值由调用方给（它才知道新包长什么样）。
   *
   * 四件一起做，**缺一不可**——每一件各自堵一条把旧世界带回来的路：
   *
   * | 做什么 | 不做会怎样 |
   * | --- | --- |
   * | `epoch += 1` | 还在飞的那一笔回来时 `confirm` 照跑，把一份从旧包算出来的值推进成「新包的已确认值」，下一次失败就照着它回滚 |
   * | 清合并器 | 压在防抖里的补丁到点自己发出去，把旧包的内容**写进新包的磁盘** |
   * | 清 `keepFailed` | 顶着旧世界那次 keep 失败的槽从此不参与任何回滚，它和磁盘的距离再也收不回来 |
   * | 收起失败的痕迹 | 横条还挂着一句讲旧包的话，顶栏那颗点还红着——而新包刚从磁盘读出来，一个字都没未保存 |
   */
  resetConfirmed: () => void;
  /**
   * 一整批换已确认值之前叫它（`session.tsx` 的 `landRemote`，BASECHECK）：先把每一笔还没发出去的底稿记一遍，交回的那个函数在这一批换完以后叫——
   * 底稿变了的那几笔钉住换之前那一份（同 `Slot.rebase`，只是跨槽：章纲的底稿要看纲目那一层，没有再看章那一行，两槽先后换，单看一槽看不出变没变）。
   */
  snapshotBases: () => () => void;
  /** 撞上 409 `base_changed`、扣在链手里等作者选的那几格（BASECHECK）。 */
  conflicts: () => Conflict[];
  /** 〔保留我的修改〕：拿库里现在那一份当新的底稿，把作者那一份再存一次（又撞上就再扣一次）。 */
  keepMine: (key: string) => void;
  /** 〔改用最新内容〕：丢掉作者没存的那一份，屏幕上那一格换成库里那一份。 */
  takeLatest: (key: string) => void;
};

/**
 * 两份已确认值一不一样（`flushPending` 判「这一笔什么都没改」用）：照值比，同一个引用直接算一样。槽里放的是普通的对象、数组、字符串、数字（从 JSON 来、
 * 由 `confirm` 拼出来），`confirm` 只换改到的那一格、别的照旧引用，比起来只真比改到的那一格。
 */
export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const other = b as unknown[];
    return a.length === other.length && a.every((one, index) => sameValue(one, other[index]));
  }
  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
  const left = Object.keys(a);
  const right = b as Record<string, unknown>;
  if (left.length !== Object.keys(right).length) return false;
  return left.every((key) => Object.prototype.hasOwnProperty.call(right, key) && sameValue((a as Record<string, unknown>)[key], right[key]));
}

/** 打字停多久才发：数和来历在 `writeDelay.ts`（挪过去是为了 e2e 也读得到，见那里），这里原样转出去，别处照旧从这里取。 */
export { WRITE_DELAY };

// ---------------------------------------------------------------------------
// 失败措辞：只在这里组装一次
// ---------------------------------------------------------------------------

/**
 * 一句话必须回答三件事：**哪一样东西 · 它现在什么状态 · 为什么**（规格 4.2）。
 *
 * **任何一片都不许自己拼失败句子。** 理由与
 * `docs/spec/frontend/quality-guidelines.md:51` 讲上下文清单措辞时是同一条：
 * 第二份拷贝在写下的那天看着是对的，之后就会和第一份分叉，而分叉是看不见的。
 */
function subjectOf({ scope, subject }: WriteDescription): string {
  return subject === undefined || subject === "" ? scope : `${scope}「${subject}」`;
}

/**
 * 它现在什么状态——回滚说「已经还原」，keep 说「你写的字还在」，`landed` 说
 * 「已经进包里了」。
 *
 * **三档一句都不许互相借用。** 一句说错的提示比不提示更贵：`landed` 那一笔已经
 * 落库了，照 keep 那句「还没存进包里」去说，作者会去重敲一遍已经在包里的字。
 */
function stateClauseOf(
  describe: WriteDescription,
  outcome: LocalOutcome,
): string {
  const what = subjectOf(describe);
  if (outcome === "landed") {
    // 服务端点过头了，抛在后面那一步。屏幕上的字和包里那一份是同一份。
    return `${what}已经存进包里了，但界面这一步出错——屏幕上的字保留着，和包里那一份是一样的。`;
  }
  if (outcome === "keep") {
    // keep 的整句重点不是「失败了」，是「屏幕上这份还在」。
    return `${what}还没有保存——你写的字还在，没有丢。`;
  }
  switch (describe.action) {
    case "create":
      return `${what}没能建进包里，刚才的改动已经还原。`;
    case "delete":
      return `${what}没能从包里删掉，刚才的改动已经还原。`;
    case "reorder":
    case "move":
      return `${what}的新位置没能保存，刚才的改动已经还原。`;
    case "update":
      return `${what}的改动没能保存，刚才的改动已经还原。`;
  }
}

/**
 * 服务端自己那句话，缀在人话后面。
 *
 * **人话是主句，detail 从来不是**（规格 4.2）——但也不能丢掉它：只有服务端说得
 * 出**是哪一个对象、为什么**。丢了它，「可能在别处被删过」与「这是程序的 bug」
 * 就都成了不可证伪的安慰话，作者分不清自己撞上的是哪一种。
 *
 * 这是 2026-08-28 分控拍的板（规格 4.2 那张表同步改成「人话 + 追加 detail」）：
 * 资料那一片搬上链之前一直是这么说的，收编不该让作者少知道一件事。
 */
function serviceSaid(detail: string): string {
  // 照 A 段补 2（CONTROL 11-12）：纯 ASCII（英文内部话「no such material」之类、空的）不上屏、不缀；有中文照旧接在后面。
  return isAscii(detail) ? "" : `服务说：${detail}`;
}

/**
 * 同 `serviceSaid` 的口径，**但说话的人不是服务**：这一句是程序自己抛出来的。
 *
 * 借 `serviceSaid` 的措辞会把「服务拒绝了这次写入」和「我们的代码有 bug」混成一
 * 件事，而这两件事作者能做的处置完全不同。
 */
function programSaid(detail: string): string {
  return detail === "" ? "" : `程序说：${detail}`;
}

/**
 * 抛出来的那一句。**原文不许丢**——只有它说得出当时程序在做什么，而这一档失败
 * 恰恰是「请记下当时在做什么」。
 *
 * 不是 `Error` 的东西（有人 `throw "字符串"`）也要留下点什么；连 `String()` 都会
 * 抛的（`Symbol`、去了原型的对象）就交白卷——**这个函数自己不许抛**，它跑在
 * `catch` 里，从这里抛出去等于链又断一次。
 */
function threwMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  try {
    return String(error);
  } catch {
    return "";
  }
}

/**
 * 为什么——按失败类型翻成人话。
 *
 * **不要把服务端的英文 detail 直接甩出去当主句**（规格 4.2）；它跟在人话后面。
 *
 * **只有 `unreachable` 一档不缀。** 它的 detail 是网络栈丢出来的字符串
 * （`Failed to fetch`、`connect ECONNREFUSED 127.0.0.1:8000`），说的是浏览器
 * 里发生了什么，不是包里发生了什么——把它推到作者面前，正是这份规格要防的事。
 *
 * ~~`write_busy` 这一行**目前到不了**：`writes.ts` 的 `request()` 把 502-504
 * 一律判成 `unreachable`……~~ EXP-BATCH2 单 4 · L4 起到得了：`writes.ts` 的 `failureOf` 先认回包里的 `error`，只有什么都没答的 502–504 才是
 * `unreachable`；后端的 write_busy 是 503 带 `{"error": "write_busy"}`。
 */
function reasonOf(failure: WriteFailure): string {
  switch (failure.kind) {
    case "unreachable":
      return UNREACHABLE_REASON;
    case "not_found":
      return `包里已经没有这个对象了，可能在别处被删过。建议重新载入。${serviceSaid(failure.detail)}`;
    case TIME_POINT_GONE:
      // 回滚那一种（采纳 / 撤回改描述，EXP-BATCH8 单 26 · R6）走到这里；打字那一种走 `goneSentence`。不缀后端那句英文（同 `goneSentence`）。
      return "要写的那个时间点已经不在书里了（可能刚被 AI 或在别处删掉）。";
    case "invalid_request":
    case "invalid_package":
      // 照 A 段补 2（CONTROL 11-12）：后端那句纯 ASCII 不上屏，只说拒绝了；有中文照旧接在这一个前缀后面。~~服务拒绝了这次写入：{英文}~~
      return isAscii(failure.detail) ? "服务拒绝了这次写入。" : `服务拒绝了这次写入：${failure.detail}`;
    case "duplicate_id":
      return `这个 id 在包里已经存在——这是程序的 bug，请记下当时在做什么。${serviceSaid(failure.detail)}`;
    case "write_busy":
      // 忙要说忙（EXP-BATCH2 单 4 · L4）：~~「包正被别的写入占着，稍后再试。服务说：package is busy…」~~——「包」不是屏幕上的词，后端那句是英文。说清不用刷新：
      // 作者以为后端挂了去刷新，叠上关页丢字就真丢了（exp W10）。
      return WRITE_BUSY_REASON;
    case LOCAL_THROW_KIND:
      // 这次服务什么都没返回——落到 default 那句「服务返回了错误」是栽赃。
      return `这一步是程序自己出错，不是服务拒绝的——这是程序的 bug，请记下当时在做什么。${programSaid(failure.detail)}`;
    default:
      // 单 copy-pass A 段补 2：~~「服务返回了错误：{detail}」「服务返回了 {码}：{detail}」~~——走共用那一份（中文原样，英文 / 空的说通用一句）。
      return serverFailureReason(failure);
  }
}

/** 后端说「忙」（503 `write_busy`，EXP-BATCH2 单 4 · L4）时横条上「原因」那一句。 */
export const WRITE_BUSY_REASON = "这本书这会儿正忙着存别的东西，过一会儿再试就好，不用刷新。";

export function failureSentence(
  describe: WriteDescription,
  failure: WriteFailure,
  outcome: LocalOutcome,
): string {
  return `${stateClauseOf(describe, outcome)}原因：${reasonOf(failure)}`;
}

/**
 * 打字那一笔回「找不到」、被扔掉时横条上那一句（`WriteQueueHandlers.onGone`，EXP-BATCH7 单 25 · R5）。同样说三件事：哪一样（`subjectOf`）· 现在什么
 * 状态（存不进去、不再重试；字在横条下面那一块里）· 为什么（不在书里了）。~~「还没存进包里——你写的字还在，没有丢……建议重新载入」~~：
 * 那一笔会一直留着等重发，可它指着的东西已经没了，重发、重新载入都存不回去；接书以后那一项从屏幕上也拿掉了，「字还在」也不对。
 *
 * **不缀「服务说：…」**（CONTROL 11-06）：~~服务那句缀在后面~~——后端那句是英文（「no such plan node」），漏到屏幕上；这一种为什么，前面那句已经说清了
 * （不在书里了）。别的失败照旧缀（`reasonOf`：那几种只有服务说得出是哪一个对象、为什么）。
 */
export function goneSentence(gone: GoneWrite): string {
  // 哪一样不在了：这一项自己，或者这一笔写在的那个时间点（单 26 · R6，`goneWhat`）。
  const what = `${goneWhat(gone)}（可能刚被 AI 或在别处删掉），`;
  // 那一笔是把一格清空（没有字可交）：不说「字留在下面」。
  const state = gone.text.trim() !== "" ? "最后打的那几个字存不进去，不再重试。字留在下面，可以复制走。" : "这一笔存不进去，不再重试。";
  return `${what}${state}`;
}

/**
 * 打字那一笔回的这一种失败是不是「没地方存了」（`handleGone`）：`not_found` 是这一项自己不在了（单 25）；`TIME_POINT_GONE` 是这一笔写在的那个时间点
 * 不在了（单 26 · R6）。别的（连不上、忙、5xx、422 填错了……）都不是，照旧放回合并器等重发。
 */
function goneOf(failure: WriteFailure): "item" | "moment" | null {
  if (failure.kind === "not_found") return "item";
  if (failure.kind === TIME_POINT_GONE) return "moment";
  return null;
}

// ---------------------------------------------------------------------------
// 链
// ---------------------------------------------------------------------------

type SlotState<T> = {
  spec: SlotSpec<T>;
  /** 见 `SlotSpec.live`。`false` 的槽只持有已确认值，不参与回滚。 */
  live: boolean;
  /**
   * 「包里最后确认的样子」。回滚是把本地状态放回它，所以值得留着的**只有这一
   * 份**——**不是每次改动一份快照**。
   *
   * per-change 快照在两笔编辑同时在飞的时候就已经是错的：第二笔存下来的那份里
   * 含着第一笔的乐观结果，拿它回滚等于把一笔从没落库的改动当成了磁盘上的事实。
   */
  confirmed: T;
  /**
   * 这一槽正持有一次 keep 失败。
   *
   * **持有 keep 失败的槽，不参与别人触发的回滚**（规格 5.2 第 2 条）。否则一次
   * 无关的计划树写入失败，会顺手把作者刚敲的正文一起抹掉。这条不是可选优化，
   * 是「正文不回滚」这个决定能成立的前提。
   *
   * ~~持有 keep 失败的槽整槽不参与回滚~~（EXP-BATCH2 单 4 · M2）：章名、节点标题这些打字的格子也改成 keep 以后，同一槽里会同时有作者打的字和
   * 结构写入（建章、挪章、删章）——整槽不动，失败的那一章就留在屏幕上。现在回滚把这一槽放回「已确认值 + 合并器里还压着的打字那几笔」
   * （`rollBack`），整槽不动的只剩下面 `landedAhead` 那一种。
   */
  keepFailed: boolean;
  /**
   * 这一槽有一笔已经落了库、已确认值却没能跟上（`landed` 那一种失败：服务端点了头，之后本地抛了）。照已确认值放回去会让屏幕比磁盘还旧，所以
   * 这一槽整槽不参与回滚（同从前的 `keepFailed`），直到下一笔成功或换世界。
   */
  landedAhead: boolean;
  /**
   * 这一槽碰上过一笔「后端多半已经写了」的失败（`MAYBE_WRITTEN`，回滚那一种）：已确认值还是写之前那一份，库里可能已经是新的，要等接书（`rebase` /
   * `commit`）把它换成库里那一份才可信。这期间合并器里的那几笔**不判「什么都没改」、照发**（NOWRITE）：作者在接书落地之前打回原样，照已确认值比是
   * 「没改」，不发的话屏幕是旧字、库里是新字。下一笔成功、接书换值、换世界时清掉。
   */
  maybeWritten: boolean;
};

/**
 * 合并器里的一项：同 key 的编辑合到一起，等静止或 flush。
 *
 * **打字不是一次按键一次写入。** 编辑堆在这里，等作者停下来一起发；离开字段则
 * 立刻发，好让点开别处再把应用关掉不会丢掉最后一句话。
 */
type Pending = {
  slot: SlotState<unknown>;
  merged: unknown;
  /**
   * 拿一份更早的合并值再并一次（`SlotPatchJob.merge`）。失败那一笔放回合并器时，同一个 key 上要是已经有一笔更新的（作者在那期间又改了），
   * 就拿它把失败那一笔并进去（EXP-BATCH2 单 4 · L3）：~~新的在就不放回~~——正文存失败那一瞬又拖了节拍边界，只改范围的那一笔把失败的正文顶掉、
   * 再也不重试，顶栏还可能说「已保存」。
   */
  remerge: (previous: unknown) => unknown;
  send: (merged: unknown, base?: BaseCells) => Promise<WriteResult>;
  confirm: (held: unknown, merged: unknown) => unknown;
  /** 这一笔套上去什么都没变（`SlotPatchJob.noChange`）：轮到它时不发。 */
  noChange: (held: unknown, merged: unknown) => boolean;
  describe: WriteDescription;
  mode: FailureMode;
  /** 带底稿（BASECHECK）。 */
  baseCheck?: BaseCheck<unknown, unknown>;
  /**
   * 钉住的底稿（`Slot.rebase`）：后端写了书、那一格换了，这一笔还没发出去——它是从换之前那一份改来的，就带换之前那一份去，撞上 409 交给作者选。
   * 不钉 = 发出去那一刻照已确认值现取。
   */
  pinned?: BaseCells;
};

/** 扣在链手里等作者选的那一格（`Conflict` 是给外面看的那一份）。 */
type HeldConflict = {
  key: string;
  slot: SlotState<unknown>;
  check: BaseCheck<unknown, unknown>;
  current: BaseCells;
  /** 作者那一份（补丁那一种是合并器里那一项；立即写那一种是 `undefined`）。 */
  merged: unknown;
  /** 屏幕上留着作者那一份：别人的回滚放回已确认值以后，这一格照它再套一遍（同合并器里排着的）。 */
  confirm: (held: unknown, merged: unknown) => unknown;
  /** 作者在这一格接着改了一笔：补丁那一种拿它的合并器再并一次，立即写那一种整个换成新的那一笔。 */
  absorb: (merged: unknown, latest: Pending | null) => void;
  /** 〔保留我的修改〕：再存一次（底稿发出去那一刻照已确认值现取——这时已经是库里那一份了）。 */
  resend: () => void;
};

/** 两份底稿一样不一样：按 JSON 比，键的先后不算（同后端 `base_check.same`）。 */
function sameCells(left: unknown, right: unknown): boolean {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(
        Object.keys(value as Record<string, unknown>)
          .sort()
          .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
      );
    }
    return value;
  };
  return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
}

export function useWriteQueue(handlers: WriteQueueHandlers): WriteQueue {
  // 处理器每次渲染都是新的闭包；链是跨渲染活着的，所以读 ref 而不是捕获。
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  /**
   * 卸载时要拆的那根引线。真正的内容在文件末尾——那儿才够得着 `pending` 和
   * `stopTimer`。这里先占好位置。
   */
  const disposeRef = useRef<() => void>(() => {});

  /**
   * **卸载 = 拆引线。**
   *
   * 没有这一格的时候，链上会漏出这么一手：作者敲完一句，那笔补丁压在 300 毫秒的
   * 防抖里还没发；这一刻组件被卸掉（切页签、切作品、关掉那一屏），**定时器照样
   * 活着**，到点它 `flushPending`，请求照发不误——发给一个已经没人看着的世界。
   * 在测试里这一手表现为「上一条演完的改名落到了下一条的 fetch 桩上」，在作者
   * 那儿表现为「关掉的那一屏还在往盘上写字」。
   *
   * 做的事和 `resetConfirmed` 的第二件是同一件（「压在防抖里的是旧世界的内容」），
   * 只是触发它的不是换包，是这一格自己没了。
   *
   * **这个 effect 必须注册在下面那个早退之前。** `if (queueRef.current !== null)
   * return queueRef.current` 是一个**条件早退**：钩子写在它后面，第一次渲染跑得
   * 到、往后每一次都跳过，钩子顺序就变了（React 会喊 "Rendered fewer hooks than
   * expected"）。实测过：挪到早退后面，`writeQueue.test.ts` 里「中间重渲染过……」
   * 那一条当场报这句话。**`StrictMode` 那一条抓不住它**——React 19 挂载时那两遍
   * 渲染不走「更新」那条路，钩子条数对不上在那一拍不报，所以钉住这件事的是重渲染
   * 那一条，不是 `StrictMode` 那一条。
   *
   * **依赖数组是空的，不能省。** 省掉它，这个清理每次渲染都跑一遍，于是作者每敲
   * 一个字触发的重渲染都会把他上一拍排进合并器的东西清掉——链从此一个字都发不
   * 出去。
   *
   * 它**不**取消已经发出去、还在飞的那些请求：那要 `AbortController`，是另一件
   * 事，而且那些请求本来就该落库——它们已经离开这台机器了。这一格只管还没出门的。
   */
  useEffect(() => () => disposeRef.current(), []);

  const queueRef = useRef<WriteQueue | null>(null);
  if (queueRef.current !== null) return queueRef.current;

  const slots: SlotState<unknown>[] = [];

  /**
   * 写请求一个一个发，**提交顺序即发送顺序**。两笔改同一个对象的写不会被
   * 「谁先回来谁说了算」决定——最后回来的那个响应说了算的话，落库的就是**响应
   * 到达的顺序**，而那不是作者敲下去的顺序。
   */
  let chain: Promise<void> = Promise.resolve();
  /**
   * 回滚时 +1。排在失败那次后面的写入全部丢弃不发：它们是对着一份刚被扔掉的
   * 状态算出来的。
   */
  let epoch = 0;
  /** 还没落地的提交数，用来判断链什么时候真的空了。 */
  let outstanding = 0;
  const pending = new Map<string, Pending>();
  let timer: ReturnType<typeof setTimeout> | null = null;

  const status = (next: WriteStatus) => handlersRef.current.onStatus(next);

  const stopTimer = () => {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
  };

  /**
   * 回滚：epoch +1，把还没发的丢掉，把每一槽的本地状态放回已确认值。
   *
   * 持有 keep 失败的槽整个跳过——本地状态不动，合并器里属于它的那些也留着等
   * 重发。
   *
   * **还没接上链的槽（`live: false`）也跳过**，理由不同但同样是前提性的：它的
   * 已确认值停在载入那一刻，本地怎么改都不会推进它，所以「放回已确认值」放回的
   * 不是磁盘上那份，而是作者这一整场会话之前的样子。见 `SlotSpec.live`。
   */
  /**
   * 排在链上、还没轮到发的打字那几笔（keep）。flush 一下合并器就清空了，这几笔只在链的闭包里；回滚把 epoch 往前推，它们轮到时就作废——
   * 另一格一笔结构写入失败，就把这一格刚打、恰好排在后面的字也抹了（EXP-BATCH2 单 4 · M2）。回滚时把它们捞回合并器（`rescueQueued`）。
   */
  const queuedKeeps = new Map<symbol, { key: string; item: Pending }>();
  /** 推出去了、排在链上还没轮到发的每一笔（不分 keep 不 keep，连立即写的那几笔）：`Slot.rebase` 要替它们钉底稿（BASECHECK）。 */
  const queuedAll = new Map<symbol, Pending>();
  /** 撞上 409 `base_changed`、扣着等作者选的那几格，按 key（BASECHECK）。 */
  const conflicts = new Map<string, HeldConflict>();
  const conflictList = (): Conflict[] =>
    [...conflicts.values()].map((one) => ({
      key: one.key,
      cell: one.check.cell,
      label: one.check.label,
      mine: typedTextOf(one.merged),
      current: one.current,
    }));
  const tellConflicts = () => handlersRef.current.onConflicts?.(conflictList());
  const putBack = (key: string, item: Pending) => {
    const newer = pending.get(key);
    if (newer === undefined) pending.set(key, item);
    else {
      newer.merged = newer.remerge(item.merged);
      newer.pinned ??= item.pinned;
    }
  };
  /** 捞回来了几笔。捞回来的这几笔没失败过，照打字那样防抖后发（`rollBack` 末尾）。 */
  const rescueQueued = (): number => {
    const rescued = queuedKeeps.size;
    for (const { key, item } of queuedKeeps.values()) putBack(key, item);
    queuedKeeps.clear();
    return rescued;
  };

  /**
   * 回滚：一笔回滚那一种的写入失败了，屏幕放回包里的样子。
   *
   * **回滚只管结构类的那几笔，作者打的字不动**（EXP-BATCH2 单 4 · M2，作者 11-03 定 D-3）：~~只留 keep 失败过的那几槽、别的槽连同合并器里
   * 还没发的字一起放回已确认值~~——别的格一笔结构写入失败，回滚顺带把这一格刚打、还没发出去的字也抹了。现在每一槽放回「已确认值 + 合并器里
   * 还压着的打字那几笔」：结构那几笔（回滚那一种）从合并器里删掉、屏幕上退回去；打字那几笔留着、屏幕上还在、照样会发。
   * `landedAhead` 的槽整槽不动（见那一格）。
   *
   * `everything`：连打字那几笔一起放回去（这一页只能看，H5：一笔都不许留着等发）。
   */
  const rollBack = (everything = false) => {
    epoch += 1;
    let rescued = 0;
    if (everything) queuedKeeps.clear();
    else rescued = rescueQueued();
    for (const [key, item] of [...pending.entries()]) {
      if (everything || (!item.slot.landedAhead && item.mode !== "keep")) pending.delete(key);
    }
    if (pending.size === 0) stopTimer();
    else if (rescued > 0) {
      stopTimer();
      timer = setTimeout(flushPending, WRITE_DELAY);
    }
    for (const slot of slots) {
      if (!slot.live || slot.landedAhead) continue;
      let target = slot.confirmed;
      for (const item of pending.values()) {
        if (item.slot === slot) target = item.confirm(target, item.merged);
      }
      // 扣着等作者选的那几格（BASECHECK）：作者那一份还在屏幕上，别人的回滚不许把它抹掉。
      for (const held of conflicts.values()) {
        if (held.slot === slot) target = held.confirm(target, held.merged);
      }
      slot.spec.restore(target);
    }
  };

  /**
   * 存失败了自己过一会儿再试（EXP-BATCH2 单 4 · M1，作者 11-03 批）：~~要等下一次打字或点「重试保存」~~——后端回来了，作者不打字那几个字就一直
   * 没存上。退避：2、4、8、16 秒，往后每 30 秒一次；有一笔存成了就从头算。合并器里没东西可发（回滚那一种）就不排。
   */
  const RETRY_DELAYS = [2_000, 4_000, 8_000, 16_000, 30_000];
  let retryAttempt = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  const stopRetry = () => {
    if (retryTimer === null) return;
    clearTimeout(retryTimer);
    retryTimer = null;
  };
  /** 过一会儿自己会好的那几种：连不上、忙、5xx。~~什么失败都重试~~：404、422 这种再发一百次也一样，每 30 秒白发一次、横条一直挂着。 */
  const transient = (failure: WriteFailure) =>
    failure.kind === "unreachable" || failure.kind === "write_busy" || /^http_5\d\d$/.test(failure.kind);
  const scheduleRetry = () => {
    if (retryTimer !== null) return;
    const wait = RETRY_DELAYS[Math.min(retryAttempt, RETRY_DELAYS.length - 1)];
    retryAttempt += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (pending.size > 0) flushPending();
    }, wait);
  };

  /**
   * 链当下是不是挂着一次没收场的失败。
   *
   * 有它才敢在链空的时候说「已保存」：没有的话，一次失败之后紧跟着的那句
   * `saved` 会把 `error` 盖掉，而 `error` 恰恰是要一直挂着的那一档——它表达的
   * 是「屏幕上的东西和磁盘上的不一样」。
   */
  let failed = false;
  /**
   * 到现在一共失败过几次。只增不减，`settle` 拿它前后一比，就知道「它等的那几笔里有没有失败的」——
   * `failed` 答不了这个：一次成功就可能把它清掉（别人没挂着 keep 失败时），而等的那几笔里前一笔失败、
   * 后一笔成功，`failed` 最后是假的。
   */
  let failures = 0;
  /**
   * 换过几次世界（`resetConfirmed`）。只增不减，`settle` 同样前后一比：那一下之后在途的回来时 epoch 对不上、既不 confirm 也
   * **不算失败**，排着没发的到点直接不发——只比 `failures` 的话，等的那几笔一笔都没进包也兑现 `true`（fe-frozen2 C：采纳那条路
   * 照记已采纳，修之前实跑）。
   */
  let resets = 0;

  const handleFailure = (
    failure: WriteFailure,
    describe: WriteDescription,
    outcome: LocalOutcome,
    slot: SlotState<unknown> | null,
    keepPending?: () => void,
  ) => {
    failures += 1;
    /**
     * 本地状态留在原地的只有两种，理由**不是同一条**：
     *
     *  - `keep`：屏幕上那份是作者亲手打的字，回滚会把它抹掉；
     *  - `landed`：这一笔已经落库了，回滚会让屏幕比磁盘更旧。
     *
     * 其余一律回滚。`landed` 而没有绑槽的那种（`queue.write`）只报错，没有可标的
     * 槽也没有可重发的东西。
     */
    const keepsLocalState =
      outcome === "landed" || (outcome === "keep" && slot !== null);
    if (keepsLocalState) {
      // 本地状态不动、epoch 不变、合并器里那一项放回去等下次 flush 自动重发。
      // `landed` 的那一笔也要标上：它的已确认值可能没能推进，照它回滚会把屏幕
      // 退到比磁盘更旧的地方，所以这一槽得躲开别人触发的回滚。
      if (slot !== null) {
        slot.keepFailed = true;
        if (outcome === "landed") slot.landedAhead = true;
        keepPending?.();
        if (transient(failure) && pending.size > 0) scheduleRetry();
      }
    } else {
      rollBack();
    }
    failed = true;
    /**
     * **现场量，不要猜。** 这一行在上面那个分支之后：该放回合并器的
     * （`keepPending?.()`）已经放回去了，该清的（`rollBack()`）也已经清过了，
     * 所以此刻的 `pending` 恰好就是「`retry()` 按下去会发出去的那些」。
     */
    handlersRef.current.onFailure(
      failureSentence(describe, failure, outcome),
      pending.size > 0,
    );
    status("error");
  };

  /**
   * 打字那一笔（keep）回「找不到」（`WriteQueueHandlers.onGone`，EXP-BATCH7 单 25 · R5）：扔掉。
   *
   * - **不放回合并器、不标 `keepFailed`、不排重试**：它指着的那一样已经不在书里了，再发是同一个 404。留着它，`unsaved()` 一直是真（关页一直问）、
   *   `settle` 一直交回 `false`（导出 / 导入 / 还原 / 切书全被拦，`library.ts` 的 `settleBeforeLeaving`），失焦又发一次、横条又回来。
   * - **不算进 `failures`**：`settle` 问的是「等的那几笔还有没有能存、没存上的」，这一笔没有能存进去的地方了（字交给 `gone` 摆出来）。算进去的话，
   *   作者刚打完字就点导出、导出前那一道冲出这一笔，导出就被「先把它保存好再导出」拦一次，可它保存不好。
   * - 横条照挂一次。**顶栏那颗点照「书里该存的都存了」算**（作者 11-06 定 B）：不标 `failed`、不改成 `error`——链空了、合并器空了、别处也没挂着
   *   失败，`submit` 收尾那一句照常说「已保存」。~~点照样变红到下一笔存成~~：那几个字没有能存进去的地方了，红着的「未保存」等的是一笔永远不会来的存成。
   *   那几个字关页前怎么问在会话那一层（`heldGone` 还在就问，`session.tsx` 的 `beforeunload`）。字那一块作者点「知道了」才收。
   * - 本地状态不动：屏幕上那一格要是还在（没接书、那一项还画着），字留在格子里；接过书的话那一项已经拿掉了，字在 `gone` 交出去的那一份里。
   *
   * 只认 keep 那一种：回滚那一种回 404 照旧回滚（`handleFailure`）。连不上、忙、5xx 照旧放回合并器、自己重试。
   *
   * 这一笔写在的那个时间点不在了（`TIME_POINT_GONE`，EXP-BATCH8 单 26 · R6：卡还在，作者停着的那一刻被 AI 删了）也走这里，同一套；只是横条和那一块字
   * 说的是那个时间点（`gone.moment`，`goneWhat`）。
   */
  const handleGone = (gone: GoneWrite) => {
    if (gone.text.trim() !== "") handlersRef.current.onGone?.(gone);
    handlersRef.current.onFailure(goneSentence(gone), pending.size > 0);
  };

  const handleSuccess = (
    revision: number,
    slot: SlotState<unknown> | null,
    confirm: () => void,
  ) => {
    confirm();
    if (slot !== null) {
      slot.keepFailed = false;
      slot.landedAhead = false;
      slot.maybeWritten = false;
    }
    retryAttempt = 0;
    handlersRef.current.onRevision(revision);
    // 别人还挂着 keep 失败时不要收横条：那句话说的是另一片的事，还没解决。
    if (!slots.some((item) => item.keepFailed)) {
      // 还有扣着等作者选的那几格（BASECHECK）：顶栏那颗点照旧停在没存上。
      failed = conflicts.size > 0;
      handlersRef.current.onFailure(null, false);
    }
  };

  /**
   * 撞上 409 `base_changed`（BASECHECK）：那一格的已确认值换成库里现在那一份，作者那一份扣下——不重发、不回滚、不挂通用的失败横条（横条上那一行由
   * `onConflicts` 画），顶栏那颗点停在没存上。
   */
  const holdConflict = (held: HeldConflict) => {
    held.slot.confirmed = held.check.adopt(held.slot.confirmed, held.current);
    const already = conflicts.get(held.key);
    if (already !== undefined) {
      already.current = held.current;
      already.absorb(held.merged, null);
    } else conflicts.set(held.key, held);
    failed = true;
    status("error");
    tellConflicts();
  };

  /** 选完一格以后顶栏那颗点：没别的没存上的就回到「已保存」。 */
  const afterChoice = () => {
    if (conflicts.size === 0 && !slots.some((slot) => slot.keepFailed)) {
      failed = false;
      if (outstanding === 0 && pending.size === 0) status("saved");
    }
    tellConflicts();
  };

  /** 合并器那一种撞上了：作者那一份（合并器里那一项）扣下，`resend` 放回合并器、马上发。 */
  const patchConflict = (key: string, item: Pending, merged: unknown, current: BaseCells): HeldConflict | null => {
    const check = item.baseCheck;
    if (check === undefined) return null;
    let latest = item;
    const held: HeldConflict = {
      key,
      slot: item.slot,
      check,
      current,
      merged,
      confirm: item.confirm,
      // `more` 是调用方并好的那一份（`newer.remerge(held.merged)`：新的那一笔套在扣着的那一份上）。
      absorb: (more, newer) => {
        held.merged = more;
        if (newer === null) return;
        latest = newer;
        held.confirm = newer.confirm;
        held.check = newer.baseCheck ?? held.check;
      },
      resend: () => {
        putBack(key, { ...latest, merged: held.merged, pinned: undefined });
        flushPending();
      },
    };
    return held;
  };

  /** 立即写那一种撞上了：作者那一笔扣下，`resend` 原样再交一次（底稿那时照已确认值现取）。 */
  const writeConflict = (
    key: string,
    slot: SlotState<unknown>,
    check: BaseCheck<unknown, unknown>,
    current: BaseCells,
    confirm: (held: unknown) => unknown,
    resend: () => void,
  ): HeldConflict => {
    const held: HeldConflict = {
      key,
      slot,
      check,
      current,
      merged: undefined,
      confirm: (target) => confirm(target),
      absorb: () => {},
      resend,
    };
    return held;
  };

  /**
   * 一次提交。`send` **只有链排到它、且 epoch 仍匹配时**才执行；`confirm`
   * **只有服务端点头后**才执行。
   *
   * epoch 前后各查一次不是冗余：排队时 epoch 还是好的，等到轮到它时前面可能
   * 已经失败过；发出去之后、回来之前也可能有别的写入失败。
   *
   * ## 回调抛出去了怎么办（作者 2026-09-04 裁下来的两条）
   *
   * **从前这里只有 `try/finally`、没有 `catch`。** `run()` 之外的任何一处意外抛出
   * ——`confirm`、`handleSuccess`、`handleFailure`、以及它们调到的 `restore` / 各槽
   * 的合并函数——都会让 `chain` **永久 rejected**：从那一刻起 `chain.then(...)` 里
   * 的回调再也不会跑，后面每一笔写入都排在一个不会兑现的承诺后面，一个请求都发不
   * 出去。`finally` 照常把 `outstanding` 减回去，所以顶栏那颗点还会走到「已保存」，
   * 而下一笔写入排进来之后就永远停在「保存中」——**屏幕上没有任何一处会说「从现在
   * 起你的字不再进包了」**。
   *
   * 2026-09-04 真出过一次：新建章之后第一次写正文，`session.tsx` 的 `confirm` 读
   * 一个不存在的已确认格子，从这里抛，作者接着敲的字全部丢失（e2e `restore.spec.ts`
   * 撞出来的）。那一处的洞当时就补上了，但形态本身还在，所以呈报作者定。
   *
   * 裁下来的是两条：**并进现有失败路径、链继续走**；**抛在「PUT 已经点头之后」时
   * 屏幕不跟着回退**。判据只有一个——`run()` 回来了、`result.ok` 为真、`epoch` 也
   * 还匹配，就是下面那个 `landed`：
   *
   * | | 本地状态 | 顶栏 | 链 |
   * | --- | --- | --- | --- |
   * | **A · 点头之前抛** | 照 `mode` 走现成的失败路径 | 错误横条 | 继续走 |
   * | **B · 点头之后抛** | **一个字都不动** | 错误横条 | 继续走 |
   *
   * **B 为什么不回滚。** 这一笔的 PUT 已经被服务端点过头，磁盘上已经是新的了。
   * 回滚做的事是「把本地状态放回已确认值」，在这里等于让**屏幕比磁盘更旧**——作者
   * 会照着屏幕再敲一遍已经在包里的字，而那是这条横条本来要防的事。
   *
   * **B 的已知代价（写下来，本单不改）。** 抛点在 `confirm` 里或它前后时，这一槽的
   * 已确认值可能没能推进，而这一笔又被标成「等重发」（`keepFailed`），于是同一份
   * 内容会再发一次。**重发是否幂等取决于各槽自己的 `send`**，这一单没有去统一它。
   *
   * **还剩一层没堵。** `catch` 自己调的 `handleFailure`（它会调到各槽的 `restore`，
   * 以及 `onFailure` / `status` 这些 React setState）如果**再**抛，链照样会断。那是
   * 比今天小得多的一块面，也不在这两条裁决里，所以**没有顺手加一层 `catch` 去吞
   * 它**——吞了就又回到「异常被咽掉、屏幕什么都不说」那条路上。
   */
  const submit = (
    describe: WriteDescription,
    mode: FailureMode,
    slot: SlotState<unknown> | null,
    /** 交回 `null`：轮到它时那一格正扣着等作者选（BASECHECK），这一笔并进去了、不发、不算成也不算败。 */
    run: () => Promise<WriteResult | null>,
    confirm: () => void,
    keepPending?: () => void,
    settled?: () => void,
    answered?: (failure: WriteFailure) => boolean,
    /**
     * 打字那一笔（keep）回「没地方存了」时扔掉、把字交出去（`handleGone`）：交回那一笔的字。`missing` 说不在的是哪一样（`goneOf`：这一项自己 / 这一笔
     * 写在的那个时间点）。只有合并器那一路给。
     */
    gone?: (missing: "item" | "moment") => GoneWrite,
    /** 回 409 `base_changed`（BASECHECK）：这一笔扣下等作者选（`holdConflict`），不走通用的失败那一套。只有带底稿的那几笔给。 */
    conflictOf?: (failure: WriteFailure) => void,
  ) => {
    const at = epoch;
    outstanding += 1;
    status("saving");
    chain = chain.then(async () => {
      /**
       * 这一笔到底有没有发出去、并且被服务端点了头。`catch` 全靠它分 A / B。
       *
       * **它只在确定点头之后才翻成 true**：`run()` 自己抛、epoch 对不上、
       * `result.ok` 为假，都还是 false。一处写，一处读，没有第二个说法。
       */
      let landed = false;
      try {
        if (at !== epoch) return;
        // 同一本书在另一个页面里开着（H5）：这一页一笔都不发，照回滚那一套退回去、不挂横条（`WriteQueueHandlers.canSend`）。
        if (handlersRef.current.canSend?.() === false) {
          failures += 1;
          rollBack(true);
          return;
        }
        const result = await run();
        if (result === null) return;
        if (at !== epoch) return;
        // **只有这一处**决定 confirm 跑不跑。守卫写成两份的话，删掉其中一份
        // 测试照样绿——那种测试看起来在守、实际什么都没守住。
        if (!result.ok) {
          // 调用方自己交代的那一种（`QueueWriteJob.answered`）：回滚、记一次失败，不挂横条、不改顶栏那颗点。
          if (answered?.(result.failure) === true) {
            failures += 1;
            rollBack();
            return;
          }
          // 这一格在作者编辑期间被别处改过了（BASECHECK）：扣下等作者选，不重发、不回滚。
          if (result.failure.kind === BASE_CHANGED && conflictOf !== undefined) {
            failures += 1;
            conflictOf(result.failure);
            return;
          }
          // 打字那一笔指着的东西不在书里了（EXP-BATCH7 单 25 · R5），或者它写在的那个时间点不在了（EXP-BATCH8 单 26 · R6）：扔掉，不等重发。
          const missing = goneOf(result.failure);
          if (gone !== undefined && missing !== null) {
            handleGone(gone(missing));
            return;
          }
          handleFailure(result.failure, describe, mode, slot, keepPending);
          if (MAYBE_WRITTEN.has(result.failure.kind)) {
            if (slot !== null) slot.maybeWritten = true;
            handlersRef.current.onMaybeWritten?.(result.failure);
          }
          return;
        }
        landed = true;
        handleSuccess(result.revision, slot, confirm);
      } catch (error) {
        // 并进同一条失败路径：本地状态照 A / B 处置，横条照常挂上，**链继续走**。
        handleFailure(
          { kind: LOCAL_THROW_KIND, detail: threwMessage(error) },
          describe,
          landed ? "landed" : mode,
          slot,
          keepPending,
        );
      } finally {
        settled?.();
        outstanding -= 1;
        // 链真的空了、而且没有挂着的失败，才敢说「已保存」——中间那些成功只是
        // 路过，而 `error` 不能被一句迟到的 `saved` 盖掉。
        //
        // **合并器也要空。** 一笔立刻发出去的写入落库了，不代表还等在防抖里的
        // 那句话也落库了：它们是两回事，而顶栏只有一颗点。漏掉这个条件，作者
        // 敲完字随手点一下别的东西，顶栏就会替一句还在内存里的话打包票。
        if (outstanding === 0 && pending.size === 0 && !failed) status("saved");
      }
    });
  };

  const flushPending = () => {
    stopTimer();
    const queued = [...pending.entries()];
    pending.clear();
    for (const [key, item] of queued) {
      const merged = item.merged;
      const token = Symbol(key);
      if (item.mode === "keep") queuedKeeps.set(token, { key, item });
      queuedAll.set(token, item);
      submit(
        item.describe,
        item.mode,
        item.slot,
        async () => {
          queuedKeeps.delete(token);
          queuedAll.delete(token);
          const waiting = conflicts.get(key);
          if (waiting !== undefined) {
            // 这一格正扣着等作者选：这一笔是作者接着改的，并进去，不发（BASECHECK）。
            waiting.absorb(item.remerge(waiting.merged), item);
            tellConflicts();
            return null;
          }
          /*
            这一笔套到已确认值上什么都没变（打了一个字又删掉、点开一格又原样离开）：不发（NOWRITE，作者 12-25）。~~照发一笔和书里一模一样的~~——后端那一下
            是改书，打「当天第一次改动前」的点、记今日起点，章字数旁多出「今日 0」。在这里比、不在各调用处比：轮到它这一刻的已确认值才是书里现在那一份
            （前面几笔刚落定的也算进去了）。钉着底稿的（接书时这一格换过）、这一槽压着 keep 失败的、这一槽刚碰上「后端多半已经写了」还没接书的（`maybeWritten`）照发：
            前者要让后端核底稿，后两种的已确认值不可信。
          */
          if (item.pinned === undefined && !item.slot.keepFailed && !item.slot.maybeWritten && item.noChange(item.slot.confirmed, merged)) return null;
          // 底稿：钉住的那一份（接书时这一格换过，`Slot.rebase`），不然发出去这一刻照已确认值现取。
          const base =
            item.baseCheck === undefined ? undefined : (item.pinned ?? item.baseCheck.base(item.slot.confirmed, merged));
          return item.send(merged, base);
        },
        () => {
          item.slot.confirmed = item.confirm(item.slot.confirmed, merged);
          item.baseCheck?.saved?.(merged);
        },
        () => {
          // keep 失败：这一项回到合并器里等重发。**作者在这期间又敲过就不覆盖**
          // ——那是更新的一版，重发旧的会把刚打的字倒退回去。可更新的那一版要把失败的这一版并进去（`Pending.remerge`，L3）：
          // ~~新的在就扔掉旧的~~——两版各管一半（正文 / 只改范围）时，扔掉旧的就把没存上的正文扔了。
          putBack(key, item);
        },
        undefined,
        undefined,
        // 打字那一笔回「没地方存了」：扔掉，字交出去（`handleGone`）。回滚那一种不给，照旧回滚（采纳 / 撤回改描述那一笔回时间点不在了也是回滚）。
        // 时间点不在了：那一刻叫什么用写那一笔时记下的（`describe.moment`）——接过书的话本地也已经没有它了。
        item.mode === "keep"
          ? (missing) => ({
              key,
              label: subjectOf(item.describe),
              text: typedTextOf(merged),
              ...(missing === "moment" ? { moment: item.describe.moment ?? { name: "", cell: "字" } } : {}),
            })
          : undefined,
        item.baseCheck === undefined
          ? undefined
          : (failure) => {
              // 作者在路上接着改的那一笔（合并器里同一个 key 的）一起扣下：它发出去时底稿已经是库里那一份了，正好照收，把别处的改动盖掉。
              const newer = pending.get(key);
              if (newer !== undefined) pending.delete(key);
              const held = patchConflict(key, newer ?? item, newer === undefined ? merged : newer.remerge(merged), failure.current ?? {});
              if (held !== null) holdConflict(held);
            },
      );
    }
  };

  const register = <T,>(spec: SlotSpec<T>): Slot<T> | ReservedSlot => {
    const live = spec.live ?? true;
    const state: SlotState<T> = {
      spec,
      live,
      confirmed: spec.initial,
      keepFailed: false,
      landedAhead: false,
      maybeWritten: false,
    };
    slots.push(state as SlotState<unknown>);

    // 还没接上链的片只登记，不给入口。类型上它拿到的是 `ReservedSlot`，所以这
    // 不是运行时才发现的事——接变更函数的那一波改不了 `live` 就编译不过。
    if (!live) return { reserved: true };

    const slotWrite = (job: SlotWriteJob<T>) => {
      const mode = job.failureMode ?? "rollback";
      if (mode === "keep") {
        // 规格 5.2 第 1 条：keep 的含义是「这一项留在合并器里等下次重发」，
        // 而只有 patch 有合并器。一个立刻发出、失败了的 write 手上没有任何可
        // 重发的东西——静默接受等于让调用点以为自己做了一件没做的事。
        throw new Error(
          'write() 不接受 failureMode "keep"：没有合并器就没有可重发的东西，请改用 patch()。',
        );
      }
      const check = job.baseCheck as BaseCheck<unknown, unknown> | undefined;
      const key = check === undefined ? null : `${slots.indexOf(state as SlotState<unknown>)} cell:${check.cell}`;
      if (key !== null && check !== undefined) {
        const waiting = conflicts.get(key);
        if (waiting !== undefined) {
          // 这一格正扣着等作者选（BASECHECK）：作者又改了一次，扣着的那一笔换成这一笔，不发。
          waiting.confirm = (target) => job.confirm(target as T);
          waiting.resend = () => slotWrite(job);
          tellConflicts();
          return;
        }
      }
      // 排在链上还没轮到它的那一会儿，接书换了这一格就替它钉底稿（`rebase`）。
      const record: Pending | null =
        check === undefined
          ? null
          : {
              slot: state as SlotState<unknown>,
              merged: undefined,
              remerge: () => undefined,
              send: async () => ({ ok: true, revision: 0 }),
              confirm: (held) => job.confirm(held as T),
              // 立刻发的那一种只拿这一份记底稿（`queuedAll`），不经合并器，不判「什么都没改」。
              noChange: () => false,
              describe: job.describe,
              mode,
              baseCheck: check,
            };
      const token = Symbol("write");
      if (record !== null) queuedAll.set(token, record);
      submit(
        job.describe,
        mode,
        state as SlotState<unknown>,
        async () => {
          queuedAll.delete(token);
          // 先看这一格是不是正扣着等作者选（BASECHECK），再判「没改」——同打字那一路（`flushPending`）。~~先判没改~~：前一笔 409、扣着的是作者那一份、已确认值换成了
          // 库里那一份，这一笔正好选了库里那一份 → 判成没改不发，扣着的还是前一份，作者按〔保留我的修改〕存进去的是前一份，屏幕上却是这一份（NOWRITE 返工 3 第 2 条）。
          if (record !== null && check !== undefined && key !== null) {
            const waiting = conflicts.get(key);
            if (waiting !== undefined) {
              waiting.confirm = (target) => job.confirm(target as T);
              waiting.resend = () => slotWrite(job);
              tellConflicts();
              return null;
            }
          }
          if (job.unlessUnchanged === true && record?.pinned === undefined && !state.keepFailed && !state.maybeWritten) {
            const next = job.confirm(state.confirmed);
            if (next !== state.confirmed && sameValue(next, state.confirmed)) return null;
          }
          if (record === null || check === undefined || key === null) return job.send();
          return job.send(record.pinned ?? check.base(state.confirmed, undefined));
        },
        () => {
          state.confirmed = job.confirm(state.confirmed);
          check?.saved?.(undefined);
        },
        undefined,
        job.settled,
        job.answered,
        undefined,
        check === undefined || key === null
          ? undefined
          : (failure) =>
              holdConflict(
                writeConflict(
                  key,
                  state as SlotState<unknown>,
                  check,
                  failure.current ?? {},
                  (held) => job.confirm(held as T),
                  () => slotWrite(job),
                ),
              ),
      );
    };

    const slotPatch =<M,>(job: SlotPatchJob<T, M>) => {
      const key = `${slots.indexOf(state as SlotState<unknown>)} ${job.key}`;
      const item: Pending = {
        slot: state as SlotState<unknown>,
        merged: undefined,
        remerge: (older) => job.merge(older as M),
        // 没有底稿就不多传那一个参数（老写法的桩照「只收合并值」那样认）。
        send: (merged, base) => (base === undefined ? job.send(merged as M) : job.send(merged as M, base)),
        confirm: (held, merged) => job.confirm(held as T, merged as M),
        noChange: (held, merged) => {
          if (job.noChange !== undefined) return job.noChange(held as T, merged as M);
          const next = job.confirm(held as T, merged as M);
          // 原样交回同一个引用 = 这一格的已确认值不在槽里（设定卡分类的模板 / 说明，`BaseCheck.saved` 那几格；这一项刚被后端删掉）：判不了，照发。
          return next !== held && sameValue(next, held);
        },
        describe: job.describe,
        mode: job.failureMode ?? "rollback",
        baseCheck: job.baseCheck as BaseCheck<unknown, unknown> | undefined,
      };
      const waiting = conflicts.get(key);
      if (waiting !== undefined) {
        /*
          这一格正扣着等作者选（BASECHECK）：作者接着打的字并进扣着的那一份，**不发**——没选之前这一格不再自动存。屏幕上调用方已经先改了；顶栏那颗点
          照旧停在没存上。
        */
        waiting.absorb(job.merge(waiting.merged as M), item);
        tellConflicts();
        return;
      }
      const previous = pending.get(key);
      item.merged = job.merge(previous?.merged as M | undefined);
      // 钉住的底稿跟着这一项走（作者接着打字，这一笔还是从换之前那一份改来的）。
      item.pinned = previous?.pinned;
      pending.set(key, item);
      /**
       * **进了合并器就算「保存中」，不必等它真的发出去**（design.md 4.1：saving
       * 是「链上有未完成的写入，**或防抖里有待发的补丁**」）。
       *
       * 这 300 毫秒正是顶栏最该说实话的时候：作者刚敲完一句，屏幕上有、磁盘上
       * 没有。等到请求发出去才转「保存中」，顶栏就会在这段窗口里显示绿色的
       * 「已保存」——那是它存在的理由被反过来用了。
       */
      status("saving");
      stopTimer();
      timer = setTimeout(flushPending, WRITE_DELAY);
    };

    return {
      write: slotWrite,
      patch: slotPatch,
      commit: (next: T) => {
        state.confirmed = next;
        state.maybeWritten = false;
      },
      amend: (change: (confirmed: T) => T) => {
        state.confirmed = change(state.confirmed);
      },
      rebase: (next: T) => {
        const before = state.confirmed;
        for (const item of [...pending.values(), ...queuedAll.values()]) {
          if (item.slot !== (state as SlotState<unknown>) || item.baseCheck === undefined || item.pinned !== undefined) continue;
          const was = item.baseCheck.base(before, item.merged);
          if (!sameCells(was, item.baseCheck.base(next, item.merged))) item.pinned = was;
        }
        state.confirmed = next;
        state.maybeWritten = false;
        return before;
      },
    };
  };

  /**
   * 见 `WriteQueue.settle`。
   *
   * 等的是**这一刻**的 `chain`：`flushPending()` 把合并器里的推上链之后，`chain` 的尾巴就是这一刻挂着的
   * 最后一笔，`then` 在它（以及排在它前面、还在飞的每一笔）落定之后才跑。之后再排进来的不等——那是
   * 作者等的这一下之后又做的事，不在这次要问的范围里。
   */
  const settle = (): Promise<boolean> | null => {
    // 扣着等作者选的那几格（BASECHECK）同 keep 失败：屏幕上有、包里没有。
    const keeping = () => slots.some((slot) => slot.keepFailed) || conflicts.size > 0;
    if (pending.size === 0 && outstanding === 0 && !keeping()) return null;
    const before = failures;
    const resetsBefore = resets;
    flushPending();
    return chain.then(() => failures === before && resets === resetsBefore && !keeping());
  };

  const queue: WriteQueue = {
    register: register as WriteQueue["register"],
    write: (job) => {
      // 多片：失败时所有槽一起回滚，所以不绑在某一槽上。
      const unchanged = job.unchanged;
      const send =
        unchanged === undefined
          ? job.send
          : () => (slots.every((slot) => !slot.keepFailed && !slot.maybeWritten) && unchanged() ? Promise.resolve(null) : job.send());
      submit(job.describe, "rollback", null, send, () => job.confirm(), undefined, job.settled, job.answered);
    },
    flush: flushPending,
    settle,
    unsaved: () => pending.size > 0 || outstanding > 0 || slots.some((slot) => slot.keepFailed) || conflicts.size > 0,
    retry: flushPending,
    snapshotBases: () => {
      const before = new Map<Pending, BaseCells>();
      for (const item of [...pending.values(), ...queuedAll.values()]) {
        if (item.baseCheck === undefined || item.pinned !== undefined) continue;
        before.set(item, item.baseCheck.base(item.slot.confirmed, item.merged));
      }
      return () => {
        for (const [item, was] of before) {
          if (item.baseCheck === undefined || item.pinned !== undefined) continue;
          if (!sameCells(was, item.baseCheck.base(item.slot.confirmed, item.merged))) item.pinned = was;
        }
      };
    },
    conflicts: conflictList,
    keepMine: (key) => {
      const held = conflicts.get(key);
      if (held === undefined) return;
      conflicts.delete(key);
      // 先重发再收尾：重发那一笔一上链顶栏就是「保存中」，不先闪一下「已保存」。
      held.resend();
      afterChoice();
    },
    takeLatest: (key) => {
      const held = conflicts.get(key);
      if (held === undefined) return;
      conflicts.delete(key);
      held.check.show(held.current);
      afterChoice();
    },
    /**
     * 四件一起做，一个请求都不发。每一件为什么缺不得，见 `WriteQueue.resetConfirmed`。
     *
     * **它不碰任何一槽的 `confirmed`**：新包长什么样只有调用方知道，所以那一步是
     * 调用方紧接着的逐槽 `commit`。这里做的全是「把还指着旧包的引线拆掉」。
     */
    resetConfirmed: () => {
      // 一：在途作废。排在这之前发出去、还没回来的那些，回来时 epoch 已经对不上，
      // 于是既不 confirm 也不触发回滚——它们算的是另一个包里的事。**正在等它们的 `settle` 要知道**：记一次（`resets`）。
      epoch += 1;
      resets += 1;
      // 二：合并器清空。压在防抖里的是**旧包的内容**，让它到点自己发出去，就是拿
      // 还原前的字覆盖作者刚还原出来的包。
      pending.clear();
      queuedKeeps.clear();
      queuedAll.clear();
      // 扣着等作者选的那几格也属于旧世界（BASECHECK）：新包是刚读回来的，屏幕上那一份跟着换了。
      const hadConflicts = conflicts.size > 0;
      conflicts.clear();
      if (hadConflicts) tellConflicts();
      stopTimer();
      stopRetry();
      retryAttempt = 0;
      // 三：所有槽的 keep 失败清掉。那次失败属于旧世界；留着它，这一槽会永远被
      // 排除在回滚之外（规格 5.2 第 2 条），从此和磁盘各走各的。
      for (const slot of slots) {
        slot.keepFailed = false;
        slot.landedAhead = false;
        slot.maybeWritten = false;
      }
      /**
       * 四：上一次失败的痕迹收干净。**横条、顶栏那颗点、链自己记着的 `failed`
       * 是同一件事的三个说法**——留下任意一个，作者看到的就是一句讲已经不存在的
       * 那个包的话。新包是刚从磁盘读出来的，屏幕上每一个字都在包里，`idle` 说的
       * 正是这件事：这个包载入之后一次都还没写过。
       */
      failed = false;
      handlersRef.current.onFailure(null, false);
      status("idle");
    },
  };
  // 上面那个 effect 的正文。`pending` 和 `stopTimer` 到这一行才都在手上。
  // 两件事缺一不可，理由是它们守的不是同一个洞：清合并器守的是「有人拿着这个
  // queue 在卸载之后又调了一次 `flush`」，停定时器守的是「这一屏关掉之后还在这台
  // 机器上留着一个到点要跑的回调」。
  disposeRef.current = () => {
    pending.clear();
    queuedKeeps.clear();
    queuedAll.clear();
    conflicts.clear();
    stopTimer();
    stopRetry();
  };

  queueRef.current = queue;
  return queue;
}

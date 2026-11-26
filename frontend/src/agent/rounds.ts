/**
 * 把一条脉络摊成「轮」——作者问的一句、本轮的上下文清单、agent 这一轮调过的
 * 工具、以及回答。
 *
 * 为什么不直接照着 assistant-ui 的消息列表画：`08-14` PRD:242-243 承诺的是
 * 「作者事后能完整看到 agent 还自己去看了什么」，那是**按轮**给的承诺，而消息
 * 列表里一轮会散成 1 条 user + 1 条 assistant + n 条 tool。分轮这件事本身要能
 * 单独验，所以它是这里的纯函数，不是组件里的一段 JSX。
 *
 * 上下文清单不在消息里：它走请求体的 `forwardedProps.contextText`，模型看得见、
 * 库里存了一份，但不会作为一条消息回到客户端。所以清单按**位置**配进来——第 n
 * 次发送对应第 n 轮，一次发送就是一轮。
 */

/**
 * 消息与消息片段的结构性形状。
 *
 * 刻意不 import assistant-ui 的类型：这一层要能在没有组件、没有 runtime 的情况
 * 下测。真类型对不对得上由 `contract.ts` 在编译期盯着——那边一改名，`npm run
 * typecheck` 就红，而不是这里静默地少画几个工具。
 */
// 提议快照的形状只认一份：清单读回来的条目用的是同一个判断（`writes.ts`）。
import { isChangeItemView, type ChangeItemView } from "../api/writes";
import { parseModeChanges, parseRoundMode, type ModeChange, type RoundMode } from "../api/aiMode";
import { parseAutoSteps, parseRoundAuto, type AutoStepRecord, type RoundAuto } from "./autoMode";
import { AUTO_RETRY_EVENT, parseAutoRetry, type AutoRetry } from "./autoRetry";
import { PERSONA_EVENT, parseStoredPersona, scanPersona, type RoundPersona } from "./persona";
import { parseFocus, sameFocus, type AgentFocus } from "./focus";
import { parseThreadSource, type ThreadSource } from "./externalThread";
import { parseForcedSkills, type ForcedSkill } from "./forcedSkills";
import { parseRoundMentions, type RoundMention } from "../mentionLinks";
import { parseRoundQuote, type RoundQuote } from "./quote";
import {
  LIVE_USAGE_EVENT,
  parseRoundLive,
  parseRoundModel,
  parseRoundUsage,
  parseRoundWriter,
  type RoundLive,
  type RoundMeta,
  type RoundModelInfo,
  type RoundUsage,
  type RoundWriter,
} from "./roundUsage";
import { draftedHandoffId, WRITE_PROSE } from "./handoff";

export type RoundMessagePart = { readonly type: string };

export type RoundMessage = {
  readonly role: string;
  readonly content: readonly RoundMessagePart[];
  readonly status?: { readonly type: string } | undefined;
};

export type ToolTrace = {
  readonly id: string;
  /**
   * 模型给这一次调用的 id（`tool_call_id`）：本次会话里是流过来的 `toolCallId`，读回来的是后端那一段的 `callId`——两边是同一个串。
   * 气泡上的引用块指一块方向时认它（`quote.ts`，作者 10-11），后端也照它核「这一块在这条对话里」。不知道（读回来那一段没给）是 `null`；
   * 不传等于 `null`。**`id` 不换成它**：读回来的轮次 `id` 按段的位置编（理由见 `storedSegment`）。
   */
  readonly callId?: string | null;
  readonly name: string;
  /** 模型送进去的参数，原样的 JSON 文本。 */
  readonly args: string;
  /** 工具返回；`null` 表示这一次还没回来。 */
  readonly result: string | null;
  /**
   * 这一次调用往变更清单里记下的那一条的 id；`null` = 它没往清单里记东西。
   *
   * 作者 2026-09-09 实测提的第 12 条：「当工具使用了 propose* 后，直接在下方渲染
   * 卡片显示变更清单」。要渲染那张卡，先得知道**是哪一条**——而 `result` 到这里
   * 已经是 `renderToolValue` 之后的串字，`{"item": {"id": …}}` 那层结构在那一步
   * 就没了。所以 id 在**造段的时候**从原样的返回值上取一次，存在段上。
   *
   * **只取 id，别的字段一个都不看。** 嵌在工具返回里的那份 `item` 是提议那一刻的
   * 快照——`backend/change_set.py` 的 `append_item` 里 `status` 写死是 `"pending"`
   * ——采纳、放弃、被顶掉之后它一个字都不会变。卡片要按这个 id 去**活的**清单
   * （`listChangeSets` / `listChangeItems`）上取，照快照画就是画一张永远停在
   * 「待定」的卡。
   */
  readonly proposedItemId: string | null;
  /**
   * 记下的那一条是哪一类（`text.replace`、`material.add`……）；`null` = 没记东西，或者返回里没有这一格。
   *
   * 「回复」里同一轮同一类的几条合成一行（作者 2026-09-21「一轮 37 条感觉可以合并一下……比如新~~资料卡~~参考资料（作者 09-24 改的名）：
   * A；B；C」）要它当归堆的键。**上面那条「只取 id」的规矩对它不适用，理由也在那条规矩里**：快照不能信
   * 的是会变的格子（`status`、作者改过的 `payload`），而**一条提议是哪一类，从记下的那一刻起就不会再变**
   * ——后端没有任何一条路改 `kind`。从快照上取，一轮一画出来就知道该怎么合，不必等清单读回来、先摊开
   * 再收起来跳一下。行上摆的名字、依据、状态照旧去活的清单上取（`ChangeListTab` 的 `summaryOf`）。
   */
  readonly proposedKind: string | null;
  /**
   * 记下的那一条**整条快照**（提议那一刻的样子）；`null` 同上，或者返回里那一条的形状不对（`isChangeItemView`）。
   *
   * 只用它从记下那一刻起不变的那几格，**`status` 一概不读**（快照里永远是 `pending`，见上面 `proposedItemId`）：
   *
   * - `base`：设定卡那几类（描述、在场区间）的类名按目标是概念还是关系分两个（`changeList.ts` 的 `categoryNameOf`），
   *   那一格只认 `base.kind`——后端按 id 反查出来的真身。
   * - `target` / `payload` / `variantGroup`：「回复」里「同一处连着改了几次」按段流算（`CollabRound` 的
   *   `ProposalGrouping.sameSpot`），看的是 AI 那一轮**提了什么**——`payload` 取 AI 的原话，作者后来「改一改」过的那一版
   *   不在这里。~~另读一份这条对话的清单来算~~：多一趟读，还得等它回来才知道怎么摆（先摊开再收起来跳一下），而同类那一行
   *   本来就是按段流算的。
   *
   * 卡上画什么、状态句、展开里每一步，照旧去活的清单上取。
   */
  readonly proposedItem: Readonly<ChangeItemView> | null;
  /**
   * 这一次**什么都没读到**（工具返回里 `found: false`）。
   *
   * 它和「失败」是两件事，所以不能并进 `hiddenFromAuthor`（`:180` 那一条的口径写死
   * 是「只认 `error`，不放宽」，而且那条口径是对的）：查不到是一次**正常的返回**，
   * agent 据此改了主意，作者该在工具列表里看见这一次尝试。
   *
   * 但它不能进「根据：」那一块。列进去就是告诉作者「我读了沈砚这张卡」，而事实是
   * 那张卡不存在——「根据」这一块的全部价值就是它列的每一样东西都真的到过 agent
   * 手上。所以这一位单独存着，由 `toolSummary.ts` 的 `basisLines` 过滤。
   */
  readonly missed: boolean;
  /**
   * 读技能（`read_skill`）**读到手的那一项技能叫什么**——回包里的 `name`（`backend/skills.py` 的 `read_skill`：`{found: true, name, body}`），
   * 不是 AI 传进去的那一格（那一格可能是文件夹名、可能是名字）。别的工具、没读到的（`found: false`）都是 `null`；不传等于 `null`。
   *
   * 「参考了」那一排要它（作者 10-14：「读取技能的话，也要添加到 参考了 的那些小标记里」）。同 `proposedItemId`：到这一层 `result` 已经
   * 是渲染过的一串字，回包那层结构在那一步就没了，所以**造段的时候**从原样的返回值上取一次（`skillNameOf`），三条造段的路都取。
   */
  readonly skillName?: string | null;
  /**
   * 写交接单（`draft_handoff`，作者 10-26 再改）那一次写的是哪一张交接单——回包里的 `handoff_id`。「回复」里在这一次调用的位置挂那张交接单卡（`CollabThread`
   * 按它去活的那一份交接单上取，同 `proposedItemId`：快照里的版本、状态会过期）。别的工具、回包没有这一格都是 `null`；不传等于 `null`。三条造段的路都取。
   */
  readonly handoffId?: string | null;
  /**
   * 外部对话里**被后台退回**的那一次调用（MCP 第一步 1b，设计 4.3「被后台退回的调用照样一行，写退回的那句话——『看得见它有没有乱来』就靠这一栏」）：
   * 回包 `{error, message}` 里的 `message`。网页里自己的对话照旧不画这种（`hiddenFromAuthor`：模型漏填一格那种失败作者不用看），只有外部对话留下来，
   * 卡上写「没成：……」。别的调用都是 `null`；不传等于 `null`。
   */
  readonly refused?: string | null;
};

/**
 * 这一轮里 agent 做过的一件事，**按发生顺序**。
 *
 * 三种 kind 与后端同名同序（`design.md` §2.1）。为什么要有顺序：作者要看的是
 * 「先想了什么才去调工具、调完又想了什么」——`tools` 和 `answer` 各自拍平成一
 * 坨，正好丢掉的就是这条信息。
 *
 * 工具段直接装 `ToolTrace` 而不是把字段摊开：`tools` 就是这些段挑出来的那一列
 * （见下面 `toolsOfSegments`），两处装的是同一个对象，不存在「段里的工具」和
 * 「`tools` 里的工具」讲得不一样的余地。
 *
 * 认不出的 kind **整段跳过**，不抛异常、不影响同轮别的段——沿用这一层一贯的
 * 宽容姿态。
 */
export type RoundSegment =
  | { readonly kind: "thinking"; readonly text: string }
  | { readonly kind: "tool"; readonly tool: ToolTrace }
  | { readonly kind: "text"; readonly text: string };

export type Round = {
  readonly id: string;
  /** 作者这一轮说的话。 */
  readonly question: string;
  /**
   * 本轮开场上下文清单的原文；`null` 表示这一轮的清单不在手上（重开之后从库
   * 里读回来的轮次，若服务端没给这一项）。**`null` 和空串不是一回事**：空串是
   * 「这一轮没带清单」，`null` 是「不知道带了什么」。
   */
  readonly contextText: string | null;
  /**
   * 这一轮的**唯一真相**：`tools` 与 `answer` 都是它的投影（`design.md` §2.2）。
   * 界面按这一条渲染，另外两个字段留给不关心顺序的读法。
   */
  readonly segments: readonly RoundSegment[];
  readonly tools: readonly ToolTrace[];
  readonly answer: string;
  /**
   * 这一轮的回答**读不出来**（不是「agent 没说话」）。
   *
   * 只可能出现在从作品包里读回来的轮次上：那一轮的消息是用更新 schema 写下的，
   * 这一版解不动。服务端此时给的 `answer` 是空串——**空串在界面上和「他那轮什么
   * 都没说」长得一模一样**，而这两件事对作者的意义完全相反。所以要有这一位，
   * 让界面能把话说明白。
   *
   * 本次会话里发生的轮次永远是 `false`：那些消息是刚刚流过来的，没有解不动的余地。
   */
  readonly answerUnavailable: boolean;
  /** 这一轮还在跑。 */
  readonly running: boolean;
  /**
   * 作者说这一句是什么时候（ISO 时刻串）。协作栏每一轮顶上那一行「第 N 轮 · 3 小时前」、导航条小卡上的时间
   * 都读它。
   *
   * 库里读回来的轮次用服务端给的 `createdAt`（后端一直在给，从前这里没收）；本次会话里的轮次用发送那一刻的
   * 本机时间（`buildRounds` 的 `sentAt`，和清单原文同一种按发送顺序配回的办法）。**不知道就是 `null`**：服务端
   * 没给、或者这一轮的发送时刻没记下来，界面上就只写「第 N 轮」，不编一个时间。
   */
  readonly createdAt: string | null;
  /**
   * 这一轮问的时候钉在哪：光标所在那一章，或者整本书（书里还没有章的时候）。接续规则（`continuation.ts`）拿
   * **最后一轮**的这一格（落在哪一章，`focusChapterId`）和 `createdAt` 判「这一句还是不是同一件事」；抬头照它印
   * 「整本书」或那一章（`CollabRound`，只在第一轮和换了焦点的那一轮印，见 `showsFocusAt`）。~~`chapterId`：只记章~~——
   * 空书上说的那几轮钉在整本书上，只记章的话它们和「认不出」是同一个 `null`，抬头上就印不出「整本书」。
   *
   * 库里读回来的轮次从服务端那一轮自己的 `focus` 认（`5653a81` 起每一轮各写各的）；本次会话里
   * 的轮次用发送那一刻真的送出去的那个焦点（`buildRounds` 的 `sentFocus`，和 `createdAt` 同一种
   * 按发送顺序配回的办法）。**不知道就是 `null`**，同 `createdAt` 那条规矩——认不出来的当「判不出
   * 是不是跨章」，规则那一侧按「不打断」走，不编一个章。
   */
  readonly focus: AgentFocus | null;
  /**
   * 这一轮作者在「上下文」里点名直接带上的技能（作者 10-10，`forcedSkills.ts`），按点名的先后。「过程」第 1 步写「带上技能「…」」。
   * 库里读回来的轮次从服务端那一轮的 `forcedSkills` 认；本次会话里的轮次用发送那一刻真的随请求走的那几项（`buildRounds` 的
   * `sentForcedSkills`，同 `contextText` 那一种按发送顺序配回的办法）。没有这一格 = 这一轮没带。
   */
  readonly forcedSkills?: readonly ForcedSkill[];
  /**
   * 作者这一句引用的是上文哪一块（作者 10-11，`quote.ts`）：气泡顶上那一条引用块。库里读回来的轮次从服务端那一轮的 `quote` 认；本次会话
   * 里的轮次用发送那一刻交出去的那一份（`buildRounds` 的 `sentQuotes`，同 `contextText` 按发送顺序配回）。没有这一格 = 没引用。
   */
  readonly quote?: RoundQuote | null;
  /**
   * 作者这句话里 @ 点名的几样（作者 11-21，单子 order-mention-link）：气泡上那几截画成带图标的链接。库里读回来的轮次从服务端那一轮的 `mentions` 认
   * （老后端没有这一格 = `[]`）；本次会话里的轮次用发送那一刻交出去的那一份（`buildRounds` 的 `sentMentions`，同 `sentQuotes`）。没有这一格 = 没点名。
   */
  readonly mentions?: readonly RoundMention[];
  /**
   * 这一轮是作者点「停止回复」停下的（作者 2026-10-15）：气泡底下写「已停止」，说到一半的那段话照旧摆着。库里读回来的轮次从服务端那一轮的
   * `ended`（`"stopped"`）认；本次会话里的轮次用作者按停止那一下记下的（`buildRounds` 的 `sentStopped`，同 `contextText` 按发送顺序配回）。
   * 没有这一格 = 没停（跑完了、出错了、还在跑）。
   */
  readonly stopped?: boolean;
  /**
   * 这一轮半路出错、没有说完（EXP-BATCH3 单 13 · U5）：气泡底下照「无响应」那一块说「这一轮没有说完」，最后一轮带「重试」。库里读回来的轮次从服务端那一轮的
   * `ended`（`"failed"`）认；本次会话里的轮次用出错那一下记下的（`buildRounds` 的 `sentFailed`，同 `stopped`）。~~只认 `stopped`，`failed` 那一种
   * 「气泡上有它自己的话」~~：那句话只活在本次会话里（最后一轮的 `roundFailure`），下一轮一发、一刷新就没了，截断的半句看着像说完了。没有这一格 = 没出错。
   */
  readonly failed?: boolean;
  /**
   * 这一轮用了多少、用的哪个模型（作者 2026-10-15，`roundUsage.ts`）：气泡底下那一行、抬头那一行右边那一格（作者 10-16 从右上角挪过去）。库里读回来的轮次从服务端那一轮的
   * `usage` / `model` 认；本次会话里的轮次是这一轮结束后按 runId 要回来的那一份（`buildRounds` 的 `sentMeta`，同 `contextText` 按发送顺序
   * 配回），还没要回来时没有。老轮次是后端从存档推的（作者 10-16，没有耗时、TPS）；没有这一格（存档里也推不出来、还没要回来）= 不画。
   */
  readonly usage?: RoundUsage | null;
  readonly model?: RoundModelInfo | null;
  /**
   * 这一轮交出去写正文那几次用了多少（正文模型第 1 步，`roundUsage.ts` 的 `RoundWriter`）：气泡底下分两份写。库里读回来的轮次从服务端那一轮的 `writer` 认；
   * 本次会话里的轮次同 `usage`，是按 runId 要回来的那一份（`sentMeta`）。没交出去写过、还没要回来、老后端没这一格 = `null` / 没有：底下照旧一行。
   */
  readonly writer?: RoundWriter | null;
  /**
   * 进行中那一行（作者 10-16，`roundUsage.ts` 的 `RoundLive`）：本次会话里的轮次，后端在流里插的最新那一份；跑完、按 runId 要回来那一份
   * （`usage` / `model`）之前也留着，画在那里的就是最后一份。库里读回来的轮次没有。
   */
  readonly live?: RoundLive | null;
  /**
   * 这一轮里后端自动重试过的那几次（合同 `contracts/auto-retry.json` 的 `event`，`autoRetry.ts`）：每一次请求各自最多重试一次，一轮里可以有几条。
   * `answered`：重试之后又流来了字或工具调用（这一次重试成了）。本次会话里的轮次才有；库里读回来的没有（流里那一条不进库）。
   */
  readonly autoRetries?: readonly RoundAutoRetry[];
  /**
   * 这一轮用的 AI 人设（单子 order-fe-persona，`persona.ts`）：「回复」那一栏画改写后的字、抬头带「人设：{名称}」。没有这一格 / `null` = 没用人设
   * （关着、开着没选、旧轮），画法和现在一模一样。IFACE 之前没有哪一处填它；到了照合同从流里那一条事件、读回来的那一轮填。
   */
  readonly persona?: RoundPersona | null;
  /**
   * 这一轮是自动模式替作者发的（作者 10-21，`autoMode.ts`）：哪一次开跑、第几步。气泡换颜色、抬头「AI 自动 · 第 N 步」。库里读回来的轮次从
   * 服务端那一轮的 `auto` 认（刷新以后照样）；本次会话里的轮次用发送那一刻带出去的那一份（`buildRounds` 的 `sentAuto`，同 `contextText` 按
   * 发送顺序配回）。没有这一格 / `null` = 作者自己发的（第 0 步那一句也是）。
   */
  readonly auto?: RoundAuto | null;
  /**
   * 挂在这一轮后面的替身那几步（读对话时每一轮的 `autoSteps`，按先后）：第 N 步的拍板记在第 N−1 步那一轮后面。刷新以后「AI 自动」气泡上那一行
   * 「采纳了 2 条……」从这里读。本次会话里的轮次没有（那几步的结局这一格自己记着）。
   */
  readonly autoSteps?: readonly AutoStepRecord[];
  /**
   * 这一轮当时是哪一档（三个模式，作者 10-26，`api/aiMode.ts`）：只读锁定 / 允许修改·复核 / 允许修改·连贯，全自动模式那几轮是 `auto`。气泡上标出来
   * （`auto` 那几轮照旧「AI 自动 · 第 N 步」，不另标）。库里读回来的轮次从服务端那一轮的 `mode` 认；本次会话里的轮次同 `usage`，是按 runId 要回来的那一份
   * （`sentMeta`）。旧轮、老后端、还没要回来 = `null` / 没有：什么都不标。
   */
  readonly mode?: RoundMode | null;
  /** 本次会话里发生的，还是重开之后从作品包里读回来的。 */
  readonly source: "live" | "stored";
};

function isTextPart(part: RoundMessagePart): part is RoundMessagePart & { text: string } {
  return part.type === "text" && typeof (part as { text?: unknown }).text === "string";
}

/**
 * 思考片段。**今天被静默丢掉的就是这一支**（`prd.md` §1.3）：`REASONING_*` 事件
 * 一路到了 `message.content` 里，只是 `type === "reasoning"` 谁都不认，于是它安静
 * 地消失，一条报错都没有。
 *
 * 只按**流式路**（`RunAggregator`）的形状写：reasoning 片段与文本段同处一条
 * assistant 消息，按发生序排好。快照路（`fromAgUiMessages`，reasoning 单独成一条
 * 消息）**不加分支**——那条路只由 `MESSAGES_SNAPSHOT` 触发，我们的后端从不发它，
 * 加了就是一段永远跑不到、也没法证伪的代码（`implement.md` 波 0 结论）。
 */
function isReasoningPart(
  part: RoundMessagePart,
): part is RoundMessagePart & { text: string } {
  return part.type === "reasoning" && typeof (part as { text?: unknown }).text === "string";
}

function isToolCallPart(
  part: RoundMessagePart,
): part is RoundMessagePart & {
  toolCallId: string;
  toolName: string;
  argsText?: unknown;
  result?: unknown;
} {
  const candidate = part as { toolCallId?: unknown; toolName?: unknown };
  return (
    part.type === "tool-call" &&
    typeof candidate.toolCallId === "string" &&
    typeof candidate.toolName === "string"
  );
}

/** 工具返回可能是对象也可能已经是字符串；两种都要能读出来给作者看。 */
function renderToolValue(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/**
 * 这一次工具调用**不进段流**。三条造段的路共用这一条，不写三份。
 *
 * 两种情况不进：
 *
 * 1. **失败了**：结果是个对象（不是 `null`、不是数组），并且有一个值是字符串的
 *    `error` 键。作者不该看见一次被后端当场退回的调用——模型漏填了「改哪一刻」，
 *    后端退回、模型自己重提了一次，面板却照旧印着那条被退回的提议；而且因为 `at`
 *    这个键根本不在参数里，摘要还会替它补一句「在「初始」」。**它没提议过这件
 *    事。** 静默退回让模型自己重提就好。
 *
 *    口径**只认 `error` 这一条，不放宽**。`{"found": false}` 不算失败：那是「查
 *    了，没有」，是一个正经答案，作者应该看得见模型查过。
 *
 * 2. **结果还没回来**：活的那条路上是 `undefined`（聚合器只在结果到了之后才写
 *    `result`），存下来那条路上是 JSON `null`（后端投影里那次调用配不上一个返回，
 *    就落成 `null`）——同一件事的两种写法，所以两个值一起收。
 *
 *    **这是一个写下来的决定，不是漏掉的分支。** 没回来就还不知道它成没成功，先印
 *    出来等于「先印，失败了再撤」，而面板上撤不掉。两条代价，认了：一次**成功**的
 *    调用，那一行比原来晚一拍才出现；一轮在工具结果回来之前就断了，那一行**永远
 *    不会出现**。
 *
 * 收的是**原样的**结果值，不是 `renderToolValue` 之后的那串字：`null` 渲染出来是
 * `"null"` 这个字符串，到那一步就分不出「没回来」和「返回了一个字面量 null」了。
 *
 * **只有一个例外：交给正文模型写（`write_prose`）出错照样进段流**（单子 order-fe-writer-model 第 2 条：「出错时显示那句人话」）。它出错说的多半不是
 * 「模型漏填了一格」，而是正文那一边的事——选的正文模型用不了、额度用完、被停在半路、锁着、笔记没写——作者要看得见那一句（作者 10-15：「看似生效实则
 * 还在用之前模型」）；它也不记提议，不会印出一条没提过的提议。认的是工具名加形状：`{error, message}`，`message` 是后端的人话；没有人话那一句的照旧不进。
 */
function hiddenFromAuthor(name: string, result: unknown): boolean {
  if (result === undefined || result === null) return true;
  if (typeof result !== "object" || Array.isArray(result)) return false;
  if (typeof (result as { error?: unknown }).error !== "string") return false;
  const message = (result as { message?: unknown }).message;
  return !(name === WRITE_PROSE && typeof message === "string" && message.trim() !== "");
}

/**
 * 这一次调用往变更清单里记下了哪一条。**三条造段的路共用这一条，不写三份**——
 * 和上面 `hiddenFromAuthor` 同一个理由：少一处的症状是本次会话里卡片在，重开
 * 作品之后同一轮的卡片没了，而那时候没有任何一处会报错。
 *
 * 收的是**原样的**返回值，不是 `renderToolValue` 之后那串字。**不许把那串字
 * `JSON.parse` 回去**：那是把刚扔掉的结构再猜一遍，而且 `renderToolValue` 对
 * `typeof value === "string"` 是原样返回的，parse 会在那一支上炸。
 *
 * ## 认的是返回的形状，不是工具的名字
 *
 * 十二个 `propose_*` 的返回都是 `{"message": "已记入清单第 N 条", "item": {…}}`
 * ——后端那边只有三处这么返回（`agent_tools.py` 的 `propose_text_change`、
 * `propose_description_change`、`_append_structural`），十二个工具全从这三处出去，
 * `item` 就是 `change_set.py` 的 `append_item` 回的整条 `change_item` 行。
 *
 * 按形状认而不是按名字认，是为了**不在这一侧再抄一份工具名单**。抄一份短名单，
 * 后端哪天加第十三个提议工具，这里不会红、不会报错，只是那一次调用底下再也不长
 * 卡片了。「返回里带没带一条落库的条目」是这件事本身的证据，工具叫什么名字只是
 * 它的一个相关物。
 *
 * 失败的调用轮不到这里：`hiddenFromAuthor` 已经把带 `error` 的整段挡在段流外面。
 */
function proposedItemIdOf(result: unknown): string | null {
  if (typeof result !== "object" || result === null || Array.isArray(result)) return null;
  const item = (result as { item?: unknown }).item;
  if (typeof item !== "object" || item === null || Array.isArray(item)) return null;
  const id = (item as { id?: unknown }).id;
  // 空串不算 id：拿它去清单上找，找不到，屏幕上就出现一句「这一条已经不在清单上」
  // ——而真相是这次返回压根没给 id。两件事不该长成一个样。
  return typeof id === "string" && id !== "" ? id : null;
}

/**
 * 同 `proposedItemIdOf`，取的是那一条的 `kind`。只在 id 也取得到时才给：没有 id 的那一段不画卡，也就没有
 * 什么要归堆的。为什么这一格可以信快照，见 `ToolTrace.proposedKind`。
 */
function proposedItemOf(result: unknown): Readonly<ChangeItemView> | null {
  const itemId = proposedItemIdOf(result);
  if (itemId === null) return null;
  /*
    第几版那两格（be 514bda6）之前记下的快照没有它们：补成「自己是这一家第一版」再认，不然旧书里每一轮的快照都认不出、整轮的卡都不归堆。
    清单那一路（`isChangeItemView`）照旧要求带着。
  */
  const item = { versionRootId: itemId, versionNumber: 1, ...((result as { item: object }).item) };
  return isChangeItemView(item) ? item : null;
}

function proposedKindOf(result: unknown): string | null {
  if (proposedItemIdOf(result) === null) return null;
  const kind = ((result as { item: { kind?: unknown } }).item).kind;
  return typeof kind === "string" && kind !== "" ? kind : null;
}

/**
 * 这一次读**什么都没读到**。见 `ToolTrace.missed`：它不是失败，只是不能当根据。
 *
 * **三条造段的路共用这一条，不写三份**——和 `hiddenFromAuthor` / `proposedItemIdOf`
 * 同一个理由：少一处的症状是活脉络里那一行不进「根据」、重开作品之后同一轮它又
 * 进去了，而那时候没有任何一处会报错。
 *
 * 收的是**原样的**返回值，不是 `renderToolValue` 之后那串字。**不许把那串字
 * `JSON.parse` 回去**，理由同 `proposedItemIdOf`：那是把刚扔掉的结构再猜一遍，而且
 * `renderToolValue` 对 `typeof value === "string"` 是原样返回的，parse 会在那一支上炸。
 *
 * 判据只有一条：**返回是个对象（不是 `null`、不是数组），并且 `found === false`。**
 * 别的一律不算——`found` 缺席是「这个工具不回答找没找到这件事」，不是「没找到」。
 *
 * 十二个 `propose_*` 的返回里**没有 `found` 这个键**（`agent_tools.py` 那三处出去的
 * 都是 `{"message": …, "item": {…}}`），所以它们在这里永远是 `false`。这不是漏判：
 * 提议本来就进不了「根据」那一块，挡它的是 `basisLine` 那一侧的 `null`，不是这一位。
 * 写在这里免得下一个人以为这是一条没盖到的路。
 */
function missedLookup(result: unknown): boolean {
  if (typeof result !== "object" || result === null || Array.isArray(result)) return false;
  return (result as { found?: unknown }).found === false;
}

/** 读技能读到手的那一项叫什么（见 `ToolTrace.skillName`）：只认 `read_skill`、回包是对象、`found: true`、`name` 是非空字符串。 */
function skillNameOf(name: string, result: unknown): string | null {
  if (name !== "read_skill") return null;
  if (typeof result !== "object" || result === null || Array.isArray(result)) return null;
  const { found, name: skill } = result as { found?: unknown; name?: unknown };
  return found === true && typeof skill === "string" && skill.trim() !== "" ? skill : null;
}

/**
 * 一条消息的片段**按原序**产成段。
 *
 * 原来这里是 `textOf` / `toolsOf` 各扫一遍 `content`——两遍各自拍平，顺序在第一
 * 遍就丢了，而且思考那一支两边都不认。改成走一遍出一条有序的段流，`tools` 与
 * `answer` 从它派生（`design.md` §4.1）。
 */
/** 一轮里自动重试过的一次：流里那一条，和它之后有没有又流来东西（`answered`：这一次重试成了）。 */
export type RoundAutoRetry = { readonly retry: AutoRetry; readonly answered: boolean };

/**
 * 按原序扫一条 assistant 消息：碰到自动重试那一块（`AUTO_RETRY_EVENT` 的 `data`）记一条没答上的；之后碰到一段字（非空）或一次工具调用，前面记着的都算答上了。
 * 跨消息接着用同一份 `held`（一轮里 assistant 消息可能不止一条）。
 */
function scanRetries(message: RoundMessage, held: RoundAutoRetry[]): RoundAutoRetry[] {
  let out = held;
  for (const part of message.content) {
    const data = part as { type: string; name?: unknown; data?: unknown };
    if (data.type === "data" && data.name === AUTO_RETRY_EVENT) {
      const retry = parseAutoRetry(data.data);
      if (retry !== null) out = [...out, { retry, answered: false }];
      continue;
    }
    const answered = (isTextPart(part) && part.text.trim() !== "") || isToolCallPart(part);
    if (answered && out.some((one) => !one.answered)) out = out.map((one) => (one.answered ? one : { ...one, answered: true }));
  }
  return out;
}

/** 消息里人设那几块（`PERSONA_EVENT` 的 `data`，合同 `contracts/persona.json` 的 `event`），按先后。拼成什么样由 `scanPersona` 认。 */
function personaValuesOf(message: RoundMessage): unknown[] {
  const found: unknown[] = [];
  for (const part of message.content) {
    const data = part as { type: string; name?: unknown; data?: unknown };
    if (data.type === "data" && data.name === PERSONA_EVENT) found.push(data.data);
  }
  return found;
}

/** 消息里后端插的进行中那几份（`LIVE_USAGE_EVENT` 那一块 `data`）。认不出的跳过。 */
function liveOf(message: RoundMessage): RoundLive[] {
  const found: RoundLive[] = [];
  for (const part of message.content) {
    const data = part as { type: string; name?: unknown; data?: unknown };
    if (data.type !== "data" || data.name !== LIVE_USAGE_EVENT) continue;
    const live = parseRoundLive(data.data);
    if (live !== null) found.push(live);
  }
  return found;
}

function segmentsOf(message: RoundMessage): RoundSegment[] {
  const segments: RoundSegment[] = [];
  for (const part of message.content) {
    if (isTextPart(part)) {
      segments.push({ kind: "text", text: part.text });
    } else if (isToolCallPart(part)) {
      // 失败的、还没回来的，这一段整段不进段流（见 `hiddenFromAuthor`）。丢的只是
      // 这一段：同一轮里别的工具段、别的正文照旧。
      if (hiddenFromAuthor(part.toolName, part.result)) continue;
      segments.push({
        kind: "tool",
        tool: {
          id: part.toolCallId,
          callId: part.toolCallId,
          name: part.toolName,
          args: typeof part.argsText === "string" ? part.argsText : "",
          result: renderToolValue(part.result),
          proposedItemId: proposedItemIdOf(part.result),
          proposedKind: proposedKindOf(part.result),
          proposedItem: proposedItemOf(part.result),
          missed: missedLookup(part.result),
          skillName: skillNameOf(part.toolName, part.result),
          handoffId: draftedHandoffId(part.toolName, part.result),
        },
      });
    } else if (isReasoningPart(part)) {
      segments.push({ kind: "thinking", text: part.text });
    }
    // 其它片段（source、file、image…）整段跳过：认不出一个，不能拖垮同轮别的段。
  }
  return segments;
}

/**
 * 段流的两个投影。**不许各算各的**（`design.md` §2.2）：两处分别扫消息，就会有
 * 一个「`answer` 与段流各说各话」的状态可以发生，而那时没有任何一处是权威。
 */
function textOfSegments(segments: readonly RoundSegment[]): string {
  return segments
    .filter((segment): segment is Extract<RoundSegment, { kind: "text" }> => segment.kind === "text")
    .map((segment) => segment.text)
    .join("");
}

function toolsOfSegments(segments: readonly RoundSegment[]): ToolTrace[] {
  return segments
    .filter((segment): segment is Extract<RoundSegment, { kind: "tool" }> => segment.kind === "tool")
    .map((segment) => segment.tool);
}

/**
 * @param messages     当前脉络的消息，按发生顺序。
 * @param contextTexts 第 n 次发送时送出的清单原文，按发送顺序。少于轮数时，
 *                     多出来的那些轮的 `contextText` 是 `null`（不知道），不是
 *                     空串（没带）。
 * @param sentAt       第 n 次发送的时刻（ISO 串），按发送顺序，和 `contextTexts` 同一种
 *                     按位置配回的办法。少于轮数时，多出来的那些轮的 `createdAt` 是 `null`。
 * @param sentFocus    第 n 次发送时钉在哪（某一章 / 整本书），同上按位置配回。少于轮数时是 `null`
 *                     ——接续规则据此当「判不出是不是跨章」，按不打断走。
 * @param sentQuotes   第 n 次发送引用的上文那一块（`quote.ts`），同上按位置配回。少于轮数时是 `null`（不画引用块）。
 * @param sentStopped  第 n 次发送那一轮作者按没按「停止回复」，同上按位置配回。少于轮数时是没停。
 * @param sentMeta     第 n 次发送那一轮结束后按 runId 要回来的用量和模型（`roundUsage.ts`），同上按位置配回。少于轮数、还没要回来时是 `null`（不画）。
 * @param sentMentions 第 n 次发送那句话里 @ 点名的几样（`mentionLinks.ts`，作者 11-21），同上按位置配回。少于轮数时是 `[]`（不画链接）。
 */
/**
 * 第 `index` 轮的抬头上印不印「这一轮钉在哪」。
 *
 * CONTROL 2026-10-01：**只在第一轮、以及焦点和上一轮不同的那一轮印**；和上一轮一样的照旧只有号与时间（「第 2 轮 ·
 * 刚刚」）。~~每一轮都印~~——那样一条一直在同一章的对话，每一轮都多一截同样的章名。本次发的轮次和库里读回来的轮次在
 * 同一份 `rounds` 里（`CollabThread` 的 `mergeRounds`），一起按先后比，所以「上一轮」可以是库里的、这一轮是本次的。
 *
 * 认不出的（`null`，旧记录没写焦点）也算一种「上一轮」：它后面那一轮认得出就印——说不清上一轮钉在哪时，这一轮钉在哪
 * 要说出来。这一轮自己认不出就没有东西可印，回 `false`。
 */
export function showsFocusAt(rounds: readonly Pick<Round, "focus">[], index: number): boolean {
  const round = rounds[index];
  if (round === undefined || round.focus === null) return false;
  return index === 0 || !sameFocus(rounds[index - 1].focus, round.focus);
}

export function buildRounds(
  messages: readonly RoundMessage[],
  contextTexts: readonly string[] = [],
  sentAt: readonly string[] = [],
  sentFocus: readonly (AgentFocus | null)[] = [],
  sentForcedSkills: readonly (readonly ForcedSkill[])[] = [],
  sentQuotes: readonly (RoundQuote | null)[] = [],
  sentStopped: readonly boolean[] = [],
  sentMeta: readonly (RoundMeta | null)[] = [],
  sentAuto: readonly (RoundAuto | null)[] = [],
  sentFailed: readonly boolean[] = [],
  sentMentions: readonly (readonly RoundMention[])[] = [],
): Round[] {
  const rounds: Round[] = [];
  let question = "";
  let segments: RoundSegment[] = [];
  let running = false;
  let open = false;
  let live: RoundLive | null = null;
  let retries: RoundAutoRetry[] = [];
  /** 这一轮流里人设那几块（`navelstar.persona`），收尾时拼成 `Round.persona`。 */
  let personaValues: unknown[] = [];

  const close = () => {
    if (!open) return;
    const index = rounds.length;
    rounds.push({
      id: `live-${index}`,
      question,
      contextText: index < contextTexts.length ? contextTexts[index] : null,
      createdAt: index < sentAt.length ? sentAt[index] : null,
      focus: index < sentFocus.length ? sentFocus[index] : null,
      forcedSkills: index < sentForcedSkills.length ? sentForcedSkills[index] : [],
      quote: index < sentQuotes.length ? sentQuotes[index] : null,
      mentions: index < sentMentions.length ? sentMentions[index] : [],
      stopped: sentStopped[index] === true,
      failed: sentFailed[index] === true,
      usage: sentMeta[index]?.usage ?? null,
      model: sentMeta[index]?.model ?? null,
      writer: sentMeta[index]?.writer ?? null,
      mode: sentMeta[index]?.mode ?? null,
      auto: sentAuto[index] ?? null,
      live,
      autoRetries: retries,
      persona: scanPersona(personaValues),
      segments,
      tools: toolsOfSegments(segments),
      answer: textOfSegments(segments),
      answerUnavailable: false,
      running,
      source: "live",
    });
    question = "";
    segments = [];
    running = false;
    open = false;
    live = null;
    retries = [];
    personaValues = [];
  };

  for (const message of messages) {
    if (message.role === "user") {
      close();
      open = true;
      question = textOfSegments(segmentsOf(message));
      continue;
    }
    if (message.role !== "assistant") continue;
    // 一条没有 user 打头的 assistant 消息也要能显示出来：宁可画一轮没有问句的，
    // 也不要把 agent 说过的话吞掉。
    open = true;
    // **跨消息累加**：一轮里 assistant 消息可能不止一条（这里按 user 消息切轮），
    // 每条只覆盖不追加的话，前面那些消息里的思考和工具全丢。
    segments = [...segments, ...segmentsOf(message)];
    running = message.status?.type === "running";
    // 进行中那一份：一轮里 assistant 消息可能不止一条（换了一条消息也接着报），取第几份最大的那一份。
    for (const found of liveOf(message)) {
      if (live === null || found.seq > live.seq) live = found;
    }
    retries = scanRetries(message, retries);
    personaValues = [...personaValues, ...personaValuesOf(message)];
  }
  close();

  return rounds;
}

/**
 * 重开之后从作品包里读回来的那一段，接在本次会话产生的那些轮之前。
 *
 * **两段都没换就交回上一次那一个数组**（EXP-BATCH3 单 14 · U3）：~~每次一个新数组~~——跟着它算的那几样（`versionVoices` 的 `useMemo`……）从来不中，每画一次
 * 全部重算。按库里那一段（数组本身）记上一次。
 */
const mergedRounds = new WeakMap<readonly Round[], { live: readonly Round[]; rounds: Round[] }>();
export function mergeRounds(stored: readonly Round[], live: readonly Round[]): Round[] {
  const held = mergedRounds.get(stored);
  if (held !== undefined && held.live === live) return held.rounds;
  const rounds = [...stored, ...live];
  mergedRounds.set(stored, { live, rounds });
  return rounds;
}

const NO_RESENT_NOTES: ReadonlyMap<string, never> = new Map<string, never>();

/**
 * 太长 → 自动压缩 → 重发成了（单 33 第二步返修 c，作者 11-11 批）：失败的那一次收起来，重发那一轮前面留一行小字（「已自动压缩第 1–N 轮并重新发送」）。
 * - `resent`：失败那一轮的 id → 记在那一行上的东西（这次压到哪几轮）。重发那一刻记下（`CollabThread` 太长那一路）。
 * - 收的条件：紧跟着失败那一轮的下一轮是同一句话的重发，而且答完了、没失败。还在跑、又失败了（`failed`，或者最后一轮的那一句失败还挂着
 *   `lastFailed`——失败那一句先落地、那一轮的 `failed` 后一拍才到）都照旧摆着。
 * - 收起来的那一轮**不在轮次里**（不只是不画）：刷新以后库里也没有它，轮次的号、跳转条、数都要和刷新以后一样。
 * 没收的时候交回原来那一个数组（身份不变，`RoundList` 照它 memo）。
 */
export function collapseResent<T>(
  rounds: readonly Round[],
  resent: ReadonlyMap<string, T>,
  lastFailed: boolean,
): { rounds: readonly Round[]; notes: ReadonlyMap<string, T> } {
  if (resent.size === 0) return { rounds, notes: NO_RESENT_NOTES };
  const hidden = new Set<string>();
  const notes = new Map<string, T>();
  rounds.forEach((round, index) => {
    const over = resent.get(round.id);
    const next = rounds[index + 1];
    if (over === undefined || next === undefined || next.question !== round.question) return;
    if (next.running || next.failed === true || (index + 1 === rounds.length - 1 && lastFailed)) return;
    hidden.add(round.id);
    notes.set(next.id, over);
  });
  return hidden.size === 0 ? { rounds, notes: NO_RESENT_NOTES } : { rounds: rounds.filter((round) => !hidden.has(round.id)), notes };
}

/**
 * `GET /agent/threads/{threadId}` 的四种结果。
 *
 * `unsupported` 是**读回来的东西不认识**：响应不是 2xx / 不是 JSON / 没有
 * `rounds`。它和 `absent`（404，服务端明确说这条脉络没有过一轮）是两件事，
 * 而且**不能画成同一个样子**——一次读失败画成空脉络，作者看到的是「我上次说的
 * 话没了」，然后他会去找记录。所以这一支要在界面上说出来。
 */
export type StoredThread =
  /**
   * `modeChanges`：这条对话从第一轮到最后一轮之间换过的档（三个模式，作者 10-26：「换档那一刻在对话里留一行『从 A 换到 B』」），后端只带这一段时间里的；
   * 老后端没有这一格，是空的。
   */
  /*
    `title` / `titleAt`：这条对话现在的 AI 标题（作者 11-18，单子 order-ai-thread-title）；没有是 `null`，老后端没有这一格是 `undefined`。
  */
  | {
      readonly kind: "ok";
      readonly rounds: Round[];
      readonly modeChanges: readonly ModeChange[];
      readonly title?: string | null;
      readonly titleAt?: string | null;
      /**
       * 外部对话的来源（MCP 第一步 1b，`externalThread.ts`）：外面的 AI 工具开的这一条带客户端自报的名字，网页上只读；网页里开的是 `null`。
       * 老后端没有这一格：`undefined`，当网页里的对话。（叫 `external` 不叫 `source`：每一轮上那个 `source` 说的是「活的 / 存下来的」。）
       */
      readonly external?: ThreadSource | null;
    }
  | { readonly kind: "absent" }
  | { readonly kind: "unreadable"; readonly message: string }
  | { readonly kind: "unsupported" };

type StoredToolCall = { name?: unknown; args?: unknown; result?: unknown };

function storedToolTrace(value: unknown, index: number): ToolTrace | null {
  if (typeof value !== "object" || value === null) return null;
  const call = value as StoredToolCall;
  if (typeof call.name !== "string") return null;
  if (hiddenFromAuthor(call.name, call.result)) return null;
  return {
    id: `stored-tool-${index}`,
    name: call.name,
    args: renderToolValue(call.args) ?? "",
    result: renderToolValue(call.result),
    proposedItemId: proposedItemIdOf(call.result),
    proposedKind: proposedKindOf(call.result),
    proposedItem: proposedItemOf(call.result),
    missed: missedLookup(call.result),
    skillName: skillNameOf(call.name, call.result),
    handoffId: draftedHandoffId(call.name, call.result),
  };
}

type StoredSegment = {
  kind?: unknown;
  text?: unknown;
  name?: unknown;
  args?: unknown;
  result?: unknown;
  callId?: unknown;
};

/**
 * 后端投影的一段（`design.md` §2.1 的三种 kind）。
 *
 * 认不出的 kind、或者该有的字段不是该有的类型 —— **整段跳过**，返回 `null`。
 * 与活路径同一条姿态：一段读不动不能让同一轮别的段跟着消失。
 *
 * ~~`callId` 读了也不用~~（作者 10-11 起读：气泡上的引用块指一块方向时认它，`ToolTrace.callId`）。**照旧不出现在界面上，也不拿来当
 * React key、不当 `id`**——段的位置本身就是唯一的，用它做 key 少一个「后端哪天不给 callId 了」的失效点；没给就是 `null`，那一块方向
 * 只是引用不了。
 */
/** 外部对话里被后台退回的那一次：回包是 `{error, message}`，交回 `message`；不是这种形状交回 `null`。 */
function refusalOf(result: unknown): string | null {
  if (typeof result !== "object" || result === null || Array.isArray(result)) return null;
  const { error, message } = result as { error?: unknown; message?: unknown };
  return typeof error === "string" && typeof message === "string" && message.trim() !== "" ? message.trim() : null;
}

function storedSegment(value: unknown, index: number, external = false): RoundSegment | null {
  if (typeof value !== "object" || value === null) return null;
  const segment = value as StoredSegment;
  if (segment.kind === "thinking") {
    return typeof segment.text === "string" ? { kind: "thinking", text: segment.text } : null;
  }
  if (segment.kind === "text") {
    return typeof segment.text === "string" ? { kind: "text", text: segment.text } : null;
  }
  if (segment.kind === "tool") {
    if (typeof segment.name !== "string") return null;
    // 外部对话里被后台退回的那一次照样一行（MCP 第一步 1b）；网页里的对话照旧不画。
    const refused = external ? refusalOf(segment.result) : null;
    if (refused === null && hiddenFromAuthor(segment.name, segment.result)) return null;
    return {
      kind: "tool",
      tool: {
        id: `stored-segment-${index}`,
        refused,
        callId: typeof segment.callId === "string" && segment.callId !== "" ? segment.callId : null,
        name: segment.name,
        args: renderToolValue(segment.args) ?? "",
        result: renderToolValue(segment.result),
        proposedItemId: proposedItemIdOf(segment.result),
        proposedKind: proposedKindOf(segment.result),
        proposedItem: proposedItemOf(segment.result),
        missed: missedLookup(segment.result),
        skillName: skillNameOf(segment.name, segment.result),
        handoffId: draftedHandoffId(segment.name, segment.result),
      },
    };
  }
  return null;
}

/**
 * 没有 `segments` 的那一份，按**今天的行为**拼一条段流：先全部工具、再文本。
 *
 * 理由不是「作者手上有旧包」（那条不成立：`segments` 是后端读的时候算出来的，
 * 后端一升级旧包读出来照样有）。真实的理由有两条，写在 `design.md` §4.2：
 *
 * 1. 前端先落地、后端 `segments` 还没并进来的那个窗口里，界面必须还能画；
 * 2. 这本来就是 `parseStoredThread` 每个字段一贯的姿态 —— 字段缺了按「读得出来」
 *    算，而不是为新字段新开一种更严的态度。
 *
 * 拼出来的顺序是假的，但它和今天界面上的顺序**一模一样**，不构成退步。
 */
function fallbackSegments(toolCalls: readonly unknown[], assistantText: string): RoundSegment[] {
  const segments: RoundSegment[] = toolCalls
    .map((call, index) => storedToolTrace(call, index))
    .filter((trace): trace is ToolTrace => trace !== null)
    .map((tool): RoundSegment => ({ kind: "tool", tool }));
  // 空串不产段：那一轮 agent 什么都没说，画一个空段只会多一个空行。
  // 「读不出来」是另一回事，由 `answerUnavailable` 单独说（见 `Round` 上的注释）。
  if (assistantText !== "") segments.push({ kind: "text", text: assistantText });
  return segments;
}

/**
 * 解析查询点的 200 响应。
 *
 * 真实顶层是 `{threadId, focus, rounds}`（`components["schemas"]["AgentThread"]`），
 * 这里**只读 `rounds`**：焦点这一侧本来就知道——它就是我们发出去的那个——从响应
 * 里再读一遍只会多出一处可以不一致的地方，而且不一致时没有任何人有权威。
 * 键名对不对由 `contract.ts` 顶着生成的 DTO 在编译期查。
 *
 * 认不出形状返回 `unsupported` 而不是空脉络：空脉络会被画成「这条脉络还没说过
 * 话」，那是一句假话。
 */
/*
  ~~`chapterIdOfFocus`：服务端那个自由形状的 `focus` 是哪一章~~——「和 `parseThreadList` 是同一把尺」那句话写在这里，
  可两处其实各写了一套。现在两处都调 `focus.ts` 的 `parseFocus`，真的只有一把（认得出整本书那一种）。
*/

export function parseStoredThread(payload: unknown): StoredThread {
  if (typeof payload !== "object" || payload === null) return { kind: "unsupported" };
  const rounds = (payload as { rounds?: unknown }).rounds;
  if (!Array.isArray(rounds)) return { kind: "unsupported" };
  // 外部对话（MCP 第一步 1b）：被后台退回的那几次调用要留下来画。
  const external = "source" in payload ? parseThreadSource((payload as { source?: unknown }).source) : undefined;
  return {
    kind: "ok",
    rounds: rounds.map((entry, index): Round => {
      const record = (typeof entry === "object" && entry !== null ? entry : {}) as {
        id?: unknown;
        createdAt?: unknown;
        userMessage?: unknown;
        contextText?: unknown;
        assistantText?: unknown;
        assistantTextUnavailable?: unknown;
        toolCalls?: unknown;
        segments?: unknown;
        focus?: unknown;
        forcedSkills?: unknown;
        quote?: unknown;
        mentions?: unknown;
        ended?: unknown;
        usage?: unknown;
        model?: unknown;
        writer?: unknown;
        auto?: unknown;
        autoSteps?: unknown;
        mode?: unknown;
        persona?: unknown;
      };
      const toolCalls = Array.isArray(record.toolCalls) ? record.toolCalls : [];
      const assistantText = typeof record.assistantText === "string" ? record.assistantText : "";
      // `segments` 在手上就以它为准（后端那边 `assistantText` / `toolCalls` 本来
      // 就是从同一条段流派生的，`design.md` §2.2），缺了才回落。**空数组也算在
      // 手上**：那是「这一轮什么都没发生」，不是「这个字段没给」——把它当缺失去
      // 回落，等于让后端的一句「没有」变成前端自己拼的另一句话。
      const segments = Array.isArray(record.segments)
        ? record.segments
            .map((segment, segmentIndex) => storedSegment(segment, segmentIndex, external != null))
            .filter((segment): segment is RoundSegment => segment !== null)
        : fallbackSegments(toolCalls, assistantText);
      return {
        id: typeof record.id === "string" ? record.id : `stored-${index}`,
        question: typeof record.userMessage === "string" ? record.userMessage : "",
        contextText: typeof record.contextText === "string" ? record.contextText : null,
        segments,
        tools: toolsOfSegments(segments),
        answer: textOfSegments(segments),
        // 只有服务端明说读不出来才是读不出来。字段缺了（旧包、或者哪天形状变
        // 了）按「读得出来」算——把一段正常的回答标成「读不出来」，作者会去查一
        // 个根本不存在的损坏。
        answerUnavailable: record.assistantTextUnavailable === true,
        // 这一轮用过 AI 人设（合同 `stored.view`）：显示用的字、名字、原回复、用量。没改写过的轮是 `null`；`segments` 照旧是原回复。
        persona: parseStoredPersona(record.persona),
        running: false,
        // 空串和非字符串都当没给：界面上宁可只写「第 N 轮」，也不印一个读不出来的时间。
        createdAt:
          typeof record.createdAt === "string" && record.createdAt !== "" ? record.createdAt : null,
        // 那一轮自己的焦点。认法和 `parseThreadList`（`transport.ts`）是同一个 `parseFocus`，**不另写第二套**：
        // 服务端那个 `focus` 在生成出来的类型里是一个自由字典，钉在哪只能在运行时认。
        focus: parseFocus(record.focus),
        forcedSkills: parseForcedSkills(record.forcedSkills),
        quote: parseRoundQuote(record.quote),
        // @ 点名（作者 11-21）：老后端没有这一格、认不出的那几项都当没有。
        mentions: parseRoundMentions(record.mentions),
        // 旧轮没有这一格（`null`）就是好好说完了。中途断线后端记成 `stopped`（它看到的是断开），照旧读成「已停止」。
        stopped: record.ended === "stopped",
        // 半路出错（EXP-BATCH3 单 13 · U5）：~~只认 `"stopped"`，`"failed"` 那一种「气泡上有它自己的话」~~——那句话刷新以后就没了。
        failed: record.ended === "failed",
        // 老轮次（这两样记下来之前存的）是 `null`：气泡上不画。
        usage: parseRoundUsage(record.usage),
        model: parseRoundModel(record.model),
        // 正文模型那一份（正文模型第 1 步）：旧后端、没交出去写过都是 `null`，底下照旧一行。
        writer: parseRoundWriter(record.writer),
        // 自动模式那两格（be 那一单）：旧后端没有，就是作者自己发的、后面没挂替身那几步。
        auto: parseRoundAuto(record.auto),
        autoSteps: parseAutoSteps(record.autoSteps),
        // 那一轮当时的档（三个模式，be 那一单）：旧轮、老后端没有，就是 `null`，气泡上什么都不标。
        mode: parseRoundMode(record.mode),
        source: "stored",
      };
    }),
    modeChanges: parseModeChanges((payload as { modeChanges?: unknown }).modeChanges),
    ...storedTitle(payload),
    ...(external === undefined ? {} : { external }),
  };
}

/** 读一条对话时带的标题（作者 11-18）：老后端没有这一格就不给（`undefined`，各处照旧写第一句）；不是字符串的当没有。 */
function storedTitle(payload: object): { title?: string | null; titleAt?: string | null } {
  if (!("title" in payload)) return {};
  const { title, titleAt } = payload as { title?: unknown; titleAt?: unknown };
  return { title: typeof title === "string" ? title : null, titleAt: typeof titleAt === "string" ? titleAt : null };
}

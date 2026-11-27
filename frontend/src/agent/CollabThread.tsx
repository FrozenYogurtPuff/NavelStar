import { AGUIError } from "@ag-ui/client";
import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { CSSProperties, Dispatch, ReactNode, SetStateAction } from "react";
import type { AskOutcome } from "../types";
import type { DirectionPick, PickDirection } from "./directions";
import { createPortal } from "react-dom";
import { AssistantRuntimeProvider, type ThreadMessage } from "@assistant-ui/react";
import { useAgUiRuntime } from "@assistant-ui/react-ag-ui";
import { AgentPicker } from "../settings/AgentPicker";
import { DEFAULT_AI_MODE, modeChangeText, type AiMode, type AiModeState, type ModeChange, type ModeChoice } from "../api/aiMode";
import { mergeModeChanges, modeChangesBeforeRounds } from "./modeChanges";
import { modelChangesBeforeRounds } from "./modelChanges";
import { ModeMenu } from "./ModeMenu";
import {
  useComposerSlot,
  useComposerSlotCollapse,
  useComposerSlotFloating,
  useComposerSlotRevealsQuote,
} from "./composerSlot";
import { useNoticeSlot } from "./noticeSlot";
import { LeaveBlockedNotice } from "../packages/LeaveNotice";
import { chosenAgent, useAgentWrites, useModelSettings } from "../settings/store";
import type { SettingsLanding } from "../settings/panel";
import { Glyph, Spinner } from "../ui";
import { imeComposing } from "../ime";
import { MENTION_HINT, mentionCandidates, mentionQuery, type MentionCandidate } from "../atMention";
import {
  mentionEndingAt,
  mentionStartingAt,
  mentionsForSend,
  newMentionKey,
  removableEntry,
  shiftMentions,
  snapSelection,
  withMention,
  type DraftMention,
  type RoundMention,
} from "../mentionLinks";
import { editEndingAt, textChangeSpan } from "../textChange";
import { cardExists } from "../cardTemplates";
import { DRAFT_HISTORY_PAUSE_MS } from "../draftHistory";
import { MentionMenu } from "./MentionMenu";
import { MentionMirror } from "./MentionMirror";
import {
  CollabRound,
  revealProposedItem,
  roundSteps,
  type ProposalGrouping,
  type RenderHandoff,
  type MentionLinks,
  type RenderProposedItem,
  type RoundLookups,
} from "./CollabRound";
import { approveExternalHandoff, approveHandoffText, discardHandoff, fetchHandoffs, restoreHandoff, saveHandoff, type HandoffsLoad } from "../api/handoffs";
import { clientLabel, externalRoundOpen, readOnlyText, type ThreadSource } from "./externalThread";
import { useExternalRoundLive } from "./externalLive";
import { HandoffCard, HandoffSuperseded } from "./HandoffCard";
import { foldedVersions, rootOf, versionVoices } from "./versionFamilies";
import { chatDraftOf, setChatDraft, useChatDraftEntry, type ChatDraft } from "./chatDrafts";
import { ChangeLine } from "./ChangeLine";
import { RerollLine, VersionThreadContext, type VersionThread } from "./VersionDeck";
import { railResultLine, roundOutcome } from "./collabOutcome";
import { continuationFor } from "./continuation";
import { classifyRunFailure, UNKNOWN_FAILURE_PREFIX, UNKNOWN_FAILURE_REMEDY, type ChatFailure } from "./errors";
import { markRoundRunning } from "./roundRunning";
import { FailureDetail } from "./FailureDetail";
import { JumpRail, useRoundJumps, type RailRound } from "./JumpRail";
import type { AgentFocus } from "./focus";
import { directionMarks, quoteHome, sentQuote, type QuoteTarget, type RoundQuote } from "./quote";
import {
  buildRounds,
  collapseResent,
  mergeRounds,
  showsFocusAt,
  type Round,
  type StoredThread,
} from "./rounds";
import {
  type LookupBeatTitle,
  type LookupCardLabel,
  type LookupChapterName,
  type LookupPlanNodeDescendantCount,
  type LookupTimePointTitle,
} from "./toolSummary";
import { readThreadProposals, useThreadProposals } from "./useThreadProposals";
import { withPendingLookups } from "./pendingLookups";
import { countItems, deleteRoundMessage } from "./collabDelete";
import { ConfirmDeleteDialog } from "../variants/ConfirmDeleteDialog";
import { autoRetriedLine, type AutoRetryNote } from "./autoRetry";
import type { ActiveSummary } from "../api/compaction";
import { refreshAfterRound, refreshThreadLength, threadLengthNow, useThreadCompaction, waitCompactionSettled, waitForAttemptSince } from "./compactionStore";
import { autoResentLine, CompactedDivider, LongThreadNotes, TooLongNote } from "./CompactionBits";
import {
  AGENT_CHAT_URL,
  deleteRound,
  loadRunMeta,
  loadRunTitle,
  loadStoredThread,
  makeChatFetch,
  NavelStarAgent,
  NO_SEND_ONCE,
  probeModel,
  requestAutoStep,
  type ContextTicks,
  type ModelProbe,
  type RunParams,
} from "./transport";
import type { NeedsAuthorMark } from "./needsAuthor";
import type { RuleScope } from "../ruleScopes";
import type { ForcedSkill } from "./forcedSkills";
import type { RoundMeta } from "./roundUsage";
import { beginTitleAsk, endTitleAsk, noteThreadTitle } from "./threadTitles";
import { adoptedByAi, adoptedInStoppedRounds, waitingAdoptions } from "./aiDecisions";
import { landStoppedRound, stopAutoRun } from "./autoStop";
import { useOptionalSession, type StoppedLanding } from "../session";
import { ELSEWHERE_LEAD } from "../bookReadOnly";
import { createHistoryVersion } from "../api/writes";
import {
  AUTHOR_STOPPED,
  AUTO_PLACEHOLDER,
  AUTO_RUNNING_TITLE,
  AUTO_SEND_BLOCKED,
  AUTO_SNAPSHOT_FAILED,
  autoEndLine,
  cleanMaxSteps,
  MAX_STEPS_LABEL,
  MAX_STEPS_PLACEHOLDER,
  maxStepsOf,
  newAutoRunId,
  NO_TALLY,
  setAutoRunning,
  tallyDropped,
  tallyLine,
  tallyOfRecord,
  type AutoDecision,
  type AutoEnd,
  type AutoTally,
  type RoundAuto,
} from "./autoMode";
import { directionsOf, OFFER_DIRECTIONS } from "./directions";
import { directionsQuote } from "./quote";

/**
 * 「协作」那一格 —— 一条能来回、agent 能调工具的对话。
 *
 * 三件在界面上必须一直成立的事：
 *
 * - **焦点始终钉住可见**。顶上那一条不是装饰：换焦点＝换脉络，作者要随时说得出
 *   眼前这条钉在哪，否则「这条脉络里怎么没有我刚才说的话」就没有答案。
 * - **每一轮可展开**。本轮的上下文清单原文 + agent 调过哪些工具、取到了什么。
 *   这是 `08-14` PRD:242-243 回写后的承诺。
 * - **没配模型时停用并说明**，不是空白也不是报错——写作、历史版本、导入导出都
 *   照常，停的只有这一格。停用时旁边有一条**去得到那个设置**的路：光说「没配」
 *   而不给入口，作者得自己想起顶栏作品菜单里有一项叫「项目设置」。
 */

/**
 * 别处拟好、等着送进这条脉络的一句话。眼下只有「使用新版重做」会拟。
 *
 * - `threadId`：这句话是**对着哪根脉络**拟的。它里面带着「现在是：<那一段原文>」，
 *   发进另一章的脉络就是答非所问，所以对不上的时候这一格不收（见 `PinnedThread`）。
 * - `id`：一次「要」的身份。消费只认它，**不认文本**——同一处再点一次重出，作者要
 *   的就是再来一版，按文本去重会把第二次当成重复。
 */
export type PendingAsk = {
  id: number;
  threadId: string;
  text: string;
  /**
   * 这句话是「在此基础上继续修改」哪一条提议（L7）。`null` = 别的路拟的话（「使用新版重做」
   * 那一条）。
   *
   * 这一格要一路带到请求体里去：没有它，新出的那几条提议身上就没有「由哪一版改出」，
   * 两版并排、互指、胶囊切版本全线哑掉，而屏幕上看不出任何异样。
   */
  derivedFromItemId: string | null;
  /**
   * 这一句是照哪个方向说的（T8，`DirectionPick`）。`null` = 这一句不是照方向写的。~~`chosenDirectionId: string | null`~~。
   *
   * 和上面那一格一起走同一条路（`send` 的第二个参数）。**两条并排已经到头**：再来第三
   * 条就该把它们并成一个口袋，理由写在 `transport.ts` 的 `RunParams` 上。
   */
  direction: DirectionPick | null;
  /** 这一句引用的是上文哪一块（作者 10-11，`quote.ts`）。`null` = 不引用。同上走 `send` 的第二个参数。 */
  quote: QuoteTarget | null;
  /**
   * 这句话里 @ 点名的几样（作者 11-21，单子 order-mention-link）：停在协作主页上另开一条时，输入框里那句话连同链接一起交过去（`startAnother`）。
   * 不写 = 没点名（别处拟的话都不带）。
   */
  mentions?: readonly RoundMention[];
};

/** 没给 `modeChanges` 时的那一份（缺省参数每次新建一个空数组，依赖表会以为它变了）。 */
const NO_MODE_CHANGES: readonly ModeChange[] = [];

export type CollabThreadProps = {
  /** `null` 表示还没有落在任何一章上——没有焦点就没有脉络。 */
  focus: AgentFocus | null;
  /**
   * 这本书是哪一档（三个模式，作者 10-26，会话那一格 `session.aiMode`，存在书里）：左下角那个下拉照它画（~~左下角「自动模式」开关、右边「只读锁定」按钮~~，
   * 单子 order-fe-ai-modes 第 1 条）。下拉一直在（同原来那颗「自动模式」开关）；不给 `onAiMode` 时选书里那三档什么都不发，全自动模式照常。
   */
  aiMode?: AiModeState;
  onAiMode?: (mode: AiMode) => void;
  /** 本次会话里换过的档（会话那一格 `session.modeChanges`）：和库里读回来的那一份并起来，按时间在气泡之间插「从 A 换到 B」那一行。 */
  modeChanges?: readonly ModeChange[];
  /**
   * 只读锁定此刻管不管用（`session.globalLock`：书里存的是只读锁定、全自动模式没在跑）。交接单卡上「批准」照它灰。~~全局锁定（只读模式）开关~~
   * （作者 10-21）。
   */
  globalLock?: boolean;
  /**
   * 这一格跑的是哪一条对话——**由外面给**，不在这里从焦点算。
   *
   * 一章可以有好几条之后（作者 2026-09-12：「一章可有多条，手动开新的」），「哪一条」不
   * 再是焦点的纯函数。~~唯一的来源是会话上那枚钉子（`agent/activeThread.ts`）。~~ ⑤-3d 起
   * 钉子只说「哪一条**已经建起来**」，而这一格在一条**还没建**的新对话里也要能说话——所以
   * 给的是「协作那一格此刻跑哪一条」：钉着的那一条，或者还没建时 `CollabTab` 手上那枚临时 id。
   * 这一格一个字都不分辨两者，**建没建是上一层的事**。
   *
   * ~~`null` = 这一章接着哪一条还在认（目录还没读回来）：这一格等着，不先拿旧形状顶上。~~
   * 认一条的那条路 ⑤-3c 删了。今天 `null` 只剩一种：id 还没铸出来（挂载那一帧，焦点章刚落
   * 下来、上一层的 effect 还没跑）。这一支照旧**等着**，不拿旧形状顶上——先顶上再换，作者在
   * 那一瞬间发出去的那句就进了错的那一条。
   */
  threadId: string | null;
  /**
   * 输入框里没发出去的字记在哪一本书名下（`agent/chatDrafts.ts`，同 `draftBackup.ts` 认 `packageName`，EXP-BATCH3 单 14 · U4）。不给 = 空串
   * （单独挂这一格的测试）：照样一条对话一格、切走切回来还在。
   */
  draftBook?: string;
  /**
   * 这一条框里的字记在哪一格（`chatDrafts.ts`）：一般就是这一条的 id；还没建的那条新对话是「新对话」那一格（`NEW_CHAT_SLOT`，`VariantAWrite` 判）。不给 = `threadId`。
   */
  draftSlot?: string;
  /**
   * 「协作」那一段摊开着没有。不传 = 摊开着。
   *
   * 作者 2026-09-12：「折起来也在」——所以「协作」折起来时这一格**不卸**：runtime、底栏、
   * 正在跑的那一轮照旧挂着。卸的只有对话那一片（轮次、提议卡）：`UnifiedSidebar` 那一条
   * 「重新摊开 = 重挂 = 提议卡重新去拉一遍清单」是承重的（清单不轮询，也没有谁在折着的
   * 时候推给它），对话那一片卸掉再挂，那一条就原样保住了。和 `transcriptHidden` 不是一回
   * 事：历史开着时是**藏**（`hidden`），摊开之前那一份原样留着；折起来是**卸**。
   */
  transcriptMounted?: boolean;
  /**
   * 这一条眼下有没有在回答、一共说过几轮（库里读回来的 + 本次的）。不传表示没人在听。
   *
   * 今天听的是「＋ 新对话」那颗按钮：回答中按不下去（换一条就是换 `key`，会把 runtime 连
   * 同正在跑的那一轮一起卸掉），一轮都没有时也按不下去（这一条本来就是新的）。
   */
  /**
   * 作者删掉了这一条里的一轮（作者 10-07）：那一轮提的几条提议跟着没了（`itemIds`），上层把它们从 live 队列、各处的清单里拿掉。
   * `threadGone`：删的是这一条剩下的最后一轮——后端连整条对话一起删了（「空对话不应该出现」，`collab.delete_round`），上层回到目录、
   * 换一条新的空对话。
   */
  onRoundDeleted?: (itemIds: readonly string[], threadGone: boolean) => void;
  onConversationState?: (state: {
    running: boolean;
    roundCount: number;
    firstQuestion: string | null;
    /**
     * 对话此刻停用着（没配模型、这本书那个没启用、协作历史读不动——告示挂着的那三种）。目录那句空状态的话听它：停用时
     * 下面没有输入框，不能再说「在下面写下想问的」（CONTROL 2026-09-17）。
     */
    disabled: boolean;
    /**
     * 这一份是哪一条报的。换一条时这一格按 `threadId` 重挂（外面那一层的 `key`），新那一条挂上、报一次之前，上层手上那份
     * 还是上一条的；要等「那一条」的人（「接着这条说」停到最底下，B8-3）拿它对。
     */
    threadId: string;
  }) => void;
  /** 本轮要送出的清单原文（`renderContextList()` 的结果）。 */
  contextText: string;
  /** 本轮送不送「前情提要」：清单里那一格勾着没有（T9-b）。 */
  includeRecap: boolean;
  /**
   * 本轮开场带全文的那几档写作守则（作者 10-21 使用意见第 8 条）：和 `contextText` 出自同一份清单（`ContextList.ruleScopes`），照它填
   * `forwardedProps.ruleScopes`。不传 = 整格不带（后端当每一条都带了全文）。
   */
  ruleScopes?: readonly RuleScope[];
  /**
   * 本轮清单里勾没勾（EXP-BATCH4 单 16 · I2）：勾着的守则 id、守则以外每一条带没带。**和 `contextText` 出自同一次算**（`renderContextSend`），照它填
   * `forwardedProps.includedRuleIds` / `contextIncluded`。不传 = 两格都不带。
   */
  contextTicks?: ContextTicks;
  /**
   * 作者在「上下文」里点名这一轮直接带上的技能（作者 10-10，`forcedSkills.ts`）。按下发送那一下随这一轮走（`SendOnce.forcedSkillIds`），
   * 「过程」第一步写出来。不传 = 没点名。
   */
  forcedSkills?: readonly ForcedSkill[];
  /**
   * 带着点名技能的那一轮**被后端收下了**（请求回 2xx）：交回那一轮带的那几项，上层把它们从选中里拿掉——只管这一轮。被拒（422：关掉了、
   * 认不出……）时不叫，选中的留着，那句话照旧挂在失败那一处。
   */
  onForcedSkillsAccepted?: (skillIds: readonly string[]) => void;
  /** 已经确认还活着的时间点 id；「初始」是 `null`。 */
  nowTimeId: string | null;
  /**
   * 工具摘要里的 `{章节名}` —— 拿 `chapter_id` 到**已加载的作品树**里换。
   *
   * 由外面传进来而不是在这一层查：这一格不该知道作品树长什么样。
   *
   * 传进来的函数**建议**用 `useCallback` 包一层，但理由**不是**「不包就会重挂」：
   * `PinnedThread` 的 `key` 只有 `threadId`（`:82`），runtime 那个 memo 也只依赖
   * `threadId`；这个回调不在任何依赖数组里，只是一路传到 `CollabRound` 被调用。换个
   * 函数身份既不换 runtime 也不重跑 effect。包一层图的是**身份稳定**——哪天下游
   * 加了 `memo`、或者有人把它写进某个依赖数组，稳定身份是那时候不出事的前提。
   *
   * **代价（`design.md` §4.3）：显示的是「现在」的章节名。** 作者改过章名之后
   * 回看历史轮次，看到的是新名字，不是当时的名字。这是有意的——另一条路要把章名
   * 快照进 `tool_call` 表，那要动写路径，而且同一次调用在库里会有两个可能冲突的
   * 名字来源。哪天觉得不对，改的是这里，不用去猜。
   */
  lookupChapterName: LookupChapterName;
  /**
   * 工具摘要里的 `{时刻标题}` —— 拿时刻 id 到**已加载的时间轴**里换。
   *
   * 上面那条关于 `useCallback`、关于「显示的是现在的名字」的话，一字不差地也管
   * 这一条：同一个形状、同一个理由、同一笔代价（`design.md` §4.3）。
   *
   * **没有缺省值是故意的。** 中间层给一个 `() => null` 就能让上一层「忘了接线」
   * 这件事悄无声息——时间轴摘要照样出得来，只是从此永远印 id，而印出来的 ULID
   * 看着就像一个正常的、只是有点难读的东西。
   */
  lookupTimePointTitle: LookupTimePointTitle;
  /**
   * 工具摘要里那张卡 / 那个节点叫什么 —— 拿 id 到**已加载的作品树**里反查。
   *
   * 上面那两条关于 `useCallback`、关于「显示的是现在的名字」的话，一字不差地也管
   * 这一条，**没有缺省值**的理由也是同一条。它多担一件事：`kind` 是查到的东西
   * 实际是什么，不是 AI 在 `target.kind` 里报的那个词（见 `LookupCardLabel`）。
   */
  lookupCardLabel: LookupCardLabel;
  /**
   * 工具摘要里的 `{节拍标题}` —— 拿节拍 id 到**已加载的作品树**里换。
   *
   * 上面那三条关于 `useCallback`、关于「显示的是现在的名字」、关于**没有缺省值**
   * 的话，一字不差地也管这一条。它比另外三条更容易被忘：只有
   * `read_context_list` 一个工具读节拍，忘了接线的话，别的工具的摘要一句都不会变。
   */
  lookupBeatTitle: LookupBeatTitle;
  lookupPlanNodeDescendantCount: LookupPlanNodeDescendantCount;
  /**
   * 发起一轮之前把等在防抖里的写入推出去，**并且等它们落定**。不先落定，工具读到的是还没落盘的
   * 旧状态——而作者看到的是新的，两边对不上却没有任何一处会报错。
   *
   * 交回一个承诺就等：兑现 `false` 或者 reject 都算「没存上」，这一句**不发**，字留在输入框里（见
   * `send`）。交回 `void` / `null` 就是没东西可等，照旧当场发——不许凭空多等一拍。
   *
   * ~~`() => void`：只能发，不能等~~。那时的判断是「竞态存在，但量级差很远，判为可接受」；142-FE 的探针
   * 量出来它真的会发生（flush 没落定时对话请求已经出去 1 条），作者 2026-09-13 定了「全补完再合」，
   * 145-FE 改成等。
   */
  onFlushWrites: () => void | null | Promise<boolean | void>;
  /**
   * 「重试保存」按下去调的东西（`session.retryWrite`）；没得重试时是 `null`。「还没存上、这句先不发」
   * 那一句旁边摆的就是它——和失败横条、退出拦截里是同一颗（`LeaveBlockedNotice`）。缺省 `null`。
   */
  retryWrite?: (() => void) | null;
  /**
   * 写入链这会儿是不是挂着失败（`session.saveStatus === "error"`）。「还没存上」那一句只在它为真时挂着：
   * 重试存好了，那句话自己收起来，字还在框里，作者再按一次发送。缺省 `true`——不知道就当还没存上，
   * 那一句宁可多挂一会儿，也不能在没存上的时候先收起来。
   */
  saveFailing?: boolean;
  /**
   * 别处拟好、等着送出去的一句话；`null` / 不传表示没有。
   *
   * **为什么由外面拿着。** 拟这句话的地方在下一刻多半就不在屏幕上了：上一版拟话的是
   * 右栏「变更清单」那一格，页边三格切走就卸掉，它在切到这一格的那一刻就没了。那一格
   * 2026-09-09 撤了，拟话的换成「协作」里 `propose_*` 底下那张提议卡——卡和这一段同生
   * 共死了，可拟完话紧接着是 `setSurface("write")`（`session.askAgainAt`），而换页是把
   * 整页卸掉换上另一页，作者在故事计划页 / 世界观页点的那一下，卡连同它所在的那一份
   * 「协作」一起没了。存在任一头自己里等于拟完就丢：上一波正是这样，而且 TypeScript 一
   * 个字都不会说（那边的回调签名是 `() => void`，多出来的实参被静默丢弃）。所以它得放
   * 在两头之上的那一层（`session.pendingAsk`），换页才带得过去。
   */
  pendingAsk?: PendingAsk | null;
  /**
   * 上面那句话已经进了这条脉络。收到就把它清掉——不清的话，下一次重挂（换焦点、
   * 切走再切回来）会照着还在的那一份再发一遍。
   */
  onPendingAskSent?: () => void;
  /**
   * 上面那句话那一轮的结局（`AskOutcome`）：那一轮跑完、或者失败、或者根本没发出去，报一次，带着 `PendingAsk.id`。
   * live 面板多选「✎」逐条发、前一轮回完再发下一轮听的就是它（作者 2026-09-26）。不传表示没人在听。
   */
  onPendingAskDone?: (id: number, outcome: AskOutcome) => void;
  /**
   * 上面那句话那一轮没说完、作者点了「重试」（EXP-BATCH3 单 13 · U6）：同一号重发一次，结局照旧报到 `onPendingAskDone`。听的那一头（卡组那一页）把那一页
   * 放回「正在生成」。不传表示没人在听。
   */
  onPendingAskRetry?: (id: number) => void;
  /**
   * 「看这一版」（继续抽卡折成的那一行整行点、后来那几版留下的那一行）：卡组翻到 `itemId` 那一版（会话里那一份，`session.showVersion`）。滚到卡组这一格自己做。
   * 不给就只滚不翻。
   */
  onShowVersion?: (rootId: string, itemId: string) => void;
  /**
   * 「刚才这一轮里发生了一件可能生出新东西的事」。不传表示没人在听。
   *
   * 时机有两个，都是**真的可能刚有新条目落库**的那一刻：某次工具调用有了返回
   * （agent 提变更走的就是工具），以及一轮跑完。中间那些纯文本增量不报——一轮里
   * 几十条 delta，每条都喊一声，收话那头就成了轮询。
   *
   * **这一头不知道谁在听，也不该知道。** 它只说发生了什么；听的那一头自己决定要
   * 不要去重读（`session.collabActivity`）。上一版听的是右栏「变更清单」那一格：它
   * 三个页面都挂、这一格只在创作页上，两格之间没有一直活着的共同父组件。那一格
   * 2026-09-09 撤了，听的换成 `renderProposedItem` 画出来的那些提议卡——**它们是这一格
   * 自己渲染出来的子节点，共同父组件这下有了**（`CollabTab`）。留着往上抛，理由因此
   * 换成弱的那一条：那个父组件手上没有这个数，为一个计数把 `renderProposedItem` 的签
   * 名撑宽不划算，而会话上本来就有 `changePreview`、`pendingAsk` 两条同形状的线。
   */
  onCollabActivity?: () => void;
  /**
   * AI 照作者的话要采纳之前的提议（`decide_proposals`，作者 2026-10-11）：这一次调用参数到齐了、后端正在等（还没有结果），要采纳的是哪几条。
   * **同一次调用只报一次**（重画、StrictMode 双跑都会再看到它）；拒绝的那几条后端自己做，不报。听的那一头照点「应用」那条路去做
   * （`session.noteAiDecision`）。不传表示没人在听——那一次后端等满了回「作者那边没有执行」。
   *
   * `stillWaiting`：此刻这一次调用还在不在等（流里还没有它的结果，照 `waitingAdoptions` 现读）。听的那一头报「没采纳成」时后端可能还没登记在等
   * （参数到齐比工具开跑早），回 `accepted: false` 而它还在等就再报（HAND30，`reportUntilHeard`）。
   */
  onAiDecision?: (threadId: string, callId: string, itemIds: readonly string[], stillWaiting: () => boolean) => void;
  /**
   * AI 那一次 `decide_proposals` 回来了、结果里有采纳成了的（采纳搬到后端，设计 4.2 第 3 步）：名单里的类后端在工具里就把书写了，听的那一头把新的
   * 那一份接进来（`session.landAiAdoptions`）。**同一次调用只报一次**；挂上来那一刻对话里已经有的那几次是历史，不报（那时的书早就是现在这一份）。
   */
  onAiAdopted?: (threadId: string, callId: string, itemIds: readonly string[]) => void;
  /**
   * 作者点了停止以后接一次书（EXP-BATCH5 单 23 · R3，单子 order-fe-auto-stop；`autoStop.ts`）：全自动停下（stop 回了照 `adopted` 接、没回来也接）、聊天停下
   * 等这一轮在后端收完（`settled`）、重新挂上时读回来的停下了的那几轮（`adoptedInStoppedRounds`）。听的那一头是 `session.landAfterStop`。**这一格卸了以后
   * 照样叫**：会话还在，书要接上。不传 = 没人接（只挂这一格的那些测试）。
   */
  onLandAfterStop?: (adopted: readonly string[], how: StoppedLanding) => unknown;
  /**
   * 自动模式的替身这一步怎么拍板（作者 10-21，`autoMode.ts`）：交给会话照那只没包的手去做（`session.decideForAuto`），交回结局。不传 = 没人做，
   * 替身拍的那几条都算没动（只单独挂这一格的那些测试）。
   */
  onAutoDecisions?: (decisions: readonly AutoDecision[], cancelled: () => boolean) => Promise<AutoTally>;
  /**
   * 全自动替身问下一步之前，这条对话这一刻待处理的提议里替作者按的那只手会挡下、报 `needs_author` 的那几条（H1 跟进单 order-fe-standin-needs-author，
   * `needsAuthor.ts` 的 `needsAuthorMarks`）：跟着那一次 `auto-step` 发出去（`requestAutoStep` 的 `needsAuthor`），替身拍板之前就知道。接线层
   * （`CollabTab`）读这条对话的清单、照屏幕上那一份书算，卡没画出来的也算。不传、算不出来（读清单出错）= 不带这一格，照旧问。
   */
  autoNeedsAuthor?: (threadId: string, signal: AbortSignal) => Promise<readonly NeedsAuthorMark[]>;
  /*
   * ~~`onRoundStart`：新的一轮开始了（L11 补）。live 那台状态机要它来放开「作者接管了本轮」那道闸（`liveMode.ts` 的 `round`）~~——作者 2026-10-15：
   * 「live mode不自动跳转，只要用户不点击，永远停留在第一条。」没有那道闸了，这一声只有 live 在听，连同它一起拿掉。一轮的另一头（`onRoundEnd`）照旧：
   * live 拿它重算一遍队列。
   */
  /**
   * **这一轮回答整个结束了**：流完、作者停掉、出错都算，一轮只报一次（作者 2026-10-11）。live 拿它重算一遍队列（作者 2026-10-12）。~~收掉胶囊
   * 下面的「轮播中」、跳回这一次队列里第一条待处理的（`liveMode.ts` 的 `roundEnd`）~~——作者 2026-10-15：「live mode不自动跳转」。
   *
   * 认法：`send` 发出去那一下记「这一轮开着」；runtime 报过「在跑」又报「停了」，或者停着、而这一轮的回答已经落在发出去那一句后面
   * （`answeredAfter`，流一拍到底时「在跑」一次都报不出来），就是结束——流完、流断在半路都是这一下；请求一上来就失败时 runtime 一次都不进
   * 「在跑」，那一下由 `setFailure` 报（流断在半路也会走到它，谁先到算谁，只报一次）。~~这一格没有「停止」按钮（发送键回答时是禁用的），
   * 「停掉」就是流断~~——作者 2026-10-15 起一轮在跑时发送键是「停止回复」（`stop`）：按下去 runtime 报「停了」，同流完那一下。报的那一下
   * 走 effect、排在报 `onProposed` 那一个后面（见 `roundEnds`）。
   */
  onRoundEnd?: () => void;
  /**
   * 这条对话**最新那一轮**在后端叫什么（作者 2026-10-12：live 队列里「最近一轮已经确认接受/拒绝的仍然保留，此前所有轮次接受/拒绝的
   * 从队列中移除」）。库里读回来的那一轮就是它自己的 id；本次会话里跑的那一轮，提过提议的是提议那一组的 id（`change_set.id =
   * round_id`），还一条没提的给它屏幕上的 id——和哪一组都对不上，正好就是「这一轮还没有处理过的」。提了、却从返回里认不出那一组的
   * （返回里没带整条）报 `null` = 不知道，那头就不按轮拿掉。变了才报；一轮都还没有（历史还没读回来）不报。
   */
  onLatestRound?: (threadId: string, roundId: string | null) => void;
  /**
   * 一条提议**刚生出来**，id 是这个（L10）。按段流上出现的顺序报，一条只报一次。
   *
   * 和上面那个无参的 `onCollabActivity` 分开，是因为它们回答的是两个问题：那一个说
   * 「旁边那一格该重读了」，这一个说「第 N 条提议到了，就是它」。live 要的是后者——
   * 排队顺序只有这一头知道（面板一次读回来一批，读的顺序是 set / position，不是产生
   * 顺序）。
   *
   * **不拿 `renderProposedItem` 被调用当这个信号**：那是渲染，同一条会调很多次
   * （`l0-frontend-baseline.md` §3.1 最后一句）。
   */
  onProposed?: (itemId: string) => void;
  /** 每一轮的卡从上往下按什么先后画（`CollabRound` 的 `onCardOrder`，原样往上递）。live 队列照它排。 */
  onCardOrder?: (itemIds: readonly string[]) => void;
  /**
   * 提议状态该重读的时刻（B4，D25）：外面把「协作活动计数 + 做了决定的计数」加起来传进来，涨了导航条就重读一遍
   * 这一条的提议状态（琥珀点、小卡上的结果行）。不传 = 0，只在挂载时读一次。
   */
  proposalVersion?: number;
  /**
   * 一次 `propose_*` 调用记下的那一条，长什么样。不传 = 不画（历史那一格就不传）。
   *
   * 作者 2026-09-09 实测提的第 12 条：「当工具使用了 propose* 后，直接在下方渲染卡片
   * 显示变更清单」。
   *
   * **为什么是一个回调，不是这一格自己去画。** 那张卡是变更清单面板的 `Item`——它要
   * 作品正文、要作者停在哪一刻、要采纳 / 放弃 / 重出那一整套动作，全是这一格既不知道、
   * 也不该知道的东西。上面 `onCollabActivity` 那一段写着「这一头不知道谁在听，也不该
   * 知道」，这一条是同一句话的另一半：这一头也不知道那张卡是什么，只知道**这里该有
   * 一张、它的 id 是这个**。真正会画的是创作页（`VariantAWrite`），面板在它手上。
   *
   * （右栏「变更清单」那一段 2026-09-09 撤了之后，这张卡是那套面板**唯一**的落点。
   * 这条界线因此更要紧，不是更松：这一格仍然只递一个 id 上去。）
   *
   * 给的是 `proposedItemId`，不是嵌在工具返回里的那份 `item`：那一份是提议那一刻的
   * 快照，`status` 永远停在 `"pending"`（见 `rounds.ts` 的 `proposedItemIdOf`）。
   */
  renderProposedItem?: RenderProposedItem;
  /**
   * 同一轮里同一类的几条提议合成一行（`CollabRound` 的 `ProposalGrouping`）。不传 = 不合。和
   * `renderProposedItem` 同一条界线：合成的那一行上写什么，由画卡的那一层说。
   */
  proposalGrouping?: ProposalGrouping;
  /**
   * 作者在「给方向」那一块上点定了（T8）：选了 AI 给的哪一个，或者「其他：我自己说」写了一段（`PickDirection`）。不传 = 那一块不画
   * （历史那一处不传，同 `renderProposedItem`）。
   */
  onPickDirection?: PickDirection;
  /**
   * 侧边栏里这一格的**对话那一片**藏起来——摊开「历史」的时候。不传就是不藏。
   *
   * 藏的是这一片，**不是这一格**：组件照旧挂着，runtime、正在跑的那一轮、还没落库
   * 的那几轮全都还在；输入框也不在藏的这一片里，照旧能打字能发。作者 2026-09-11：
   * 「底栏与历史不进行联动。也就是说，这个问答底栏总是出现，不与旁边的历史挂钩。」
   *
   * 是 `hidden` 属性，不是不渲染：收起历史的那一下，作者看到的得是摊开之前那一份——
   * 展开着的明细、提议卡读回来的状态都在原地，不从头再长一遍。Tailwind 的 preflight
   * 给 `[hidden]` 写的是 `display: none !important`，里面那几个 `flex` 类压不过它。
   */
  transcriptHidden?: boolean;
  /**
   * 作者从**输入框**发出去了一句。不传表示没人在听。
   *
   * 只报输入框这一条路：别处拟好送进来的那句（`pendingAsk`）走的是同一个 `send`，但不经
   * 过这里。今天唯一的听众是 `CollabTab`：作者 2026-09-12 选的是「发了就自动收起历史」
   * ——从底栏发出去那一下「历史」收起，侧栏回到正在说的这条对话，回答当场看得见。反过来
   * 摊开历史仍然不碰输入框（见 `transcriptHidden`）。
   */
  onComposerSend?: () => void;
  /**
   * 作者点「重试」、那一句真发出去了（SENDTOP）。上层同输入框发出去那一下：协作栏停在新的那一轮顶端（~~到最底下、跟着回答长~~，SENDFOLLOW 被作者推翻）。不经过 `onComposerSend`——那个口子还管
   * 「这条对话此刻建起来」（钉、标签改指），重试的那一条早就建起来了。太长失败压完以后自动重发那一次不报（不是作者点的）。
   */
  onRetrySent?: () => void;
  /**
   * 这一句该**另起一条对话**（接续规则判成 `new`，而手上这条已经说过话了）。由上层钉新的一条
   * 并把话交给它（走 `pendingAsk`——换一条就是换 `key`，这一格连同输入框里的字一起重挂，话得有
   * 人接着拿）。
   *
   * **交回 `true` = 话真的被接走了**（框可以清）；`false` = 没接走，这一句还在调用方手上。
   * 不传 = 没人接，规则退化成只在本条里说。
   */
  onStartNewThread?: (text: string, mentions?: readonly RoundMention[]) => boolean;
  /**
   * 「＋ 新对话」那一颗（同抬头那一颗，`VariantAWrite` 的 `newThread`）：长对话提示条、太长失败那一句里各摆一颗（单 33 第二步：「＋ 新对话」照单 32 新开）。
   * 不传 = 那两处的「＋ 新对话」灰着（单独挂这一格的测试）。
   */
  newThread?: { blocked: boolean; onNew: () => void };
  /**
   * 重挂这一条的计数（EXP-BATCH15 单 35）：「协作对话管理」里撤回删除了这一条的一轮、恢复了整条，外面加一，这一格连 runtime 一起重挂、从库里重读
   * （同换一条对话那一下）。正在回答时外面不加——重挂会把正在跑的那一轮停掉。
   */
  epoch?: number;
  /**
   * 这一条对话此刻在**另一个标签**里回答（同一条对话开了两份，作者 11-20 定「能开两份，在答时另一边等着」，单子 order-1119-layout-text「D 第 4 条定了」）：
   * 这一份发不了（发送键灰着、框上面写「正在另一个标签里回答」；页边卡拟好的那一句、别的入口也不发，`send` 兜底），没有停止键（停止只在发起那一边）。
   * 那一边答完，外面加一次 `epoch`、这一份重挂重读成完整内容（`VariantAWrite` 的 `CollabTab`）。
   */
  answeredElsewhere?: boolean;
  /**
   * 后台推过来这一条变了的计数（MCP 第一步 1b，`remoteEvents.ts`）：外部对话（外面的 AI 工具经 MCP 开的）多了一次调用、开了 / 收了一轮、交接单换了状态，
   * 外面加一，这一格**原地**重读存下来的那几轮和交接单——不像 `epoch` 那样整个重挂（重挂会把滚动位置、展开的卡收回去，外面每调一次工具就跳一下）。
   * 外部对话这一头不会有正在回答的一轮（只读），网页里的对话后台不推这几种。
   */
  remoteTick?: number;
  /*
    ~~`onAskContinuation`：判成 `ask` 时问作者一句「接着哪条对话」（设置里那个开关关着时才会走到）~~——单 32（作者 11-10）删掉了「跨章 + 超时」
    整条，判定只剩「接着 / 另起」两种，那个框连同这个口子一起拿掉（`continuation.ts` 头上写了为什么）。
  */
  /**
   * 输入框上方那条引用印什么（作者 2026-09-12：「当用户~~点击文本位置、或~~选择文本后，下方
   * 输入框上方应有小引用部分显示已经引用的文本段落」——**点击那一半 2026-09-20 被作者撤掉**：
   * 「普通点击不应显示引用部分」，见 `manuscript.ts` 的 `quotedText`）。
   *
   * **由外面给、这里不算**：给的是这一轮「当前选区」那一段送出去的字，从清单里原样读回来
   * （`contextList.ts` 的 `selectionQuote`）——屏幕上这一条和请求体里那一段是同一个值。
   * 空串（或不传）= 不挂。
   */
  quote?: string;
  /** 引用条的 ×：引用条收起，正文选区一起取消（作者：「与上方文本选区取消」）。 */
  onQuoteDismiss?: () => void;
  /**
   * 点引用条（× 以外的地方）：正文滚到那一处（作者：「点击下方引用区域时，会scroll到文本选区
   * 部分」）。不传 = 这一页没有正文可滚，引用那一格画成一行字，不是按钮。
   */
  onQuoteReveal?: () => void;
  /**
   * 输入框上面那一排上下文标签（作者 11-14，单子 order-collab-layout-abcf · B：「上下文 · N 项」那张清单默认收起，换成输入框上面一排小标签）。
   * **由外面画好递进来**：数从哪张清单来、点了展开哪张卡，都是 `CollabTab` 那一层的事，这一格只管摆在框里、引用条上面。不传 = 不画。
   */
  contextChips?: ReactNode;
  /**
   * 框里看得见的那句提示（作者 11-14 · B：跟着页面走——故事计划「对这个节点说点什么…」、世界观「对『卡名』这张卡说点什么…」）。
   * **可访问名不跟着变**（CONTROL 定：aria-label「对这一章说点什么」不改，很多测试在用）。不传 = 照旧 `${label}…`。
   */
  placeholder?: string;
};

/** 没点名技能（`forcedSkills` 的缺省）：同一个空数组，免得每次渲染一个新的。 */
const NO_FORCED_SKILLS: readonly ForcedSkill[] = [];

/**
 * 一轮回完去要用量（`loadRunMeta`）时每一次之前等多久（毫秒）：第一次当场要；停掉的那一轮后端还在存，要不到就越隔越久，一共等七秒多，
 * 之后不再要。
 */
const RUN_META_WAITS = [0, 250, 500, 1000, 2000, 4000];

/** 一轮结束以后问标题（`…/runs/{runId}/title`）最多问几次：后端每次最多等四十几秒，等满了还没问完回 `pending`，再问。 */
const RUN_TITLE_ASKS = 3;

/**
 * 一轮结束以后问这一轮之后的标题（作者 11-18，单子 order-ai-thread-title；iface 第 3 节）：**发这一轮的那一格**问，不挡任何东西（作者照样接着说）。回来了交给
 * `threadTitles`：`changed` 才算换（各处做动效），没换就对一下现在的标题。这一格卸了（关掉标签、切走）照样问完：标题是这一页一份，主页那一条、别处那个标签还要它。
 * 问不成（连不上、认不出）标题不动，不报错。
 *
 * 「列表读到的不算数」那一段（`beginTitleAsk`）在**这一轮发出去那一下**就开始（`onRun`），不在这里：脚本模型起标题几乎当场就完，一轮结束那一下主页的列表重读
 * 可能比这里先回来、带着新标题——先换上了，这里回来就没得动（e2e thread-title 第二条 @0caed9c 红过：抬头、标签没动，主页那一条动了）。这里只收尾（`endTitleAsk`）。
 */
async function askRunTitle(threadId: string, runId: string): Promise<void> {
  let answer: Awaited<ReturnType<typeof loadRunTitle>> = null;
  try {
    for (let asked = 0; asked < RUN_TITLE_ASKS; asked += 1) {
      answer = await loadRunTitle(threadId, runId);
      if (answer === null || !answer.pending) break;
    }
  } finally {
    endTitleAsk(threadId, answer);
  }
}

/** `send` 的第二格：这一次带出去的、只属于这一次的那几格（`RunParams.once`）。「重试」照它原样重发（EXP-BATCH3 单 13 · U6）。 */
export type SendForwarded = {
  readonly derivedFromItemId?: string | null;
  readonly direction?: DirectionPick | null;
  readonly quote?: QuoteTarget | null;
  /** 自动模式替作者发的这一轮（`forwardedProps.auto`）。不给 = 作者自己发的。 */
  readonly auto?: RoundAuto | null;
  /** 批准交接单那一轮（`forwardedProps.approveHandoff`，作者 10-26 再改）。不给 = 不是批准。 */
  readonly approveHandoff?: { readonly id: string; readonly version: number } | null;
  /** 拟好的那句话（`pendingAsk`）那一号：这一轮的结局报给等它的人（卡组那一页、多选逐条）。不进请求体。 */
  readonly askId?: number;
  /** 这句话里 @ 点名的几样（`forwardedProps.mentions`，作者 11-21）。不给 = 没点名。 */
  readonly mentions?: readonly RoundMention[];
};

/** 拟好的那句话碰上有一轮还在回答、没发出去时，报给等它的人的那一句（卡组那一页「没抽出来：……」）。 */
export const ASK_WHILE_ANSWERING = "上一轮还没说完，这一句没有发出去";

/**
 * 库里读回来那一轮记着半路出错（`ended: "failed"`，EXP-BATCH3 单 13 · U5）：气泡底下照「无响应」那一块说。出错时那句原话后端没存，刷新以后说不出是哪一种错，
 * 照认不出的那一种说（`UNKNOWN_FAILURE_PREFIX`）。本次会话里的那一轮下一轮发出去以后也是这一句（那一轮的原话只挂在最后一轮上）。
 */
export const ROUND_FAILED_EARLIER: ChatFailure = {
  kind: "other",
  // 作者 11-07 定（CONTROL 转）：「这一轮没有说完：半路出错了，错误原因未知。」~~「……半路出错了，当时的原话没有留下来。」~~
  message: `${UNKNOWN_FAILURE_PREFIX}半路出错了，错误原因未知。`,
  remedy: UNKNOWN_FAILURE_REMEDY,
  disablesChat: false,
  detail: null,
};

/** 批准交接单那一轮读回来以后记着半路出错：库里没记它批的是哪一张，「重试」照普通的话发会白花一轮，所以不摆「重试」，说去哪里重来。 */
export const APPROVAL_FAILED_EARLIER: ChatFailure = {
  ...ROUND_FAILED_EARLIER,
  remedy: "要接着写，在交接单上再点一次「开始撰写」。",
};

/** 批准交接单那一轮作者那句话的样子（`approveHandoffText`）：读回来的轮次只认得出这一句。 */
const APPROVAL_QUESTION = /^批准交接单（第 \d+ 版），开始写$/;

/** 没说完、又不是最后一轮那句失败挂着的那一轮（读回来的，或者本次会话里下一轮已经发出去了）气泡底下那一块说什么。 */
function failedEarlier(round: Pick<Round, "question">): ChatFailure {
  return APPROVAL_QUESTION.test(round.question) ? APPROVAL_FAILED_EARLIER : ROUND_FAILED_EARLIER;
}

/**
 * 读回来那一轮「重试」照什么发（EXP-BATCH3 单 13 · U6）：库里记着的那几格能补的都补上——引用的是卡（只有「继续抽卡」那一路带卡，`quote.ts`）就是基于那一条
 * 继续抽卡（`derivedFromItemId`），引用的是方向块就照那一个方向（选的是「其他」时 `choice` 是 `null`），自动模式那一步照旧带 `auto`。批准交接单那一轮补不回
 * 「批的是哪一张」（`approveHandoff` 后端没记）：`null`，不摆「重试」（`APPROVAL_FAILED_EARLIER`）。
 */
export function storedRetry(round: Pick<Round, "question" | "quote" | "auto">): SendForwarded | null {
  if (APPROVAL_QUESTION.test(round.question)) return null;
  const quote = round.quote ?? null;
  const target: QuoteTarget | null = quote === null ? null : { kind: quote.kind, targetId: quote.targetId, label: quote.label };
  return {
    quote: target,
    derivedFromItemId: quote?.kind === "card" ? quote.targetId : null,
    direction: quote?.kind === "direction" ? (quote.choice === null ? { kind: "custom" } : { kind: "offered", id: quote.choice }) : null,
    auto: round.auto ?? null,
  };
}

const NO_STORED_ROUNDS: readonly Round[] = [];

export function CollabThread(props: CollabThreadProps) {
  if (props.focus === null) {
    return (
      <Notice title="还没有落在哪一章上">
        把光标放进正文，这一格才知道要钉在哪一章。
      </Notice>
    );
  }
  if (props.threadId === null) {
    return (
      <p className="text-[12px] leading-5 text-(color:--c-a0958a)">正在认这一章接着哪一条对话…</p>
    );
  }
  // ~~焦点变了就是另一条脉络：连 runtime 一起换掉，本次会话攒下的那些轮不会跟着
  // 漂到新脉络上。`key` 承担的正是这件事。~~ 2026-09-12 起「哪一条」不再从焦点算
  // （一章可以有好几条）：换了一条对话——换章、「＋ 新对话」、「接着这条说」——就连
  // runtime 一起换掉，本次攒下的那些轮不会跟着漂到别的对话上。`key` 承担的仍是这件事，
  // 认的是外面给的 `threadId`。
  // `epoch`（单 35）：「协作对话管理」里改了这一条（撤回删除一轮、恢复整条），外面让它重挂一次、从库里重读——同换一条对话那一下。
  return (
    <PinnedThread
      key={`${props.threadId}#${props.epoch ?? 0}`}
      {...props}
      focus={props.focus}
      threadId={props.threadId}
    />
  );
}

function PinnedThread({
  focus,
  contextText,
  includeRecap,
  ruleScopes,
  contextTicks,
  forcedSkills = NO_FORCED_SKILLS,
  onForcedSkillsAccepted,
  nowTimeId,
  lookupChapterName,
  lookupTimePointTitle,
  lookupCardLabel,
  lookupBeatTitle,
  lookupPlanNodeDescendantCount,
  onFlushWrites,
  retryWrite = null,
  saveFailing = true,
  pendingAsk = null,
  onPendingAskSent,
  onPendingAskDone,
  onPendingAskRetry,
  onShowVersion,
  onCollabActivity,
  onAiDecision,
  onAiAdopted,
  onLandAfterStop,
  onAutoDecisions,
  autoNeedsAuthor,
  onRoundEnd,
  onLatestRound,
  onProposed,
  onCardOrder,
  proposalVersion = 0,
  renderProposedItem,
  proposalGrouping,
  onPickDirection,
  transcriptHidden = false,
  transcriptMounted = true,
  onComposerSend,
  onRetrySent,
  onStartNewThread,
  newThread,
  onConversationState,
  onRoundDeleted,
  quote = "",
  onQuoteDismiss,
  onQuoteReveal,
  contextChips,
  placeholder,
  threadId,
  aiMode = DEFAULT_AI_MODE,
  onAiMode,
  modeChanges: sessionModeChanges = NO_MODE_CHANGES,
  globalLock = false,
  draftBook = "",
  draftSlot,
  answeredElsewhere = false,
  remoteTick = 0,
}: CollabThreadProps & { focus: AgentFocus; threadId: string }) {
  const slot = draftSlot ?? threadId;
  /** 另一个标签在答这一条（`answeredElsewhere`）：`send` 兜底读它（拟好的那一句、别的入口不经过发送键）。 */
  const answeredElsewhereRef = useRef(answeredElsewhere);
  answeredElsewhereRef.current = answeredElsewhere;
  const [failure, setFailureState] = useState<ChatFailure | null>(null);
  /**
   * 正在跑的那一句拟好的话（`pendingAsk`）：哪一号、它那一轮开跑了没有。那一轮一停、或者一失败就报结局（`onPendingAskDone`），
   * 然后清掉。报的时候推迟一拍：流断在半路时 `onError` 可能紧跟在「停了」之后才到，先报就会把失败的一轮报成成了。
   *
   * **失败那一下单独报，不等「停了」**：请求一上来就回 500 时，runtime 根本不进「在跑」（`isRunning` 一次都不是真），只看「开跑过
   * 又停了」就一直等不到。
   */
  const askInFlight = useRef<{ id: number; started: boolean } | null>(null);
  const onPendingAskDoneRef = useRef(onPendingAskDone);
  onPendingAskDoneRef.current = onPendingAskDone;
  const onPendingAskRetryRef = useRef(onPendingAskRetry);
  onPendingAskRetryRef.current = onPendingAskRetry;
  /**
   * 这一轮开着没有、runtime 报过「在跑」没有、发出去那一刻对话里已经有几条（见 `onRoundEnd`）。`send` 发出去那一下开；停下、失败那一下关，
   * 报一次。
   */
  const roundInFlight = useRef<{ started: boolean; from: number } | null>(null);
  const onRoundEndRef = useRef(onRoundEnd);
  onRoundEndRef.current = onRoundEnd;
  /** 已经交上去的 AI 采纳（那一次 `decide_proposals` 调用的 id，见 `onAiDecision`）：同一次只交一次。 */
  const aiDecided = useRef(new Set<string>());
  const onAiDecisionRef = useRef(onAiDecision);
  onAiDecisionRef.current = onAiDecision;
  /** 已经报过的 AI 采纳结果（`onAiAdopted`）；`null` = 还没读过一次——头一次读到的那几次是历史，记下不报。 */
  const aiLanded = useRef<Set<string> | null>(null);
  /** 同上那几次里的条目（连头一次读到的历史）：聊天停下以后等这一轮收完，后端说采纳了的里头这几条已经接过（`landStoppedRound`）。 */
  const aiLandedItems = useRef(new Set<string>());
  const onAiAdoptedRef = useRef(onAiAdopted);
  onAiAdoptedRef.current = onAiAdopted;
  const onLandAfterStopRef = useRef(onLandAfterStop);
  onLandAfterStopRef.current = onLandAfterStop;
  /** 停下以后接书那只手（`autoStop.ts`）：叫到的那一刻取最新那一份；这一格卸了也照样叫（会话还在）。 */
  const landAfterStop = useCallback(
    (adopted: readonly string[], how: StoppedLanding) => onLandAfterStopRef.current?.(adopted, how),
    [],
  );
  /** 这一格是哪条对话（`PinnedThread` 按它做 key，一个实例只有一条）；订阅回调里读它，不进那个 effect 的依赖。 */
  const threadIdRef = useRef(threadId);
  threadIdRef.current = threadId;
  /**
   * 结束过几轮。**不当场报 `onRoundEnd`**，记一笔、由下面那个 effect 报（排在报 `onProposed` 那一个后面）：「停了」是在订阅回调里认出来的，
   * 这一轮流过来哪几条要等这一次渲染之后的 effect 才报（`seenProposals`）——当场报，「结束」就跑在「到了」前面，live 那一头等这一轮
   * 那几条读完再跳回去的名单（`session.tsx` 的 `roundArrivalsRef`）是空的。jsdom 整链复现过：流一拍到底，结束先到、三条后到，停在 3/3。
   */
  const [roundEnds, setRoundEnds] = useState(0);
  /**
   * 有一轮还在回答（EXP-BATCH3 单 13 · U1，`roundRunning.ts`）：发出去那一下（`roundInFlight`）到这一轮收尾、或者 runtime 报着「在跑」，说给
   * 散在别处的那几颗「再发一轮」的按钮听（它们照它灰掉），`send` 自己也照它拒。`answeringOwner` 是这一格在那份小仓里的记号，卸掉那一下划掉。
   */
  const answeringOwner = useRef({});
  const runtimeRunning = useRef(false);
  const syncAnswering = useCallback(() => {
    // 记的是这一格手上那一条（每个协作标签一份协作格，几格可以同时在答；读的那一头按 `ThreadScope` 只看自己那一条）。
    markRoundRunning(answeringOwner.current, roundInFlight.current !== null || runtimeRunning.current, threadIdRef.current);
  }, []);
  const endRound = useCallback(() => {
    if (roundInFlight.current === null) return;
    roundInFlight.current = null;
    syncAnswering();
    setRoundEnds((count) => count + 1);
  }, [syncAnswering]);
  /**
   * 失败的同步那一份。一轮停下的那一下（下面 `read`）要当场知道这一轮失败没有；state 那一份要等下一次渲染才看得见。
   * **所有写都走下面这个 `setFailure`**，两份不许分家。
   */
  const failureRef = useRef<ChatFailure | null>(null);
  /**
   * 第 n 次发送那一轮半路出错时那一句（EXP-BATCH3 单 13 · U5），没出错是 `null`，同 `sentStopped` 按位置配回——下一轮发出去以后（最后一轮挂着的那句失败
   * 收掉了）这一轮照样带着它自己那一句（`Round.failed`、气泡底下「无响应」那一块）。~~只有最后一轮挂着那一句，下一轮一发就没了~~：截断的半句看着像说完了。
   * 库里读回来的轮次用服务端记下的 `ended: "failed"`（原话没存，`ROUND_FAILED_EARLIER`）。
   */
  const sentFailures = useRef<(ChatFailure | null)[]>([]);
  /** `sentFailures` 改了要重算这一份轮次（同 `contextRevision`，那一格在下面）。 */
  const [failedRevision, setFailedRevision] = useState(0);
  const setFailure = useCallback((next: SetStateAction<ChatFailure | null>) => {
    failureRef.current = typeof next === "function" ? next(failureRef.current) : next;
    setFailureState(failureRef.current);
    // 这一轮（最后一次发送那一轮）没说完：那一句记在它那个位置上（先到的算，同上）。停用这一格的那种（没配模型……）不挂在哪一轮上，不记。
    const at = sentFailures.current.length - 1;
    const sentence = failureRef.current;
    if (sentence !== null && sentence.disablesChat === false && at >= 0 && sentFailures.current[at] === null) {
      sentFailures.current = sentFailures.current.map((one, index) => (index === at ? sentence : one));
      setFailedRevision((value) => value + 1);
    }
    /*
      这一轮失败了：也是结束（请求一上来就回 500 时 runtime 根本不进「在跑」，等「停了」等不到）。**今天这一道是冗余的第二道**：失败的
      那一轮 runtime 照样挂一条 assistant 的回复（「无响应」那一轮），`read` 里「停着 + `answeredAfter`」先认出来了——单拿掉这一句全绿，
      连 `answeredAfter` 一起拿掉「请求一上来就失败」那一条才红（10-11 变异量过）。留着是因为那一条认的是 runtime 的里子：哪天它失败时不再
      挂那一条回复，这一句就是唯一认得出结束的。
    */
    if (failureRef.current !== null) endRound();
    const flight = askInFlight.current;
    const failed = failureRef.current;
    if (failed === null || flight === null) return;
    askInFlight.current = null;
    setTimeout(() => onPendingAskDoneRef.current?.(flight.id, { ok: false, why: failed.message }), 0);
  }, []);
  const reportAsk = useCallback((id: number, outcome: AskOutcome) => {
    onPendingAskDoneRef.current?.(id, outcome);
  }, []);
  const [probe, setProbe] = useState<ModelProbe | null>(null);
  /*
    ~~`settingsOpen` / `settingsLanding`：这一格自己开的那个设置框~~——作者 11-15「设置也做成全局页面吧」：停用告示里那颗「前往设置」、输入框旁边那颗设置入口、「窗口太小」那一句的
    「前往设置」一律换到设置页、落到「模型」那一类；「前往设置」再落到那一档的「上下文窗口设置」（`landing`，同原来）。
  */
  const session = useOptionalSession();
  const openModelSettings = (landing?: SettingsLanding) => session?.openSettingsAt("model", landing);
  /*
    气泡里 @ 链接那两样（作者 11-21，单子 order-mention-link）：点了打开那一样，指的东西不在了就灰着。**身份稳定**、读会话走 ref——会话每打一个字换一次，
    这一格跟着换的话全部轮都要重画（`RoundList` 头上那一段）。代价：一张卡刚被删掉时，已经画好的那个链接要等那一轮下一次重画才变灰；点下去照
    `revealCard` 的口径什么都不做（卡不在了）。没有会话（单挂这一格的测试）就不给，链接照画、点不动。
  */
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const hasSession = session !== null;
  const mentionLinks = useMemo<MentionLinks | undefined>(
    () =>
      hasSession
        ? {
            open: (mention) => {
              const live = sessionRef.current;
              if (live === null) return;
              if (mention.kind === "note") live.openNote(mention.targetId);
              else live.revealCard({ kind: mention.kind, id: mention.targetId });
            },
            gone: (mention) => {
              const live = sessionRef.current;
              return live === null || !cardExists(live.planWork, { kind: mention.kind, id: mention.targetId });
            },
          }
        : undefined,
    [hasSession],
  );
  const [stored, setStored] = useState<StoredThread | null>(null);
  /*
    输入框里的字**不住在这一层**（EXP-BATCH3 单 14 · U3 / U4，`chatDrafts.ts`）：~~`useState` 提到这一层来管~~——框和画全部轮的是同一个组件，作者每打一个字
    长对话的几百轮全画一遍；换一条对话（`key` 换了）字就没了。字按书、按这一条对话记在组件树外面，框自己订阅（`Composer`）；这一层要往框里落字
    （没发出去的 `pendingAsk`）就写那一格（`setChatDraft`）。
  */
  /** 正在等写入落定。等的这一下，发送键说「正在保存…」、按不下去，框也不许改。 */
  const [waiting, setWaiting] = useState(false);
  /** 同一件事的同步那一份：两次点击落在同一拍里时，state 还没来得及变，靠它挡住第二次。 */
  const waitingRef = useRef(false);
  /** 上一次发送被拦下了：写入没存上，这一句没发。 */
  const [blocked, setBlocked] = useState(false);
  /**
   * 这一格还在不在。等写入落定的那一下作者可能切走了；回来的那个承诺不该替一个已经不在的界面把话
   * 发出去（同 `pendingAsk` 那个定时器的清理，理由见那一段）。
   */
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    const owner = answeringOwner.current;
    return () => {
      alive.current = false;
      // 这一格卸了：手上那一轮（要是还在）不归它管了，那几颗按钮不再照它灰。
      markRoundRunning(owner, false);
      // 那一轮还没停这一格就卸了（换了一条对话）：结局报不出来了，照「没成」报，别让等它的人一直等。
      const flight = askInFlight.current;
      askInFlight.current = null;
      if (flight !== null) reportAsk(flight.id, { ok: false, why: "对话那一格被换掉了，这一轮没等到回完" });
    };
  }, [reportAsk]);

  /**
   * 每一轮发出去时的焦点 / 此刻 / 清单。是一个活的对象而不是 props 的快照：
   * 发起一轮的是 `useAgUiRuntime`，`requestInit` 才是我们能插进去的那一点。
   *
   * 在 render 里赋值，不在 effect 里：effect 排在绘制之后，作者改完此刻紧接着
   * 按发送（同一拍），effect 还没跑，送出去的就是上一刻。赋的是同一份 props
   * 算出来的值，重跑一次 render 结果一样。
   *
   * **必须改这个对象的字段，不许换一个新对象。** 下面那个 `agent` 是
   * `useMemo(…, [threadId])`，构造时把 `params.current` 那一个对象**按引用**抄进了
   * `NavelStarAgent.params`（`clone()` 也照抄同一份引用）。这里要是写成
   * `params.current = { … }`，`params.current` 换了新的，agent 手里那一份还是首次
   * 渲染那个——从此作者改此刻、改清单、勾掉一条设定，界面上全都跟着变，
   * **真发出去的请求体却永远是挂载那一刻的那一份**。
   *
   * 这条错法之前在树上活了很久没被抓住，因为它错得极安静：`send` 里记进
   * `sentContexts` 的是 `params.current`（新的、对的），所以「展开本轮明细 → 本轮
   * 上下文清单」给作者看的是对的，只有真出到线上的那一份是旧的。要看见它，断言
   * 就得落在 `POST /agent/chat` 的请求体上，不能落在界面上——
   * `VariantAWrite.test.tsx` 的 `sentContextText()` 与 `margin-panel.test.tsx`
   * 那条「一个字不差」就是干这个的。
   */
  const params = useRef<RunParams>({
    threadId,
    focus,
    nowTimeId,
    contextText,
    includeRecap,
    ruleScopes,
    ticks: contextTicks,
    once: NO_SEND_ONCE,
  });
  params.current.threadId = threadId;
  params.current.focus = focus;
  params.current.nowTimeId = nowTimeId;
  params.current.contextText = contextText;
  params.current.includeRecap = includeRecap;
  params.current.ruleScopes = ruleScopes;
  params.current.ticks = contextTicks;
  /*
    **`once` 故意不在这里赋值**（基于哪一条改、照哪个方向、点名带上的技能）。上面几格每次渲染都从当下的 props 抄一遍；这一格是
    「按下发送的那一下才定」的东西，写在 `deliver()` 里（下面 `send` 那一段）。要是也在这里抄一遍，送出去到 `requestInit` 拼请求体之间
    随便一次重渲染就把它换掉——点名的技能更是：后端一收下这一轮，上层就把选中的清空了。
  */
  /** 点名的技能，当下那一份（发送那一下从这里取）。 */
  const forcedRef = useRef(forcedSkills);
  forcedRef.current = forcedSkills;
  const onForcedAcceptedRef = useRef(onForcedSkillsAccepted);
  onForcedAcceptedRef.current = onForcedSkillsAccepted;
  /** 最近一次发出去那一轮带的技能 id，等那一下的回包：2xx 就交回给上层清掉（`onForcedSkillsAccepted`），一轮只交一次。 */
  const forcedInFlight = useRef<readonly string[]>([]);

  /**
   * 第 n 次发送那一轮的 AG-UI runId（作者 2026-10-15）：`requestInit` 拼请求那一下报上来（`NavelStarAgent` 的 `onRun`），记在最后一次发送那一格
   * 上——同 `sentContexts` 按位置配回。这一轮回完，按它去要用量和模型（`loadRunMeta`）：后端存这一轮用的 id 是自己起的，前端只知道这一个。
   */
  const sentRunIds = useRef<(string | null)[]>([]);
  /** 发出去了、还没收尾的那几轮（`onRun` 记，一轮结束那一下交给 `askRunTitle` 或者直接收掉）：每一个都配一次 `beginTitleAsk` / `endTitleAsk`。 */
  const titleHolds = useRef<string[]>([]);
  /** 第 n 次发送那一轮回完后要回来的用量和模型（`roundUsage.ts`），按位置配回；还没要回来是 `null`（气泡上不画）。 */
  const [sentMeta, setSentMeta] = useState<readonly (RoundMeta | null)[]>([]);
  /** 这一格还挂着没有：要用量是这一轮回完之后的事，要回来时这一格可能已经卸了。挂上那一下置真（StrictMode 先卸再挂）。 */
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const agent = useMemo(
    () =>
      new NavelStarAgent({
        url: AGENT_CHAT_URL,
        threadId,
        params: params.current,
        fetch: makeChatFetch(setFailure, undefined, () => {
          const accepted = forcedInFlight.current;
          forcedInFlight.current = [];
          if (accepted.length > 0) onForcedAcceptedRef.current?.(accepted);
        }),
        onRun: (runId) => {
          const at = sentRunIds.current.length - 1;
          if (at >= 0) sentRunIds.current = sentRunIds.current.map((one, index) => (index === at ? runId : one));
          // 这一轮发出去了：到它结束、问完标题之前，列表读到的标题不算数（`askRunTitle` 头上）。
          beginTitleAsk(threadId);
          titleHolds.current.push(runId);
        },
      }),
    [threadId],
  );

  const runtime = useAgUiRuntime({
    agent,
    /*
      流跑到一半断了、或者 `makeChatFetch` 没能从响应体里认出是哪一种失败时，
      错误会从 `runAgent` 抛出来。不接住的话它就是一条 unhandled rejection：
      作者那边什么都不会变——发送键复位，屏幕上没有任何一句话说刚才那一轮没成。
    */
    onError: (error) =>
      setFailure(
        /*
          先到的算：流里那一条 `RUN_ERROR`、连不上、非 2xx 都已经在 `makeChatFetch` 认过了（`current`）。走到这里还没有的，是校验器报的流格式错
          （`AGUIError`，「格式乱了」）或者认不出的错（摆原文）。~~一律「一直这样就先看看后端还在不在」~~（作者 10-21 转来的使用意见第 5 条）：
          后端好好的时候这句把人往错的方向引，现在只有连不上后端那一类说。
        */
        (current) => current ?? classifyRunFailure(error, (one) => one instanceof AGUIError),
      ),
  });

  /**
   * 模型设置那一份的订阅。**这一格自己不读它**——`AgentPicker` 就在下面，
   * 早就把它读回来了，store 认得这件事（`asked` / `inFlight`），所以订阅是白拿的。
   *
   * 要它只为一件事：作者在设置里配好模型之后，`ModelPanel` 会
   * `reloadModelSettings()`，`emit` 出一份新的快照——这一格因此知道「刚才那个探测
   * 结果可能已经过期了」。见下面那个 effect。
   */
  const modelSettings = useModelSettings();
  /**
   * 底下那个选择器把这本书的模型写成了几次（`store.ts` 的 `noteAgentWritten`）。选择器写完**不重读**上面那份设置（会冲掉
   * 设置面板的草稿），所以光看 `modelSettings`，这一格不知道作者刚把停用档的模型换成了能用的。见下面那个 effect。
   */
  const agentWrites = useAgentWrites();

  useEffect(() => {
    let alive = true;
    void loadStoredThread(threadId).then((result) => {
      // 这条对话现在的标题（作者 11-18）：读到的不算换，不动。还没建（404）就是没有标题。
      if (result.kind === "ok") noteThreadTitle(threadId, result.title, result.titleAt);
      else if (result.kind === "absent") noteThreadTitle(threadId, null, null);
      // 推过来以后的重读（`remoteTick`）读不回来就留着手上那一份，不把整条对话换成「读不出来」。
      if (alive && (remoteTick === 0 || result.kind === "ok")) setStored(result);
    });
    return () => {
      alive = false;
    };
  }, [threadId, remoteTick]);
  /** 外部对话的来源（MCP 第一步 1b，`externalThread.ts`）：有就是外面的 AI 工具开的这一条，网页上只读。 */
  const external = stored?.kind === "ok" ? (stored.external ?? null) : null;
  /*
    外部对话最后那一轮还开着没有：后台推过来的（`externalLive.ts`）为准；刚打开、还没收到这条对话的事件时，看读回来的最后那一轮末尾是不是一段文字
    （收了尾的一轮后台会补一段留的话，`externalRoundOpen`）、这一轮是不是 30 分钟内开的。
  */
  const externalLive = useExternalRoundLive(external === null ? null : threadId);
  const lastStored = stored?.kind === "ok" ? (stored.rounds[stored.rounds.length - 1] ?? null) : null;
  const externalOpen =
    external !== null && lastStored !== null && (externalLive ?? externalRoundOpen(lastStored, lastStored.createdAt));

  /*
    重新挂上这条对话（单子 order-fe-auto-stop 第 2 条）：读回来的那几轮里停下了的（`ended: "stopped"`）、AI 采纳成了的，**不当历史**，接一次书。作者停在
    `decide_proposals` 写书那一下、这一格那时候已经卸了，那一笔是停下以后才补记进这一轮的，书改了、这一头没接过（`adoptedInStoppedRounds`）。接过的
    再接一次是空跑；只接书、不记成已采纳（那几条可能早就撤回了）。
  */
  useEffect(() => {
    if (stored?.kind !== "ok") return;
    const missed = adoptedInStoppedRounds(stored.rounds);
    if (missed.length > 0) void landAfterStop(missed, { always: false, ahead: false });
  }, [stored, landAfterStop]);

  /**
   * 探一次「这本书现在能不能说话」。
   *
   * **依赖里那个 `modelSettings` 是这条 bug 的修复本身。** 从前这里和上面那条读历史
   * 的 effect 合在一起、只依赖 `[threadId]`：一条脉络只探一次。作者在设置里配好模型
   * 之后没有任何东西让它重探，于是 `probe.kind` 一直停在 `not_configured`，
   * `disabledMessage` 一直非空，「对话暂时停用」就一直挂在那儿——他配好了，界面还在
   * 说他没配，只有整页刷新才对得上。作者报的就是这件事。
   *
   * 修在**共同来源**上，和 `settings/hotRefresh.test.tsx` 治「勾上的模型不出现在选择
   * 器里」是同一条路：`settings/store.ts` 那一份变了，读它的人全都知道。**这里没有第
   * 二套通知机制**——没有轮询、没有定时器、没有 focus 重读、没有从设置面板往回穿的
   * 回调。那些修的都不是这个漏：漏是「探测结果和它依据的那份设置之间没有通道」，补
   * 刷新只是把两者不一致的时间窗缩短。
   *
   * 2026-10-05 起依赖里多一个 `agentWrites`，**还是 `store.ts` 那一处**：底下的选择器换模型写成功了，它说一声；选择器写完
   * 不重读设置（理由在 `noteAgentWritten` 头上），只看 `modelSettings` 的话，作者把停用档的模型换成能用的，这一格不重探。
   *
   * 挂载那一拍会探两次（`loading` 一次，store 答上来之后再一次）。留着不优化：省掉它
   * 得让这一格等 `/settings/model` 回来才敢探，那就把「停用提示多快出现」押在一条跟
   * 它无关的读上了，而 `probeModel` 是一次不落库的探测（见 `PROBE_THREAD_ID`）。
   */
  useEffect(() => {
    let alive = true;
    void probeModel().then((result) => {
      if (alive) setProbe(result);
    });
    return () => {
      alive = false;
    };
    // `agentWrites`：作者在底下换了模型（写成功了）——后端那份选择变了，上一次的探测结果跟着过期（作者 10-05：「切换下侧
    // 选择新的正常可用的模型后，这个暂时停用的显示不会马上消失，需要再切换转移焦点才能消失」）。同一个来源、同一种订阅。
  }, [threadId, modelSettings, agentWrites]);

  const [messages, setMessages] = useState<readonly ThreadMessage[]>([]);
  const [running, setRunning] = useState(false);
  useEffect(() => {
    const read = () => {
      const state = runtime.thread.getState();
      setMessages(state.messages);
      setRunning(state.isRunning);
      runtimeRunning.current = state.isRunning;
      syncAnswering();
      /*
        AI 照作者的话要采纳的那几条（`decide_proposals`，作者 10-11）：参数到齐、后端正在等（还没有结果），当场交上去——不等这一次渲染：
        后端那一头有 30 秒的限，前端越早动手越好。认法见 `waitingAdoptions`；同一次调用只交一次。
      */
      for (const waiting of waitingAdoptions(state.messages)) {
        if (aiDecided.current.has(waiting.callId)) continue;
        aiDecided.current.add(waiting.callId);
        const callId = waiting.callId;
        // 这一次调用此刻还在不在等：问的那一刻现读（流里来了它的结果就不在等了）。
        const stillWaiting = () => waitingAdoptions(runtime.thread.getState().messages).some((one) => one.callId === callId);
        onAiDecisionRef.current?.(threadIdRef.current, callId, waiting.itemIds, stillWaiting);
      }
      // AI 采纳成了的那几次（结果里 `outcome: "adopted"`）：书在后端写了，交上去接书。头一次读到的是历史，只记下。
      const adopted = adoptedByAi(state.messages);
      if (aiLanded.current === null) {
        aiLanded.current = new Set(adopted.map((one) => one.callId));
        for (const done of adopted) done.itemIds.forEach((itemId) => aiLandedItems.current.add(itemId));
      } else {
        for (const done of adopted) {
          if (aiLanded.current.has(done.callId)) continue;
          aiLanded.current.add(done.callId);
          done.itemIds.forEach((itemId) => aiLandedItems.current.add(itemId));
          onAiAdoptedRef.current?.(threadIdRef.current, done.callId, done.itemIds);
        }
      }
      /*
        这一轮：报过「在跑」又报「停了」就是结束——流完、停掉都是这一下（见 `onRoundEnd`）。**停着、而这一轮的回答已经落在发出去那一句
        后面了，也算**：流一拍到底时，「在跑」和「停了」落在同一批更新里，这里只被叫一次、看到的已经是停了（jsdom 里量过：一整轮只叫
        一次，`isRunning` 一次都不是真；`send` 那一段写的「`running` 由假转真常常落在同一批」是同一件事）。只认前一条，这一轮就一直不算结束（~~「轮播中」就一直挂着~~——作者 10-15 轮播拿掉了；`onRoundEnd` 那一下照旧要来，live 拿它重算队列）。
      */
      const round = roundInFlight.current;
      if (round !== null) {
        if (state.isRunning) round.started = true;
        else if (round.started || answeredAfter(state.messages, round.from)) endRound();
      }
      // 拟好的那句话那一轮：开跑记一笔，停下报结局（见 `askInFlight`）。
      const flight = askInFlight.current;
      if (flight === null) return;
      if (state.isRunning) {
        flight.started = true;
        return;
      }
      if (!flight.started) return;
      askInFlight.current = null;
      setTimeout(() => {
        const failed = failureRef.current;
        reportAsk(flight.id, failed === null ? { ok: true } : { ok: false, why: failed.message });
      }, 0);
    };
    read();
    return runtime.thread.subscribe(read);
  }, [runtime, syncAnswering]);

  /** 第 n 次发送送出的清单原文，按发送顺序——`buildRounds` 按位置配回每一轮。 */
  const sentContexts = useRef<string[]>([]);
  /** 第 n 次发送的时刻（ISO 串），同上按位置配回——每一轮抬头上那个时间（D16）。库里读回来的轮次用服务端给的。 */
  const sentAt = useRef<string[]>([]);
  /**
   * 第 n 次发送时钉在哪（某一章 / 整本书），同上按位置配回——接续规则（`continuation.ts`）拿最后一轮的它判
   * 「这一句跨没跨章」，每一轮的抬头照它印。库里读回来的轮次从服务端那一轮自己的 `focus` 认。
   */
  const sentFocus = useRef<(AgentFocus | null)[]>([]);
  /** 第 n 次发送点名带上的技能，同上按位置配回——「过程」第一步「带上技能「…」」。库里读回来的轮次用服务端记下的。 */
  const sentForcedSkills = useRef<(readonly ForcedSkill[])[]>([]);
  /** 第 n 次发送引用的上文那一块（`quote.ts`），同上按位置配回——气泡顶上那一条引用块。库里读回来的轮次用服务端存下的。 */
  const sentQuotes = useRef<(RoundQuote | null)[]>([]);
  /** 第 n 次发送那句话里 @ 点名的几样（作者 11-21），同 `sentQuotes` 按发送顺序配回：本次会话里的气泡照它画链接。 */
  const sentMentions = useRef<(readonly RoundMention[])[]>([]);
  /** 第 n 次发送那一轮作者按没按「停止回复」（作者 2026-10-15），同上按位置配回——气泡底下那句「已停止」。库里读回来的轮次用服务端记下的。 */
  const sentStopped = useRef<boolean[]>([]);
  /** 第 n 次发送那一轮是不是自动模式替作者发的（作者 10-21），同上按位置配回——「AI 自动」气泡。库里读回来的轮次用服务端记下的 `auto`。 */
  const sentAuto = useRef<(RoundAuto | null)[]>([]);
  /** 第 n 次发送带出去的那几格（`send` 的第二格），同上按位置配回——「重试」照它原样重发（EXP-BATCH3 单 13 · U6）。库里读回来的轮次没有这一份。 */
  const sentForwarded = useRef<SendForwarded[]>([]);
  /** 上一次 `send` 交回 `false` 是为什么：拟好的那句话落回框里时，报给等它的人的那一句照它说。 */
  const sendRefusal = useRef<"waiting" | "unsaved" | "answering" | null>(null);
  /*
    ~~`deciding` / `decidingRef`：「接着哪条对话」那个框正悬着，发送键按不下去~~、~~`lastRoundRef`：屏幕上最后那一轮，接续规则拿它的章和时刻判
    「这一句还是不是同一件事」~~——单 32 删掉了「跨章 + 超时」，判定不再读上一轮的章和时刻，也没有框可悬（`continuation.ts`）。
  */
  /** 这一条说过几轮。判定层只说 `new`，「要不要真换一条」只有这一层知道（它知道轮数）。 */
  const roundCountRef = useRef(0);
  const [contextRevision, setContextRevision] = useState(0);

  /**
   * 发一句话。**先等写入落定，再发**（145-FE；~~只能发、不能等~~ 见 `onFlushWrites`）。
   *
   * 交回 `true` = 发出去了；`false` = 这一次没发（正在等上一次，或者写入没存上）。**没东西可等时同步交回
   * `true`**，和从前一样当场就发；要等时交回一个承诺，落定之后兑现同样的两种结果。
   *
   * 没存上时不发，照作者在「退出作品 / 切换作品」上裁过两次的方向（「都改成『等存完再走』」）：字留在
   * 框里（`Composer` 发出去了才清框），框上面挂一句为什么、旁边一颗「重试保存」。
   */
  const send = useCallback(
    (text: string, forwarded: SendForwarded = {}): boolean | Promise<boolean> => {
      if (waitingRef.current) {
        sendRefusal.current = "waiting";
        return false;
      }
      /*
        有一轮还在回答：不发（EXP-BATCH3 单 13 · U1）。**兜底，不靠按钮**：那几颗「再发一轮」的按钮回答中照 `roundRunning.ts` 灰掉，可拟好的那句话
        （`pendingAsk`）、别的入口（`askAgainAt`）不经过它们。~~只看 `waitingRef`~~：回答中再发一轮，runtime 照开第二个 run——两轮并行、停止只停
        新的那一个、老的那一轮停不了。全自动模式替作者发的那一步排在上一轮收尾之后（`afterAutoRound`），不撞这一道。
      */
      if (roundInFlight.current !== null || runtime.thread.getState().isRunning) {
        sendRefusal.current = "answering";
        return false;
      }
      // 这一条在另一个标签里回答（同一条对话开了两份，作者 11-20）：同一时间这条对话只有一轮在答，这一份等着，兜底不发（同上面那一道）。
      if (answeredElsewhereRef.current) {
        sendRefusal.current = "answering";
        return false;
      }
      const deliver = () => {
        setBlocked(false);
        /*
          「这一轮是基于哪一条提议改的」——**在这里写，不在渲染里写**（理由见上面
          `params` 那一段）。每一次发送都写一遍：普通输入框那条路传的是 `null`，所以
          「继续修改」那一格不会漏到下一轮普通对话上去。
        */
        const forced = forcedRef.current;
        const quote = forwarded.quote ?? null;
        const auto = forwarded.auto ?? null;
        params.current.once = {
          derivedFromItemId: forwarded.derivedFromItemId ?? null,
          direction: forwarded.direction ?? null,
          forcedSkillIds: forced.map((skill) => skill.id),
          quote,
          auto,
          approveHandoff: forwarded.approveHandoff ?? null,
          mentions: forwarded.mentions ?? [],
        };
        forcedInFlight.current = forced.map((skill) => skill.id);
        // ~~`onRoundStart?.()`：一轮的边界就在这一下（L11）~~——10-15 拿掉了（见那个入参上的删除线）。
        sentContexts.current = [...sentContexts.current, params.current.contextText];
        sentAt.current = [...sentAt.current, new Date().toISOString()];
        // 取的是 `params` 那个**活引用**里当下的焦点，也就是这一轮真的发出去的那一个，不是渲染
        // 时顺手抄下来的一份。这三笔同一拍压进去，而且是在 `runtime.thread.append` **之前**——
        // 一轮就算之后失败了，它的时刻和章也已经记在那个位置上了（失败那一轮照样算「上一轮」）。
        sentFocus.current = [...sentFocus.current, params.current.focus];
        sentForcedSkills.current = [...sentForcedSkills.current, forced];
        // 气泡顶上那一条引用块（作者 10-11）：同一拍按发送顺序压一笔，选方向的那一路配上选的是哪一个。
        sentQuotes.current = [...sentQuotes.current, sentQuote(quote, forwarded.direction ?? null)];
        sentMentions.current = [...sentMentions.current, forwarded.mentions ?? []];
        sentStopped.current = [...sentStopped.current, false];
        sentAuto.current = [...sentAuto.current, auto];
        sentRunIds.current = [...sentRunIds.current, null];
        // 这一次带出去的那几格原样记下（EXP-BATCH3 单 13 · U6）：这一轮没说完、作者点「重试」时照它重发。
        sentForwarded.current = [...sentForwarded.current, forwarded];
        sentFailures.current = [...sentFailures.current, null];
        setContextRevision((value) => value + 1);
        setFailure(null);
        // 「这一轮开着」记在发出去之前：发出去那一下 runtime 就会报「开跑了」，晚记一步就漏看（同 `askInFlight`）。
        roundInFlight.current = { started: false, from: runtime.thread.getState().messages.length };
        syncAnswering();
        runtime.thread.append(text);
        return true;
      };
      const flushed = onFlushWrites();
      if (!isThenable(flushed)) return deliver();
      waitingRef.current = true;
      setWaiting(true);
      return Promise.resolve(flushed)
        .then(
          (landed) => landed !== false,
          () => false,
        )
        .then((landed) => {
          waitingRef.current = false;
          if (!alive.current) return false;
          setWaiting(false);
          if (!landed) {
            sendRefusal.current = "unsaved";
            setBlocked(true);
            return false;
          }
          return deliver();
        });
    },
    [onFlushWrites, runtime, setFailure, syncAnswering],
  );

  /**
   * 别处拟好的那句话，进这条脉络。
   *
   * 走的是**同一个 `send`**，不是 `runtime.thread.append` 的第二个调用点：清单原文
   * 要按发送顺序记一笔、待写入要先发、上一次的失败要清掉。这三件里漏掉任何一件，
   * 这一轮在「展开本轮明细」里就少一块或者带着别人的清单，而屏幕上看不出来。
   *
   * **只发一次**，靠的是两件事，两件各管各的一段：
   *
   * 1. **上层那次清空**（`onPendingAskSent`）是真正的去重。`send` 之后同步调它，
   *    下一次 render 手上的 `pendingAsk` 已经是 `null`——`send` 的身份每次 render
   *    都在换（上游那个 `onFlushWrites` 是内联的），这个 effect 本来跑得很勤，靠的
   *    就是它把话取走。它还管跨挂载那一段：不清的话，切走再切回来是一次重挂，下面
   *    这本账跟着组件一起清零，那份还在的话会被照着再发一遍。守卫见
   *    `CollabThread.test.tsx`「发出去就得通知上层清掉」。
   * 2. **下面这本 `id` 账**是二道保险，管的是**同一次挂载里 effect 跑了不止一遍**
   *    ——上层那次清空是 setState，在同一拍里救不了场。眼下真会发生这件事的只有一
   *    处：`main.tsx` 把整个 App 包在 `StrictMode` 里，开发态下挂载那一次的 effect
   *    会跑 → 清理 → 再跑一遍，两遍拿到同一份 `pendingAsk`。没有这本账，`send` 就
   *    进去两次，`sentContexts` 按发送顺序压两笔，此后每一轮「展开本轮明细」拿到的
   *    都是别人那一轮的清单，错位一格且屏幕上看不出来。守卫见同一个文件里
   *    「挂载时 effect 跑两遍（StrictMode）」。
   *
   * 记的是 `id` 不是文本：同一处再点一次重出，作者要的就是再来一版。
   *
   * 脉络对不上就**留着不发**：这句话里带着「现在是：<那一段原文>」，那是另一章的
   * 原文，发进这条脉络等于让 agent 照它读不到的东西作答。留着的那一份等作者切回
   * 那一章时才交出去——「拟好了却没发出去」正是这一节要修的毛病，不该在这里换个
   * 地方再犯一次。
   *
   * ---
   *
   * **为什么要推迟一拍：下面那个 `setTimeout(…, 0)` 是绕，不是修。**
   *
   * 病根在 `useAgUiRuntime` 那一侧：`StrictMode` 下挂载那一次的 effect 会跑 → 清理
   * → 再跑一遍，而**第一遍 commit 里发出去的 `runtime.thread.append`，随那一遍一起
   * 被丢掉了**——网络那一层 0 条。第二遍进来时上面那本账已经记上，直接 return，
   * 再也没有人补发。上面两道守卫各自都没错，合起来正好把这件事漏干净。
   *
   * 这不是边角时序，是这个功能的**主路径**：`session.askAgainAt` 在同一次更新里既写
   * `pendingAsk` 又 `setSurface("write")`，而换页是**卸掉一页挂上另一页**
   * （`VariantA` 的 `Workbench` 那个三元）——于是作者在故事计划页或世界观页点「使用新版重做」，
   * 创作页这一段**是带着 `pendingAsk` 挂载起来的**，正正好就是
   * 被吞的那一种。（本来就在创作页上点的话不重挂，走的是收话那个 effect 的重跑，不经
   * 这条路。）
   *
   * 这句话前后改过两回，把账记清楚：最早说的是「三格页签切走就卸掉，所以每一次都
   * 丢」；页签换成折叠段落之后收窄成「协作收着的那些次」；2026-09-09 撤掉右栏「变更清
   * 单」那一格、提议卡进了「协作」，**「协作收着」那一种反而没有了**（按钮就在那一段
   * 里，收着就点不到），换成同一天上了三页带来的换页那一种。三种说法换了三次由头，
   * **要修的一直是同一件事**。也不能按「只是开发态」放过：`vite build` 出来的包确实不
   * 双跑，但仓库里没有第二种起法（`README.md` 只写了 `npm run dev`），作者手上跑的就
   * 是这一份。
   *
   * 推迟到那一遍拆解**之后**再发，活着的就只剩第二遍排的那一个定时器。
   *
   * **记账必须跟 `send` 同一拍，写在定时器里面。** 只把 `send` 推迟、记账留在同步
   * 那一段，结果比原来还糟：清理把定时器清掉了，账却已经记上，第二遍进来直接
   * return，**一次都发不出去**。账和发送绑在一起，定时器被清掉时账也没记上，第二遍
   * 才补得回来。
   *
   * 清理里的 `clearTimeout` 不是摆设：推迟换来的是一个「还没发出去的将来」，它必须
   * 跟着组件一起没。作者点完重出立刻切走，这一格当场卸掉，那一发不该再飞出去落在
   * 一个已经没人的界面上。守卫见 `CollabThread.test.tsx`「点完立刻切走，这一发就不
   * 该再飞出去」。
   *
   * **哪天上游修好了，这一段怎么退回去。** 判据就是同一个文件里「挂载时 effect 跑
   * 两遍（StrictMode）」那条的「出到线上恰好 1 条」：把定时器整个拆掉、`send` 与记账
   * 放回同步那一段，那条**仍然是 1**，就说明 runtime 不再吞了，这一层可以退回同步版
   * ——这两段注释也跟着删掉。今天这么拆是 0。
   */
  const sentAskId = useRef<number | null>(null);
  useEffect(() => {
    if (pendingAsk === null) return;
    if (pendingAsk.threadId !== threadId) return;
    if (sentAskId.current === pendingAsk.id) return;
    const ask = pendingAsk;
    const timer = setTimeout(() => {
      // 记账和发送同一拍。见上面那段：分开写会一次都发不出去。
      if (sentAskId.current === ask.id) return;
      sentAskId.current = ask.id;
      // 先记下「这一号在跑」，再发：发出去那一下 runtime 就会报「开跑了」，晚记一步就漏看。
      askInFlight.current = { id: ask.id, started: false };
      const result = send(ask.text, {
        derivedFromItemId: ask.derivedFromItemId,
        direction: ask.direction,
        quote: ask.quote,
        askId: ask.id,
        ...(ask.mentions === undefined || ask.mentions.length === 0 ? {} : { mentions: ask.mentions }),
      });
      onPendingAskSent?.();
      // 没发出去（写入没存上、正卡在上一次的等待里、有一轮还在回答）：这句话落回输入框，不许丢。上层那一份已经
      // 清掉了（上一行），框就是它唯一还在的地方。框里本来有字就接在后面，不盖掉作者自己打的。
      void Promise.resolve(result).then((sent) => {
        if (sent) return;
        // 没发出去：这一号不会有一轮了，照「没成」报。
        if (askInFlight.current?.id === ask.id) askInFlight.current = null;
        reportAsk(ask.id, { ok: false, why: sendRefusal.current === "answering" ? ASK_WHILE_ANSWERING : "没发出去：正文的改动还没存上" });
        if (!alive.current) return;
        const current = chatDraftOf(draftBook, slot);
        setChatDraft(draftBook, slot, current.trim() === "" ? ask.text : `${current}\n${ask.text}`);
      });
    }, 0);
    return () => clearTimeout(timer);
  }, [pendingAsk, threadId, draftBook, slot, send, onPendingAskSent, reportAsk]);

  const liveRounds = useMemo(
    () =>
      buildRounds(
        messages,
        sentContexts.current,
        sentAt.current,
        sentFocus.current,
        sentForcedSkills.current,
        sentQuotes.current,
        sentStopped.current,
        sentMeta,
        sentAuto.current,
        sentFailures.current.map((one) => one !== null),
        sentMentions.current,
      ),
    // `sentContexts` / `sentAt` 是 ref，改了不会触发重算，所以把发送次数一起列进来（按停止那一下也加一，见 `stop`；没说完那一下见 `setFailure`）。
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 那几份 ref 靠这两个计数重算
    [messages, contextRevision, sentMeta, failedRevision],
  );
  /** 本次会话里出过错的那几轮各自那一句（按屏幕上的 id，`sentFailures` 按位置配回）：不是最后一轮了也照它说。 */
  const liveFailuresNow = new Map(
    liveRounds.flatMap((round, index) => {
      const failed = sentFailures.current[index] ?? null;
      return failed === null ? [] : [[round.id, failed] as const];
    }),
  );
  // 哪几轮、各是哪一句都没变就还是上一份（`RoundList` 照它 memo）。
  const liveFailuresHeld = useRef<ReadonlyMap<string, ChatFailure>>(liveFailuresNow);
  if (!sameEntries(liveFailuresHeld.current, liveFailuresNow)) liveFailuresHeld.current = liveFailuresNow;
  const liveFailures = liveFailuresHeld.current;
  // 没读到库里那一段：同一个空数组（`mergeRounds` 按它记上一次，每画一次一个新的 `[]` 就记不住）。
  const storedRounds: readonly Round[] = stored?.kind === "ok" ? stored.rounds : NO_STORED_ROUNDS;
  /**
   * 作者删掉的那几轮（按屏幕上的 id）：**原地藏掉，不重挂这一格**（作者 10-07 删一轮）。重挂能把库里那一份重读一遍，可它连
   * runtime、输入框里打了一半的那句话一起卸掉；后端那边删干净了，下一轮发出去的历史里本来就没有它（历史只从协作库里取）。
   */
  const [deletedRounds, setDeletedRounds] = useState<ReadonlySet<string>>(() => new Set());
  const allRounds = mergeRounds(storedRounds, liveRounds);
  // 删过几轮：过滤出来的那一份也按这两样记（`RoundList` 照它 memo，单子 order-fe-small-leftovers 第 4 条）。
  const keptRounds = useMemo(
    () => (deletedRounds.size === 0 ? allRounds : allRounds.filter((round) => !deletedRounds.has(round.id))),
    [allRounds, deletedRounds],
  );
  /**
   * 太长 → 自动压缩 → 重发（单 33 第二步返修 c）：失败的那一轮（键）和这次压到哪几轮，重发那一刻记下（太长那一路的 effect）。重发那一轮答完了、
   * 没失败，失败那一次从轮次里收起来，重发那一轮前面一行小字（`collapseResent`）。
   */
  const [resentOver, setResentOver] = useState<ReadonlyMap<string, Pick<ActiveSummary, "firstRound" | "lastRound">>>(() => new Map());
  const lastFailed = failure !== null;
  const resent = useMemo(() => collapseResent(keptRounds, resentOver, lastFailed), [keptRounds, resentOver, lastFailed]);
  const rounds = resent.rounds;
  /** 每一块方向最近那一次选的是哪一个（库里读回来的和本次发的一起按先后算，`quote.ts`）：刷新之后方向块上的记号照它标（作者 10-11）。 */
  const marksNow = useMemo(() => directionMarks(rounds), [rounds]);
  /*
    每一轮都拿这一份（`CollabRound` 的 `directionMarks`）：**内容一样就还是上一份**（EXP-BATCH3 单 14 · U3）——~~每画一次一张新表~~，流进一段回答时每一轮都认成
    换了 props、全画。
  */
  const marksKey = useMemo(() => JSON.stringify([...marksNow]), [marksNow]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 按内容认
  const marks = useMemo(() => marksNow, [marksKey]);
  /**
   * 换档那一行（三个模式，作者 10-26）：库里读回来的那一份（这条对话第一轮到最后一轮之间的）和本次会话里刚换的那几次并起来，插在两轮之间
   * （`modeChanges.ts`）。
   */
  const storedModeChanges = stored?.kind === "ok" ? stored.modeChanges : NO_MODE_CHANGES;
  const shownModeChanges = useMemo(
    () => mergeModeChanges(storedModeChanges, sessionModeChanges),
    [storedModeChanges, sessionModeChanges],
  );
  const modeLines = useMemo(() => modeChangesBeforeRounds(rounds, shownModeChanges), [rounds, shownModeChanges]);
  /** 换模型、换思维链强度那一行（作者 10-27）：按相邻两轮作者选的比，画在后一轮上面、换档那一行下面（`modelChanges.ts`）。 */
  const modelLines = useMemo(() => modelChangesBeforeRounds(rounds), [rounds]);
  /**
   * 气泡顶上那条引用块点中了哪一轮里的哪一处（作者 10-11）：那一轮切到「回复」、滚过去、闪一下。`token` 每点一次换一个，同一处连点两次
   * 也滚得动。只是跳过去看，不进 live、不改状态。
   */
  const [quoteReveal, setQuoteReveal] = useState<{ roundId: string; quote: QuoteTarget; token: number } | null>(null);
  // 报给上层：回答中、说过几轮。见 `onConversationState`。
  const roundCount = rounds.length;
  // 每次渲染赋一次值：发问那一刻读的是**此刻**屏幕上的轮数，不是某次渲染抄下来的一份。
  roundCountRef.current = roundCount;
  // 第一句：协作那一格的抬头上写它（B8-3，D60；同原型 D 的 `ThreadHeader`）。
  const firstQuestion = rounds[0]?.question ?? null;
  const disabling = failure?.disablesChat === true ? failure : null;
  // 探测的两种「模型的事」都停这一格：没配（`not_configured`）和配了但这本书那个
  // 本机没启用（`unavailable`）。两者的 message 不同，停用的动作相同。
  const probeMessage =
    probe?.kind === "not_configured" || probe?.kind === "unavailable" ? probe.message : null;
  const disabledMessage = disabling?.message ?? probeMessage;
  // 停用着没有：目录那句空状态的话跟着换（CONTROL 2026-09-17，见 `onConversationState`）。
  const disabled = disabledMessage !== null;
  useEffect(() => {
    onConversationState?.({ threadId, running, roundCount, firstQuestion, disabled });
  }, [threadId, running, roundCount, firstQuestion, disabled, onConversationState]);

  /**
   * 往上抛「刚发生了一件事」。见 `onCollabActivity`。
   *
   * 认的是**活的那几轮**：库里读回来的是历史，重挂一次就报一次「刚发生了什么」是
   * 假话。两个数各自说一件事——
   *
   * - `settled`：已经有返回的工具调用次数。只增不减（`buildRounds` 一路往上摞），
   *   所以「有没有涨」就是「刚才有没有一次工具回来了」。数**次数**而不是「有没有」：
   *   一轮里连着三次工具调用，是三个不同的时机。71-FE 之后没回来的那一次根本不进
   *   段流，所以这里的 `!== null` 已经筛不掉东西了；口径没变（没回来的一样不算），
   *   变的是**失败**的那一次从此也不算——后端当场退回，世界没动过，旁边那一格没有
   *   什么要重读的。
   * - `running` 从真变假：这一轮跑完了。
   *
   * `seen` 的初值就是挂载那一刻的这两个数，所以**重挂本身不报**——换脉络、把这一格
   * 收起来再打开，都不该让旁边那一格无端重读一遍（它自己重挂时会读）。
   */
  const seenActivity = useRef<{ settled: number; running: boolean } | null>(null);
  useEffect(() => {
    const settled = liveRounds.reduce(
      (count, round) => count + round.tools.filter((tool) => tool.result !== null).length,
      0,
    );
    const seen = seenActivity.current;
    seenActivity.current = { settled, running };
    if (seen === null) return;
    if (settled > seen.settled || (seen.running && !running)) onCollabActivity?.();
  }, [liveRounds, running, onCollabActivity]);

  /** 最新那一轮在后端叫什么（见 `onLatestRound`）。`undefined` = 一轮都还没有，不报。 */
  const lastRound = rounds.length > 0 ? rounds[rounds.length - 1] : null;
  const latestRoundId = lastRound === null ? undefined : serverIdOfLatest(lastRound);
  const onLatestRoundRef = useRef(onLatestRound);
  onLatestRoundRef.current = onLatestRound;
  useEffect(() => {
    if (latestRoundId === undefined) return;
    onLatestRoundRef.current?.(threadId, latestRoundId);
  }, [threadId, latestRoundId]);

  /**
   * 段流上新冒出来的 `proposedItemId`，按出现顺序往上报一次（L10）。
   *
   * 认的同样是**活的那几轮**（`liveRounds`）：库里读回来的历史重挂一次就报一遍，
   * 那是假的「刚到」——而 live 照它跳，作者一打开旧脉络就会被历史提议拽着走。
   *
   * `seen` 只增不减、按 id 记：同一条在段流里出现多次（重渲染、轮次重算）只报第一次。
   */
  const seenProposals = useRef<Set<string> | null>(null);
  useEffect(() => {
    const ids: string[] = [];
    for (const round of liveRounds) {
      for (const tool of round.tools) {
        if (tool.proposedItemId !== null) ids.push(tool.proposedItemId);
      }
    }
    const seen = seenProposals.current;
    if (seen === null) {
      // 挂载那一刻已经在段流里的，是历史，不报。
      seenProposals.current = new Set(ids);
      return;
    }
    for (const id of ids) {
      if (seen.has(id)) continue;
      seen.add(id);
      onProposed?.(id);
    }
  }, [liveRounds, onProposed]);

  /**
   * 一轮结束那一下往上报（`onRoundEnd`，见 `roundEnds`）。**这个 effect 必须排在上面报 `onProposed` 那一个后面**：同一次提交里 effect 按
   * 写的先后跑，这一轮最后流过来的那几条先报「到了」，再报「结束」。
   */
  useEffect(() => {
    if (roundEnds === 0) return;
    onRoundEndRef.current?.();
  }, [roundEnds]);

  /**
   * 这条对话多长、压缩到哪了（长对话第二步，单 33 ④ ⑤）：挂上这一条时、每一轮说完（说完、停下、出错都算）读一次。提示条、分隔线、抬头那颗「压缩」读的都是
   * 这一份（`compactionStore.ts`）；后端在压就接着每秒读，压完不再读。
   */
  useEffect(() => {
    if (roundEnds === 0) {
      void refreshThreadLength(threadId);
      return;
    }
    // 一轮说完：过了自动线的话后端在收尾之后另起线程压，跟一小会儿（`refreshAfterRound`），别只读那一下看成「没在压」。
    let alive = true;
    void refreshAfterRound(threadId, () => alive && mounted.current);
    return () => {
      alive = false;
    };
  }, [threadId, roundEnds]);
  const compaction = useThreadCompaction(threadId);

  /**
   * 这一轮回完了：按它发出去时的 runId 去要用了多少、用的哪个模型（作者 2026-10-15），回来了按位置记上，气泡底下那一行、抬头那一行右边那一格就换成它（进行中那一份先画着，作者 10-16）。
   * 停掉的那一轮后端正在存（`dispatch` 的收尾），一时要不到（404）就隔一会儿再要，越隔越久，几秒之后不再要——要不到就不画，不编一行数。
   */
  useEffect(() => {
    if (roundEnds === 0) return;
    const at = sentRunIds.current.length - 1;
    const runId = at >= 0 ? sentRunIds.current[at] : null;
    if (runId === null || runId === undefined) return;
    void (async () => {
      for (const wait of RUN_META_WAITS) {
        if (wait > 0) await new Promise((done) => setTimeout(done, wait));
        if (!mounted.current) return;
        const found = await loadRunMeta(threadId, runId);
        if (found.kind === "failed") return;
        if (found.kind === "ok") {
          if (!mounted.current) return;
          setSentMeta((was) => {
            const next = [...was];
            while (next.length <= at) next.push(null);
            next[at] = found.meta;
            return next;
          });
          return;
        }
      }
    })();
  }, [roundEnds, threadId]);

  /**
   * 这一轮结束了：问这一轮之后的标题（`askRunTitle`）。每一轮都问——停掉的、出错的、只换一张卡的后端当场回「没换」（iface 第 3 节「前端不用自己挑」）；全自动连跑
   * 每一轮各有各的 runId，一样每轮问一次。
   */
  useEffect(() => {
    if (roundEnds === 0) return;
    const at = sentRunIds.current.length - 1;
    const runId = at >= 0 ? sentRunIds.current[at] : null;
    // 发出去了还没收尾的那几轮：这一轮交给 `askRunTitle`（它收尾），别的（不会：一轮一轮来）直接收掉，不留着挡列表。
    const held = titleHolds.current.splice(0);
    for (const one of held) if (one !== runId) endTitleAsk(threadId, null);
    if (runId === null || runId === undefined || !held.includes(runId)) return;
    void askRunTitle(threadId, runId);
  }, [roundEnds, threadId]);
  // 卸了（一轮没结束就没了）：还挡着的那几轮收掉。
  useEffect(() => {
    const holds = titleHolds;
    return () => holds.current.splice(0).forEach(() => endTitleAsk(threadId, null));
  }, [threadId]);

  /*
    交接单（作者 10-26 再改：先写交接单给作者看、能多轮改，批准了才写）：这条对话的全部交接单，**活的那一份**（`GET …/handoffs`）。卡上画的是它，不是写交接单
    那一次调用的快照——作者改过、批准了、写好了，卡跟着变（同提议卡读活的清单，`ToolTrace.proposedItemId`）。

    **只在这条对话里有写交接单的调用时才读**（`handoffSignature`）：没有交接单的对话一条请求都不多发。什么时候重读：冒出一次新的写交接单（AI 正说着，卡就该
    出来）、一轮结束（批准那一轮写好了 / 没写成，AI 又改了一版）、正文模型开始写（批准那一轮里交接单变成「在写」）、作者在卡上舍弃了（~~不要了~~）、存的
    时候 409 没带现在那一份（存成了、撤回了不重读，换上回包里那一份）。每一次拿一个号，回来时不是最新的就扔掉。
  */
  const [handoffs, setHandoffs] = useState<HandoffsLoad | null>(null);
  const handoffTicket = useRef(0);
  const reloadHandoffs = useCallback(async () => {
    const mine = ++handoffTicket.current;
    const result = await fetchHandoffs(threadId);
    if (!mounted.current || mine !== handoffTicket.current) return;
    setHandoffs(result);
  }, [threadId]);
  /** 每一张交接单最新那一次写交接单的调用在哪一轮、哪一次（整张卡画在那里，前面几次只留一行「后来改过」）。 */
  const latestDraft = new Map<string, { roundId: string; toolId: string; ordinal: number }>();
  rounds.forEach((round, index) => {
    for (const tool of round.tools) {
      if (tool.handoffId != null) latestDraft.set(tool.handoffId, { roundId: round.id, toolId: tool.id, ordinal: index + 1 });
    }
  });
  const handoffSignature = [...latestDraft.entries()].map(([id, at]) => `${id}@${at.roundId}/${at.toolId}`).join("|");
  const writerWriting = lastRound?.live?.writer?.writing === true;
  useEffect(() => {
    if (handoffSignature === "") return;
    void reloadHandoffs();
    // `remoteTick`：外部对话那一路推过来交接单换了状态（外面批准开写、写成了、30 分钟没交回退回待批准），原地重读（MCP 第一步 1b）。
  }, [handoffSignature, roundEnds, writerWriting, reloadHandoffs, remoteTick]);

  /**
   * 不停用这一格的那种失败（流断了、模型超时……）交给最后一轮画：「无响应」+ 那句话 + 「重试」（D15）。停用的那种
   * （`disablesChat`）照旧是顶上那张告示，不挂在哪一轮上。
   *
   * 「重试」走的是**同一个 `send`**，不是 `runtime.thread.append` 的又一个调用点：先等写入落定、清单原文与发送时刻
   * 按顺序各记一笔、上一次的失败清掉——少了哪一件，理由同 `pendingAsk` 那一段。新起一轮，失败那一轮原样留着。
   */
  const roundFailure = failure !== null && failure.disablesChat === false ? failure : null;
  /**
   * 最后一轮没说完时那颗「重试」照什么发（EXP-BATCH3 单 13 · U6）。~~`send(round.question)`，只重发那句话~~：原来那一次的 `derivedFromItemId` / `quote` /
   * `direction` / `approveHandoff` / `auto` 都丢了——失败的「继续抽卡」重试后不进卡组、卡组一直「没抽出来」，失败的「开始撰写」重试当普通聊天发、花一轮钱什么也不写。
   *
   * - 本次会话里这一轮（最后一次发送）：照发送那一刻记下的那几格原样重发（`sentForwarded`）。它是拟好的那句话（`askId`）的话同一号重发，卡组那一页先回到
   *   「正在生成」（`onPendingAskRetry`），结局照旧报回去。
   * - 读回来的那一轮（`ended: "failed"`，U5）：库里记着的那几格能补的补上（`storedRetry`）；批准交接单那一轮补不回，不摆。
   */
  /** 交回的那一下兑现「真发出去了没有」（同 `send`）：按钮那一路（`retryLast`）发出去了才报给上层（`onRetrySent`），太长失败的自动重发不报。 */
  const retryOf = (round: Round): (() => Promise<boolean>) | undefined => {
    if (round.source === "live") {
      if (roundFailure === null) return undefined;
      return () => {
        const at = sentForwarded.current.length - 1;
        const again: SendForwarded = at >= 0 ? sentForwarded.current[at] : {};
        const askId = again.askId;
        if (askId !== undefined) {
          askInFlight.current = { id: askId, started: false };
          onPendingAskRetryRef.current?.(askId);
        }
        return Promise.resolve(send(round.question, again)).then((sent) => {
          if (sent || askId === undefined) return sent;
          if (askInFlight.current?.id === askId) askInFlight.current = null;
          reportAsk(askId, { ok: false, why: sendRefusal.current === "answering" ? ASK_WHILE_ANSWERING : "没发出去：正文的改动还没存上" });
          return sent;
        });
      };
    }
    if (round.failed !== true) return undefined;
    const again = storedRetry(round);
    if (again === null) return undefined;
    return () => Promise.resolve(send(round.question, again));
  };
  /*
    最后一轮那颗「重试」（`RoundList` 照 props memo）：~~每画一次 `retryOf(最后一轮)` 一个新的~~——按「哪一轮、能不能重试」记一个，按下去照最新的 `retryOf`
    （发送那一刻的那几格、`send` 都是那时候的）。
  */
  const retryOfLatest = useRef(retryOf);
  retryOfLatest.current = retryOf;
  const lastRetryable = lastRound !== null && retryOf(lastRound) !== undefined;
  const onRetrySentRef = useRef(onRetrySent);
  onRetrySentRef.current = onRetrySent;
  const retryLast = useMemo(
    () =>
      lastRound === null || !lastRetryable
        ? undefined
        : () => {
            // 作者点的：真发出去了，上层同输入框发出去那一下（协作栏停在新的那一轮顶端，SENDTOP）。
            void retryOfLatest.current(lastRound)?.().then((sent) => {
              if (sent) onRetrySentRef.current?.();
            });
          },
    [lastRound, lastRetryable],
  );

  /*
    太长失败（单 33 第二步，合同 `contracts/long-chat-2.json` 的 `tooLong`）：对话本身太长、一轮失败了（`thread_too_long`）——后端报这一句的同时已经在后台开压。
    这一格等**这一次**压完（`waitForAttemptSince`：不在压了、结果是这一句发出去之后的那一次），压成了（`replaced`）就照「重试」那条路把作者那一句重发一次
    （同 `retryOf`：原来那一次带的那几格原样带上）；只重发一次——重发出去的那一次又是太长、或者这次没压成，就不再重发：那一轮里照旧是那句话，底下给
    「压缩」「＋ 新对话」两颗（`TooLongNote`），「重试」不摆（照原样再发还是太长）。等的时候底下一句「正在压缩前面的轮次，完成后自动重新发送。」
  */
  const tooLongFailure = roundFailure !== null && roundFailure.kind === "thread_too_long" ? roundFailure : null;
  const [tooLong, setTooLong] = useState<"waiting" | "gave_up" | null>(null);
  /** 自动重发出去的那一次是第几次发送（`sentForwarded` 的位置）：那一次又失败了就不再重发。 */
  const tooLongResentAt = useRef<number | null>(null);
  const lastRoundRef = useRef(lastRound);
  lastRoundRef.current = lastRound;
  useEffect(() => {
    if (tooLongFailure === null) {
      setTooLong(null);
      return;
    }
    const failedAt = sentForwarded.current.length - 1;
    const sentWhen = failedAt >= 0 ? sentAt.current[failedAt] : undefined;
    if (failedAt < 0 || sentWhen === undefined || tooLongResentAt.current === failedAt) {
      setTooLong("gave_up");
      return;
    }
    let alive = true;
    setTooLong("waiting");
    void waitForAttemptSince(threadId, sentWhen, () => alive && mounted.current).then((attempt) => {
      if (!alive || !mounted.current) return;
      const round = lastRoundRef.current;
      const again = attempt?.outcome === "replaced" && round !== null ? retryOfLatest.current(round) : undefined;
      if (again === undefined) {
        setTooLong("gave_up");
        return;
      }
      tooLongResentAt.current = sentForwarded.current.length;
      // 返修 c：记下失败的是哪一轮、这次压到哪几轮；重发那一轮答上了，失败那一次收起来、原地一行「已自动压缩第 1–N 轮并重新发送」。
      const active = threadLengthNow(threadId)?.compaction.active ?? null;
      if (round !== null && active !== null) {
        const over = { firstRound: active.firstRound, lastRound: active.lastRound };
        setResentOver((was) => new Map(was).set(round.id, over));
      }
      void again();
    });
    return () => {
      alive = false;
    };
  }, [tooLongFailure, threadId]);

  /*
   * 快速跳转导航条（B4，design §5；D17–D19、D25、D26）。只在对话那一片摊着、历史没开、至少两轮时挂（D18）：「协作」
   * 折着的时候对话那一片是卸掉的，历史开着的时候是藏着的——那时它量的是一片看不见的东西。
   */
  const railShown = transcriptMounted && !transcriptHidden && rounds.length >= 2;
  /*
    版本卡组那一层（作者 10-28 继续抽卡几版并行；单子 order-fe-reroll-version-deck）：后来那几版各是哪一轮出的、那一轮作者说了什么 / AI 说了什么
    （`versionVoices`）；每一条是第几轮提的；正在跑的那一句拟好的话是哪一号、AI 正说到哪儿（卡组上「正在生成」那一页）；「看这一版」翻过去、滚到卡组。
  */
  const voices = useMemo(() => versionVoices(rounds), [rounds]);
  const ordinals = useMemo(
    () =>
      new Map(
        rounds.flatMap((round, index) => round.tools.flatMap((tool) => (tool.proposedItemId === null ? [] : [[tool.proposedItemId, index + 1] as const]))),
      ),
    [rounds],
  );
  // 每一条是第几轮提的报给会话：输入框上面那一条写「第 N 轮：<最新那条的一句说明>」（第二期 5.2 补 2，和这里每一轮头上「第 N 轮」同一个数）。
  const noteRoundOrdinals = session?.noteRoundOrdinals;
  useEffect(() => {
    noteRoundOrdinals?.(ordinals);
  }, [noteRoundOrdinals, ordinals]);
  const inFlight = askInFlight.current;
  const newest = rounds.length === 0 ? null : rounds[rounds.length - 1];
  const runningAsk = inFlight !== null && newest !== null && newest.running ? { requestId: inFlight.id, answer: newest.answer } : null;
  const onShowVersionLatest = useRef(onShowVersion);
  onShowVersionLatest.current = onShowVersion;
  const showVersion = useCallback((rootId: string, itemId: string) => {
    onShowVersionLatest.current?.(rootId, itemId);
    const list = roundListRef.current;
    if (list !== null) revealProposedItem(list, rootId);
  }, []);
  /*
    卡组那一层读的这一份**没变就还是上一份**（单子 order-fe-small-leftovers 第 4 条）：~~每画一次一个新对象~~——React 每画一次都要顺着对话里全部轮找它的消费者。
    流着的那一句（`running.answer`）照旧每一段都换。
  */
  const versionThread = useMemo<VersionThread>(
    () => ({
      voices,
      ordinalOf: (itemId) => ordinals.get(itemId) ?? null,
      running: runningAsk,
      showVersion,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `runningAsk` 按它那两格认
    [voices, ordinals, runningAsk?.requestId, runningAsk?.answer, showVersion],
  );
  /** 继续抽卡折成一行的那几轮里，作者点开看原样的那几轮（这一次打开里记着）。 */
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  const proposedIds = useMemo(
    () => rounds.map((round) => round.tools.flatMap((tool) => (tool.proposedItemId === null ? [] : [tool.proposedItemId]))),
    [rounds],
  );
  const statuses = useThreadProposals(
    threadId,
    proposalVersion,
    railShown && proposedIds.some((ids) => ids.length > 0),
  );
  /*
    查名字用的那一份状态（单子 fe-pending-names）：这条对话里哪几条提议还待处理。**不等导航条**——只有一轮的对话也要写名字，所以只看「有没有
    提议」。和导航条、提议卡是同一趟读（`changeListReads.ts` 按对话、按版本号合并），不多发请求。
  */
  const namingStatuses = useThreadProposals(threadId, proposalVersion, proposedIds.some((ids) => ids.length > 0));
  /**
   * 每一轮都拿同一组查表。不进任何依赖数组——见 `lookupChapterName` 头上那一段。查书查不到的，再查这条对话里还待处理的提议新铸的那一样
   * （`withPendingLookups`，单子 fe-pending-names）。
   */
  /*
    **内容一样就还是上一份**（EXP-BATCH3 单 14 · U3）：每一轮都拿这一份（`CollabRound` 的 `lookups`），~~每画一次一份新的~~——流进一段回答时每一轮都认成换了 props、
    全画。它只看外面递的那几个查表（跟着书换）、这条对话里提议新铸的那几样名字（按提议、按状态认）。
  */
  const pendingKey = useMemo(
    () =>
      JSON.stringify(
        rounds.flatMap((round) => round.tools.flatMap((tool) => (tool.proposedItem === null ? [] : [[tool.proposedItem.id, namingStatuses?.get(tool.proposedItem.id) ?? null]]))),
      ),
    [rounds, namingStatuses],
  );
  const lookups: RoundLookups = useMemo(
    () =>
      withPendingLookups(
        {
          lookupChapterName,
          lookupTimePointTitle,
          lookupCardLabel,
          lookupBeatTitle,
          lookupPlanNodeDescendantCount,
        },
        rounds,
        namingStatuses,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 提议那几样按 `pendingKey` 认（`rounds` 每画一次都是新的一份）
    [pendingKey, namingStatuses, lookupChapterName, lookupTimePointTitle, lookupCardLabel, lookupBeatTitle, lookupPlanNodeDescendantCount],
  );
  // 跳转轨那一份按这几样记（跳转轨照 props memo，单子 order-fe-small-leftovers 第 4 条）。
  const railRounds = useMemo<RailRound[]>(
    () =>
      rounds.map((round, index) => {
        const failed = index === rounds.length - 1 && roundFailure !== null;
        const outcome = roundOutcome(proposedIds[index], (itemId) => statuses?.get(itemId));
        return {
          ordinal: index + 1,
          createdAt: round.createdAt,
          question: round.question,
          result: railResultLine(outcome, failed),
          steps: roundSteps(round).length,
          pending: outcome.pending > 0,
          failed,
        };
      }),
    [rounds, proposedIds, statuses, roundFailure],
  );
  /*
   * 删一轮（作者 10-07：「thread里可以删除某一轮，也是删除x在右上角hover可见」）。
   *
   * 先问一句（CONTROL 定：删了找不回来）：这一轮提了几条提议、几条还没处理、有没有已经采纳进书里的（`collabDelete.ts` 的话）。数从
   * 这一条的提议清单现读（同导航条那一份 `readThreadProposals`）；读不到的那几条只算进总数。
   *
   * 后端认的是**它那边的轮 id**，屏幕上本次会话跑出来的那几轮是 `live-N`（`rounds.ts`）——删之前认出来（`serverRoundIdOf`）。
   */
  const [deleting, setDeleting] = useState<{ round: Round; message: string; itemIds: string[] } | null>(null);
  const [deleteNote, setDeleteNote] = useState<string | null>(null);
  const askDeleteRound = async (round: Round) => {
    if (round.running) return;
    setDeleteNote(null);
    const itemIds = [...new Set(round.tools.flatMap((tool) => (tool.proposedItemId === null ? [] : [tool.proposedItemId])))];
    const statusOf = itemIds.length === 0 ? null : await readThreadProposals(threadId, proposalVersion).catch(() => null);
    const message = deleteRoundMessage(countItems(itemIds.map((id) => ({ status: statusOf?.get(id) ?? null })), 1));
    setDeleting({ round, message, itemIds });
  };
  /**
   * 屏幕上这一轮在后端叫什么：库里读回来的那几轮就是它自己的 id；本次会话里跑出来的——提过提议的，提议那一组的 id 就是轮 id
   * （`change_set.id = round_id`）；一条都没提的，重读一遍这条对话，在屏幕上还没有的那几轮里按作者那句话认，同一句问过几次的按时间
   * 挨得最近的那一轮认。认不出（那一轮没存下——跑到一半、一条消息都没留下的那种）交 `null`：后端本来就没有它。读不到交 `"unreadable"`。
   */
  const serverRoundIdOf = async (round: Round): Promise<string | null | "unreadable"> => {
    if (round.source === "stored") return round.id;
    const fromSet = round.tools.find((tool) => tool.proposedItem?.setId)?.proposedItem?.setId;
    if (fromSet !== undefined) return fromSet;
    const fresh = await loadStoredThread(threadId);
    if (fresh.kind === "absent") return null;
    if (fresh.kind !== "ok") return "unreadable";
    const shown = new Set(storedRounds.map((one) => one.id));
    const candidates = fresh.rounds.filter((one) => !shown.has(one.id) && one.question === round.question);
    if (candidates.length <= 1 || round.createdAt === null) return candidates[0]?.id ?? null;
    const at = Date.parse(round.createdAt);
    const distance = (one: Round) => (one.createdAt === null ? Number.POSITIVE_INFINITY : Math.abs(Date.parse(one.createdAt) - at));
    return [...candidates].sort((a, b) => distance(a) - distance(b))[0].id;
  };
  const confirmDeleteRound = async () => {
    const target = deleting;
    setDeleting(null);
    if (target === null) return;
    const serverId = await serverRoundIdOf(target.round);
    if (serverId === "unreadable") {
      setDeleteNote("这条对话没能读回来，没有删。");
      return;
    }
    const outcome = serverId === null ? ({ kind: "gone" } as const) : await deleteRound(threadId, serverId);
    if (outcome.kind === "running" || outcome.kind === "failed") {
      setDeleteNote(outcome.message);
      return;
    }
    // 删成了（或者后端本来就没有它）：屏幕上藏掉；剩下一轮都没有了，后端已经连整条对话一起删了。
    const left = rounds.filter((one) => one.id !== target.round.id).length;
    setDeletedRounds((held) => new Set([...held, target.round.id]));
    onRoundDeleted?.(target.itemIds, left === 0);
    /*
      交接单重读一遍（HIDDENCOPY）：后端单删一轮以后，沾了那一轮的交接单整张藏起来（be HANDOFFHIDE 8ee5f62，起草、AI 改过、批准过、原话里记着的都算）。
      删的是 AI 改它的那一轮时，「最新那一次写交接单在哪」跟着变，上面那个 effect 自己会重读；删的是**批准那一轮**（这一轮里没有写交接单的调用）就不变——
      不在这里重读，卡就照旧挂在起草那一轮下面，点什么都是后端 404。这条对话里一张交接单都没有就不读（同那个 effect）。
    */
    if (handoffSignature !== "") void reloadHandoffs();
  };

  const roundListRef = useRef<HTMLDivElement>(null);
  const jumps = useRoundJumps(roundListRef, railShown);
  /** 小卡上点「过程 · N 步」：跳过去并切到「过程」。一次点击一个新令牌，同一轮连点两次也切得动。 */
  const [processRequest, setProcessRequest] = useState<{ index: number; token: number } | null>(null);
  // 跳转轨点一下（跳转轨照 props memo）：身份不变，里面照最新的 `jumps.jump`。
  const jumpLatest = useRef(jumps.jump);
  jumpLatest.current = jumps.jump;
  const onRailJump = useCallback((index: number, { process }: { process: boolean }) => {
    if (process) setProcessRequest((was) => ({ index, token: (was?.token ?? 0) + 1 }));
    jumpLatest.current(index);
  }, []);

  /** 正文那一列给输入框留的位置。`null` 就是这一页没有，照旧画在原地。 */
  const composerSlot = useComposerSlot();
  /** 挂点是主内容区底下浮着的那一个，还是协作那一格底下那一个（后备：那一个不浮、没有正文可滚）。 */
  const composerSlotFloating = useComposerSlotFloating();
  /** 引用条点得回正文不：只有创作页那一个（LB 起三页都浮，浮着不等于有正文，`composerSlot.tsx`）。 */
  const composerSlotRevealsQuote = useComposerSlotRevealsQuote();
  /** 「收起」（LB）：外面给了才摆那颗按钮。 */
  const composerSlotCollapse = useComposerSlotCollapse();
  /** 协作这一格顶上给停用告示留的位置（CONTROL 2026-09-17）。`null` 就是没有，照旧画在原地。 */
  const noticeSlot = useNoticeSlot();
  /**
   * 输入框那一条路：发，再告诉上层「是从输入框发的」（见 `onComposerSend`）。输入框的两种
   * 摆法——portal 到正文底栏、画在侧栏原地——用的是这同一个，所以三页是一条规矩。
   */
  /**
   * 另起一条：把话交给上层（它钉新的一条，经 `pendingAsk` 送进去——换一条就是换 `key`，这一格
   * 连同输入框里的字一起重挂，话得有人接着拿）。
   *
   * **没人接就交回 `false`**，不是 `true`：交回 `true` 会让 `Composer` 照样清框，而那句话哪儿
   * 都没去——作者打完一句按下发送，框空了，话没了。
   */
  const startAnother = (text: string, mentions: readonly RoundMention[]): boolean => onStartNewThread?.(text, mentions) ?? false;

  /** 就在这一条里说。~~从前 `sendFromComposer` 的全部内容~~，现在是接续规则三条出路中的一条。 */
  const sendHere = (text: string, mentions: readonly RoundMention[]): boolean | Promise<boolean> => {
    const result = send(text, mentions.length === 0 ? {} : { mentions });
    // 「是从输入框发的」只在真发出去时才说：被拦下的那一句还在框里，上层不该当它发过了（收历史、
    // 亮出协作那一格）。
    if (result === true) onComposerSend?.();
    else if (result !== false) {
      void result.then((sent) => {
        if (sent) onComposerSend?.();
      });
    }
    return result;
  };

  /**
   * 输入框那一条路：**先判这一句进哪条对话**（⑤，`continuation.ts`），再发。
   *
   * **只有输入框这一条走规则。** 别处拟好送进来的那句（`pendingAsk`，「使用新版重做」）
   * 不走：它里面嵌着「现在是：<那一段原文>」，是**对着某一条对话拟的**，重新路由等于让 agent 照
   * 它读不到的东西作答；而且下面「另起一条」这条出路本身就是用 `pendingAsk` 落地的，规则要是也
   * 管它，就是一个自己喂自己的圈。
   *
   * 判定**只在这一刻发生**：`now` 是这里现取的，判定函数自己不读时钟，所以它不可能在换章、换
   * 视图那些时刻自己跑起来（作者追认第 4 点：规则在发问那一刻判，不是切章的时候判）。
   */
  /**
   * 「停止回复」（作者 2026-10-15：「发送消息后，发送栏的按钮变成停止，实装回答中停止功能，可以停止回复」）：掐断这一轮那一次请求
   * （`cancelRun` → `HttpAgent.abortRun()`，请求带着它的 `signal`）。后端看见客户端走了，取消那一轮、关掉模型那一次请求，存到停下那一刻、
   * 记成「已停止」（`backend/agent.py` 的 `dispatch`）。屏幕上已经出来的字留着，这一轮气泡底下写「已停止」（`sentStopped`）；runtime
   * 报「停了」，发送键变回发送，`onRoundEnd` 照旧那一套。~~这一格没有「停止」按钮（发送键回答时是禁用的）~~。
   */
  const stop = () => {
    const at = sentStopped.current.length - 1;
    if (at >= 0) {
      sentStopped.current = sentStopped.current.map((stopped, index) => stopped || index === at);
      setContextRevision((value) => value + 1);
    }
    void runtime.thread.cancelRun();
    /*
      等这一轮在后端收完再接书（单子 order-fe-auto-stop 第 2 条，`autoStop.ts`）：停在 `decide_proposals` 写书那一下，那一笔在线程里照样写完，结果没流到
      这一头、`onAiAdopted` 不会来。按这一轮发出去时带的 AG-UI runId 问；还没拼请求（没有 runId）就是这一轮没到后端，没什么要等。
    */
    const runId = at >= 0 ? sentRunIds.current[at] : null;
    if (runId !== null && runId !== undefined) {
      void landStoppedRound(threadIdRef.current, runId, () => aiLandedItems.current, landAfterStop);
    }
  };

  /*
    ---------------------------------------------------------------------------------------------------------------------------------------
    自动模式（作者 10-21，`autoMode.ts` 头上那一段是整体怎么走）。圈子在这一格里：发送、停止、「这一轮结束了」（`roundEnds`）都在这里。
    ---------------------------------------------------------------------------------------------------------------------------------------
  */
  /** 开关开着没有（平时关着）。开着按发送就是开跑；跑完 / 停下自己回到关着。 */
  const [autoOn, setAutoOn] = useState(false);
  /** 同上，当下那一份：开跑前等写入、存快照那一下作者可能又把开关关了，回来那一刻读它。 */
  const autoOnRef = useRef(autoOn);
  autoOnRef.current = autoOn;
  /** 「最大步数」那个框里的字（`cleanMaxSteps` 洗过的）。空着 = 不限。 */
  const [maxStepsText, setMaxStepsText] = useState("");
  /**
   * 正在跑的那一次。`step` 是最近发出去的那一轮是第几步（第 0 步是作者写的那一句）；`phase` 是此刻在等哪一件——那一轮回完（`round`）、
   * 替身那一次回来（`asking`）。作者关开关 / 点停止那一下 `cancelled` 置真、`abort` 掐掉替身那一次。**只此一处在跑**：开跑时有一份就不开第二份。
   */
  const autoRef = useRef<{
    readonly runId: string;
    readonly goal: string;
    readonly maxSteps: number | null;
    step: number;
    phase: "round" | "asking";
    cancelled: boolean;
    abort: AbortController | null;
  } | null>(null);
  /** 同上那一份在不在（画用）：跑着时输入框、发送灰掉，停止那一颗一直在。 */
  const [autoActive, setAutoActive] = useState(false);
  /** 上一次为什么停（对话底下那一句）。下一次发送时收掉。 */
  const [autoEnd, setAutoEnd] = useState<AutoEnd | null>(null);
  /** 开跑前那一份快照没存上：不开跑，框上挂这一句（原文进「详情」）。 */
  const [autoSnapshotFailure, setAutoSnapshotFailure] = useState<{ detail: string } | null>(null);
  /** 本次会话里每一步替身拍板的结局（`runId:step`）：「AI 自动」气泡上那一行。刷新以后从读回来的 `autoSteps` 算。 */
  const [autoTallies, setAutoTallies] = useState<ReadonlyMap<string, AutoTally>>(() => new Map());
  /** 替身那一步自动重试过的（合同 `contracts/auto-retry.json` 的 `autoStep.autoRetry`）：同 `autoTallies` 按「哪一次开跑:第几步」记，气泡上那一行跟着说一句。 */
  const [autoRetryNotes, setAutoRetryNotes] = useState<ReadonlyMap<string, AutoRetryNote>>(() => new Map());
  const onAutoDecisionsRef = useRef(onAutoDecisions);
  onAutoDecisionsRef.current = onAutoDecisions;
  const autoNeedsAuthorRef = useRef(autoNeedsAuthor);
  autoNeedsAuthorRef.current = autoNeedsAuthor;
  /** 发送那一个当下的身份（它跟着 `onFlushWrites` 每次渲染换）：圈子里隔着几拍才发，读的是那一刻的。 */
  const sendRef = useRef(send);
  sendRef.current = send;
  /** 此刻屏幕上的那几轮：点方向那一路要找上一轮给方向的那一次调用。 */
  const roundsRef = useRef<readonly Round[]>(rounds);
  roundsRef.current = rounds;

  /**
   * 作者停下这一次全自动（单子 order-fe-auto-stop 第 1 条，`autoStop.ts`）：告诉后端（`auto-step/stop`，带这一次的 `runId`）、等它回包、一律接一次书。
   * ~~只掐断在路上的那一次 `auto-step`~~：后端不会因为断开停下，替身那一次照跑完、照把名单里的删除写进书。
   */
  const stopOnBackend = useCallback(
    (runId: string) => void stopAutoRun(threadIdRef.current, runId, landAfterStop),
    [landAfterStop],
  );

  /**
   * 停下：记为什么、开关回到关着、点不了的那几颗放开。替身那一次还在路上就掐掉；作者停的（`stopped`）另告诉后端（`stopOnBackend`）——后端自己说
   * 已经停了的那一下（`backendKnows`，回包是 `author_stopped`）不用再说：那一步的回包到了，写进书的那几条照回包接过了。
   */
  const finishAuto = useCallback((end: AutoEnd, backendKnows = false) => {
    const run = autoRef.current;
    if (run === null) return;
    run.cancelled = true;
    run.abort?.abort();
    autoRef.current = null;
    setAutoRunning(false, threadIdRef.current);
    // 替身说停、到了最大步数、出错停下的那几种：后端那一步已经回完了，没有在跑的。
    if (end.kind === "stopped" && !backendKnows) stopOnBackend(run.runId);
    if (!alive.current) return;
    setAutoActive(false);
    setAutoOn(false);
    setAutoEnd(end);
  }, [stopOnBackend]);

  /** 这一格卸了（换了一条对话、关了页面）：圈子跟着停，不自己接着跑（单子第 6 条）；同作者停下，也告诉后端（`stopOnBackend`）。 */
  useEffect(
    () => () => {
      const run = autoRef.current;
      if (run === null) return;
      run.cancelled = true;
      run.abort?.abort();
      autoRef.current = null;
      setAutoRunning(false, threadIdRef.current);
      stopOnBackend(run.runId);
    },
    [stopOnBackend],
  );

  /**
   * 替身说要点 AI 上一轮给的某个方向（`chosenDirectionId`）：走点方向那一套——这一轮带 `chosenDirectionId`、气泡顶上那一条引用块指着那一块
   * （同作者在方向块上点的那一下，`directionsQuote`）。找不到那一块（读回来的那一轮没有画它）就只带方向。
   */
  const directionPickOf = (id: string): { direction: DirectionPick; quote: QuoteTarget | null } => {
    const all = roundsRef.current;
    const last = all.length > 0 ? all[all.length - 1] : null;
    const offers = (last?.tools ?? []).filter((tool) => tool.name === OFFER_DIRECTIONS && tool.result !== null);
    for (let at = offers.length - 1; at >= 0; at -= 1) {
      const tool = offers[at];
      const directions = directionsOf(tool.args);
      if (tool.callId != null && directions.some((one) => one.id === id)) {
        return { direction: { kind: "offered", id }, quote: directionsQuote(tool.callId, directions) };
      }
    }
    return { direction: { kind: "offered", id }, quote: null };
  };

  /** 问替身下一步，先照它拍板，再照它说话（或者停）。 */
  const askAuto = async (run: NonNullable<typeof autoRef.current>) => {
    const step = run.step + 1;
    run.phase = "asking";
    const abort = new AbortController();
    run.abort = abort;
    /*
      先算这一刻要作者自己定的那几条（H1 跟进单）：替身拍板之前就知道，那一步说给作者听。算不出来（读清单出错）就照旧问，不为这一格停下——
      它不是一道闸，那只手照旧是最后一道。
    */
    const threadId = threadIdRef.current;
    const needsAuthor = await (autoNeedsAuthorRef.current?.(threadId, abort.signal) ?? Promise.resolve([])).catch(() => []);
    if (autoRef.current !== run || run.cancelled) return;
    const outcome = await requestAutoStep(
      threadId,
      { goal: run.goal, runId: run.runId, step, maxSteps: run.maxSteps, needsAuthor },
      abort.signal,
    );
    if (autoRef.current !== run || run.cancelled) return;
    run.abort = null;
    if (outcome.kind === "aborted") return;
    if (outcome.kind === "failed") {
      finishAuto({ kind: "failed", message: outcome.message, detail: outcome.detail });
      return;
    }
    const reply = outcome.reply;
    // 先拍板：一条一条替它按（会话那只没包的手），作者半路停了就不再按。
    const decide = onAutoDecisionsRef.current;
    const decided =
      reply.decisions.length === 0
        ? NO_TALLY
        : decide === undefined
          ? { ...NO_TALLY, other: reply.decisions.length }
          : await decide(reply.decisions, () => run.cancelled || autoRef.current !== run);
    const tally = tallyDropped(decided, reply.dropped);
    if (autoRef.current !== run || run.cancelled) return;
    if (reply.next.kind === "stop") {
      finishAuto({ kind: "done", reason: reply.next.reason, step, tally });
      return;
    }
    // 后端说这一次已经被作者停下了（合同 `stoppedStep`：停下以后同一个 runId 又来问的那一下）：照作者停下收，不用再发 stop。
    if (reply.next.kind === AUTHOR_STOPPED) {
      finishAuto({ kind: "stopped" }, true);
      return;
    }
    /*
      长对话（单 33 第二步，合同 `autoMode`）：上一步说完过了自动线的话，后端在后台压——发下一步之前等它压完（`compaction.running` 变 false）。
      不在压只是读一次就过。
    */
    await waitCompactionSettled(threadId, () => autoRef.current === run && !run.cancelled);
    if (autoRef.current !== run || run.cancelled) return;
    // 再说话：这一步的结局先记上（气泡一画出来那一行就在），再发。
    const key = `${run.runId}:${step}`;
    setAutoTallies((was) => new Map(was).set(key, tally));
    const retried = reply.autoRetry;
    if (retried !== null) setAutoRetryNotes((was) => new Map(was).set(key, retried));
    run.step = step;
    run.phase = "round";
    const picked = reply.next.chosenDirectionId === null ? null : directionPickOf(reply.next.chosenDirectionId);
    const sent = await Promise.resolve(
      sendRef.current(reply.next.text, {
        auto: { runId: run.runId, step },
        direction: picked?.direction ?? null,
        quote: picked?.quote ?? null,
      }),
    );
    if (!sent && autoRef.current === run) finishAuto({ kind: "failed", message: AUTO_SEND_BLOCKED, detail: null });
  };

  /**
   * 一轮回完了：自动模式在跑、等的正是这一轮，就接着走——这一轮出错了、作者停了、到了最大步数就停，不然问替身下一步。
   *
   * 推迟一拍再看：流断在半路时 `onError` 可能紧跟在「停了」之后才到（同 `askInFlight` 那一段），先看就会把出错的一轮当成正常收尾。
   */
  const afterAutoRound = (run: NonNullable<typeof autoRef.current>) => {
    if (autoRef.current !== run || run.cancelled || run.phase !== "round") return;
    const failed = failureRef.current;
    if (failed !== null) {
      finishAuto({ kind: "failed", message: failed.message, detail: failed.detail ?? null });
      return;
    }
    const at = sentStopped.current.length - 1;
    if (at >= 0 && sentStopped.current[at]) {
      finishAuto({ kind: "stopped" });
      return;
    }
    if (run.maxSteps !== null && run.step >= run.maxSteps) {
      finishAuto({ kind: "max", steps: run.maxSteps });
      return;
    }
    void askAuto(run);
  };
  const afterAutoRoundRef = useRef(afterAutoRound);
  afterAutoRoundRef.current = afterAutoRound;
  useEffect(() => {
    if (roundEnds === 0) return;
    const run = autoRef.current;
    if (run === null || run.phase !== "round") return;
    const timer = setTimeout(() => afterAutoRoundRef.current(run), 0);
    return () => clearTimeout(timer);
  }, [roundEnds]);

  /**
   * 开跑（开着开关按发送）：先把等在防抖里的写入推出去、落定，再存一份「全自动模式开始前」，存上了才把那句话当作者自己的话发出去（第 0 步）。
   * 哪一步没成都不开跑：写入没存上照「还没存上、这句先不发」那一句；快照没存上挂 `AUTO_SNAPSHOT_FAILED`。字都留在框里。
   *
   * 不走接续规则（`continuationFor`）：作者就是在这一条里开的自动模式，判成「另起一条」会把圈子连同这一格一起换掉。
   */
  const startAuto = async (goal: string, mentions: readonly RoundMention[] = []): Promise<boolean> => {
    if (autoRef.current !== null || waitingRef.current) return false;
    setAutoEnd(null);
    setAutoSnapshotFailure(null);
    waitingRef.current = true;
    setWaiting(true);
    const flushed = onFlushWrites();
    const landed = isThenable(flushed)
      ? await Promise.resolve(flushed).then(
          (value) => value !== false,
          () => false,
        )
      : true;
    const saved = landed ? await createHistoryVersion(null, "before-auto") : null;
    waitingRef.current = false;
    if (!alive.current) return false;
    setWaiting(false);
    if (!landed) {
      setBlocked(true);
      return false;
    }
    if (saved === null || !saved.ok) {
      setAutoSnapshotFailure({ detail: saved === null ? "" : saved.failure.detail });
      return false;
    }
    // 等的那一下作者把开关关了：不开跑，字留在框里（快照已经存下了，多一份不碍事）。
    if (!autoOnRef.current) return false;
    const run = {
      runId: newAutoRunId(),
      goal,
      maxSteps: maxStepsOf(maxStepsText),
      step: 0,
      phase: "round" as const,
      cancelled: false,
      abort: null,
    };
    autoRef.current = run;
    setAutoActive(true);
    setAutoRunning(true, threadIdRef.current);
    // 开跑那一句是作者自己的话：@ 点名同普通一轮带上（替身后面说的话没有）。
    const sent = await Promise.resolve(send(goal, mentions.length === 0 ? {} : { mentions }));
    if (!sent) {
      if (autoRef.current === run) {
        autoRef.current = null;
        setAutoRunning(false, threadIdRef.current);
        if (alive.current) setAutoActive(false);
      }
      return false;
    }
    onComposerSend?.();
    return true;
  };

  /** 作者关掉开关、或者点停止（单子第 3 条）：正在跑的那一轮照「停止回复」那一套停，圈子不再往下走。 */
  const interruptAuto = () => {
    if (autoRef.current === null) return;
    const answering = roundInFlight.current !== null || runtime.thread.getState().isRunning;
    finishAuto({ kind: "stopped" });
    if (answering) stop();
  };

  /**
   * 下拉选了一档（三个模式，作者 10-26）：「全自动模式」是这一格自己记着（`autoOn`，不存进书里），选别的三档是换书里那一档（`onAiMode`，同一档再选
   * 一次那一头什么都不发），同时放下全自动模式——停了的时候下拉自然回到开跑前那一档（书里那一档跑的时候没动）。跑着时下拉是灰的，走不到这里。
   * ~~开关那一下：跑着就是中断；没跑就是开 / 关~~（`toggleAuto`）：停在发送键那个位置（跑着时它是停止）。
   */
  const chooseMode = (choice: ModeChoice) => {
    if (autoRef.current !== null) return;
    if (choice === "auto") {
      setAutoOn(true);
      return;
    }
    setAutoOn(false);
    onAiMode?.(choice);
  };

  /** 「AI 自动」气泡上那一行：本次会话里那一步记着的结局；刷新以后照读回来的那一步算（再照此刻的状态核一遍，`tallyOfRecord`）。 */
  const autoLineOf = (auto: RoundAuto): string | null => {
    const live = autoTallies.get(`${auto.runId}:${auto.step}`);
    // 替身那一次自动重试过：那一步的结局后面接一句「全自动模式第一次请求失败（…），已自动重试」（单 copy-pass B 段，~~替身第一次请求失败~~；本次会话里的，读回来的那几步不带这一格）。
    const retried = autoRetryNotes.get(`${auto.runId}:${auto.step}`);
    const retryLine = retried === undefined ? null : `全自动模式${autoRetriedLine(retried)}`;
    if (live !== undefined) {
      const line = tallyLine(live);
      return line === null ? retryLine : retryLine === null ? line : `${line}；${retryLine}`;
    }
    for (const round of rounds) {
      const record = round.autoSteps?.find((one) => one.runId === auto.runId && one.step === auto.step);
      if (record !== undefined) return tallyLine(tallyOfRecord(record, (itemId) => namingStatuses?.get(itemId)));
    }
    return null;
  };

  const sendFromComposer = (text: string, mentions: readonly RoundMention[] = []): boolean | Promise<boolean> => {
    // 开着开关按发送：开跑（`startAuto`），不走下面的接续规则。
    if (autoOn) return startAuto(text, mentions);
    setAutoEnd(null);
    const decision = continuationFor({
      // 「在某条具体对话里」= 眼前就是它、而且它说过话。看目录时这一片是藏着的
      // （`transcriptHidden`），按 ⑤ 的原话那就算「不在任何具体对话」。
      // ~~还要拿上一轮的章、时刻和设置里那两项判「跨章 + 超时」~~：单 32（作者 11-10）删了——开着哪一条就进哪一条，换章、隔多久都不另开。
      inThread: !transcriptHidden && roundCountRef.current > 0,
    });
    if (decision === "continue") return sendHere(text, mentions);
    // 手上这条本来就是空的（刚点过「＋ 新对话」、或者打开一条一句没说）：不用再换一条，
    // 就在它里面说。判定层只说 `new`，「要不要真换一条」只有这一层知道（它知道轮数）。
    return roundCountRef.current === 0 ? sendHere(text, mentions) : startAnother(text, mentions);
  };
  /** 「还没存上、这句先不发」。只在写入链还挂着失败时挂着（`saveFailing`，理由见那一格）。 */
  const unsavedNotice =
    blocked && saveFailing ? (
      <LeaveBlockedNotice
        className="mb-2"
        message={UNSAVED_BEFORE_ASK}
        retryWrite={retryWrite}
        onDismiss={() => setBlocked(false)}
      />
    ) : null;
  /** 开跑前那一份快照没存上（`AUTO_SNAPSHOT_FAILED`）：同「还没存上」那一句一个样子（`LeaveBlockedNotice`），原文收在「详情」里。 */
  const snapshotNotice =
    autoSnapshotFailure === null ? null : (
      <div data-auto-snapshot-failed="" className="mb-2">
        <LeaveBlockedNotice message={AUTO_SNAPSHOT_FAILED} retryWrite={null} onDismiss={() => setAutoSnapshotFailure(null)} />
        <FailureDetail detail={autoSnapshotFailure.detail} />
      </div>
    );
  /*
    写交接单那一次的位置上画什么（`CollabRound` 的 `renderHandoff`，作者 10-26 再改）：最新那一次画整张卡，前面几次一行「后来改过，现在第 N 版」。卡上的几样动作都在这一层：
    存（`PATCH`，成了 / 409 都把回来的那一份换上，409 时框里作者改的由卡自己留着）、舍弃（~~不要了~~；`discard`，再读一遍）、撤回（`restore`，单子
    order-handoff-undo-discard B 段：成了把回来的那一份换上，卡回到待批准；撤不回时 409 带的现在那一份也换上）、批准（**另发一轮**，走这一格自己的 `send`：
    这张交接单是这条对话的，批准那一轮就得发在这条对话里，不走接续规则）。
  */
  const sendLatest = useRef(send);
  sendLatest.current = send;
  const renderHandoffNow: RenderHandoff = (handoffId, roundId, toolId) => {
    if (handoffs === null) return <p className="mt-2 text-[12px] leading-5 text-(color:--c-a0958a)">正在读交接单…</p>;
    if (handoffs.kind === "failed") {
      return (
        <p role="status" data-handoff-unreadable="" className="mt-2 text-[12px] leading-5 text-(color:--c-9a5a00)">
          {handoffs.message}
        </p>
      );
    }
    const handoff = handoffs.handoffs.find((one) => one.id === handoffId);
    /*
      列表里没有它：交接单不真删，没有它只会是后端把它藏起来了（be HANDOFFHIDE 8ee5f62：单删一轮以后，沾了那一轮——起草、AI 改过、批准过——的那张整张藏起来，
      撤回删除以后回来）。这一句作者 11-19 定的，一字不差（~~这张交接单已经不在了。~~：撤回删除它就回来，那么说误导）。样式照旧。
    */
    if (handoff === undefined) {
      return (
        <p data-handoff-hidden="" className="mt-2 text-[12px] leading-5 text-(color:--c-a0958a)">
          这张交接单已隐藏：相关的一轮已删除，撤回删除后会恢复。
        </p>
      );
    }
    const latest = latestDraft.get(handoffId);
    if (latest !== undefined && (latest.roundId !== roundId || latest.toolId !== toolId)) {
      return <HandoffSuperseded handoff={handoff} roundOrdinal={latest.ordinal} />;
    }
    const replace = (next: typeof handoff) =>
      setHandoffs((was) => (was?.kind === "ok" ? { kind: "ok", handoffs: was.handoffs.map((one) => (one.id === next.id ? next : one)) } : was));
    return (
      <HandoffCard
        handoff={handoff}
        lookupChapterName={lookups.lookupChapterName}
        globalLock={globalLock}
        running={running || waiting}
        onSave={async (version, sheet) => {
          const result = await saveHandoff(threadId, handoff.id, version, sheet);
          if (result.kind === "saved") replace(result.handoff);
          else if (result.kind === "conflict" && result.current !== null) replace(result.current);
          else if (result.kind === "conflict") void reloadHandoffs();
          return result;
        }}
        externalClient={external === null ? null : clientLabel(external)}
        onApprove={() => {
          /*
            外部对话（MCP 第一步 1b）：网页这边不能发一轮（只读），批准走后台那一条（`approveExternalHandoff`）——批准了改成在写、等外面的 AI 来拿写作要求；
            没批准那一句交回去、卡上写。
          */
          if (external !== null) {
            return approveExternalHandoff(threadId, handoff.id, handoff.version).then((result) => {
              if (result.kind === "approved") {
                replace(result.handoff);
                return null;
              }
              if (result.current !== null) replace(result.current);
              return result.message;
            });
          }
          // 走 ref：这一轮不重画时卡上留着的是早先画的那一份回调（`renderHandoff` 稳定，见下面），发的时候照最新的 `send`。
          void sendLatest.current(approveHandoffText(handoff.version), { approveHandoff: { id: handoff.id, version: handoff.version } });
        }}
        onDiscard={async () => {
          const result = await discardHandoff(threadId, handoff.id);
          if (result.kind === "ok") await reloadHandoffs();
          return result;
        }}
        onRestore={async () => {
          const result = await restoreHandoff(threadId, handoff.id);
          if (result.kind === "restored") replace(result.handoff);
          else if (result.current !== null) replace(result.current);
          return result;
        }}
        onRevealProposal={(itemId) => {
          const root = roundListRef.current;
          if (root !== null) revealProposedItem(root, itemId);
        }}
      />
    );
  };
  /*
    每一轮（`CollabRound`）照 props memo（EXP-BATCH3 单 14 · U3）：流进一段回答时只重画正在流的那一轮。递下去的这几样**照它们画出来的东西换**，不是每画一次换：
    - 交接单那一格（`renderHandoff`）：跟着交接单、哪一次是最新那一次、查名字那一份、只读锁定、这条对话里有交接单时「正在回答 / 正在保存」换；画的时候照最新那一份
      （`renderHandoffNow` 记在 ref 里）。没有交接单的对话，开始回答、回答完那一下也不让每一轮都重画。
    - 每一轮自己的删除、点引用块（`onDelete` / `onQuote`）：按轮 id 记一个，点下去照最新的那几轮做。
    - 全自动那一行（`auto`）：步数和那一句一样就还是上一份。
  */
  const handoffKey = [...latestDraft.entries()].map(([id, at]) => `${id}@${at.roundId}/${at.toolId}#${at.ordinal}`).join("|");
  const handoffBusy = (running || waiting) && handoffs?.kind === "ok" && handoffs.handoffs.length > 0;
  const renderHandoffRef = useRef(renderHandoffNow);
  renderHandoffRef.current = renderHandoffNow;
  const renderHandoff = useCallback<RenderHandoff>(
    (handoffId, roundId, toolId) => renderHandoffRef.current(handoffId, roundId, toolId),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只是「画出来的东西会不会变」的记号，画的时候读 ref
    [handoffs, handoffKey, lookups, globalLock, handoffBusy, external],
  );
  const latestRounds = useRef(rounds);
  latestRounds.current = rounds;
  const askDeleteLatest = useRef(askDeleteRound);
  askDeleteLatest.current = askDeleteRound;
  const roundHandlers = useRef(new Map<string, { remove: () => void; quote: () => void }>());
  // 只读 ref：身份不变（`RoundList` 照它 memo）。
  const handlersOf = useCallback((roundId: string) => {
    const held = roundHandlers.current.get(roundId);
    if (held !== undefined) return held;
    const made = {
      remove: () => {
        const round = latestRounds.current.find((one) => one.id === roundId);
        if (round !== undefined) void askDeleteLatest.current(round);
      },
      quote: () => {
        const round = latestRounds.current.find((one) => one.id === roundId);
        const quote = round?.quote ?? null;
        const home = quote === null ? null : quoteHome(latestRounds.current, quote);
        if (quote === null || home === null) return;
        setQuoteReveal((was) => ({ roundId: home, quote, token: (was?.token ?? 0) + 1 }));
      },
    };
    roundHandlers.current.set(roundId, made);
    return made;
  }, []);
  // 卡的先后报上去那一下（外面给的是会话那一格，会话换一份它就换一个）：递一个稳定的、里面读最新的。`CollabRound` 自己也是读 ref 调它。
  const cardOrderLatest = useRef(onCardOrder);
  cardOrderLatest.current = onCardOrder;
  const cardOrderStable = useCallback((itemIds: readonly string[]) => cardOrderLatest.current?.(itemIds), []);
  /*
    合并那一份（`proposalGrouping`）跟着屏幕上的作品换（同一处那几条要拿现在的正文叠，`sameSpotRuns`）：作者在正文里每打一个字它都是新的一份。只有提了改动的那几轮
    用得上它（`CollabRound` 拿这一轮提的那几条去叠、去合）；**一条都没提的那几轮拿同一份**（有没有给 `proposalGrouping` 跟着外面走），正文打字不画它们。
  */
  const plainGrouping = useRef(proposalGrouping);
  if ((plainGrouping.current === undefined) !== (proposalGrouping === undefined)) plainGrouping.current = proposalGrouping;
  /** 这条对话里一轮都没提改动：整段（`RoundList`）都拿那一份不变的，正文打字整段跳过（单子 order-fe-small-leftovers 第 4 条）。 */
  const anyProposes = useMemo(() => rounds.some(proposes), [rounds]);
  const autoRows = useRef(new Map<string, { readonly step: number; readonly line: string | null }>());
  /*
    `RoundList` 照它 memo：跟着那一行字读的那几样换（`autoLineOf`：本次会话记着的结局、读回来的那几轮、提议的状态——状态是异步读回来的），~~依赖空着、
    只读 ref~~——那样关住的是第一次画时那一份 `autoLineOf`，提议状态读回来以后刷新的那一步统计永远是空的（`auto-mode.test.tsx`「刷新以后」两条当场红）。
    正文打字时这三样都不变，它就不变。
  */
  const autoOf = useCallback((round: Round): { readonly step: number; readonly line: string | null } | null => {
    if (round.auto == null) return null;
    const line = autoLineOf(round.auto);
    const held = autoRows.current.get(round.id);
    if (held !== undefined && held.step === round.auto.step && held.line === line) return held;
    const made = { step: round.auto.step, line };
    autoRows.current.set(round.id, made);
    return made;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `autoLineOf` 每画一次是新的，它读的就是这四样
  }, [autoTallies, autoRetryNotes, rounds, namingStatuses]);
  const composerProps = {
    // 框里的字记在哪一格（`chatDrafts.ts`）：框自己订阅那一格，打字不画这一层。
    draftBook,
    draftSlot: slot,
    // 三个模式（作者 10-26）：左下角那个下拉，选「全自动模式」时旁边照旧「最大步数」那个框；跑着时下拉、框、发送灰掉，停止那一颗一直在（`autoActive`）。
    autoOn,
    maxStepsText,
    onMaxStepsText: (next: string) => setMaxStepsText(cleanMaxSteps(next)),
    autoActive,
    aiMode,
    onChooseMode: chooseMode,
    waiting,
    // ~~`newThreadHint`：停在对话目录上，框上写一句「在这里发，会开一条新对话」（单 32，作者 11-10）~~——作者 11-14（看完左侧导航原型）：「+在这里发，会开一条新对话 这行小字去掉。」停在目录上发照旧新开一条。
    notice: unsavedNotice ?? snapshotNotice,
    // 书里还没有章时没有「这一章」可言（作者 2026-10-01 那一单）：框上那句话跟着焦点说。
    label: focus.kind === "work" ? COMPOSER_LABEL_WHOLE_BOOK : COMPOSER_LABEL,
    // 看得见的提示跟着页面走（作者 11-14 · B）；可访问名照旧是上面那一句。
    placeholder,
    contextChips,
    // 这一条在另一个标签里回答（作者 11-20「在答时另一边等着」）：发送灰着、框上写原因（`Composer` 的 `elsewhere`）。
    elsewhere: answeredElsewhere,
  };
  /**
   * 停用那一张的**后备版**：告示、「前往设置」、两个下拉。
   *
   * **今天只有没有挂点时才走到这里**（单独挂这一格）：有挂点时停用态和能说话时一样
   * 去底栏那一条，见下面那个三元和 `Composer` 的 `disabledReason`。
   */
  const disabledNotice = (message: string) => (
    <>
      <Notice title={COLLAB_DISABLED_TITLE}>{message}</Notice>
      {/*
        入口是**增量**：它在 `Notice` 外面，不包着那句话，也不替换那句话。
        把它删掉，停用态该说的话、该藏的输入框一个都不变——所以老那条
        「没配模型时优雅停用」不会因为这个按钮的存废而红。
      */}
      <SettingsLink onClick={() => openModelSettings()} />
      <AgentPicker />
    </>
  );

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      {/* `data-testid`：「不重挂」那条守卫（`modelHotRefresh.test.tsx`）比的是这个节点的引用——换
          `key` 重挂会换掉它，重渲染不会。从前比的是横幅上那个写着章名的 `<span>`，横幅 2026-09-14
          删了，改认这一层：停用、能说话两支都在它里面。
          `data-model-probe`：探模型那一次（`probeModel`）回来没有、回来的是什么——`pending` 是还没回来。没配模型时它一回来
          底栏就长出「对话暂时停用」那张告示、整条底栏变高，跟着底栏走的东西（浮窗那一颗）会挪位置；e2e 悬停那一颗之前等的就是它
          （`e2e/lib/floatList.ts`）。配了模型的世界没有告示，可这一格照样会从 `pending` 变过去，两种世界等的是同一件事。 */}
      <div
        data-testid="collab-thread"
        // 这一格跑的是哪一条（还没建的新对话也有那一枚 id）：测试认「换没换一枚」用（collab-history「列表上打了一半的字」）。
        data-thread-id={threadId}
        data-model-probe={probe === null ? "pending" : probe.kind}
        className="flex min-h-0 flex-col gap-3"
      >
        {/*
          对话那一片。摊开「历史」时藏起来（`transcriptHidden`），下面的输入框和停用那
          一支都不在这一片里——见 `transcriptHidden` 头上那一段。
        */}
        {transcriptMounted && (
          <div hidden={transcriptHidden} className="flex min-h-0 flex-col gap-3">
            {/* ~~`FocusBanner`：「本条脉络钉在：X」~~ 作者 2026-09-14 点名删掉整个圆角框。它上面
                没有别的功能（没有解钉按钮），而它说的永远是光标所在那一章，正文抬头上已经写着
                同一章。（~~`activeThreadFor` 只认章 id 对得上的那枚钉子~~——2026-09-16 起钉子不带
                章了，这半句跟着删。） */}
            <StoredNotice stored={stored} />
            {/*
              「还没说过话」只有在**服务端确认过**这条脉络是空的时候才成立。历史还
              没读回来（`null`）或者读不回来（`unsupported` / `unreadable`）时说这
              句话，就是在跟旁边那条「历史读不回来」的提示互相矛盾——而作者只会信
              其中一句。
            */}
            {rounds.length === 0 &&
              disabledMessage === null &&
              (stored?.kind === "absent" || stored?.kind === "ok") && (
                /* ~~「这条脉络还没有说过话。写下想问的，agent 会照本轮的上下文清单去读作品。」~~
                   作者 2026-09-14：「太啰嗦」，改成下面这一句。「服务端确认过是空的才说」那条
                   规矩不变，换的只是字。 */
                <p className="text-[13px] leading-5 text-(color:--c-a0958a)">当前无协作记录</p>
              )}
            {deleteNote !== null && (
              // 没删成（那一轮还在跑、连不上……）：说一句为什么，作者再按一次 × 就收掉。
              <p role="alert" data-delete-note="" className="rounded-lg bg-(color:--c-f6ece6) px-3 py-2 text-[12px] leading-5 text-(color:--c-8a4b3c)">
                没有删：{deleteNote}
              </p>
            )}
            {deleting !== null && (
              <ConfirmDeleteDialog
                title="删除这一轮"
                message={deleting.message}
                onCancel={() => setDeleting(null)}
                onConfirm={() => void confirmDeleteRound()}
              />
            )}
            <div className="flex items-start gap-1">
              <VersionThreadContext.Provider value={versionThread}>
              <div ref={roundListRef} className="min-w-0 flex-1 space-y-3">
              <RoundList
                rounds={rounds}
                unfolded={unfolded}
                setUnfolded={setUnfolded}
                modeLines={modeLines}
                modelLines={modelLines}
                showVersion={showVersion}
                nowTimeId={nowTimeId}
                lookups={lookups}
                renderProposedItem={renderProposedItem}
                proposalGrouping={anyProposes ? proposalGrouping : plainGrouping.current}
                plainGrouping={plainGrouping.current}
                onPickDirection={onPickDirection}
                roundFailure={roundFailure}
                liveFailures={liveFailures}
                processRequest={processRequest}
                onCardOrder={onCardOrder === undefined ? undefined : cardOrderStable}
                handlersOf={handlersOf}
                marks={marks}
                quoteReveal={quoteReveal}
                autoOf={autoOf}
                renderHandoff={renderHandoff}
                retryLast={tooLongFailure !== null ? undefined : retryLast}
                mentionLinks={mentionLinks}
                threadId={threadId}
                compacted={compaction.length?.compaction.active ?? null}
                resentNotes={resent.notes}
              />
              </div>
              </VersionThreadContext.Provider>
              {railShown && (
                /*
                  轨道单独一栏，不盖在正文和卡片的按钮上；sticky 在侧栏那一个滚动容器里（D17），高度是侧栏可视高度与
                  对话这一片取小的那个，横线在里面竖向居中。`data-jump-rail`：在它上面按指针、按键不算「作者自己在滚」。
                */
                <div
                  data-jump-rail
                  className="sticky top-0 shrink-0 self-start"
                  style={{ height: jumps.railHeight }}
                >
                  <RoundJumpRail rounds={railRounds} current={jumps.current} onJump={onRailJump} />
                </div>
              )}
            </div>
            {/* 外部对话最后那一轮还开着（MCP 第一步 1b）：底下一行「Claude Code 还在这一轮里」，收了尾就没了。 */}
            {external !== null && externalOpen && (
              <p data-external-live="" className="flex items-center gap-1.5 text-[12px] leading-5 text-(color:--c-8b6a3c)">
                <Spinner />
                {`${clientLabel(external)} 还在这一轮里，做了什么会一行一行出现在这里。`}
              </p>
            )}
            {/* 一轮都还没画出来时的失败没有最后一轮可挂：照旧画在这里，不吞掉。 */}
            {roundFailure !== null && rounds.length === 0 && <FailureNote failure={roundFailure} />}
            {/* 自动模式停下了：对话底下一句为什么停（单子第 4 条）。下一次发送时收掉。 */}
            {autoEnd !== null && <AutoEndNote end={autoEnd} />}
            {/* 太长失败（单 33 第二步）：在压、压完自动重发一次 / 重发过还是太长时的两颗按钮。 */}
            {tooLong !== null && <TooLongNote phase={tooLong} threadId={threadId} answering={running} newThread={newThread} />}
            {/* 长对话（单 33 第二步）：过提示线那一条、正在压、压缩没成那一句。太长失败那一段挂着时不另说。 */}
            {/*
              窗口太小那一句（单子 order-compaction-fix）的「前往设置」：打开设置框，落到这本书对话用的那个模型所在那一档的「上下文窗口设置」
              （`chosenAgent` 是选择器上此刻那一个；在设置里找它属于哪一档，找不到只落到「模型」那一类）。
            */}
            {tooLong === null && (
              <LongThreadNotes
                threadId={threadId}
                answering={running}
                newThread={newThread}
                onOpenContextSettings={() => {
                  const model = chosenAgent()?.model ?? null;
                  const profileId =
                    model === null || modelSettings.state !== "ready"
                      ? null
                      : (modelSettings.settings.models.find((one) => one.qualified === model)?.profileId ?? null);
                  openModelSettings({ section: "context-windows", profileId });
                }}
              />
            )}
          </div>
        )}
        {/*
          design 8.7：这本书用哪个模型、想多久，就在说话的地方旁边改。

          **两支各留一个。** 从前这两格在三元外面，两支共用一份；现在说话那一支把它
          收进了输入框底栏（见 `Composer`），停用那一支的输入框根本不在，于是它得在
          这里自己留一份 `bar` 形状的。~~写在三元外面~~ 那种写法改成 `inline` 之后
          会把两个下拉塞进一个没有输入框的地方，而**停用态恰恰是最需要这两格的时候**
          ——作者点进来就是为了换一个能用的模型。
        */}
        {external !== null ? (
          /*
            外部对话（MCP 第一步 1b，作者 11-26 定第 9 条：网页上只能看）：输入框那一格换成一句话。它的前后文在外面的工具里，网页这边接不上；要在网页上聊就
            新建一条。有挂点照旧画到底栏那一条的位置上（同能说话时），没挂点画在这里。
          */
          composerSlot !== null ? (
            createPortal(<ExternalReadOnly source={external} />, composerSlot)
          ) : (
            <ExternalReadOnly source={external} />
          )
        ) : session?.bookElsewhere === true ? (
          /*
            这一页只能看（这本书在另一个页面里开着，单子 order-fix-readonly-import）：对话能看，输入框那一格换成一句话、发不了（发一句话 AI 那一轮可能采纳、
            写书）。画的位置同外部对话那一句。接手能写以后（`bookElsewhere` 落下）输入框原样回来。
          */
          composerSlot !== null ? createPortal(<ElsewhereReadOnly />, composerSlot) : <ElsewhereReadOnly />
        ) : composerSlot !== null ? (
          /*
            **有挂点：能说话、停用，两支都去底栏那一条。**

            作者 2026-09-10：「把这个改成在正文底栏浮动吧，就像 codex 那样」。挂点
            由正文那一列递过来（`agent/composerSlot.tsx`）：递到了就 `createPortal`
            画过去，没递到（故事计划页、世界观页，以及单独挂这一格的那些测试）就
            照旧画在这里。**判断落在「有没有挂点」上，不落在「现在是哪一页」上**
            ——这一格自己不知道也不该知道它挂在哪一页上。

            `createPortal` 换的只是 DOM 位置：React 那棵树上它仍旧是这里的孩子，
            所以 `send`、`running`、上面那个 `AssistantRuntimeProvider`、
            `AgentPicker` 读的设置，一样都不用动。

            ~~停用那一支没跟着去正文底栏是有意的，不是漏了：它根本没有输入框，搬过去等于把
            「对话暂时停用」那张告示和「去设置里配」那颗按钮从侧边栏搬到正文下沿，而那两样是
            这一格身体的一部分。~~

            **作者 2026-09-21 推翻了这一条**（原话：「这个部分怎么又回去了，能不能保持下面
            对话协作栏的形式，哪怕现在的模型没有正确配置」）。为什么推翻：上面那段理由把
            「没有输入框」当成了前提，而那个前提是这一支自己造出来的——停用时**本来可以有
            输入框**，只是发不出去。作者的模型配错那一刻，他看到的是底栏整条消失、所有东西
            退回侧栏；**没配好不该让界面退化成另一个样子**（同他今天早些时候那句「点进来的
            时候就不应该提示模型未配置之类的了」）。

            所以现在：有挂点时**两支都在底栏那一条里**——位置、宽度、圆角、浮不浮和能说话时
            一模一样，输入框在、但发不出去，停用的那句话和「前往设置」都读得到、点得到
            （`Composer` 的 `disabledReason`）。没有挂点那一支一个字没动，见下面。
          */
          createPortal(
            <Composer
              {...composerProps}
              onSend={sendFromComposer}
              onStop={autoActive ? interruptAuto : stop}
              running={running}
              floating={composerSlotFloating}
              quote={quote}
              onQuoteDismiss={onQuoteDismiss}
              // 故事计划页、世界观页也浮着，但那两页没有正文可滚：点回正文只认创作页那一个（LB）。
              onQuoteReveal={composerSlotRevealsQuote ? onQuoteReveal : undefined}
              onCollapse={composerSlotCollapse ?? undefined}
              disabledReason={disabledMessage}
              onOpenSettings={() => openModelSettings()}
            />,
            composerSlot,
          )
        ) : disabledMessage === null ? (
          /*
            没有挂点（~~故事计划页、世界观页~~ LB 起三页都有；今天只剩单独挂这一格的那些测试）：引用条照样挂——
            选区跨页还在，这一轮照样把它送出去，屏幕上就得印出来——但**不接 `onQuoteReveal`**：没有正文可滚，
            引用那一格画成一行字，不是按钮。× 照旧能取消。判断落在「有没有挂点」上，同上面那段。
          */
          <Composer
            {...composerProps}
            onSend={sendFromComposer}
            onStop={autoActive ? interruptAuto : stop}
            running={running}
            quote={quote}
            onQuoteDismiss={onQuoteDismiss}
          />
        ) : noticeSlot === null ? (
          disabledNotice(disabledMessage)
        ) : (
          /*
            **告示提到协作这一格顶上**（CONTROL 2026-09-17，`noticeSlot.tsx`）：开页停在目录之后，留在这里的告示跟着
            正在说的那一条一起被藏住，作者打开页面看不到对话为什么用不了。挂点在两种视图外面，所以目录上、进了一条对话里
            都是这同一张，这里不再另挂。两个下拉跟着一起走：停用态恰恰是最需要它们的时候（见上面那段）。

            ~~`SettingsModal` 不跟：它自己 portal 到 `body`~~——设置是一页（作者 11-15），这一支里没有框了。

            **2026-09-21 起这一支只在没有挂点时走得到**（单独挂这一格）：有挂点时停用态在底栏那一条里，
            不再往这个挂点里画第二份——同一句话挂在两个地方，早晚各漂各的。
          */
          createPortal(disabledNotice(disabledMessage), noticeSlot)
        )}
        {/* ~~`SettingsModal`（直接落在「模型」那一类）~~——设置是一页（作者 11-15），落到「模型」那一类在 `openModelSettings` 里。 */}
      </div>
    </AssistantRuntimeProvider>
  );
}

/**
 * 重开之后那一段历史读没读回来。
 *
 * 读不回来时**要说出来**。这一支现在是一次真的失败（`GET /agent/threads/{id}`
 * 已经落地），不是「这个功能还没做」——但要说的话是同一句：画成空脉络，作者看到
 * 的是「我上次说的话没了」，然后他会去做找回记录的事。
 */
function StoredNotice({ stored }: { stored: StoredThread | null }) {
  // ~~「以下 N 轮来自作品包里的协作记录。」~~ 作者 2026-09-16 第二轮验收点名删掉（B9-1）。
  // 读回来了就一个字都不说；底下两支说的是**读不回来**，那两句照旧要说（理由见函数头上）。
  if (stored === null || stored.kind === "absent" || stored.kind === "ok") return null;
  if (stored.kind === "unreadable") {
    // 422：原样显示，不提示换焦点，不清作品包。
    return <Notice title="协作记录读不动">{stored.message}</Notice>;
  }
  return (
    <Notice title="这条脉络的历史没能读回来">
      记录还在作品包里，接着说没有问题；重开这一页再试一次。在那之前，能展开的
      只有本次打开之后发生的那几轮。
    </Notice>
  );
}

function FailureNote({ failure }: { failure: ChatFailure }) {
  return (
    <div data-round-failure="" className="rounded-xl border border-(color:--c-e0c9a6) bg-(color:--c-fbf3e6) px-3 py-2.5">
      <p className="text-[13px] leading-5 text-(color:--c-8b5716)">{failure.message}</p>
      {failure.remedy !== null && (
        <p className="mt-1 text-[12px] leading-5 text-(color:--c-a0958a)">{failure.remedy}</p>
      )}
      <FailureDetail detail={failure.detail} />
    </div>
  );
}

/**
 * 自动模式停下的那一句（单子第 4 条）：完成（替身说的为什么停）、到了最大步数、作者停下、出错（出错说人话那一句，原文收在「详情」里）。完成时
 * 最后那一步替身也拍过板的，下面再一行说拍了什么（那一步没有自己的气泡）。
 */
function AutoEndNote({ end }: { end: AutoEnd }) {
  const tally = end.kind === "done" ? tallyLine(end.tally) : null;
  const failed = end.kind === "failed";
  return (
    <div
      role="status"
      data-auto-end={end.kind}
      className={
        failed
          ? "rounded-xl border border-(color:--c-e0c9a6) bg-(color:--c-fbf3e6) px-3 py-2 text-[12px] leading-5 text-(color:--c-8b5716)"
          : "rounded-xl border border-auto-edge bg-auto-wash px-3 py-2 text-[12px] leading-5 text-auto-ink"
      }
    >
      <p>{autoEndLine(end)}</p>
      {end.kind === "done" && tally !== null && (
        <p data-auto-end-tally="" className="text-auto-mark">
          第 {end.step} 步：{tally}
        </p>
      )}
      {end.kind === "failed" && <FailureDetail detail={end.detail} />}
    </div>
  );
}

/**
 * 浮动那一支里输入框长到几行就不再长了，之后自己滚。
 *
 * `leading-5` 是 20px 一行，五行 100px。五行是个手感数：再多，这条浮栏就盖住正文
 * 小半屏了，而作者要看的正是它底下那几行稿子。
 */
const COMPOSER_LINE_HEIGHT = 20;
const COMPOSER_MAX_LINES = 5;

/** 输入框那句话（可访问名 + 占位字）。钉在某一章上时是这一句。 */
const COMPOSER_LABEL = "对这一章说点什么";
/** 清空的那一格（发出去以后）。 */
const EMPTY_DRAFT: ChatDraft = { text: "", mentions: [] };
/** 输入框自己那一摞撤销最多几格（一格是一句话，几十格足够；满了从最老的一头丢）。 */
const COMPOSER_HISTORY_LIMIT = 100;
/* ~~`NEW_THREAD_HINT`：停在对话目录上时框上面那一句「在这里发，会开一条新对话」（单 32）~~——作者 11-14（看完左侧导航原型）：「+在这里发，会开一条新对话 这行小字去掉。」 */
/** 钉在整本书上（书里还没有章）时那一句。 */
const COMPOSER_LABEL_WHOLE_BOOK = "对这本书说点什么";

/**
 * 写入没存上、这一句先不发时，输入框上面那一句（145-FE）。
 *
 * 说三件事：刚才的改动还没进包；所以这一句没发；为什么不发——agent 读的是包，现在问它读到的是改动之前
 * 的样子。旁边那颗「重试保存」由 `LeaveBlockedNotice` 画，不在这句话里。不说「正文」：没存上的可能是
 * 任何一片（资料、卡片、计划节点……），一律「刚才的改动」。
 */
export const UNSAVED_BEFORE_ASK =
  "刚才的改动还没存进包里，这句话先没发——现在问，agent 读到的是改动之前的样子。存好了再发一次。";

/**
 * 最新那一轮在后端叫什么（`onLatestRound`）：库里读回来的是它自己的 id；本次会话里的，提过提议的取提议那一组的 id（就是轮 id），
 * 提了却认不出那一组的是 `null`（不知道），一条没提的是屏幕上的 id（和哪一组都对不上）。
 */
function serverIdOfLatest(round: Round): string | null {
  if (round.source === "stored") return round.id;
  const proposals = round.tools.filter((tool) => tool.proposedItemId !== null);
  if (proposals.length === 0) return round.id;
  return proposals.find((tool) => tool.proposedItem !== null)?.proposedItem?.setId ?? null;
}

/**
 * 发出去那一句（第 `from` 条）后面已经有一条回答了：对话里在它后面还有东西，最后一条是 assistant 的。`onRoundEnd` 那一段拿它补
 * 「在跑」一次都没报出来的那种一轮（流一拍到底）。
 */
function answeredAfter(messages: readonly ThreadMessage[], from: number): boolean {
  return messages.length > from + 1 && messages[messages.length - 1]?.role === "assistant";
}

/** `onFlushWrites` 交回的是不是一个要等的东西。`void` / `null` 就是没东西可等。 */
function isThenable(value: unknown): value is PromiseLike<boolean | void> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

/** 两张表一样不一样：键一样、每一格是同一个值（`===`）。 */
function sameEntries<K, V>(was: ReadonlyMap<K, V>, now: ReadonlyMap<K, V>): boolean {
  if (was.size !== now.size) return false;
  for (const [key, value] of now) if (!was.has(key) || was.get(key) !== value) return false;
  return true;
}

/** 跳转轨照 props memo（单子 order-fe-small-leftovers 第 4 条）：正文打字时那一层重画，它不跟着画 153 根横线。 */
const RoundJumpRail = memo(JumpRail);

/** 这一轮提了改动没有（有提议的那几轮才用得上合并那一份，见 `RoundList` 的 `plainGrouping`）。 */
const proposes = (round: Round): boolean => round.segments.some((segment) => segment.kind === "tool" && segment.tool.proposedItemId !== null);

type RoundListProps = {
  rounds: readonly Round[];
  unfolded: ReadonlySet<string>;
  setUnfolded: Dispatch<SetStateAction<ReadonlySet<string>>>;
  modeLines: ReturnType<typeof modeChangesBeforeRounds>;
  modelLines: ReturnType<typeof modelChangesBeforeRounds>;
  showVersion: VersionThread["showVersion"];
  nowTimeId: string | null;
  lookups: RoundLookups;
  renderProposedItem: RenderProposedItem | undefined;
  /** 提了改动的那几轮拿的合并那一份（跟着屏幕上的作品换）。 */
  proposalGrouping: ProposalGrouping | undefined;
  /** 一条都没提的那几轮拿的那一份（身份不变，见 `PinnedThread` 的 `plainGrouping`）。 */
  plainGrouping: ProposalGrouping | undefined;
  onPickDirection: PickDirection | undefined;
  roundFailure: ChatFailure | null;
  liveFailures: ReadonlyMap<string, ChatFailure>;
  processRequest: { index: number; token: number } | null;
  onCardOrder: ((itemIds: readonly string[]) => void) | undefined;
  handlersOf: (roundId: string) => { remove: () => void; quote: () => void };
  marks: ReturnType<typeof directionMarks>;
  quoteReveal: { roundId: string; quote: QuoteTarget; token: number } | null;
  autoOf: (round: Round) => { readonly step: number; readonly line: string | null } | null;
  renderHandoff: RenderHandoff;
  /** 最后一轮那颗「重试」（`retryOf` 那一份，按「哪一轮、能不能重试」记一个）。 */
  retryLast: (() => void) | undefined;
  /** 气泡里 @ 链接那两样（作者 11-21，`CollabRound` 的 `mentionLinks`）：身份稳定的那一份（见 `PinnedThread` 的 `mentionLinks`）。 */
  mentionLinks: MentionLinks | undefined;
  /** 这一格跑的是哪条对话（分隔线上「撤回压缩」「查看摘要」要它）。 */
  threadId: string | null;
  /** 正在用的那一份压缩摘要（单 33 第二步）：分隔线画在它管到的最后一轮后面。没压过、撤回了是 `null`。 */
  compacted: ActiveSummary | null;
  /** 太长 → 自动压缩 → 重发成了的那几轮（返修 c，`collapseResent`）：键是重发那一轮，前面一行「已自动压缩第 1–N 轮并重新发送」。 */
  resentNotes: ReadonlyMap<string, Pick<ActiveSummary, "firstRound" | "lastRound">>;
};

/**
 * 对话里画全部轮的那一段（EXP-BATCH3 单 14 · U3 接着收，单子 order-fe-small-leftovers 第 4 条）：**整段照 props memo**。~~写在 `PinnedThread` 里逐轮 map~~——
 * 作者在正文里每打一个字，那一层跟着重画（上下文清单换了），153 轮的元素逐轮重新建一遍，每一个 memo 的 `CollabRound` 跳过时 React 都顺着父链往上找一遍
 * 变了的 context（`propagateParentContextChanges`）：153 轮那一条开着，正文里每个字多出 40 ms（真浏览器开发构建，`jsxDEV` 和那一趟往上找占了大头）。
 * 整段 memo 以后，只要这一段要画的东西没变，就只跳过这一次。递下来的每一样都是身份稳定的（见 `PinnedThread` 那几处）。
 */
const RoundList = memo(function RoundListBody({
  rounds,
  unfolded,
  setUnfolded,
  modeLines,
  modelLines,
  showVersion,
  nowTimeId,
  lookups,
  renderProposedItem,
  proposalGrouping,
  plainGrouping,
  onPickDirection,
  roundFailure,
  liveFailures,
  processRequest,
  onCardOrder,
  handlersOf,
  marks,
  quoteReveal,
  autoOf,
  renderHandoff,
  retryLast,
  mentionLinks,
  threadId,
  compacted,
  resentNotes,
}: RoundListProps) {
  /*
    压到的位置（单 33 第二步，合同 `compaction.active`）：分隔线画在 `lastRoundId` 那一轮后面。本次会话里跑出来的轮次屏幕上是另一个 id（`serverRoundIdOf`），
    认不出就按轮号（`lastRound`：显示中的轮次从 1 数，同屏幕上的「第 N 轮」）。屏幕上照旧显示全部轮次。
  */
  const byId = compacted === null ? -1 : rounds.findIndex((round) => round.id === compacted.lastRoundId);
  const dividerAfter = compacted === null ? -1 : byId >= 0 ? byId : compacted.lastRound - 1;
  const divider =
    compacted === null || threadId === null || dividerAfter < 0 || dividerAfter >= rounds.length ? null : (
      <CompactedDivider threadId={threadId} active={compacted} />
    );
  return (
    <>
    {rounds.map((round, index) => {
      const last = index === rounds.length - 1;
      const quote = round.quote ?? null;
      /*
        引用的那一处还在屏幕上（`quoteHome`）、而且这一格画得出它（卡要有 `renderProposedItem`，方向块要有 `onPickDirection`）
        才点得动；不然引用块照显示、点不动。
      */
      const quoteDrawn =
        quote !== null &&
        (quote.kind === "card" ? renderProposedItem !== undefined : onPickDirection !== undefined);
      const home = quote === null || !quoteDrawn ? null : quoteHome(rounds, quote);
      /*
        继续抽卡那一轮（单子第 5 条）：这一轮只出了某一家后来的几版，整轮收进卡组，对话里折成一行「第 2 轮 · 版本 2」（返修 fix1；~~「第 3 轮 · 继续
        抽卡：「…」→ 版本 2」+「看这一版」~~），点这一行翻到那一版，行尾「▾」看那一轮原样。~~新那一轮里另画一整张卡、旧卡「已有新一版 · 看新一版」~~（作者：「要把多版本重新抽卡归并成一个thread内的感觉」）。
      */
      const folded = renderProposedItem === undefined ? null : foldedVersions(round);
      if (folded !== null && !unfolded.has(round.id)) {
        return (
          <Fragment key={round.id}>
            {(modeLines.get(index) ?? []).map((change) => (
              <ModeChangeLine key={`${change.at}|${change.from}|${change.to}`} change={change} />
            ))}
            {modelLines.has(index) && <ModelChangeLine text={modelLines.get(index) as string} />}
            <RerollLine
              round={round}
              ordinal={index + 1}
              versions={folded}
              onOpen={() => setUnfolded((was) => new Set(was).add(round.id))}
              onShow={(item) => showVersion(rootOf(item), item.id)}
            />
            {index === dividerAfter && divider}
          </Fragment>
        );
      }
      return (
        <Fragment key={round.id}>
        {folded !== null && (
          <button
            type="button"
            data-reroll-refold={round.id}
            className="text-[12px] text-(color:--c-8b5716) underline-offset-2 hover:underline"
            onClick={() =>
              setUnfolded((was) => {
                const next = new Set(was);
                next.delete(round.id);
                return next;
              })
            }
          >
            收起第 {index + 1} 轮
          </button>
        )}
        {(modeLines.get(index) ?? []).map((change) => (
          <ModeChangeLine key={`${change.at}|${change.from}|${change.to}`} change={change} />
        ))}
        {/* 同一处两轮之间既换了档又换了模型：换档那一行在上，换模型那一行紧挨着这一轮（单子 order-fe-model-change-line）。 */}
        {modelLines.has(index) && <ModelChangeLine text={modelLines.get(index) as string} />}
        {/* 返修 c：失败的那一次收起来了，原地这一行小字（同自动重试「已自动重试」那一行的小字）。 */}
        {resentNotes.has(round.id) && (
          <p data-auto-resent="" className="text-[11px] leading-4 text-(color:--c-b3a89c)">
            {autoResentLine(resentNotes.get(round.id) as Pick<ActiveSummary, "firstRound" | "lastRound">)}
          </p>
        )}
        <CollabRound
          round={round}
          ordinal={index + 1}
          // 第一轮、以及焦点和上一轮不同的那一轮，抬头上印钉在哪（CONTROL 2026-10-01 返修）。
          showFocus={showsFocusAt(rounds, index)}
          nowTimeId={nowTimeId}
          lookups={lookups}
          renderProposedItem={renderProposedItem}
          proposalGrouping={proposes(round) ? proposalGrouping : plainGrouping}
          onPickDirection={onPickDirection}
          failure={last && roundFailure !== null ? roundFailure : round.failed === true ? (liveFailures.get(round.id) ?? failedEarlier(round)) : null}
          processRequest={processRequest?.index === index ? processRequest.token : null}
          onCardOrder={onCardOrder}
          onDelete={handlersOf(round.id).remove}
          directionMarks={marks}
          onQuote={quote === null || home === null ? undefined : handlersOf(round.id).quote}
          mentionLinks={mentionLinks}
          revealRequest={quoteReveal !== null && quoteReveal.roundId === round.id ? quoteReveal : null}
          auto={autoOf(round)}
          renderHandoff={renderHandoff}
          onRetry={last ? retryLast : undefined}
        />
        {index === dividerAfter && divider}
        </Fragment>
      );
    })}
    </>
  );
});

/** 一层会滚的那一截，上面 / 下面还有没有没露出来的。 */
type ScrollEdges = { readonly top: boolean; readonly bottom: boolean };
const NO_EDGES: ScrollEdges = { top: false, bottom: false };

/**
 * 量一层会滚的那一截上下还有没有没露出来的（框上面那一块用）。内容是读回来才长高的（标签、告示、引用条），窗口一变上限（vh）也跟着变，所以除了
 * `scroll` 还听自己和里面那几样的尺寸、里面挂上 / 拿掉东西。`enabled` 为假时一直是「都露着」。回一个 callback ref 和那两头。
 */
function useScrollEdges(enabled: boolean): [(node: HTMLDivElement | null) => void, ScrollEdges] {
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  const [edges, setEdges] = useState<ScrollEdges>(NO_EDGES);
  useLayoutEffect(() => {
    if (!enabled || node === null) {
      setEdges(NO_EDGES);
      return;
    }
    const measure = () => {
      const top = node.scrollTop > 1;
      const bottom = node.scrollTop + node.clientHeight < node.scrollHeight - 1;
      setEdges((held) => (held.top === top && held.bottom === bottom ? held : { top, bottom }));
    };
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    const watch = () => {
      resize?.observe(node);
      for (const child of node.children) resize?.observe(child);
    };
    const mutation = new MutationObserver(() => {
      watch();
      measure();
    });
    watch();
    measure();
    node.addEventListener("scroll", measure, { passive: true });
    mutation.observe(node, { childList: true, subtree: true, characterData: true });
    return () => {
      node.removeEventListener("scroll", measure);
      resize?.disconnect();
      mutation.disconnect();
    };
  }, [enabled, node]);
  return [setNode, edges];
}

/** 渐隐那一截多高（px）：比一行标签（24）矮，露出来的那半行看得出是「还有」，不是被一刀切掉。 */
const EDGE_FADE = 18;

/** 露不出来的那一头渐隐（`mask-image`，带 `-webkit-` 前缀给旧 Safari）；两头都露着时不挂。 */
function edgeFadeStyle(edges: ScrollEdges): CSSProperties | undefined {
  if (!edges.top && !edges.bottom) return undefined;
  const mask = `linear-gradient(to bottom, ${edges.top ? `transparent 0, #000 ${EDGE_FADE}px` : "#000 0"}, ${
    edges.bottom ? `#000 calc(100% - ${EDGE_FADE}px), transparent 100%` : "#000 100%"
  })`;
  return { maskImage: mask, WebkitMaskImage: mask };
}

/**
 * 外部对话的输入框那一格（MCP 第一步 1b，作者 11-26 定第 9 条：网页上只能看）：一句话代替输入框。样子同底栏那一条（白底、圆角、细框），位置不跳。
 */
/** 只能看的那一页，输入框那一格（单子 order-fix-readonly-import）。 */
export const ELSEWHERE_COMPOSER = `${ELSEWHERE_LEAD}，对话能看、不能发。关掉那一页，这里就能接着聊。`;

function ElsewhereReadOnly() {
  return (
    <div
      data-book-elsewhere-composer=""
      role="note"
      className="rounded-2xl border border-(color:--c-e6ddd2) bg-white px-4 py-3 text-[13px] leading-6 text-(color:--c-5c554e) shadow-[0_6px_20px_var(--c-r73-58-43-0_08)]"
    >
      {ELSEWHERE_COMPOSER}
    </div>
  );
}

function ExternalReadOnly({ source }: { source: ThreadSource }) {
  return (
    <div
      data-external-readonly=""
      role="note"
      className="rounded-2xl border border-(color:--c-e6ddd2) bg-white px-4 py-3 text-[13px] leading-6 text-(color:--c-5c554e) shadow-[0_6px_20px_var(--c-r73-58-43-0_08)]"
    >
      {readOnlyText(source)}
    </div>
  );
}

function Composer({
  draftBook,
  draftSlot,
  onSend,
  onStop,
  running,
  waiting = false,
  notice = null,
  floating = false,
  quote = "",
  onQuoteDismiss,
  onQuoteReveal,
  onCollapse,
  disabledReason = null,
  onOpenSettings,
  label = COMPOSER_LABEL,
  placeholder,
  contextChips = null,
  aiMode = DEFAULT_AI_MODE,
  onChooseMode,
  autoOn = false,
  maxStepsText = "",
  onMaxStepsText,
  autoActive = false,
  elsewhere = false,
}: {
  /**
   * 这一条对话此刻在另一个标签里回答（`CollabThreadProps.answeredElsewhere`，作者 11-20）：发送键灰着、框上面挂一张「正在另一个标签里回答」说清为什么。
   * 框里照旧能打字（同停用：不是「不许想」），那一边答完这一份重挂，字住在 `chatDrafts.ts` 那一格里、还在。
   */
  elsewhere?: boolean;
  /** 框里看得见的提示（跟着页面走，作者 11-14 · B）；不给 = `${label}…`。可访问名照旧是 `label`。 */
  placeholder?: string;
  /** 引用条上面那一排上下文标签（作者 11-14 · B，`CollabThreadProps.contextChips`）。 */
  contextChips?: ReactNode;
  /**
   * 框里的字记在哪一格（`chatDrafts.ts`：哪一本书、哪一条对话）。**框自己订阅那一格**（EXP-BATCH3 单 14 · U3）：~~字由 `CollabThread` 拿着、从 props 递下来~~——
   * 那样每打一个字拿着字的那一层（连同它画的全部轮）都重画一遍。没发出去的那句话要落回框里时，那一层写同一格（`setChatDraft`）。
   */
  draftBook: string;
  draftSlot: string;
  /**
   * 交回 `true` = 发出去了，框清空；`false` = 没发，字留着；承诺 = 正在等写入落定，兑现 `true` 才清空
   * （见 `CollabThread` 的 `send`）。
   */
  onSend: (text: string, mentions?: readonly RoundMention[]) => boolean | Promise<boolean>;
  /** 一轮在跑时发送键换成「停止回复」，按下去做什么（`CollabThread` 的 `stop`）。不给就不换（照旧灰着的发送键）。 */
  onStop?: () => void;
  running: boolean;
  /** 正在等写入落定：发送键说「正在保存…」、按不下去，框也不许改。 */
  waiting?: boolean;
  /*
    ~~`deciding`：「接着哪条对话」那个框悬着，发送键按不下去~~——那个框单 32 拿掉了。
  */
  /** 挂在框上面的那一句（「还没存上，这句先没发」）。`null` 不挂。 */
  notice?: ReactNode;
  /** 浮在正文底栏上那一支。缺省是侧边栏里原来那个白盒子。 */
  floating?: boolean;
  /** 输入框上方那条引用；空串不挂。见 `CollabThreadProps.quote`。 */
  quote?: string;
  onQuoteDismiss?: () => void;
  onQuoteReveal?: () => void;
  /**
   * 「收起」（LB，作者 2026-09-17：「这个栏碍事的时候可以点收起收成一个浮动按钮。点击后恢复。」）。不给就不摆——
   * 侧栏最底下那个后备的白盒子没有收起可言。**收起是藏不是卸**：按下去只是外面那一层把挂点藏起来，这个组件和框里
   * 的字都还在（字本来就住在 `chatDrafts.ts` 那一格里）。
   */
  onCollapse?: () => void;
  /**
   * 对话停用着的理由；`null` 是没停用（作者 2026-09-21：「能不能保持下面对话协作栏的
   * 形式，哪怕现在的模型没有正确配置」）。
   *
   * **停用不改这条栏的形状**：位置、宽度、圆角、浮不浮都和能说话时一样，变的只有
   * 「这一下发不出去」和框上面多出来的那张告示。改形状的那一版是作者当场圈出来的那一个。
   *
   * **框里照旧能打字**。停用是「现在发不出去」，不是「不许想」：作者去设置里配好模型
   * 回来，刚打的那半句还在（字住在 `chatDrafts.ts` 那一格里，这一支重渲染不动它）。
   * 发不出去这件事由发送键自己说——它是灰的，而理由就在同一条栏里，抬眼就看得见。
   */
  disabledReason?: string | null;
  /** 「前往设置」按下去做什么。停用着却不给这颗，等于把作者点进来的目的收走。 */
  onOpenSettings?: () => void;
  /** 框上那句话（可访问名，占位字后面多一个「…」）。缺省是「对这一章说点什么」。 */
  label?: string;
  /** 这本书是哪一档（见 `CollabThreadProps.aiMode`）。 */
  aiMode?: AiModeState;
  /** 下拉选了一档（见 `CollabThread` 的 `chooseMode`）。不给就不摆那个下拉。 */
  onChooseMode?: (choice: ModeChoice) => void;
  /** 下拉上选了「全自动模式」没有（见 `CollabThread` 的 `autoOn`）。 */
  autoOn?: boolean;
  /** 「最大步数」那个框里的字。空着 = 不限。 */
  maxStepsText?: string;
  onMaxStepsText?: (next: string) => void;
  /** 自动模式正在跑：框、发送灰掉，悬停那一句；停止那一颗一直在（等替身那一下也在），按下去就是中断（`onStop`）。 */
  autoActive?: boolean;
}) {
  const [draft, setDraft] = useChatDraftEntry(draftBook, draftSlot);
  const text = draft.text;
  /*
    输入框里打 @ 引用设定卡、章节、节点（作者 11-14 批，单子 order-collab-layout-abcf · F；搜、进清单的口径在 `atMention.ts`）：光标前面正打着「@…」就弹选单
    （`MentionMenu`）。选中 = 在上下文清单里手动加了它（`session.addContextEntry`，同「＋ 添加」那一路）。~~框里那一截「@…」收掉~~——作者 11-21（单子
    order-mention-link）：**换成「@名字」留在原位，画成带分类图标的链接**（框底下那一层镜像画），发出去那句话里原样是「@名字」，链接的位置表随这一轮走。
    - **输入法拼字那一段不认**（`composing`）：拼音字母、选字那一下的回车 / 方向键都是输入法的，选单不弹、不接键、不改框里的字；拼完（`compositionend`）再认。
    - Esc 关的是这一个 @（`mentionShut` 记它的位置），框里的字原样留着；再打一个 @ 才再弹。
    - **链接是整块**（`mentionLinks.ts`）：光标、选区不落在链接中间（`snapSelection`）；链接末尾退格、开头 Delete 删整块；别处改字，链接跟着挪
      （`shiftMentions`）；紧贴着链接两头打字算链接外面。
    - **撤销 / 重做是这个框自己的一摞**（⌘Z / ⇧⌘Z / Ctrl+Y）：浏览器那一摞只知道字、不知道哪一截是链接，撤回来的「@北衙」只剩字。快照是「字 + 链接 + 光标」，
      停顿 `DRAFT_HISTORY_PAUSE_MS` 之内的连续输入合成一格（同正文的 `draftHistory.ts`）。
    - **删了链接，清单那一条**（作者 11-21）：只去掉这个链接加进来的、还没动过的（`removableEntry`）；撤销把链接带回来时照原样加回去（`reconcileContext`）。
      同一条 @ 两次、已经在清单里的再 @：只插链接，清单不重复加。
  */
  const mentionSession = useOptionalSession();
  /** 最新那一份（事件里读它、不读闭包里那一份：一次输入里 change 和 select 挨着到，中间还没重画）。 */
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [composing, setComposing] = useState(false);
  /** 正在拼的那一截在哪（镜像那一层画虚线用：框里有链接时字透明，输入法那道下划线也跟着透明）。没在拼是 `null`。 */
  const [compose, setCompose] = useState<{ start: number; length: number } | null>(null);
  const composeStart = useRef(0);
  const [caret, setCaret] = useState<number | null>(null);
  /** 挪之前光标在哪（方向键进链接时往走的方向推，`snapSelection` 的 `from`）；鼠标按下时清掉（点进去的推到近的那一头）。 */
  const lastCaret = useRef<number | null>(null);
  const [mentionShut, setMentionShut] = useState<number | null>(null);
  const [mentionActive, setMentionActive] = useState(0);
  /**
   * 光标前面那个「@…」（不管拼没拼完）；拼字那一段不认（`mention`）。往回找到的「@」是框里一个链接自己的（贴着链接后面接着打字）就不算：那不是在点名。
   */
  const rawToken = mentionSession === null || caret === null ? null : mentionQuery(text, caret);
  const mentionToken =
    rawToken !== null && draft.mentions.some((one) => one.start <= rawToken.start && rawToken.start < one.end) ? null : rawToken;
  const mention = composing ? null : mentionToken;
  const mentionOpen = mention !== null && mention.start !== mentionShut && !autoActive && !waiting;
  // Esc 关掉的那个 @ 不在了（删掉了、框清空了、光标挪到别处）就忘掉：同一格再打一个 @ 照样弹。拼字那一段不算「不在了」。
  const mentionTokenStart = mentionToken?.start ?? null;
  useEffect(() => {
    if (mentionShut !== null && mentionTokenStart !== mentionShut) setMentionShut(null);
  }, [mentionTokenStart, mentionShut]);
  const mentionWork = mentionSession?.planWork;
  const mentionNow = mentionSession?.nowTimeId ?? null;
  const mentionText = mentionOpen ? mention.query : null;
  const mentionAdditions = mentionSession?.contextAdditions;
  const mentionAdded = useMemo(() => new Set((mentionAdditions ?? []).map((one) => one.id)), [mentionAdditions]);
  const mentionList = useMemo(
    () => (mentionText === null || mentionWork === undefined ? [] : mentionCandidates(mentionWork, mentionNow, mentionText, mentionAdded)),
    [mentionText, mentionWork, mentionNow, mentionAdded],
  );
  // 换了搜的字：亮第一行。
  useEffect(() => setMentionActive(0), [mentionText]);
  /** 选完、整块删完、撤销完要把光标摆回去（框的字从外面换了，浏览器会把光标丢到末尾）。 */
  const pendingCaret = useRef<number | null>(null);

  /**
   * 框里的链接变了，清单跟着（作者 11-21）：没了的那个链接要是这个链接加进来的、还没动过（`removableEntry`）就从清单拿掉；新出现的（选中、撤销带回来）
   * 是「这一下加进来的」、清单里又没有，就照原样加回去。**只管框里改字这一条路**：发出去以后清框、换对话、外面写这一格都不经过这里——那几种不是作者删了链接。
   */
  const reconcileContext = (before: readonly DraftMention[], after: readonly DraftMention[]) => {
    if (mentionSession === null) return;
    const afterKeys = new Set(after.map((one) => one.key));
    const beforeKeys = new Set(before.map((one) => one.key));
    const { contextAdditions: additions, contextOverrides: overrides } = mentionSession;
    const dropped = new Set<string>();
    for (const one of before) {
      if (afterKeys.has(one.key) || dropped.has(one.entry.id)) continue;
      if (removableEntry(one, after, additions, overrides)) {
        mentionSession.removeContextEntry(one.entry.id);
        dropped.add(one.entry.id);
      }
    }
    for (const one of after) {
      if (beforeKeys.has(one.key) || !one.added || additions.some((held) => held.id === one.entry.id)) continue;
      mentionSession.addContextEntry(one.entry, one.seed);
    }
  };
  /**
   * 这个链接加进来的那一条，链接删了、框里还有别的链接指着它：「加进来的」交给留下的那一个（撤销、再删那一个时还认得它是这一下加进来的）。
   */
  const inheritAdded = (before: readonly DraftMention[], after: readonly DraftMention[]): readonly DraftMention[] => {
    const afterKeys = new Set(after.map((one) => one.key));
    let out = after;
    for (const gone of before) {
      if (afterKeys.has(gone.key) || !gone.added) continue;
      const heir = out.findIndex((one) => one.entry.id === gone.entry.id && !one.added);
      if (heir < 0) continue;
      out = out.map((one, index) => (index === heir ? { ...one, added: true, ...(gone.seed === undefined ? {} : { seed: gone.seed }) } : one));
    }
    return out;
  };

  /** 撤销那一摞：一格一份「字 + 链接 + 光标」。换了一格（另一条对话）整摞重来。 */
  type Snap = { readonly draft: ChatDraft; readonly caret: number };
  const history = useRef<{ slot: string; entries: Snap[]; index: number; lastAt: number }>({
    slot: "",
    entries: [],
    index: -1,
    lastAt: Number.NEGATIVE_INFINITY,
  });
  const slotKey = `${draftBook}\u0000${draftSlot}`;
  const historyNow = () => {
    if (history.current.slot !== slotKey) {
      const held = draftRef.current;
      history.current = { slot: slotKey, entries: [{ draft: held, caret: held.text.length }], index: 0, lastAt: Number.NEGATIVE_INFINITY };
    }
    // 外面改过这一格（没发出去的话落回框、另一份框打的字）：先把现在这一份记一格，撤销回得到它。
    const held = history.current;
    if (held.entries[held.index]?.draft !== draftRef.current) {
      const entries = [...held.entries.slice(0, held.index + 1), { draft: draftRef.current, caret: draftRef.current.text.length }];
      history.current = { ...held, entries, index: entries.length - 1, lastAt: Number.NEGATIVE_INFINITY };
    }
    return history.current;
  };
  const record = (next: ChatDraft, at: number, coalesce: boolean) => {
    const held = historyNow();
    const now = Date.now();
    const entries = held.entries.slice(0, held.index + 1);
    if (coalesce && now - held.lastAt < DRAFT_HISTORY_PAUSE_MS && entries.length > 1) entries[entries.length - 1] = { draft: next, caret: at };
    else entries.push({ draft: next, caret: at });
    const kept = entries.length > COMPOSER_HISTORY_LIMIT ? entries.slice(entries.length - COMPOSER_HISTORY_LIMIT) : entries;
    history.current = { slot: held.slot, entries: kept, index: kept.length - 1, lastAt: coalesce ? now : Number.NEGATIVE_INFINITY };
  };
  const forgetHistory = () => {
    history.current = { slot: "", entries: [], index: -1, lastAt: Number.NEGATIVE_INFINITY };
  };
  /** 换上这一份：清单跟着框里的链接（`reconcileContext`），再写进那一格。 */
  const commitDraft = (next: ChatDraft) => {
    const before = draftRef.current;
    reconcileContext(before.mentions, next.mentions);
    draftRef.current = next;
    setDraft(next);
  };
  /** 框里改了一下（打字、选中、整块删）：记一格撤销、换上。`coalesce` 只给连续打字。 */
  const apply = (next: ChatDraft, at: number, coalesce: boolean) => {
    const settled = inheritAdded(draftRef.current.mentions, next.mentions);
    const final = settled === next.mentions ? next : { text: next.text, mentions: settled };
    record(final, at, coalesce);
    commitDraft(final);
  };
  const placeCaret = (at: number) => {
    pendingCaret.current = at;
    lastCaret.current = at;
    setCaret(at);
  };
  /** 撤销（`-1`）/ 重做（`1`）。 */
  const travel = (step: -1 | 1) => {
    const held = historyNow();
    const target = held.index + step;
    if (target < 0 || target >= held.entries.length) return;
    const snap = held.entries[target];
    history.current = { ...held, index: target, lastAt: Number.NEGATIVE_INFINITY };
    commitDraft(snap.draft);
    placeCaret(snap.caret);
  };
  /** 整块删一个链接（链接末尾退格、开头 Delete）。 */
  const removeLink = (link: DraftMention) => {
    const held = draftRef.current;
    apply(
      { text: held.text.slice(0, link.start) + held.text.slice(link.end), mentions: shiftMentions(held.mentions, link.start, link.end, 0) },
      link.start,
      false,
    );
    placeCaret(link.start);
  };
  const pickMention = (candidate: MentionCandidate) => {
    if (mentionSession === null || mention === null || caret === null) return;
    const held = draftRef.current;
    const next = withMention(held.text, mention.start, caret, candidate.label);
    const kept = shiftMentions(held.mentions, mention.start, caret, next.caret - mention.start);
    const link: DraftMention = {
      key: newMentionKey(),
      kind: candidate.kind,
      targetId: candidate.id,
      label: candidate.label,
      start: mention.start,
      end: next.caret,
      entry: candidate.addition,
      ...(candidate.seed === undefined ? {} : { seed: candidate.seed }),
      // 选中前清单里没有它：这一下把它加进去（`reconcileContext` 加），删这个链接时可以跟着拿掉。
      added: !mentionAdded.has(candidate.addition.id),
    };
    apply({ text: next.text, mentions: [...kept, link].sort((a, b) => a.start - b.start) }, next.caret, false);
    placeCaret(next.caret);
  };
  useLayoutEffect(() => {
    const at = pendingCaret.current;
    const node = boxRef.current;
    if (at === null || node === null) return;
    pendingCaret.current = null;
    node.setSelectionRange(at, at);
  }, [draft]);
  /**
   * 这一下送不送得出去。**只此一条**：发送按钮的 `disabled` 和 Enter 读的是同一个
   * 它。两处各写一份迟早会分家——按钮灰着、Enter 还能发，或者反过来。
   *
   * 等写入落定的那一下（`waiting`）也送不出去：连按两下不许变成两条请求（145-FE）。
   */
  // ~~接着哪条对话那个框悬着的时候也送不出去（`deciding`）~~：那个框单 32 拿掉了。
  // 停用着当然也送不出去（`disabledReason`）——**加在这一条上，不另起一道闸**：发送键的
  // `disabled` 和 Enter 读的是同一个 `sendable`，另写一份迟早变成「按钮灰着、回车还能发」。
  // 自动模式跑着（`autoActive`）也送不出去：作者「运行期间不能干预」（作者 10-21），同一条 `sendable` 上加，不另起一道闸。
  // 另一个标签在答这一条（`elsewhere`，作者 11-20「在答时另一边等着」）：同一条 `sendable` 上加。
  const sendable =
    disabledReason === null && !running && !waiting && !autoActive && !elsewhere && text.trim() !== "";
  const submit = () => {
    if (!sendable) return;
    // 发出去的是 trim 过的那一句，链接下标跟着减掉开头去掉的那几格（`mentionsForSend`）。
    const sending = mentionsForSend(text, draftRef.current.mentions);
    /*
      ~~先清框、再 `onSend`~~：那时发送一定成功。现在它可能被拦下（写入没存上，这一句不发），先清框
      的话作者刚打的字就没了——所以**发出去了才清**。没东西可等时 `onSend` 同步交回 `true`，框和从前
      一样当场就空。清框不经过 `reconcileContext`：发出去不是删了链接，清单里那几条照旧留着（同从前）。
    */
    const clear = () => {
      draftRef.current = EMPTY_DRAFT;
      setDraft(EMPTY_DRAFT);
      forgetHistory();
    };
    const result = onSend(sending.text, sending.mentions);
    if (result === true) {
      clear();
      return;
    }
    if (result === false) return;
    void result.then((sent) => {
      if (sent) clear();
    });
  };
  /**
   * 一行起步、长到五行封顶。只在浮动那一支里量：侧边栏那一支是固定 `rows={3}` 的
   * 老样子，作者没提过要动它。
   *
   * `height = "auto"` 那一下不是多余的——不先归零，`scrollHeight` 读回来的是「当前
   * 这个高度装不装得下」，删字的时候框就只涨不缩。
   *
   * jsdom 没有排版，`scrollHeight` 恒为 0，所以下面夹一个一行的下限；不然测试里这
   * 个框会被算成 0 高。
   */
  const boxRef = useRef<HTMLTextAreaElement | null>(null);
  useLayoutEffect(() => {
    const node = boxRef.current;
    if (node === null || !floating) return;
    node.style.height = "auto";
    node.style.height = `${Math.min(
      Math.max(node.scrollHeight, COMPOSER_LINE_HEIGHT),
      COMPOSER_LINE_HEIGHT * COMPOSER_MAX_LINES,
    )}px`;
  }, [text, floating]);
  /**
   * 左上角那颗最小化摆不摆（作者 2026-09-19：「收起两个字改成移动到对话框上的时候，
   * 左上角多一个小小的最小化按钮」）。
   *
   * 只有**浮在正文上那一版**才有：侧栏最底下那个后备盒子没有收起可言（同 `onCollapse`
   * 那一段）。
   */
  const minimizable = floating && onCollapse !== undefined;
  /** 框上面那一块（最多 30vh、在自己里面滚）上下还有没有没露出来的：露不出来的那一头渐隐。 */
  const [upperRef, upperEdges] = useScrollEdges(floating);
  /*
    输入框抽成一个变量，是因为它要出现在**两种壳**里：要那颗按钮时包一层 flex 行（按钮
    在左、框在右），不要时原样摆着。

    **不要时不许多包一层。** 包了的话，框的爹就从这个白盒子变成那层壳，而「两个下拉在不在
    输入框那个盒子里」那条判据取的正是 `textarea.parentElement`——侧栏那一版当场红（真红过）。
  */
  /** 框里有链接：挂镜像（`MentionMirror`）。没有就照旧，框自己画字。 */
  const mirrored = draft.mentions.length > 0;
  /*
    镜像和框是兄弟、**不多包一层**（同下面「不要时不许多包一层」那一段：「两个下拉在不在输入框那个盒子里」那条判据取的是 `textarea.parentElement`）。镜像绝对定位，
    位置照框的 `offsetTop` / `offsetLeft` 量——两个是兄弟，量的参照和镜像自己的定位参照是同一个祖先。
  */
  const mirror = mirrored ? (
    <MentionMirror box={boxRef} text={text} mentions={draft.mentions} compose={compose} dim={autoActive} />
  ) : null;
  const textarea = (
    <textarea
        ref={boxRef}
        aria-label={label}
        value={text}
        onChange={(event) => {
          // 改在哪儿：光标停在改动末尾（`editEndingAt`），认不出退回剥公共头尾（`textChangeSpan`）。链接照它挪（`shiftMentions`）。
          const after = event.target.value;
          const at = event.target.selectionStart;
          const held = draftRef.current;
          const edit = editEndingAt(held.text, after, at);
          const span =
            edit !== null
              ? { start: edit.start, end: edit.end, inserted: edit.text.length }
              : (() => {
                  const found = textChangeSpan(held.text, after);
                  return found === null ? null : { start: found.start, end: found.beforeEnd, inserted: found.afterEnd - found.start };
                })();
          const mentions = span === null ? held.mentions : shiftMentions(held.mentions, span.start, span.end, span.inserted);
          apply({ text: after, mentions }, at, true);
          lastCaret.current = at;
          setCaret(at);
        }}
        onMouseDown={() => {
          lastCaret.current = null;
        }}
        // @ 选单认光标在哪（`mention`）：点、挪光标、选字都会动它。光标、选区落进链接中间就推到一头 / 扩到整块（`snapSelection`）。
        onSelect={(event) => {
          const node = event.currentTarget;
          const links = draftRef.current.mentions;
          if (!composing && links.length > 0) {
            const snapped = snapSelection(links, node.selectionStart, node.selectionEnd, node.selectionStart === node.selectionEnd ? lastCaret.current : null);
            if (snapped.start !== node.selectionStart || snapped.end !== node.selectionEnd) {
              node.setSelectionRange(snapped.start, snapped.end, node.selectionDirection);
            }
          }
          lastCaret.current = node.selectionStart === node.selectionEnd ? node.selectionStart : null;
          setCaret(node.selectionStart);
        }}
        onCompositionStart={(event) => {
          setComposing(true);
          composeStart.current = event.currentTarget.selectionStart;
          setCompose({ start: composeStart.current, length: 0 });
        }}
        onCompositionUpdate={(event) => setCompose({ start: composeStart.current, length: event.data.length })}
        onCompositionEnd={(event) => {
          setComposing(false);
          setCompose(null);
          setCaret(event.currentTarget.selectionStart);
        }}
        aria-activedescendant={mentionOpen && mentionList[mentionActive] !== undefined ? `mention-${mentionList[mentionActive].key}` : undefined}
        readOnly={waiting}
        // 自动模式跑着：框灰掉、点不进去，悬停说怎么停（作者 10-21「运行期间用户不能干预」）。
        disabled={autoActive}
        title={autoActive ? AUTO_RUNNING_TITLE : undefined}
        onKeyDown={(event) => {
          /*
            框自己的撤销 / 重做（⌘Z、⇧⌘Z、Ctrl+Y）和整块删链接（链接末尾退格、开头 Delete）。输入法拼字那一下一律不接；正在等写入、自动模式跑着也不接（框改不了）。
          */
          if (!imeComposing(event) && !waiting && !autoActive) {
            const mod = event.metaKey || event.ctrlKey;
            const key = event.key.toLowerCase();
            if (mod && !event.altKey && key === "z") {
              event.preventDefault();
              travel(event.shiftKey ? 1 : -1);
              return;
            }
            if (event.ctrlKey && !event.metaKey && !event.altKey && key === "y") {
              event.preventDefault();
              travel(1);
              return;
            }
            if ((event.key === "Backspace" || event.key === "Delete") && !mod && !event.altKey) {
              const node = event.currentTarget;
              if (node.selectionStart === node.selectionEnd) {
                const links = draftRef.current.mentions;
                const hit = event.key === "Backspace" ? mentionEndingAt(links, node.selectionStart) : mentionStartingAt(links, node.selectionStart);
                if (hit !== undefined) {
                  event.preventDefault();
                  removeLink(hit);
                  return;
                }
              }
            }
          }
          /*
            @ 选单开着：↑↓ 挪、回车 / Tab 选、Esc 关（字留着）。**输入法拼字那一下一律不接**（同下面发送那一支）：选字的回车、翻候选的方向键是输入法的。
            一个都没搜到时回车照旧是发送。
          */
          if (mention !== null && mentionOpen && !imeComposing(event)) {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              setMentionShut(mention.start);
              return;
            }
            if (mentionList.length > 0 && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : -1;
              setMentionActive((held) => (held + step + mentionList.length) % mentionList.length);
              return;
            }
            const picked = mentionList[mentionActive];
            if (picked !== undefined && ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab")) {
              // ~~亮着的那一行已经加过：这一下什么都不做~~——作者 11-21：已经在清单里的照样能选，只在框里多一个链接。
              event.preventDefault();
              pickMention(picked);
              return;
            }
          }
          if (event.key !== "Enter" || event.shiftKey) return;
          /*
            **输入法正在拼字的那一下不算。** 作者敲「沈砚」按回车是在选候选词，那一
            下当成发送，他每挑一个词就发半截话出去。这一条在中文书稿里躲不掉。~~只认 `isComposing`~~：Safari 选字确认
            那一下只剩 keyCode 229（`ime.ts`）。
          */
          if (imeComposing(event)) return;
          /*
            送不出去的时候（空框、正在回答）也 `preventDefault`：Enter 从此**一律
            不换行**，换行只有 Shift+Enter 一条路。少一个「有时候回车会插一行、有时
            候会发出去」的分岔。
          */
          event.preventDefault();
          submit();
        }}
        rows={floating ? 1 : 3}
        // 开着「自动模式」：占位换成那一句（作者 10-21）；可访问名不变（`label`）。
        // 提示后面接一句 @ 的用法（作者 11-14 批 · F，`MENTION_HINT`）；没有会话（单挂这个框的测试）就没有 @ 可用，不说。
        placeholder={
          autoOn || autoActive
            ? AUTO_PLACEHOLDER
            : mentionSession === null
              ? (placeholder ?? `${label}…`)
              : `${(placeholder ?? `${label}…`).replace(/…$/, "")}${MENTION_HINT}`
        }
        // 框里有链接：字由底下那一层镜像画（`MentionMirror`），框自己的字透明、光标照旧看得见，压在镜像上面（`relative`）。字色两样只挂一样（同一属性两个类谁赢看
        // 样式表里的先后，不看这里的先后）。
        className={`w-full resize-none bg-transparent text-[13px] leading-5 outline-none disabled:cursor-not-allowed disabled:opacity-50 ${
          mirrored ? "relative text-transparent caret-(color:--c-3f4844)" : "text-(color:--c-3f4844)"
        }${floating ? " shrink-0 overflow-y-auto" : ""}`}
      />
  );
  const box = (
    <>
      {mirror}
      {textarea}
    </>
  );

  return (
    <div
      // 输入框那个白框（e2e tabs2-fixups「D」量它和上面那一条接没接上）。
      data-composer-box=""
      className={
        floating
          ? // 浮在正文下沿的那颗白胶囊（作者：「就像 codex 那样」）。大圆角 + 一圈
            // 浅描边 + 一层影子，好让它从底下滚过去的正文上浮起来。
            //
            // `pointer-events-auto` 在这里而不在挂点上：挂点那一层是整条透明的横
            // 带（见 `VariantAWrite` 里那段注释），它要让点击穿过去落到正文上，
            // 只有这颗胶囊自己要接点击。
            //
            // 作者 11-14（单子 order-collab-layout-abcf · A）：挪进协作栏最底下、不再浮在正文上——白胶囊、圆角、描边、里面每一样照旧，
            // ~~`shadow-[0_10px_28px_rgba(73,58,43,0.14)]`~~ 那层浮起来的影子拿掉（底下没有东西从它下面滚过去了），同原型。
            // 左右内边距 ~~`px-4`~~ `px-3`：400 宽的协作栏里底下那一排（模式 · 模型 · 思考深度 · 发送）差 5px 放不进一行（量过：346 > 341），收 4px × 2。
            // 可缩的 flex 列（CONTROL 11-15 整门槛 @0171895）：矮窗口里协作栏那一截缩的时候，只缩框上面那一块（`min-h-0 shrink`），框和底下那一排 `shrink-0`。
            // 上面那一条（`ProposalBar`）画着时接上它（作者 11-16「提议x条和live mode合并到一个区域内，不要分割线」，order-tabs2-fixups ③D）：上边直角、没有上边框，
            // 那一条的下边就是这个框的上边（`CollabDock` 那一截的 `data-bar-joined`，`group/dock`）。
            "group pointer-events-auto relative flex min-h-0 flex-col rounded-[26px] border border-(color:--c-e4ddd3) bg-white px-3 py-3 group-data-[bar-joined]/dock:rounded-t-none group-data-[bar-joined]/dock:border-t-0"
          : "rounded-xl border border-(color:--c-d8cfc4) bg-white p-2"
      }
    >
      {/*
        引用条（作者 2026-09-12）。形状照作者配的那张图：**白盒子里面、输入框上面**一条浅灰底，
        `↳` 打头，后面是引号括起来的那段字，单行、过长省略；右边一个 ×。126 定下的底栏（两个
        下拉 + ↑ 整条靠右）一个零件没动——这一条在输入框上面，不在底栏里。

        - 点这一条（× 以外）：正文滚到那一处，不改选区、不改光标（`onQuoteReveal`）。
        - ×：引用条收起，正文选区一起取消（`onQuoteDismiss`）。
        - **发送不清它**：它跟着正文当前的选区走，只有 × 或者选区变了才变。

        `quote.trim()` 为空就整条不挂——和清单那一格（`renderEntry` 只在 `text.trim()` 有字时
        才印 `选区：…`）是同一个条件，所以「屏幕上没有引用条」和「请求体里没有那一行」一起成立。
      */}
      {/*
        框上面那一块（还没存上那一句、停用告示、上下文标签、引用条）包一层：挪进协作栏以后（作者 11-14（单子 order-collab-layout-abcf · A））它们和对话、目录分同一栏的高度，
        窗口矮又没配模型时能高到把对话、目录挤得只剩一两行。所以在协作栏里那一种（`floating`）最多 30vh、超出的在这一层里滚。框和底下那一排
        不在这一层里：一直看得见，底下那一排弹出来的模式菜单、子菜单也不被这一层裁（~~整截输入框最多 55%、`overflow-y-auto`~~，gate-1 红过）。

        ~~最多 22vh~~（CONTROL 11-15 看截图：1440×900 带停用告示时第三行标签只露半截、压在输入框提示字上）：量过，样书停用告示 126 + 三行标签 72 + 两道
        8px 是 214px，22vh 在 900 高时 198、800 高时 176，各裁掉 16 / 38px（AB 报告说的「刚好放得下」是没量）。放到 30vh（900 高 270、800 高 240）。再矮、
        或者多了引用条 / 长度提醒还放不下时，露不出来的那一头渐隐（`useScrollEdges`；底下还有 → 底边渐隐，滚过 → 顶边渐隐），不留一刀切的半行。
      */}
      <div
        ref={upperRef}
        data-composer-upper=""
        data-overflow-top={floating && upperEdges.top ? "" : undefined}
        data-overflow-bottom={floating && upperEdges.bottom ? "" : undefined}
        style={floating ? edgeFadeStyle(upperEdges) : undefined}
        className={floating ? "max-h-[30vh] min-h-0 shrink overflow-y-auto" : undefined}
      >
      {notice}
      {/*
        停用着那一张，**画在这条栏自己里面**（作者 2026-09-21）：那句话、那颗「前往设置」
        和框、发送键在同一个盒子里，所以「为什么按不下去」和「按不下去的那颗」在同一眼里。

        摆在引用条上面、输入框上面：这一张说的是「整条现在用不了」，比「这一句引了哪一段」
        更靠前。两个下拉不在这里另摆一份——它们本来就在下面那一排（`AgentPicker variant="inline"`），
        而停用态恰恰是最需要它们的时候。
      */}
      {disabledReason !== null && (
        <div className="mb-2 flex flex-col gap-2">
          <Notice title={COLLAB_DISABLED_TITLE}>{disabledReason}</Notice>
          {onOpenSettings !== undefined && <SettingsLink onClick={onOpenSettings} />}
        </div>
      )}
      {/* 另一个标签在答这一条（作者 11-20）：同停用那一张，画在这条栏自己里面——「为什么按不下去」和「按不下去的那颗」在同一眼里。 */}
      {elsewhere && disabledReason === null && (
        <div data-answered-elsewhere="" className="mb-2">
          <Notice title={ANSWERED_ELSEWHERE_TITLE}>{ANSWERED_ELSEWHERE_TEXT}</Notice>
        </div>
      )}
      {/* 上下文那一排标签（作者 11-14 · B）：框里最上面一样东西、引用条上面——说的是「这一轮带着什么」，比「这一句引了哪一段」更靠前。 */}
      {contextChips}
      {quote.trim() !== "" && (
        <div
          role="group"
          aria-label="引用"
          className="mb-2 flex items-center gap-2 rounded-xl bg-(color:--c-f2efea) px-3 py-1.5 text-[13px] leading-5 text-(color:--c-6f665e)"
        >
          {onQuoteReveal === undefined ? (
            <span className="flex min-w-0 flex-1 items-center gap-2">
              <Glyph name="quote" className="shrink-0 text-(color:--c-a0958a)" />
              <span data-quote-text className="min-w-0 flex-1 truncate">“{quote}”</span>
            </span>
          ) : (
            <button
              type="button"
              onClick={onQuoteReveal}
              title="滚到正文里这一处"
              className="flex min-w-0 flex-1 items-center gap-2 text-left transition hover:text-(color:--c-3f4844)"
            >
              <Glyph name="quote" className="shrink-0 text-(color:--c-a0958a)" />
              <span data-quote-text className="min-w-0 flex-1 truncate">“{quote}”</span>
            </button>
          )}
          <button
            type="button"
            aria-label="取消引用"
            onClick={onQuoteDismiss}
            className="grid h-5 w-5 shrink-0 place-items-center rounded text-(color:--c-a0958a) transition hover:bg-white hover:text-(color:--c-5c554e)"
          >
            <Glyph name="close" />
          </button>
        </div>
      )}
      </div>
      {/*
        最小化那一颗摆在**输入框左边**，也就是这个白盒子的左上角（作者 2026-09-19）。

        为什么不是绝对定位吊在角上：这颗盒子浮在正文上，`px-4 py-3` 那点内边距里塞不下一颗
        20px 的钮——绝对定位过去就压在第一行字上。排进同一行、`items-start` 顶对齐，盒子长高
        （多行、挂了引用条）时它照旧贴着左上角，而且**一个像素的高度都不多占**。

        `aria-label` 仍是「收起协作栏」：读屏的人和现有判据都认这个词，换成「最小化」等于把
        那些一起改掉，而它做的事一个字没变。
      */}
      {/*
        收起那一颗：**浮在这颗白胶囊边缘的左上角，平时不显示，hover 到胶囊上才出现**
        （作者 2026-09-19：「左上角的最小化按钮可以改成 x，并且有小圆圈气泡，浮动在对话框
        边缘左上角，而且只有 hover 在对话框的时候才出现」）。

        ~~上一版排在输入框那一行的最前面，记号是「−」。~~ 那时不用绝对定位的理由是「内边距
        里塞不下，会压在第一行字上」——现在它浮在**边缘外侧**（`-left-2 -top-2`，也就是胶囊
        左上角往外 8px），压不着里面的字。外面那条挂点留着 `px-14` 的横向余量，祖先链上也没有
        `overflow-hidden`，所以不会被裁掉（`CollabDock.tsx` 那一段）。

        **藏的是透明度，不是把它从 DOM 里拿掉**：只在 hover 时渲染的话，用键盘的人永远够不到它
        ——它连 Tab 都停不上去。所以它一直在，`opacity-0` 让它平时看不见，三种情形下现身：
        hover 到胶囊上（`group-hover`）、胶囊里任何东西拿到焦点（`group-focus-within`）、
        它自己拿到焦点（`focus`）。最后那一条是键盘唯一的入口。

        `aria-label` 仍是「收起协作栏」：读屏的人和现有判据都认这个词，而它做的事一个字没变。
      */}
      {minimizable && (
        <button
          type="button"
          onClick={onCollapse}
          aria-label="收起协作栏"
          title="收起协作栏"
          className="absolute -left-2 -top-2 z-10 grid h-6 w-6 place-items-center rounded-full border border-(color:--c-e4ddd3) bg-white text-[12px] text-(color:--c-8a7f75) opacity-0 shadow-[0_2px_8px_var(--c-r73-58-43-0_18)] transition-opacity hover:text-(color:--c-3f4844) focus:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100"
        >
          <Glyph name="close" />
        </button>
      )}
      {/*
        ~~停在对话目录上：框正上方、胶囊里面一行「＋ 在这里发，会开一条新对话」（单 32，作者 11-10「停在目录上时，下面输入框写清」；停用着不说）~~——
        作者 11-14（看完左侧导航原型）：「+在这里发，会开一条新对话 这行小字去掉。」只拿掉这一行字：停在目录上发照旧新开一条对话（`CollabTab` 的接续规则，没动）。
      */}
      {mention !== null && mentionOpen && (
        <MentionMenu
          query={mention.query}
          candidates={mentionList}
          active={mentionActive}
          added={mentionAdded}
          onPick={pickMention}
          onHover={setMentionActive}
        />
      )}
      {box}
      {/*
        底栏：~~**左边两个下拉，右边发送。**~~ 作者实测第四波说「模型和思维强度可以整合到
        文本框底栏上方…但是不需要这么复杂」——所以这里只是把那两格挪进这个白盒子，
        没有加图标条、没有加折叠面板。

        **2026-09-11 作者改了摆位**：「底栏的模型和思考设置显示在右下角而非左下角，发送
        按钮改为 发送 (向上箭头）icon。」读成**整条靠右**：`[模型▾][思考▾][↑]`，左边空
        着，发送在最右。（这是调度端的读法，已在报告里写明给作者；作者另有意思再改。）

        `<AgentPicker variant="inline" />` 是**同一个组件**换了个摆法，不是复制出来的
        第二份：那两格背后有六条必须做对的规矩（列 `models` 不列 `availableModels`、
        发 `qualified` 不切字符串、读 `store.ts` 那一份、两个字段一起发、`null` 不写
        `"none"`、用不了时不替作者换），复制一份出来第二天就会有一份跟不上。

        ~~`justify-between` 让两边各占一头；`flex-wrap` + 发送按钮的 `ml-auto` 是为了
        侧栏窄的时候：那时下拉换到上一行，发送按钮仍旧靠右，不会跑到左边去。~~ 现在整条
        `justify-end`，发送按钮不再需要 `ml-auto` 把自己顶到右边——它本来就排在最后一个。
        `flex-wrap` 留着，理由换了一半：侧栏窄的时候下拉照旧能折到上一行；折下来的那一行
        同样靠右，所以发送按钮不管落在哪一行都在右边，不会跑到左边去。

        2026-09-10 搬到正文底栏之后**这一整条一个零件都没换**：同一个 `AgentPicker`、
        同一颗发送按钮，只有上面那颗胶囊宽了、盒子的圆角大了。作者要的是位置。
      */}
      {/*
        自动模式（作者 10-21）起这一条分两格：左边「自动模式」那一组，右边原来那一整条（两个下拉、全局锁定、发送）。外层 `flex-wrap-reverse`：
        放得下就一行（左边开关、右边那一条）；放不下（协作栏换到中间那一列、侧栏那么窄）时右边那一条整条挪到上一行，开关留在最底下那一行的最左——
        仍是左下角，右边那一条也不被挤得自己折行（两个下拉照旧一行，`pane-swap.spec.ts` 量的那一件）。
      */}
      <div data-composer-foot="" className={`flex shrink-0 flex-wrap-reverse items-center gap-2 ${floating ? "mt-2" : "mt-1"}`}>
        {/*
          三个模式那个下拉（作者 10-26；单子 order-fe-ai-modes 第 1 条）：**左下角**（右下角是模型、思考设置和发送，作者 09-11 定的，不动）——`mr-auto`
          把这一组顶到最左。~~「自动模式」那颗开关~~（作者 10-21）在这个位置；~~右边「只读锁定」那颗按钮~~也并进来。选「全自动模式」时旁边照旧一个小框
          「最大步数」：空着不限，只收正整数（`cleanMaxSteps`）。跑着时下拉和框都灰掉（停在发送键那个位置）。
        */}
        {onChooseMode !== undefined && (
          <div data-auto-mode-group="" className="mr-auto flex shrink-0 items-center gap-1.5">
            <ModeMenu
              value={autoOn || autoActive ? "auto" : aiMode.mode}
              editMode={aiMode.editMode}
              disabled={autoActive}
              disabledTitle={AUTO_RUNNING_TITLE}
              onChoose={onChooseMode}
            />
            {(autoOn || autoActive) && (
              <label className="inline-flex items-center gap-1 text-[12px] text-(color:--c-8d8277)">
                <span>{MAX_STEPS_LABEL}</span>
                <input
                  type="text"
                  inputMode="numeric"
                  aria-label={MAX_STEPS_LABEL}
                  placeholder={MAX_STEPS_PLACEHOLDER}
                  value={maxStepsText}
                  disabled={autoActive}
                  title={autoActive ? AUTO_RUNNING_TITLE : "空着就是不限"}
                  onChange={(event) => onMaxStepsText?.(event.target.value)}
                  className="w-10 rounded-md border border-(color:--c-e4ddd3) bg-white px-1.5 py-0.5 text-center text-[12px] text-(color:--c-3f4844) outline-none placeholder:text-(color:--c-b3a89c) focus:border-auto-edge disabled:cursor-not-allowed disabled:opacity-50"
                />
              </label>
            )}
          </div>
        )}
        {/*
          右边那一条（模型 · 思考深度 · 发送）按**剩下的宽度**排（`flex-1`，起点 0），不按自己的内容宽：~~`flex-auto`（起点 = 内容宽，模型名长了整条挪到上一行）~~
          ——作者 11-15（exp EXP-BATCH30 · 协作1）「400 宽、配了模型时底下那一排必须一行」。模型那一格在里面缩、截成「…」（`AgentPicker` 的 `inline`）。
          下限 152px = 思考深度 56 + 发送 32 + 两道 `gap-2` 16 + 模型至少 48：窄到连这都放不下（协作栏拖到最窄、换到中间那一列之类）才照旧整条挪到上一行。
        */}
        <div className="flex min-w-[152px] flex-1 flex-nowrap items-center justify-end gap-2">
          {/*
            ~~「收起」那颗文字按钮本来在这一排最左（`mr-auto`）。~~ **2026-09-19 作者挪走了**
            （「收起两个字改成移动到对话框上的时候，左上角多一个小小的最小化按钮」）——现在它
            在这个白盒子的左上角，和输入框排在同一行的最前面。这一排从此只剩右边那三样。
          */}
          <AgentPicker variant="inline" />
          {/* ~~全局锁定（只读模式）那颗按钮~~（作者 10-21）：10-26 起是三个模式里的只读锁定那一档，在左下角那个下拉里。 */}
          {((running && !waiting) || autoActive) && onStop !== undefined ? (
            /*
              **一轮在跑时，这一颗是「停止回复」**（作者 2026-10-15：「发送消息后，发送栏的按钮变成停止，实装回答中停止功能，可以停止回复」）：
              同一个位置、同一个圆钮，记号换成实心方块（`Glyph` 的 `stop`），按得下去。下面那一段写的「正在回答时记号不换，只让它慢慢闪……
              印一个停止键等于许一个做不到的诺」——那时确实停不下来；现在停得下来，这颗就是停止键。框里照旧能打字，打的字留着，停了或者
              跑完再发（`sendable` 那一条照旧把 `running` 算在里面）。
            */
            <button
              type="button"
              onClick={onStop}
              aria-label="停止回复"
              title="停止回复"
              data-stop-reply=""
              className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-(color:--c-172c2a) text-[13px] text-(color:--c-f6e7b0)"
            >
              <Glyph name="stop" />
            </button>
          ) : (
          <>
          {/*
            **看得见的只剩一个 ↑，可访问名一个字没变。** 平时叫「发送」、正在回答时叫
            「正在回答…」——全仓十来条测试和读屏的人都靠这个名字找它，所以名字挪到
            `aria-label` 上，`Glyph` 自己是 `aria-hidden` 的（`ui.tsx`），名字只能从这里来。

            ~~正在回答时**记号不换，只让它慢慢闪**（`animate-pulse`）。不换成「■」一类：那是
            「停下」的形状，而这里没有停下这回事，按钮在那时是 `disabled` 的——印一个停止
            键等于许一个做不到的诺。~~——作者 2026-10-15 要了停止：正在回答时这一颗换成上面那颗「停止回复」。这一支的「正在回答…」只剩没接
            `onStop` 的那种挂法（照旧灰着、慢慢闪）。光靠 `disabled:opacity-40` 淡掉也不够：那和「框里没字、发不出去」长得一模一样，而从前
            那两种状态是靠「发送 / 正在回答…」两个字分开的。闪的那一下把这层分别补回来。
          */}
          <button
            type="button"
            onClick={submit}
            disabled={!sendable}
            // 等写入落定的那一下叫「正在保存…」（145-FE）：有待写入时按下去，屏幕上得有反应，
            // 而这一下按钮是灰的——不说一声，作者会以为没按上、再按一次。
            aria-label={waiting ? "正在保存…" : running ? "正在回答…" : "发送"}
            title={waiting ? "正在保存…" : undefined}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-(color:--c-172c2a) text-[15px] text-(color:--c-f6e7b0) disabled:opacity-40"
          >
            <Glyph name="send" className={running || waiting ? "animate-pulse" : ""} />
          </button>
          </>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * 停用那张告示的抬头。**只有这一份**：底栏那一条和没有挂点时的后备各画一张，
 * 两处写两遍的话，改一处就有两句不一样的「暂时停用」。
 */
export const COLLAB_DISABLED_TITLE = "对话暂时停用";
/** 同一条对话开了两份、另一个标签正在回答（作者 11-20「能开两份，在答时另一边等着」）：这一份框上那一张。 */
export const ANSWERED_ELSEWHERE_TITLE = "正在另一个标签里回答";
export const ANSWERED_ELSEWHERE_TEXT = "答完后这里会自动显示完整回答，到时再发送。";

/**
 * 「前往设置」（~~去设置里配~~，单 COPYSET 11-25：同「窗口太小」那一句那颗的叫法）。停用态里通向作者**点进来的那个目的**的唯一一条路，所以它跟着告示走
 * ——底栏那一条和后备那一支用的是同一颗，样子和字一次都不许分家。
 */
function SettingsLink({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="self-start rounded-lg border border-(color:--c-d8cfc4) bg-white px-3 py-1.5 text-[12px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec)"
    >
      前往设置
    </button>
  );
}

/** 一句话的告示框。只读视图也用它，省得同一个盒子拼两遍。 */
export function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-xl border border-(color:--c-e1d8ce) bg-(color:--c-f7f4ef) px-3 py-2.5">
      <p className="text-[13px] font-medium text-(color:--c-3f4844)">{title}</p>
      <p className="mt-1 text-[12px] leading-5 text-(color:--c-81766d)">{children}</p>
    </div>
  );
}

/**
 * 换档那一行（三个模式，作者 10-26；单子 order-fe-ai-modes 第 5 条）：两轮之间一行小字「从「允许修改·复核」换到「允许修改·连贯」」。不抢眼：比气泡上的字
 * 小一号、淡一点，左右两条细线，不占一张卡。
 */
function ModeChangeLine({ change }: { change: ModeChange }) {
  return <ChangeLine text={modeChangeText(change)} attrs={{ "data-mode-change": `${change.from}>${change.to}` }} />;
}

/**
 * 换模型、换思维链强度那一行（作者 10-27：「切换模型，切换思维链强度的时候，也要加这种分隔符」；单子 order-fe-model-change-line）：「模型从「A」换到「B」」
 * 「思维链强度从「mid」换到「high」」，两样都换一行。按相邻两轮作者选的比（`modelChanges.ts`）。画法同换档那一行（`ChangeLine`）。
 */
function ModelChangeLine({ text }: { text: string }) {
  return <ChangeLine text={text} attrs={{ "data-model-change": "" }} />;
}

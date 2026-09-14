import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { AssistantRuntimeProvider, type ThreadMessage } from "@assistant-ui/react";
import { useAgUiRuntime } from "@assistant-ui/react-ag-ui";
import { AgentPicker } from "../settings/AgentPicker";
import { useComposerSlot } from "./composerSlot";
import { LeaveBlockedNotice } from "../packages/LeaveNotice";
import { SettingsModal } from "../settings/SettingsModal";
import { useModelSettings } from "../settings/store";
import { DISCLOSURE_MARK, Glyph } from "../ui";
import type { ChatFailure } from "./errors";
import { type AgentFocus } from "./focus";
import { Markdown } from "./markdown";
import {
  buildRounds,
  mergeRounds,
  type Round,
  type RoundSegment,
  type StoredThread,
  type ToolTrace,
} from "./rounds";
import { toolDisplayName } from "./toolNames";
import {
  basisLines,
  toolSummary,
  type LookupBeatTitle,
  type LookupCardLabel,
  type LookupChapterName,
  type LookupPlanNodeDescendantCount,
  type LookupTimePointTitle,
} from "./toolSummary";
import {
  AGENT_CHAT_URL,
  loadStoredThread,
  makeChatFetch,
  NavelStarAgent,
  probeModel,
  type ModelProbe,
  type RunParams,
} from "./transport";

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
 * 别处拟好、等着送进这条脉络的一句话。眼下只有「让 agent 按新原文重出」会拟。
 *
 * - `threadId`：这句话是**对着哪根脉络**拟的。它里面带着「现在是：<那一段原文>」，
 *   发进另一章的脉络就是答非所问，所以对不上的时候这一格不收（见 `PinnedThread`）。
 * - `id`：一次「要」的身份。消费只认它，**不认文本**——同一处再点一次重出，作者要
 *   的就是再来一版，按文本去重会把第二次当成重复。
 */
export type PendingAsk = { id: number; threadId: string; text: string };

export type CollabThreadProps = {
  /** `null` 表示还没有落在任何一章上——没有焦点就没有脉络。 */
  focus: AgentFocus | null;
  /**
   * 这一格跑的是哪一条对话——**由外面给**，不在这里从焦点算。
   *
   * 一章可以有好几条之后（作者 2026-09-12：「一章可有多条，手动开新的」），「哪一条」不
   * 再是焦点的纯函数，唯一的来源是会话上那枚钉子（`agent/activeThread.ts`）。`null` = 这
   * 一章接着哪一条还在认（目录还没读回来）：这一格等着，不先拿旧形状顶上——先顶上再换，
   * 作者在那一瞬间发出去的那句就进了错的那一条。
   */
  threadId: string | null;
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
  onConversationState?: (state: { running: boolean; roundCount: number }) => void;
  /** 本轮要送出的清单原文（`renderContextList()` 的结果）。 */
  contextText: string;
  /** 已经确认还活着的时间点 id；「初始」是 `null`。 */
  nowTimeId: string | null;
  /**
   * 工具摘要里的 `{章节名}` —— 拿 `chapter_id` 到**已加载的作品树**里换。
   *
   * 由外面传进来而不是在这一层查：这一格不该知道作品树长什么样。
   *
   * 传进来的函数**建议**用 `useCallback` 包一层，但理由**不是**「不包就会重挂」：
   * `PinnedThread` 的 `key` 只有 `threadId`（`:82`），runtime 那个 memo 也只依赖
   * `threadId`；这个回调不在任何依赖数组里，只是一路传到 `ToolLine` 被调用。换个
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
  renderProposedItem?: (itemId: string) => ReactNode;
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
   * 输入框上方那条引用印什么（作者 2026-09-12：「当用户点击文本位置、或选择文本后，下方输入框
   * 上方应有小引用部分显示已经引用的文本段落」）。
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
};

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
      <p className="text-[12px] leading-5 text-[#a0958a]">正在认这一章接着哪一条对话…</p>
    );
  }
  // ~~焦点变了就是另一条脉络：连 runtime 一起换掉，本次会话攒下的那些轮不会跟着
  // 漂到新脉络上。`key` 承担的正是这件事。~~ 2026-09-12 起「哪一条」不再从焦点算
  // （一章可以有好几条）：换了一条对话——换章、「＋ 新对话」、「接着这条说」——就连
  // runtime 一起换掉，本次攒下的那些轮不会跟着漂到别的对话上。`key` 承担的仍是这件事，
  // 认的是外面给的 `threadId`。
  return (
    <PinnedThread
      key={props.threadId}
      {...props}
      focus={props.focus}
      threadId={props.threadId}
    />
  );
}

function PinnedThread({
  focus,
  contextText,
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
  onCollabActivity,
  renderProposedItem,
  transcriptHidden = false,
  transcriptMounted = true,
  onComposerSend,
  onConversationState,
  quote = "",
  onQuoteDismiss,
  onQuoteReveal,
  threadId,
}: CollabThreadProps & { focus: AgentFocus; threadId: string }) {
  const [failure, setFailure] = useState<ChatFailure | null>(null);
  const [probe, setProbe] = useState<ModelProbe | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [stored, setStored] = useState<StoredThread | null>(null);
  /**
   * 输入框里的字。**提到这一层来管**（从前在 `Composer` 里）：写入没存上、这一句先不发的时候，别处
   * 拟好的那句话（`pendingAsk`）也要落回框里，不许丢——那只有拿着框的这一层做得到。
   */
  const [draft, setDraft] = useState("");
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
    return () => {
      alive.current = false;
    };
  }, []);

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
  const params = useRef<RunParams>({ threadId, focus, nowTimeId, contextText });
  params.current.threadId = threadId;
  params.current.focus = focus;
  params.current.nowTimeId = nowTimeId;
  params.current.contextText = contextText;

  const agent = useMemo(
    () =>
      new NavelStarAgent({
        url: AGENT_CHAT_URL,
        threadId,
        params: params.current,
        fetch: makeChatFetch(setFailure),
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
        (current) =>
          current ?? {
            kind: "other",
            message: `这一轮没有说完：${error.message}`,
            remedy: "再问一次；一直这样就先看看后端还在不在。",
            disablesChat: false,
          },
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

  useEffect(() => {
    let alive = true;
    void loadStoredThread(threadId).then((result) => {
      if (alive) setStored(result);
    });
    return () => {
      alive = false;
    };
  }, [threadId]);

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
  }, [threadId, modelSettings]);

  const [messages, setMessages] = useState<readonly ThreadMessage[]>([]);
  const [running, setRunning] = useState(false);
  useEffect(() => {
    const read = () => {
      const state = runtime.thread.getState();
      setMessages(state.messages);
      setRunning(state.isRunning);
    };
    read();
    return runtime.thread.subscribe(read);
  }, [runtime]);

  /** 第 n 次发送送出的清单原文，按发送顺序——`buildRounds` 按位置配回每一轮。 */
  const sentContexts = useRef<string[]>([]);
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
    (text: string): boolean | Promise<boolean> => {
      if (waitingRef.current) return false;
      const deliver = () => {
        setBlocked(false);
        sentContexts.current = [...sentContexts.current, params.current.contextText];
        setContextRevision((value) => value + 1);
        setFailure(null);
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
            setBlocked(true);
            return false;
          }
          return deliver();
        });
    },
    [onFlushWrites, runtime],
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
   * （`VariantA` 的 `Workbench` 那个三元）——于是作者在故事计划页或世界观页点「让
   * agent 按新原文重出」，创作页这一段**是带着 `pendingAsk` 挂载起来的**，正正好就是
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
      const result = send(ask.text);
      onPendingAskSent?.();
      // 没发出去（写入没存上，或者正卡在上一次的等待里）：这句话落回输入框，不许丢。上层那一份已经
      // 清掉了（上一行），框就是它唯一还在的地方。框里本来有字就接在后面，不盖掉作者自己打的。
      void Promise.resolve(result).then((sent) => {
        if (sent || !alive.current) return;
        setDraft((current) => (current.trim() === "" ? ask.text : `${current}\n${ask.text}`));
      });
    }, 0);
    return () => clearTimeout(timer);
  }, [pendingAsk, threadId, send, onPendingAskSent]);

  const liveRounds = useMemo(
    () => buildRounds(messages, sentContexts.current),
    // `sentContexts` 是 ref，改了不会触发重算，所以把发送次数一起列进来。
    [messages, contextRevision],
  );
  const storedRounds: readonly Round[] = stored?.kind === "ok" ? stored.rounds : [];
  const rounds = mergeRounds(storedRounds, liveRounds);
  // 报给上层：回答中、说过几轮。见 `onConversationState`。
  const roundCount = rounds.length;
  useEffect(() => {
    onConversationState?.({ running, roundCount });
  }, [running, roundCount, onConversationState]);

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

  const disabling = failure?.disablesChat === true ? failure : null;
  // 探测的两种「模型的事」都停这一格：没配（`not_configured`）和配了但这本书那个
  // 本机没启用（`unavailable`）。两者的 message 不同，停用的动作相同。
  const probeMessage =
    probe?.kind === "not_configured" || probe?.kind === "unavailable" ? probe.message : null;
  const disabledMessage = disabling?.message ?? probeMessage;

  /** 正文那一列给输入框留的位置。`null` 就是这一页没有，照旧画在原地。 */
  const composerSlot = useComposerSlot();
  /**
   * 输入框那一条路：发，再告诉上层「是从输入框发的」（见 `onComposerSend`）。输入框的两种
   * 摆法——portal 到正文底栏、画在侧栏原地——用的是这同一个，所以三页是一条规矩。
   */
  const sendFromComposer = (text: string): boolean | Promise<boolean> => {
    const result = send(text);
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
  const composerProps = { text: draft, onTextChange: setDraft, waiting, notice: unsavedNotice };

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      {/* `data-testid`：「不重挂」那条守卫（`modelHotRefresh.test.tsx`）比的是这个节点的引用——换
          `key` 重挂会换掉它，重渲染不会。从前比的是横幅上那个写着章名的 `<span>`，横幅 2026-09-14
          删了，改认这一层：停用、能说话两支都在它里面。 */}
      <div data-testid="collab-thread" className="flex min-h-0 flex-col gap-3">
        {/*
          对话那一片。摊开「历史」时藏起来（`transcriptHidden`），下面的输入框和停用那
          一支都不在这一片里——见 `transcriptHidden` 头上那一段。
        */}
        {transcriptMounted && (
          <div hidden={transcriptHidden} className="flex min-h-0 flex-col gap-3">
            {/* ~~`FocusBanner`：「本条脉络钉在：X」~~ 作者 2026-09-14 点名删掉整个圆角框。它上面
                没有别的功能（没有解钉按钮），而它说的永远是光标所在那一章——`activeThreadFor`
                只认章 id 对得上的那枚钉子——正文抬头上已经写着同一章。 */}
            <StoredNotice stored={stored} storedCount={storedRounds.length} />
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
                <p className="text-[13px] leading-5 text-[#a0958a]">当前无协作记录</p>
              )}
            <div className="space-y-3">
              {rounds.map((round) => (
                <RoundCard
                  key={round.id}
                  round={round}
                  nowTimeId={nowTimeId}
                  lookupChapterName={lookupChapterName}
                  lookupTimePointTitle={lookupTimePointTitle}
                  lookupCardLabel={lookupCardLabel}
                  lookupBeatTitle={lookupBeatTitle}
                  lookupPlanNodeDescendantCount={lookupPlanNodeDescendantCount}
                  renderProposedItem={renderProposedItem}
                />
              ))}
            </div>
            {failure !== null && failure.disablesChat === false && (
              <FailureNote failure={failure} />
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
        {disabledMessage === null ? (
          /*
            **能说话那一支搬去了正文底栏，停用那一支没有跟着走。**

            作者 2026-09-10：「把这个改成在正文底栏浮动吧，就像 codex 那样」。挂点
            由正文那一列递过来（`agent/composerSlot.tsx`）：递到了就 `createPortal`
            画过去，没递到（故事计划页、世界观页，以及单独挂这一格的那些测试）就
            照旧画在这里。**判断落在「有没有挂点」上，不落在「现在是哪一页」上**
            ——这一格自己不知道也不该知道它挂在哪一页上。

            `createPortal` 换的只是 DOM 位置：React 那棵树上它仍旧是这里的孩子，
            所以 `send`、`running`、上面那个 `AssistantRuntimeProvider`、
            `AgentPicker` 读的设置，一样都不用动。

            停用那一支留在原地是有意的，不是漏了：它根本没有输入框，搬过去等于把
            「对话暂时停用」那张告示和「去设置里配」那颗按钮从侧边栏搬到正文下沿，
            而那两样是这一格身体的一部分（同一族守卫见
            `agent/modelHotRefresh.test.tsx` 第四波 B）。
          */
          composerSlot === null ? (
            /*
              没有挂点（故事计划页、世界观页）：引用条照样挂——选区跨页还在，这一轮照样把它送
              出去，屏幕上就得印出来——但**不接 `onQuoteReveal`**：这一页没有正文可滚，引用那一格
              画成一行字，不是按钮。× 照旧能取消。判断落在「有没有挂点」上，同上面那段。
            */
            <Composer
              {...composerProps}
              onSend={sendFromComposer}
              running={running}
              quote={quote}
              onQuoteDismiss={onQuoteDismiss}
            />
          ) : (
            createPortal(
              <Composer
                {...composerProps}
                onSend={sendFromComposer}
                running={running}
                floating
                quote={quote}
                onQuoteDismiss={onQuoteDismiss}
                onQuoteReveal={onQuoteReveal}
              />,
              composerSlot,
            )
          )
        ) : (
          <>
            <Notice title="对话暂时停用">{disabledMessage}</Notice>
            {/*
              入口是**增量**：它在 `Notice` 外面，不包着那句话，也不替换那句话。
              把它删掉，停用态该说的话、该藏的输入框一个都不变——所以老那条
              「没配模型时优雅停用」不会因为这个按钮的存废而红。
            */}
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="self-start rounded-lg border border-[#d8cfc4] bg-white px-3 py-1.5 text-[12px] text-[#5c554e] transition hover:bg-[#f7f3ec]"
            >
              去设置里配
            </button>
            <AgentPicker />
          </>
        )}
        {settingsOpen && (
          // 直接落在「模型」那一类：从「对话停用」点进来的人要找的就是它，
          // 让他再在左侧挑一次分类等于把刚给的路又收回去一半。
          <SettingsModal initialCategory="model" onClose={() => setSettingsOpen(false)} />
        )}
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
function StoredNotice({
  stored,
  storedCount,
}: {
  stored: StoredThread | null;
  storedCount: number;
}) {
  if (stored === null || stored.kind === "absent") return null;
  if (stored.kind === "ok") {
    if (storedCount === 0) return null;
    return (
      <p className="text-[12px] leading-5 text-[#a0958a]">
        以下 {storedCount} 轮来自作品包里的协作记录。
      </p>
    );
  }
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
    <div className="rounded-xl border border-[#e0c9a6] bg-[#fbf3e6] px-3 py-2.5">
      <p className="text-[13px] leading-5 text-[#8b5716]">{failure.message}</p>
      {failure.remedy !== null && (
        <p className="mt-1 text-[12px] leading-5 text-[#a0958a]">{failure.remedy}</p>
      )}
    </div>
  );
}

/**
 * 卡片正文里的一块。段流是**逐段**的，这里把**相邻**的同类段并成一块。
 *
 * 为什么并、并到哪为止：作者要看的是「先想了什么才去调工具、调完又想了什么」。
 * 全轮思考拍平成一坨会把这条信息抹掉；反过来，模型连着吐出来的三小段思考本来
 * 就是一次想，拆成三个 toggle 只是三次同样的点击。所以边界画在「中间隔没隔着
 * 一件别的事」上——夹了 tool 或 text 就断开，另起一块（PRD §2 那张图里同时有
 * `思考 (2 段)` 和 `思考 (1 段)`，画的正是这件事）。
 *
 * **工具段照同一条规矩并**（作者：「协作对话中工具参考思考，也可以折叠」）。规矩
 * 是抄的，不是另立的：连着调的几次工具是一次「去查」，隔着一句正文的那次是另一
 * 件事，并进去就等于说它们是同时发生的。发生序不许被打乱——`segments` 是按事件
 * 到达序排好的，这里只并相邻，不重排。
 */
type RoundBlock =
  | { kind: "thinking"; texts: string[] }
  | { kind: "tools"; tools: ToolTrace[] }
  | { kind: "text"; text: string };

function groupSegments(segments: readonly RoundSegment[]): RoundBlock[] {
  const blocks: RoundBlock[] = [];
  for (const segment of segments) {
    // 只看**紧挨着的**上一块：中间隔了别的，`last` 就不是同一类，自然另起。
    const last = blocks[blocks.length - 1];
    if (segment.kind === "thinking") {
      if (last !== undefined && last.kind === "thinking") {
        last.texts.push(segment.text);
        continue;
      }
      blocks.push({ kind: "thinking", texts: [segment.text] });
      continue;
    }
    if (segment.kind === "tool") {
      if (last !== undefined && last.kind === "tools") {
        last.tools.push(segment.tool);
        continue;
      }
      blocks.push({ kind: "tools", tools: [segment.tool] });
      continue;
    }
    blocks.push(segment);
  }
  return blocks;
}

/**
 * 一块思考。**默认折叠**（判据 3）。
 *
 * 折叠不是嫌它占地方：思考是 agent 的过程稿，摊开在回答上面会把作者真正要读的
 * 那句话挤下去。但它也不能藏得没有痕迹——标题里带段数，作者一眼知道这里有多少
 * 东西可看。
 *
 * **只有一段时不写段数**。作者：「思考部分取消 (1段)，因为我看都是 1 段，没必要
 * 写上」。上面那条「一眼知道有多少东西可看」的理由在 2 段以上仍然成立，所以 ≥2
 * 段照旧写着；1 段时它确实是句废话——「(1 段)」告诉不了作者任何他不知道的事。
 */
function ThinkingBlock({ texts, blockId }: { texts: readonly string[]; blockId: string }) {
  const [open, setOpen] = useState(false);
  const title = texts.length === 1 ? "思考" : `思考 (${texts.length} 段)`;
  return (
    <div className="mt-2">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-controls={blockId}
        className="flex items-center gap-1.5 text-[12px] text-[#8b5716]"
      >
        <span aria-hidden="true" className={DISCLOSURE_MARK}>
          {open ? "▾" : "▸"}
        </span>
        <span>{title}</span>
        {/*
          `whitespace-nowrap shrink-0`：这两个字被前面那条标题挤成两行是作者
          2026-09-09 实测报的（「『展开』两个字被挤成两行」）。它和标题同在一个
          `flex items-center gap-1.5` 里，标题一长，flex 先压这一格——不压住就
          换行，一个词竖着排。`ThinkingBlock` 和 `ToolBlock` 是同一段结构，两处
          一起写死，别只治作者看见的那一处。
        */}
        <span className="shrink-0 whitespace-nowrap text-[#a0958a] underline underline-offset-2">
          {open ? "收起" : "展开"}
        </span>
      </button>
      {open && (
        <div id={blockId} className="mt-1 space-y-1 border-l-2 border-[#ece5dc] pl-2">
          {texts.map((text, index) => (
            // 思考正文也走 markdown：模型在思考里列点、打粗体和在回答里一样多，
            // 那边渲染这边不渲染，同一段文字换个位置就换了个长相。
            <div key={index} className="text-[12px] leading-5 text-[#a0958a]">
              <Markdown text={text} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * 一次工具调用，**在 `ToolBlock` 展开之后**的样子：`· 工具：{name}` + 摘要句。
 *
 * 摘要认不出来时**只显示工具名**，后半句整行不出现（判据 6）——编一句通用话比
 * 留空更糟，它看起来像知道。`toolSummary` 要的是解析之后的 args，而
 * `ToolTrace.args` 存的是原样 JSON 文本，所以在这里解一次；解不开就当没有参数，
 * 摘要那一侧自己会走 `null`。
 *
 * 名字过一次 `toolDisplayName`（作者 2026-09-09 实测：「前端显示工具调用时应渲染对应
 * 工具中文名」）。查表用的仍是**原始英文名**：`toolSummary` 认的是后端那套函数名，
 * 把中文名喂给它，二十条摘要句会一起变成 `null`。屏幕上换字，派给底下的还是原名。
 *
 * 原始 args/result 的 `<pre>` 不在这里——它还在下面「展开本轮明细」里原地不动
 * （那是 C-U1，本任务不做）。
 */
function ToolLine({
  tool,
  nowTimeId,
  lookupChapterName,
  lookupTimePointTitle,
  lookupCardLabel,
  lookupBeatTitle,
  lookupPlanNodeDescendantCount,
}: {
  tool: ToolTrace;
  nowTimeId: string | null;
  lookupChapterName: LookupChapterName;
  lookupTimePointTitle: LookupTimePointTitle;
  lookupCardLabel: LookupCardLabel;
  lookupBeatTitle: LookupBeatTitle;
  lookupPlanNodeDescendantCount: LookupPlanNodeDescendantCount;
}) {
  const summary = toolSummary(
    tool.name,
    parseToolArgs(tool.args),
    lookupChapterName,
    lookupTimePointTitle,
    lookupCardLabel,
    lookupBeatTitle,
    lookupPlanNodeDescendantCount,
    nowTimeId,
  );
  return (
    // 这里**没有** `data-testid`，是故意的。守卫曾经靠一个 `round-tool` 把手圈出这
    // 一块再比整块文本，而「圈到哪一层」由这个文件单方面说了算：把把手挪到只包着
    // 工具名的那一层，兜底句就落在圈外，判据照样绿——守卫等于没守。现在钉的是
    // 「这次调用总共让作者多读到了什么」（同一轮跑两遍比差），认元素只用屏幕上
    // 读得到的字，加把手也没用。
    <div className="mt-1.5">
      <div className="text-[12px] leading-5 text-[#75695f]">· 工具：{toolDisplayName(tool.name)}</div>
      {summary !== null && (
        <div className="pl-3 text-[12px] leading-5 text-[#a0958a]">{summary}</div>
      )}
    </div>
  );
}

function parseToolArgs(args: string): unknown {
  try {
    return JSON.parse(args);
  } catch {
    return null;
  }
}

/** 标题里最多点名几个工具。再多就说个数——一行放不下的名字等于没写。 */
const NAMED_IN_TITLE = 3;

/**
 * 折叠着的时候标题上写什么。
 *
 * **折叠不是把痕迹藏掉**：标题必须还说得出 agent 干了什么，所以带的是**工具名**，
 * 不是一个光秃秃的「工具」。名字太多时截断，但会把总次数补上——「等 5 次」告诉
 * 作者还有几次没点到名，「…」不会。
 *
 * 名字同样过 `toolDisplayName`，而且**这一处比展开行更要紧**：这一块默认是折叠的
 * （下面那个 `useState(false)`），所以作者不点开的话，一轮里关于工具的字他就只看得
 * 见这一行。中文名只补在展开行上，等于这件事只对点开过的人成立。
 */
function toolBlockTitle(tools: readonly ToolTrace[]): string {
  const names = tools.map((tool) => toolDisplayName(tool.name));
  if (names.length <= NAMED_IN_TITLE) return `工具 · ${names.join("、")}`;
  return `工具 · ${names.slice(0, NAMED_IN_TITLE).join("、")} 等 ${names.length} 次`;
}

/**
 * 一块（相邻的若干次）工具调用。**默认折叠**，和 `ThinkingBlock` 一个长相、一个
 * 路数——作者：「协作对话中工具参考思考，也可以折叠」。
 *
 * 折叠的理由和思考那边是同一条：工具调用是 agent 的过程，摊开在回答上面会把作者
 * 真正要读的那句话挤下去。摘要句（`ToolLine` 的后半行）落在展开区里；标题上留着
 * 工具名，所以「它去查了什么」折叠着也读得到。
 *
 * 这里同样**没有** `data-testid`，理由见 `ToolLine`。
 */
function ToolBlock({
  tools,
  blockId,
  nowTimeId,
  lookupChapterName,
  lookupTimePointTitle,
  lookupCardLabel,
  lookupBeatTitle,
  lookupPlanNodeDescendantCount,
}: {
  tools: readonly ToolTrace[];
  blockId: string;
  nowTimeId: string | null;
  lookupChapterName: LookupChapterName;
  lookupTimePointTitle: LookupTimePointTitle;
  lookupCardLabel: LookupCardLabel;
  lookupBeatTitle: LookupBeatTitle;
  lookupPlanNodeDescendantCount: LookupPlanNodeDescendantCount;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-2">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-controls={blockId}
        className="flex items-center gap-1.5 text-left text-[12px] text-[#8b5716]"
      >
        <span aria-hidden="true" className={DISCLOSURE_MARK}>
          {open ? "▾" : "▸"}
        </span>
        <span>{toolBlockTitle(tools)}</span>
        {/*
          `whitespace-nowrap shrink-0`：这两个字被前面那条标题挤成两行是作者
          2026-09-09 实测报的（「『展开』两个字被挤成两行」）。它和标题同在一个
          `flex items-center gap-1.5` 里，标题一长，flex 先压这一格——不压住就
          换行，一个词竖着排。`ThinkingBlock` 和 `ToolBlock` 是同一段结构，两处
          一起写死，别只治作者看见的那一处。
        */}
        <span className="shrink-0 whitespace-nowrap text-[#a0958a] underline underline-offset-2">
          {open ? "收起" : "展开"}
        </span>
      </button>
      {open && (
        <div id={blockId} className="mt-1 border-l-2 border-[#ece5dc] pl-2">
          {tools.map((tool) => (
            <ToolLine
              key={tool.id}
              tool={tool}
              nowTimeId={nowTimeId}
              lookupChapterName={lookupChapterName}
              lookupTimePointTitle={lookupTimePointTitle}
              lookupCardLabel={lookupCardLabel}
              lookupBeatTitle={lookupBeatTitle}
              lookupPlanNodeDescendantCount={lookupPlanNodeDescendantCount}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * 一轮的卡片。**只读视图也用这一张**（`CollabHistory.tsx`）——历史里的一轮和活
 * 脉络里的一轮是同一件东西，两处各画一遍迟早会长歪。它不认识 runtime，也不知道
 * 自己在哪儿，所以搬过去不需要任何开关。
 */
export function RoundCard({
  round,
  nowTimeId,
  lookupChapterName,
  lookupTimePointTitle,
  lookupCardLabel,
  lookupBeatTitle,
  lookupPlanNodeDescendantCount,
  renderProposedItem,
}: {
  round: Round;
  /**
   * 已经确认还活着的时间点 id；「初始」是 `null`。**摘要句要用它**：模型按后端说明书
   * 写的 `at: "now"` 得换成这一刻，不然作者读到的是「读取时间点 · now」。
   *
   * 必填，没有缺省——理由和那五个查表一样（见 `toolSummary`）：给个 `null` 缺省，
   * 忘了接线就再也不会被发现，只会安安静静落回「初始」。
   */
  nowTimeId: string | null;
  lookupChapterName: LookupChapterName;
  lookupTimePointTitle: LookupTimePointTitle;
  lookupCardLabel: LookupCardLabel;
  lookupBeatTitle: LookupBeatTitle;
  lookupPlanNodeDescendantCount: LookupPlanNodeDescendantCount;
  /** 见 `CollabThreadProps.renderProposedItem`。不传 = 不画那张卡（历史那一格就不传）。 */
  renderProposedItem?: (itemId: string) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  /*
    39-D：**整张卡也能收起，默认展开**。收起是作者主动做的动作，不是初始态——
    一进来就收着的话，他得先把每一轮点开才知道自己在看什么。

    和下面「展开本轮明细」是**两件事，各管各的**：那一颗管的是这一轮的原始材料
    （上下文清单、原样 args/result），这一颗管的是这一轮本身在不在屏幕上。合成
    一颗就等于说「想收起这一轮」和「想看这一轮的明细」是同一个念头。

    「根据：」那一块**不归这两颗里的任何一颗管**：它跟着回答走，这一轮在屏幕上
    它就在，理由见下面 `BasisBlock` 那一处。
  */
  const [showRound, setShowRound] = useState(true);
  const detailId = `round-detail-${round.id}`;
  const bodyId = `round-body-${round.id}`;
  return (
    <div className="rounded-xl border border-[#e1d8ce] bg-white p-3">
      <div className="mb-1 flex items-center gap-2 text-[12px] text-[#a0958a]">
        <span className="h-1.5 w-1.5 rounded-full bg-[#b87819]" />
        作者
        <button
          type="button"
          onClick={() => setShowRound(!showRound)}
          aria-expanded={showRound}
          aria-controls={bodyId}
          aria-label={showRound ? "收起这一轮" : "展开这一轮"}
          className="ml-auto -my-1 -mr-1 px-1 py-1 text-[12px] leading-none text-[#a0958a]"
        >
          <span aria-hidden="true" className={DISCLOSURE_MARK}>
            {showRound ? "▾" : "▸"}
          </span>
        </button>
      </div>
      {/*
        收起之后**不许收成一条认不出来的空条**：作者收起一堆卡是为了找某一轮，
        找的凭据就是他自己当时问了什么。所以问句永远留着，只是截成一行。

        问句本身**不过 markdown**——他打进去什么，回看的时候就该看到什么。那是
        他的输入，不是我们的输出。
      */}
      <p
        className={
          showRound
            ? "whitespace-pre-wrap text-[13px] leading-5 text-[#3f4844]"
            : "truncate text-[13px] leading-5 text-[#3f4844]"
        }
      >
        {round.question}
      </p>
      {!showRound ? null : (
        <div id={bodyId}>
          <div className="mt-3 mb-1 flex items-center gap-2 text-[12px] text-[#a0958a]">
            <span className="h-1.5 w-1.5 rounded-full bg-[#a7beb5]" />
            协作{round.running && " · 正在读作品…"}
          </div>
          {/*
            读不出来的那一轮**必须明说**。服务端此时给的回答是空串，直接画出来就是
            一片空白——而空白在作者眼里等于「agent 那一轮什么都没说」，与「他说了，
            但这一版读不出来」意思完全相反。这一轮的清单与工具调用照常能展开，所以
            整轮仍然是有价值的，只是回答正文缺了一块。
          */}
          {round.answerUnavailable && (
            <p className="rounded-lg bg-[#f7f4ef] px-2 py-1.5 text-[13px] leading-5 text-[#8b5716]">
              这一轮的回答读不出来 —— 记录是更新的版本写下的。本轮的上下文清单与工具
              调用仍在下面。
            </p>
          )}
          {/*
            **按 `segments` 原序**渲染，不在这里排序。`RunAggregator` 已经按事件到达
            序排好片段，原序就是发生序；再按时间戳或别的键重排一遍，只会把已经对的
            顺序弄乱。位置本身就是唯一的，所以 `key` 用下标。
          */}
          {groupSegments(round.segments).map((block, index) =>
            block.kind === "thinking" ? (
              <ThinkingBlock
                key={index}
                texts={block.texts}
                blockId={`round-thinking-${round.id}-${index}`}
              />
            ) : block.kind === "tools" ? (
              <Fragment key={index}>
                <ToolBlock
                  tools={block.tools}
                  blockId={`round-tools-${round.id}-${index}`}
                  nowTimeId={nowTimeId}
                  lookupChapterName={lookupChapterName}
                  lookupTimePointTitle={lookupTimePointTitle}
                  lookupCardLabel={lookupCardLabel}
                  lookupBeatTitle={lookupBeatTitle}
                  lookupPlanNodeDescendantCount={lookupPlanNodeDescendantCount}
                />
                {/*
                  作者原话（2026-09-09 实测第 12 条）：「当工具使用了 propose* 后，
                  **直接在下方渲染卡片**显示变更清单」。所以卡片挂在**块这一层**，
                  在 `ToolBlock` 外面——`ToolBlock` 默认是折叠的（它自己那句
                  `useState(false)`），画进去的话作者不点开就看不见，而他要的正是
                  不点开就看得见。

                  一块里提了几次就画几张：`block.tools` 是同一段连着的工具调用，
                  两次 `propose_*` 是两条清单条目，合成一张卡就少说了一条。

                  真正画的人是创作页（`VariantAWrite`），见 `renderProposedItem` 的
                  说明——那张卡是变更清单面板的，要正文、要作者停在哪一刻、要采纳 /
                  放弃那一整套动作，这一格既不知道也不该知道。
                */}
                {renderProposedItem !== undefined &&
                  block.tools.map((tool) =>
                    tool.proposedItemId === null ? null : (
                      <div key={tool.id} className="mt-2">
                        {renderProposedItem(tool.proposedItemId)}
                      </div>
                    ),
                  )}
              </Fragment>
            ) : (
              // agent 那一侧的字过 markdown（作者：「协作对话记录中应支持渲染
              // markdown」）。字号颜色留在这一层，`Markdown` 只管粗细边框间距。
              <div key={index} className="mt-1 text-[13px] leading-5 text-[#756b63]">
                <Markdown text={block.text} />
              </div>
            ),
          )}
          {/*
            作者 2026-09-11 画的那一屏：回答下面跟着一块「根据：」，列出这一轮**真的
            读过**的东西。

            **缺省就看得见，不是点开才有的。** 他画的那一块是跟着回答一起出现的
            ——「根据」不是凭据抽屉里的原始材料（那是下面那颗按钮管的事），它是回答
            本身的一部分：一句「这一章和前面对不上」如果要作者再点一下才知道它是照
            着哪几段说的，那句话在被点开之前就只是个断言。所以它在 `open` 外面。

            **一行都没有的时候整块不出现**，不画一个空的「根据：」抬头：空抬头是在
            说「这一轮有根据，只是没列出来」，而事实是这一轮没读任何东西（或者读到
            的东西一样都没查着）。那种时候什么都不说才是实话。

            行由 `basisLines` 算（纯函数，在 `toolSummary.ts`）：这一格只管画。
          */}
          <BasisBlock
            tools={round.tools}
            nowTimeId={nowTimeId}
            lookupChapterName={lookupChapterName}
            lookupTimePointTitle={lookupTimePointTitle}
            lookupCardLabel={lookupCardLabel}
            lookupBeatTitle={lookupBeatTitle}
            lookupPlanNodeDescendantCount={lookupPlanNodeDescendantCount}
          />
          {/*
            这颗按钮原来叫「展开本轮依据」。上面那一块进来之后，屏幕上「依据」成了
            两样东西——作者读到的那一块叫「根据」，而这里摊开的是原始 args / result
            和送出去的清单原文。两个词只差一个字，指的却是「结论的出处」和「这一轮
            的原始材料」两件事。所以这一颗改叫**明细**，把「根据 / 依据」这个词让给
            上面那一块。抽屉里那两个小标题不动。
          */}
          <button
            type="button"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            aria-controls={detailId}
            className="mt-2 text-[12px] text-[#8b5716] underline underline-offset-2"
          >
            {open ? "收起本轮明细" : `展开本轮明细 · 工具 ${round.tools.length}`}
          </button>
          {open && (
            <div id={detailId} className="mt-2 space-y-2 border-t border-[#ece5dc] pt-2">
              <section>
                <h4 className="text-[12px] font-medium text-[#75695f]">本轮上下文清单</h4>
                {round.contextText === null ? (
                  <p className="mt-1 text-[12px] leading-5 text-[#a0958a]">
                    这一轮的清单不在手上。
                  </p>
                ) : (
                  <pre className="mt-1 whitespace-pre-wrap break-words text-[12px] leading-5 text-[#81766d]">
                    {round.contextText}
                  </pre>
                )}
              </section>
              <section>
                <h4 className="text-[12px] font-medium text-[#75695f]">
                  agent 调过的工具 · {round.tools.length}
                </h4>
                {round.tools.length === 0 ? (
                  <p className="mt-1 text-[12px] leading-5 text-[#a0958a]">
                    这一轮没有调用工具。
                  </p>
                ) : (
                  <ul className="mt-1 space-y-1.5">
                    {round.tools.map((tool) => (
                      <li key={tool.id} className="rounded-lg bg-[#f7f4ef] p-2">
                        {/*
                          C1 的第三个渲染口，规矩和上面两处**不一样**：中文名打头，
                          **英文原名跟在后面**，两个都留。

                          上面折叠标题（`toolBlockTitle`）和展开行（`ToolLine`）是给
                          人读的，那里认不出才退回英文。这一块是**凭据**——它底下那
                          两个 `<pre>` 印的是原样的 args / result，那份 JSON 里出现的
                          是后端的英文函数名，不会出现「读取章节」四个字。把英文整个
                          换掉，作者就没有任何东西能把这一行和它底下那坨原文对上。

                          不用 `·` 分隔：`·` 在这一族已经是「中文名 · 具体对象」的意思
                          （作者原话那个「读取计划节点 · 南市放火」），在这里再用一次
                          是两个含义打架。所以英文走一个淡色小字，靠字号和颜色分层，
                          不靠标点。

                          认不出的名字 `toolDisplayName` 原样退回英文，于是这一行会变成
                          同一个词印两遍。留着——这一块要的是「原名一定在」，重复一次
                          难看，缺一次就对不上账。
                        */}
                        <div className="text-[12px] font-medium text-[#3f4844]">
                          {toolDisplayName(tool.name)}{" "}
                          <span className="text-[11px] font-normal text-[#a0958a]">
                            {tool.name}
                          </span>
                        </div>
                        <pre className="mt-0.5 whitespace-pre-wrap break-words text-[11px] leading-4 text-[#a0958a]">
                          {tool.args}
                        </pre>
                        {/*
                          `（还没有返回）` 现在**走不到**：71-FE 之后三条造段的路都
                          不放「结果还没回来」的工具段进段流（见 `rounds.ts` 的
                          `hiddenFromAuthor`），所以到这里的 `result` 一定是串字。
                          留着是因为 `ToolTrace.result` 的类型仍旧允许 `null`——把
                          兜底删掉，只是把这个类型上还成立的可能变成一个 `undefined`
                          印在作者脸上。要拆得连类型一起拆，那是另一张单子。
                        */}
                        <pre className="mt-1 whitespace-pre-wrap break-words text-[11px] leading-4 text-[#81766d]">
                          {tool.result ?? "（还没有返回）"}
                        </pre>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * 回答底下那一块「根据：」。**跟着回答一起出现，不是点开才有的**——理由写在
 * `RoundCard` 里调用它的那一处。
 *
 * 它和抽屉里「agent 调过的工具」列的是**同一批调用的两件事**，不是同一张表的详略
 * 两版：那一块按调用逐条列，带原样 args / result，一次读不到东西的调用也在（作者
 * 要看见 agent 试过什么）；这一块列的是**读到手的东西**，查不到的那次不在、提议
 * 不在、同一样东西读两遍只算一行。所以两处的条数经常对不上，那是对的。
 *
 * 没有一行可列就整块不画，连抬头一起。
 */
function BasisBlock({
  tools,
  nowTimeId,
  lookupChapterName,
  lookupTimePointTitle,
  lookupCardLabel,
  lookupBeatTitle,
  lookupPlanNodeDescendantCount,
}: {
  tools: readonly ToolTrace[];
  nowTimeId: string | null;
  lookupChapterName: LookupChapterName;
  lookupTimePointTitle: LookupTimePointTitle;
  lookupCardLabel: LookupCardLabel;
  lookupBeatTitle: LookupBeatTitle;
  lookupPlanNodeDescendantCount: LookupPlanNodeDescendantCount;
}) {
  const lines = basisLines(
    tools,
    lookupChapterName,
    lookupTimePointTitle,
    lookupCardLabel,
    lookupBeatTitle,
    lookupPlanNodeDescendantCount,
    nowTimeId,
  );
  if (lines.length === 0) return null;
  return (
    <section className="mt-2 border-l-2 border-[#ece5dc] pl-2">
      <h4 className="text-[12px] font-medium text-[#75695f]">根据：</h4>
      {/*
        `key` 用行本身：`basisLines` 已经去过重，这一批字符串两两不同，而位置在
        重算时会整体挪（agent 多调一次工具，后面每一行的下标都变一位）。
      */}
      <ul className="mt-0.5 space-y-0.5">
        {lines.map((line) => (
          <li key={line} className="text-[12px] leading-5 text-[#81766d]">
            {line}
          </li>
        ))}
      </ul>
    </section>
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

/**
 * 写入没存上、这一句先不发时，输入框上面那一句（145-FE）。
 *
 * 说三件事：刚才的改动还没进包；所以这一句没发；为什么不发——agent 读的是包，现在问它读到的是改动之前
 * 的样子。旁边那颗「重试保存」由 `LeaveBlockedNotice` 画，不在这句话里。不说「正文」：没存上的可能是
 * 任何一片（资料、卡片、计划节点……），一律「刚才的改动」。
 */
export const UNSAVED_BEFORE_ASK =
  "刚才的改动还没存进包里，这句话先没发——现在问，agent 读到的是改动之前的样子。存好了再发一次。";

/** `onFlushWrites` 交回的是不是一个要等的东西。`void` / `null` 就是没东西可等。 */
function isThenable(value: unknown): value is PromiseLike<boolean | void> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

function Composer({
  text,
  onTextChange,
  onSend,
  running,
  waiting = false,
  notice = null,
  floating = false,
  quote = "",
  onQuoteDismiss,
  onQuoteReveal,
}: {
  /** 框里的字。由 `CollabThread` 拿着——没发出去的那句话也要能落回框里（见那边的 `draft`）。 */
  text: string;
  onTextChange: (next: string) => void;
  /**
   * 交回 `true` = 发出去了，框清空；`false` = 没发，字留着；承诺 = 正在等写入落定，兑现 `true` 才清空
   * （见 `CollabThread` 的 `send`）。
   */
  onSend: (text: string) => boolean | Promise<boolean>;
  running: boolean;
  /** 正在等写入落定：发送键说「正在保存…」、按不下去，框也不许改。 */
  waiting?: boolean;
  /** 挂在框上面的那一句（「还没存上，这句先没发」）。`null` 不挂。 */
  notice?: ReactNode;
  /** 浮在正文底栏上那一支。缺省是侧边栏里原来那个白盒子。 */
  floating?: boolean;
  /** 输入框上方那条引用；空串不挂。见 `CollabThreadProps.quote`。 */
  quote?: string;
  onQuoteDismiss?: () => void;
  onQuoteReveal?: () => void;
}) {
  /**
   * 这一下送不送得出去。**只此一条**：发送按钮的 `disabled` 和 Enter 读的是同一个
   * 它。两处各写一份迟早会分家——按钮灰着、Enter 还能发，或者反过来。
   *
   * 等写入落定的那一下（`waiting`）也送不出去：连按两下不许变成两条请求（145-FE）。
   */
  const sendable = !running && !waiting && text.trim() !== "";
  const submit = () => {
    if (!sendable) return;
    const trimmed = text.trim();
    /*
      ~~先清框、再 `onSend`~~：那时发送一定成功。现在它可能被拦下（写入没存上，这一句不发），先清框
      的话作者刚打的字就没了——所以**发出去了才清**。没东西可等时 `onSend` 同步交回 `true`，框和从前
      一样当场就空。
    */
    const result = onSend(trimmed);
    if (result === true) {
      onTextChange("");
      return;
    }
    if (result === false) return;
    void result.then((sent) => {
      if (sent) onTextChange("");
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
  return (
    <div
      className={
        floating
          ? // 浮在正文下沿的那颗白胶囊（作者：「就像 codex 那样」）。大圆角 + 一圈
            // 浅描边 + 一层影子，好让它从底下滚过去的正文上浮起来。
            //
            // `pointer-events-auto` 在这里而不在挂点上：挂点那一层是整条透明的横
            // 带（见 `VariantAWrite` 里那段注释），它要让点击穿过去落到正文上，
            // 只有这颗胶囊自己要接点击。
            "pointer-events-auto rounded-[26px] border border-[#e4ddd3] bg-white px-4 py-3 shadow-[0_10px_28px_rgba(73,58,43,0.14)]"
          : "rounded-xl border border-[#d8cfc4] bg-white p-2"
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
      {notice}
      {quote.trim() !== "" && (
        <div
          role="group"
          aria-label="引用"
          className="mb-2 flex items-center gap-2 rounded-xl bg-[#f2efea] px-3 py-1.5 text-[13px] leading-5 text-[#6f665e]"
        >
          {onQuoteReveal === undefined ? (
            <span className="flex min-w-0 flex-1 items-center gap-2">
              <Glyph name="quote" className="shrink-0 text-[#a0958a]" />
              <span data-quote-text className="min-w-0 flex-1 truncate">“{quote}”</span>
            </span>
          ) : (
            <button
              type="button"
              onClick={onQuoteReveal}
              title="滚到正文里这一处"
              className="flex min-w-0 flex-1 items-center gap-2 text-left transition hover:text-[#3f4844]"
            >
              <Glyph name="quote" className="shrink-0 text-[#a0958a]" />
              <span data-quote-text className="min-w-0 flex-1 truncate">“{quote}”</span>
            </button>
          )}
          <button
            type="button"
            aria-label="取消引用"
            onClick={onQuoteDismiss}
            className="grid h-5 w-5 shrink-0 place-items-center rounded text-[#a0958a] transition hover:bg-white hover:text-[#5c554e]"
          >
            <Glyph name="close" />
          </button>
        </div>
      )}
      <textarea
        ref={boxRef}
        aria-label="对这一章说点什么"
        value={text}
        onChange={(event) => onTextChange(event.target.value)}
        readOnly={waiting}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey) return;
          /*
            **输入法正在拼字的那一下不算。** 作者敲「沈砚」按回车是在选候选词，那一
            下当成发送，他每挑一个词就发半截话出去。这一条在中文书稿里躲不掉。
          */
          if (event.nativeEvent.isComposing) return;
          /*
            送不出去的时候（空框、正在回答）也 `preventDefault`：Enter 从此**一律
            不换行**，换行只有 Shift+Enter 一条路。少一个「有时候回车会插一行、有时
            候会发出去」的分岔。
          */
          event.preventDefault();
          submit();
        }}
        rows={floating ? 1 : 3}
        placeholder="对这一章说点什么…"
        className={`w-full resize-none bg-transparent text-[13px] leading-5 text-[#3f4844] outline-none${
          floating ? " overflow-y-auto" : ""
        }`}
      />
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
      <div
        className={`flex flex-wrap items-center justify-end gap-2 ${
          floating ? "mt-2" : "mt-1"
        }`}
      >
        <AgentPicker variant="inline" />
        {/*
          **看得见的只剩一个 ↑，可访问名一个字没变。** 平时叫「发送」、正在回答时叫
          「正在回答…」——全仓十来条测试和读屏的人都靠这个名字找它，所以名字挪到
          `aria-label` 上，`Glyph` 自己是 `aria-hidden` 的（`ui.tsx`），名字只能从这里来。

          正在回答时**记号不换，只让它慢慢闪**（`animate-pulse`）。不换成「■」一类：那是
          「停下」的形状，而这里没有停下这回事，按钮在那时是 `disabled` 的——印一个停止
          键等于许一个做不到的诺。光靠 `disabled:opacity-40` 淡掉也不够：那和「框里没字、
          发不出去」长得一模一样，而从前那两种状态是靠「发送 / 正在回答…」两个字分开的。
          闪的那一下把这层分别补回来。
        */}
        <button
          type="button"
          onClick={submit}
          disabled={!sendable}
          // 等写入落定的那一下叫「正在保存…」（145-FE）：有待写入时按下去，屏幕上得有反应，
          // 而这一下按钮是灰的——不说一声，作者会以为没按上、再按一次。
          aria-label={waiting ? "正在保存…" : running ? "正在回答…" : "发送"}
          title={waiting ? "正在保存…" : undefined}
          className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-[#172c2a] text-[15px] text-[#f6e7b0] disabled:opacity-40"
        >
          <Glyph name="send" className={running || waiting ? "animate-pulse" : ""} />
        </button>
      </div>
    </div>
  );
}

/** 一句话的告示框。只读视图也用它，省得同一个盒子拼两遍。 */
export function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-xl border border-[#e1d8ce] bg-[#f7f4ef] px-3 py-2.5">
      <p className="text-[13px] font-medium text-[#3f4844]">{title}</p>
      <p className="mt-1 text-[12px] leading-5 text-[#81766d]">{children}</p>
    </div>
  );
}

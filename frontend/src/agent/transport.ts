import { AUTO_RETRIED_PREFIX } from "./autoRetry";
import { HttpAgent, type HttpAgentFetchFn, type RunAgentInput } from "@ag-ui/client";
import { API_BASE } from "../api/client";
import { WRITE_HEADERS } from "../api/writeHeader";
import type { RuleScope } from "../ruleScopes";
import { chosenAgent } from "../settings/store";
import type { DirectionPick } from "./directions";
import { AUTO_STEP_UNKNOWN, parseAutoStepReply, type AutoStepReply, type RoundAuto } from "./autoMode";
import {
  classifyChatFailure,
  classifyRunError,
  notEventStream,
  RUN_ERROR_SENTENCES,
  streamInterrupted,
  type ChatFailure,
} from "./errors";
import { focusHeader, parseFocus, type AgentFocus } from "./focus";
import { parseThreadSource, type ThreadSource } from "./externalThread";
import type { NeedsAuthorMark } from "./needsAuthor";
import type { RoundMention } from "../mentionLinks";
import type { QuoteTarget } from "./quote";
import { parseRoundMeta, type RoundMeta } from "./roundUsage";
import { parseStoredThread, type StoredThread } from "./rounds";

/**
 * 这一侧和 `POST /agent/chat` 之间的全部约定。
 *
 * 四件交接过来的事实决定了这个文件的形状：
 *
 * 1. 开场上下文清单**只有一条通道**：请求体的 `forwardedProps.contextText`。
 *    `x-agent-context` 头已经删了，AG-UI 的 `state` 与 `context` 也都到不了模型
 *    手里。走错通道不报错——清单既不进模型也不落库，界面上还照样显示「已送出」。
 *    所以它在 `requestInit` 里拼进请求体，不是在别处「顺手带上」。
 * 2. **不注册前端工具**。服务端会把请求体里的 `tools` 清空，模型只看得见服务端
 *    那五个只读工具。注册了也不报错，只是永远不会被调用。
 * 3. 客户端重发的整条 thread 会被丢掉，只有最后一条 `role: "user"` 过界；历史
 *    一律来自 `collab.sqlite3`。所以这一侧不维护历史，也不能靠重发来补。
 * 4. 焦点与「此刻」走 header，且要每一轮都取当下的值——所以 `params` 是一个活的
 *    引用，不是构造时抄下来的一份。
 * 5. 这一轮用哪个模型、想多久，随这一轮走（`forwardedProps.agentChoice`，作者 2026-10-15）：发出去这一刻选择器上显示的那一个，
 *    `requestInit` 里现读（`settings/store.ts` 的 `chosenAgent`）。~~让后端去读设置~~：选择器写设置慢一点，这一轮就用了上一个。
 */

export const AGENT_CHAT_URL = `${API_BASE}/agent/chat`;

export function agentThreadUrl(threadId: string): string {
  return `${API_BASE}/agent/threads/${encodeURIComponent(threadId)}`;
}

/** 探测用的脉络 id。见 `probeModel`：这条 id 不会在库里留下任何东西。 */
export const PROBE_THREAD_ID = "model-probe";

export type RunParams = {
  threadId: string;
  focus: AgentFocus;
  nowTimeId: string | null;
  /** 作者确认后的清单原文，`renderContextList()` 的结果。 */
  contextText: string;
  /**
   * 这一轮送不送「前情提要」（T9-b）。清单里那一格勾着就 `true`，勾掉就 `false`。
   *
   * **和 `contextText` 是两条路，不是一条。** 前情提要那一块的正文由后端拼——每章摘要
   * 按合同不下发给前端，而且用到才生成（设计 §9），所以前端送的只有这个布尔，后端收到
   * `true` 才按预算把那一块拼进开场。
   *
   * 名字是 CONTROL 定死的 `includeRecap`，两边照这个写。**永远带着这一格**（不是「没有
   * 就不带」那一类）：`false` 在这里是一个有意义的值——作者明确说了这一轮别带。
   */
  includeRecap: boolean;
  /**
   * 这一轮开场带全文的那几档写作守则（作者 10-21 使用意见第 8 条，`ruleScopes.ts`）：和 `contextText` 出自同一份清单（`ContextList.ruleScopes`），
   * 后端照它判写那一类内容的工具返回里要不要再附守则全文、`read_context_list` 给不给全文。不给 = 整格不带（后端当每一条都带了全文）。
   */
  ruleScopes?: readonly RuleScope[];
  /**
   * 这一轮清单里勾没勾（EXP-BATCH4 单 16 · I2，合同 `contracts/context-ticks.json`）：勾着的守则 id、守则以外每一条带没带。**和 `contextText` 出自同一次算**
   * （`contextList.ts` 的 `renderContextSend`），发的时候照它填 `forwardedProps.includedRuleIds` / `contextIncluded`。不传 = 两格都不带（后端当每一条
   * 守则都勾着、守则以外照它自己算的，同加这两格之前）。
   */
  ticks?: ContextTicks;
  /**
   * 只管这一轮、只在按下发送那一下写一次的那几样（`SendOnce`）。
   *
   * **和上面几格不是同一种活法。** 那几格每次渲染都从 props 抄一遍当下的值；这一格只在**真的按下发送的那一下**由
   * `CollabThread` 的 `deliver()` 整份换一次，写完就一直是它，直到下一次发送再换一遍。写在渲染里就会被下一次渲染抹掉——
   * 而「按下发送」到「`requestInit` 拼请求体」之间隔着好几拍。
   *
   * ~~`derivedFromItemId`、`direction` 两条并排~~：第三样（本轮直接带上的技能）来的时候并成了这一个口袋（原来这里写着「第三格出现时
   * 就别再往下贴了」）。
   */
  once: SendOnce;
};

/** `RunParams.ticks`：`ContextSend` 里除了那段字以外的两格。 */
export type ContextTicks = {
  readonly includedRuleIds: readonly string[];
  readonly contextIncluded: Readonly<Record<string, boolean>>;
};

/**
 * 发之前自己核一遍形状（合同 `includedRuleIds.invalid` / `contextIncluded.invalid`：带了却不是字符串数组 / 「字符串 → 布尔」的对象，后端整轮 422）。
 * 对不上就两格都不带、这一轮照发（后端照不带时那一套），说一句——不能为了这两格把作者这一轮打掉。
 */
export function ticksFit(ticks: ContextTicks): boolean {
  return (
    Array.isArray(ticks.includedRuleIds) &&
    ticks.includedRuleIds.every((one) => typeof one === "string") &&
    typeof ticks.contextIncluded === "object" &&
    ticks.contextIncluded !== null &&
    !Array.isArray(ticks.contextIncluded) &&
    Object.values(ticks.contextIncluded).every((one) => typeof one === "boolean")
  );
}

/** 只管这一轮的那几样（`RunParams.once`）。普通输入框发的一轮就是 `NO_SEND_ONCE`。 */
export type SendOnce = {
  /** 这一轮是「在此基础上继续修改」哪一条提议（L7）。`null` = 普通的一轮。 */
  readonly derivedFromItemId: string | null;
  /** 这一轮是照哪个方向说的（T8，`DirectionPick`）。`null` = 这一轮不是照方向写的。~~`chosenDirectionId: string | null`~~。 */
  readonly direction: DirectionPick | null;
  /** 作者在「上下文」里点名这一轮直接带上的技能 id（作者 10-10）。空 = 没点名。 */
  readonly forcedSkillIds: readonly string[];
  /** 这一句引用的是上文哪一块（作者 10-11，`quote.ts`）：气泡顶上那一条引用块。`null` = 不引用（底下输入框发的一律是这个）。 */
  readonly quote: QuoteTarget | null;
  /**
   * 自动模式替作者发的这一轮（作者 10-21，`autoMode.ts`）：哪一次开跑、第几步。`null` = 作者自己发的（第 0 步那一句也是作者自己的话，不带）。
   * 可以不写：没写的就是 `null`。
   */
  readonly auto?: RoundAuto | null;
  /**
   * 作者在交接单卡上点了「开始撰写」（~~批准，开始写~~，返修 fix2 改字；作者 10-26 再改，`HandoffCard`）：批准哪一张、照第几版。后端在这一轮里、对话模型开口之前核过版本再交给正文模型写
   * （be 单子「10-26 再改」第 3 条）。`null` / 不写 = 这一轮不是批准。
   */
  readonly approveHandoff?: { readonly id: string; readonly version: number } | null;
  /**
   * 作者这句话里 @ 点名的几样（作者 11-21，单子 order-mention-link；合同 `contracts/round-mentions.json`）：那句话里原样是「@名字」，这里是位置表。
   * 后端核过存下、开场那一段告诉 AI 每一个是哪个 id。不写 / 空 = 没点名（整格不带）。
   */
  readonly mentions?: readonly RoundMention[];
};

function ticksFields(ticks: ContextTicks | undefined): { includedRuleIds?: string[]; contextIncluded?: Record<string, boolean> } {
  if (ticks === undefined) return {};
  if (!ticksFit(ticks)) {
    console.warn("这一轮清单里勾没勾的形状不对，两格都不带（后端照不带时那一套）", ticks);
    return {};
  }
  return { includedRuleIds: [...ticks.includedRuleIds], contextIncluded: { ...ticks.contextIncluded } };
}

export const NO_SEND_ONCE: SendOnce = { derivedFromItemId: null, direction: null, forcedSkillIds: [], quote: null, auto: null };

/**
 * `HttpAgent` 加上这条路要的 header 与 `forwardedProps`。
 *
 * 覆盖 `requestInit` 而不是在 `runAgent` 的参数里传，是因为发起这一轮的是
 * `useAgUiRuntime`，不是我们——参数那条路我们插不进去。`requestInit` 每次请求都
 * 会被调一次，读的是 `params` 当下的值，于是「换了此刻之后发的那一轮用新的此
 * 刻」是构造出来的，不是要记得同步的。
 */
export class NavelStarAgent extends HttpAgent {
  /** 活的引用：调用方改它，下一次请求就用新的。 */
  params: RunParams;
  /**
   * 每一轮请求拼好那一下报一声这一轮的 AG-UI runId（作者 2026-10-15）：后端把它和这一轮的用量记在一起，这一轮回完，`CollabThread` 按它去要
   * 用量和模型（`loadRunMeta`）。后端存这一轮用的 id 是自己起的，前端只知道这一个。
   */
  private readonly onRun: ((runId: string) => void) | undefined;

  constructor(config: {
    url: string;
    threadId: string;
    params: RunParams;
    fetch?: HttpAgentFetchFn;
    onRun?: (runId: string) => void;
  }) {
    super({ url: config.url, threadId: config.threadId, fetch: config.fetch });
    this.params = config.params;
    this.onRun = config.onRun;
  }

  protected override requestInit(input: RunAgentInput): RequestInit {
    this.onRun?.(input.runId);
    const { threadId, focus, nowTimeId, contextText, includeRecap, ruleScopes, ticks, once } = this.params;
    const { derivedFromItemId, direction, forcedSkillIds, quote } = once;
    const auto = once.auto ?? null;
    const approveHandoff = once.approveHandoff ?? null;
    const mentions = once.mentions ?? [];
    // 在这里读，不存进 `params`：`requestInit` 每次请求现调一次，读到的就是发出去这一刻的（同上面「此刻」那一句）。
    const agentChoice = chosenAgent();
    // 写请求要的那个头（`api/writeHeader.ts`，单子 WRITEHEADER）：这一轮不经 `attempt`，自己带。
    const headers: Record<string, string> = {
      ...WRITE_HEADERS,
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      "x-agent-thread-id": threadId,
      "x-agent-focus": focusHeader(focus),
    };
    // 「初始」是 `null`，而 header 里没有「传了一个 null」这种写法——不带这个头
    // 与传 null 在服务端是同一件事，所以不带。
    if (nowTimeId !== null) headers["x-agent-now-time-id"] = nowTimeId;
    return {
      method: "POST",
      headers,
      body: JSON.stringify({
        ...input,
        // 服务端会清空它。这里也不放，省得下一个人看到一个非空的 tools 以为前端
        // 工具是能用的。
        tools: [],
        /*
          `derivedFromItemId` **没有就整格不带**，不是带一个 `null`。服务端那一侧
          （`backend/agent.py` 的 `_derived_from_item_id`）判的是「键在不在」：键在
          而值不是非空字符串，它抛 `forwardedProps.derivedFromItemId must be a
          non-empty string` → 整轮 400。也就是说带 `null` 不是「等于没带」，是把每一
          轮普通对话都打死。
        */
        forwardedProps: {
          ...input.forwardedProps,
          contextText,
          // 布尔，永远带着：`false` 是作者的取舍，不是「没设置」。
          includeRecap,
          // ~~canDecide: true~~：第 6 批收官（order-adopt-b6）后全部 69 类均由后端直接采纳，不再走前端等待桥。
          // 同下：没有就整格不带（后端按「键在不在」判，不带是每一条守则都带了全文）。
          ...(ruleScopes === undefined ? {} : { ruleScopes: [...ruleScopes] }),
          /*
            这一轮清单里勾没勾（EXP-BATCH4 单 16 · I2）：勾着的守则 id（一条都没勾是 `[]`，**不是不带**——不带后端当每一条都勾着）、守则以外每一条带没带。
            后端照它定写入工具返回里附哪几条守则、正文模型那一份放哪几条、`read_context_list` 报的 `included`。交接单批准那一轮、自动模式替作者发的那几轮
            走的都是这一处，一样带。形状对不上就两格都不带（`ticksFit`）。
          */
          ...ticksFields(ticks),
          ...(derivedFromItemId === null ? {} : { derivedFromItemId }),
          /*
            同上：没有就整格不带。后端那一侧同样按「键在不在」判。点了 AI 给的方向带 `chosenDirectionId`；「其他：我自己说」带
            `customDirection: true`、**不带** `chosenDirectionId`（两样只会有一样，`DirectionPick` 是并集）。
          */
          ...(direction === null
            ? {}
            : direction.kind === "offered"
              ? { chosenDirectionId: direction.id }
              : { customDirection: true }),
          // 同上：没点名就整格不带（后端按「键在不在」判，空的也当没点名）。
          ...(forcedSkillIds.length === 0 ? {} : { forcedSkillIds: [...forcedSkillIds] }),
          /*
            同上：不引用就整格不带。三格原样交（`kind`、`targetId`、`label`），后端核过指向的东西在这条对话里才存；对不上它只是不存，
            这一轮照发（`backend/agent.py` 的 `_round_quote`）。模型那一侧不读它。
          */
          ...(quote === null ? {} : { quote: { kind: quote.kind, targetId: quote.targetId, label: quote.label } }),
          /*
            自动模式替作者发的这一轮（作者 10-21）：恰好两格 `{runId, step}`，后端记进 `round_auto`，读对话时这一轮回一格 `auto`，气泡上「AI 自动」
            读它。作者自己发的整格不带（后端按「键在不在」判，形状不对整轮 422）。
          */
          ...(auto === null ? {} : { auto: { runId: auto.runId, step: auto.step } }),
          /*
            批准交接单那一轮（作者 10-26 再改）：恰好两格 `{id, version}`——**版本号必带**，后端拿它核作者批准的就是现在那一版（AI 刚改过就不写，交接单不动）。
            不是批准的一轮整格不带。
          */
          ...(approveHandoff === null ? {} : { approveHandoff: { id: approveHandoff.id, version: approveHandoff.version } }),
          /*
            @ 点名（作者 11-21，单子 order-mention-link）：没点名就整格不带（同 quote，后端按「键在不在」判）。只交合同那五格；对不上的那一项后端丢掉、这一轮照发。
          */
          ...(mentions.length === 0
            ? {}
            : { mentions: mentions.map((one) => ({ kind: one.kind, targetId: one.targetId, label: one.label, start: one.start, end: one.end })) }),
          /*
            这一轮用哪个模型、想多久：**发出去这一刻**选择器上显示的那一个（`settings/store.ts` 的 `chosenAgent`，作者刚选、`PUT
            /settings/agent` 还没落地的也算）。后端照它用、不读设置（作者 10-15：「偶现切换模型不生效，或看似生效实则还在用之前模型」——
            从前这一轮让后端去读设置，写盘慢一点时读到的是上一个）。设置还没读回来时整格不带，后端照旧读设置。
          */
          ...(agentChoice === null ? {} : { agentChoice }),
        },
      }),
      signal: this.abortController.signal,
    };
  }

  override clone(): NavelStarAgent {
    const copy = super.clone() as NavelStarAgent;
    // 抄的是引用，不是值：克隆出来的那个也要跟着焦点和此刻走。
    copy.params = this.params;
    return copy;
  }
}

/**
 * 把非 2xx 的响应翻译成一条 `ChatFailure`，再原样放行。
 *
 * 为什么在 fetch 这一层拦：`useAgUiRuntime` 的 `onError` 只拿得到一个
 * `Error`，状态码和响应体在那之前就被吃掉了，而 422 / 503 要说的是两句
 * 完全不同的话——分不出状态码就只能都说成「出错了」。（~~409~~：那是焦点锁的错码，⑤-2 之后
 * 服务端不再锁焦点，未知的 409 落到通用失败。）
 */
export function makeChatFetch(
  onFailure: (failure: ChatFailure) => void,
  baseFetch: typeof fetch = fetch,
  /** 后端收下了这一轮（2xx）：本轮带上的技能这时才从「上下文」里清掉（`CollabThread` 的 `onForcedSkillsAccepted`）。 */
  onAccepted?: () => void,
): HttpAgentFetchFn {
  return async (url, init) => {
    let response: Response;
    try {
      response = await baseFetch(url, init);
    } catch (error) {
      /*
        作者在后端开流之前就按了停止（EXP-BATCH3 单 13 · U7）：请求是被 abort 掉的，不是连不上——不报失败，这一轮只是「已停止」（同读流那一段 `watchStream`
        认 `signal.aborted`）。~~一律「连不上本机后端」~~：后端好好的，这句把人往重启、刷新那边引。窗口平常几十到一百多毫秒，后端刚起、上一轮还在收尾时
        （`_settle_previous_rounds`，最多 10 秒）宽得多。
      */
      if (init?.signal?.aborted !== true) onFailure(classifyChatFailure(null, null));
      throw error;
    }
    if (response.ok) onAccepted?.();
    if (!response.ok) {
      const body = await response
        .clone()
        .json()
        .catch(() => null);
      onFailure(classifyChatFailure(response.status, body));
      return response;
    }
    // 2xx 却不是对话流（一页网页、一份 JSON）：端口上答话的不是这个后端（作者 10-21「出错说人话」，同连不上后端那一类说）。
    const wrong = notEventStream(response.headers.get("content-type"));
    if (wrong !== null) {
      onFailure(wrong);
      return response;
    }
    return watchStream(
      response,
      init?.signal,
      (event) => onFailure(classifyRunError(event)),
      (error) => onFailure(streamInterrupted(error)),
    );
  };
}

/**
 * 流里那一条 `RUN_ERROR`（作者 10-21「出错说人话」）：后端带着 `code`、中文、`rawEvent.detail` 里的原文发来，可 `useAgUiRuntime` 的 `onError`
 * 只拿得到一个 `Error`（`message` 和 `code`），原文那一格到不了。所以在 fetch 这一层自己读响应体：一块一块原样往下交，读到 `RUN_ERROR` 那一块
 * 就报——报在交给 `@ag-ui/client` 之前，`onError` 晚到一步，`setFailure` 的「先到的算」留下的是这一份。
 *
 * 读到一半读不下去（读流时的网络错误：后端半路没了、连接被掐断）也在这里认：连不上后端那一类（「连接中途断了」，CONTROL 10-21 定），各家浏览器
 * 报的那一句英文不一样，认的是「读的那一下抛了」，不认话。作者点了停止（请求被 abort）不算。
 */
function watchStream(
  response: Response,
  signal: AbortSignal | null | undefined,
  onRunError: (event: { message?: unknown; code?: unknown; rawEvent?: unknown }) => void,
  onInterrupted: (error: unknown) => void,
): Response {
  if (response.body === null) return response;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  const read = (text: string) => {
    buffered += text;
    const blocks = buffered.split(/\r?\n\r?\n/);
    buffered = blocks.pop() ?? "";
    for (const block of blocks) {
      if (!block.includes("RUN_ERROR")) continue;
      const data = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
      try {
        const event = JSON.parse(data) as { type?: unknown; message?: unknown; code?: unknown; rawEvent?: unknown };
        if (event.type === "RUN_ERROR") onRunError(event);
      } catch {
        // 读不懂的那一块交给 `@ag-ui/client` 自己报（那是「格式乱了」那一类）。
      }
    }
  };
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (error) {
        const stopped = signal?.aborted === true || (error instanceof DOMException && error.name === "AbortError");
        if (!stopped) onInterrupted(error);
        controller.error(error);
        return;
      }
      if (chunk.done) {
        read(`${decoder.decode()}\n\n`);
        controller.close();
        return;
      }
      read(decoder.decode(chunk.value, { stream: true }));
      controller.enqueue(chunk.value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

export type ModelProbe =
  | { kind: "configured" }
  | { kind: "not_configured"; message: string }
  /** 配了，但这本书指定的那个本机没启用。停用的动作相同，说的话不同。 */
  | { kind: "unavailable"; message: string }
  | { kind: "unreachable" };

/**
 * 有没有配模型 —— 一次零副作用的探测。
 *
 * 全应用只有 `/agent/chat` 这一条 agent 路由，没有能力／健康端点，所以「配没配」
 * 只能靠 POST 一次才知道。麻烦的是一次正常的 POST 会真的跑一轮、真的落一条
 * round 进作品包。
 *
 * 空请求体绕开了这件事，因为服务端的顺序是：先查模型 → 再读 body → 再校验焦点。
 * 于是
 *
 * - 没配模型：`503 {"error":"model_not_configured"}`（在读 body 之前就返回了）
 * - 配了、但这本书那个没启用：`503 {"error":"model_unavailable"}`（同上，
 *   后端 `agent.py:132` 在同一个位置抛）
 * - 配了模型：`400 request body must be non-empty JSON`（在校验焦点之前就返回了）
 *
 * 两条路都没走到建 thread / 落 round。**实测过**：探测之后 `collab.sqlite3` 的
 * `thread` 表里没有 `model-probe` 这一行。
 *
 * 判据是**错误码白名单**，不是状态码：`503` 在这个后端上不只表示「模型的事」，
 * 写入排队冲突走的也是 `503`（`backend/app.py:361` 的 `write_busy_handler` 返回
 * `{"error": "write_busy"}`）。按状态码判，一次正好撞上的写入冲突就会让整格对话
 * 停用，并且告诉作者「去配模型」——而他的模型一点问题都没有，配了也不会好。
 *
 * 白名单里只有 `model_not_configured` 和 `model_unavailable` 两个。**其余 503 一
 * 律当「配了」**，行为和这次改动之前一个字不差：把一个未知的失败读成「没配模型」，
 * 作者会去改一个本来就没错的配置。
 */
export async function probeModel(baseFetch: typeof fetch = fetch): Promise<ModelProbe> {
  let response: Response;
  try {
    response = await baseFetch(AGENT_CHAT_URL, {
      method: "POST",
      headers: { ...WRITE_HEADERS, "x-agent-thread-id": PROBE_THREAD_ID },
    });
  } catch {
    return { kind: "unreachable" };
  }
  if (response.status !== 503) return { kind: "configured" };
  const body = await response.json().catch(() => null);
  const failure = classifyChatFailure(503, body);
  if (failure.kind === "model_not_configured") {
    return { kind: "not_configured", message: failure.message };
  }
  if (failure.kind === "model_unavailable") {
    return { kind: "unavailable", message: failure.message };
  }
  return { kind: "configured" };
}

/**
 * 把这条脉络已经发生过的轮次读回来。
 *
 * 三种结果各有各的下一步，**不能合并**：
 *
 * - `404` → `absent`。服务端明确说这条脉络没有过一轮，可以安心画成空的。
 * - `422` → `unreadable`。作品包里的协作记录这一版读不动，那句话原样显示，
 *   不提示换焦点、不清作品包（与 `/agent/chat` 的 422 是同一件事）。
 * - 其它任何读不成的情况 → `unsupported`。这是一次**失败**，不是「这条脉络是
 *   空的」；画成空的，作者看到的是「我上次说的话没了」。
 */
/** `loadRunMeta` 的三种结果：要到了；还没存下（停掉的那一轮正在存）或不在这条对话里（404）；读不了（连不上、不是 2xx、认不出）。 */
export type RunMetaResult = { readonly kind: "ok"; readonly meta: RoundMeta } | { readonly kind: "absent" } | { readonly kind: "failed" };

/**
 * 本次会话里刚回完的那一轮用了多少、用的哪个模型（`GET /agent/threads/{threadId}/runs/{runId}/meta`，作者 2026-10-15）：按发出去时带的
 * AG-UI runId 要（`NavelStarAgent` 的 `onRun`），不重读整条对话。
 */
export async function loadRunMeta(threadId: string, runId: string, baseFetch: typeof fetch = fetch): Promise<RunMetaResult> {
  let response: Response;
  try {
    response = await baseFetch(`${agentThreadUrl(threadId)}/runs/${encodeURIComponent(runId)}/meta`, {
      headers: { Accept: "application/json" },
    });
  } catch {
    return { kind: "failed" };
  }
  if (response.status === 404) return { kind: "absent" };
  if (!response.ok) return { kind: "failed" };
  try {
    const meta = parseRoundMeta(await response.json());
    return meta === null ? { kind: "failed" } : { kind: "ok", meta };
  } catch {
    return { kind: "failed" };
  }
}

/**
 * 一轮结束以后问的那一条（合同 `AgentRunTitle`，作者 11-18，单子 order-ai-thread-title；`worker-out/thread-title-be/iface.md` 第 3 节）：这条对话现在的标题、
 * 这一轮之后 AI 真换了没有（`changed`）、等满了还没问完（`pending`，再问一次）。
 */
export type RunTitle = {
  readonly title: string | null;
  readonly titleAt: string | null;
  readonly changed: boolean;
  readonly pending: boolean;
};

/** 认 `AgentRunTitle`；认不出是 `null`。 */
export function parseRunTitle(body: unknown): RunTitle | null {
  if (typeof body !== "object" || body === null) return null;
  const { title, titleAt, changed, pending } = body as Record<string, unknown>;
  const text = (value: unknown) => value === null || typeof value === "string";
  if (!text(title) || !text(titleAt) || typeof changed !== "boolean" || typeof pending !== "boolean") return null;
  return { title: title as string | null, titleAt: titleAt as string | null, changed, pending };
}

/**
 * `GET /agent/threads/{threadId}/runs/{runId}/title`：后端等这一轮收完、再等管这一轮的那一次起标题问完才回（最多四十几秒），所以**不挡任何东西**——问的人
 * 自己在后面等着。`runId` 同 `loadRunMeta`。没有这条对话（404）、连不上、不是 2xx、认不出都是 `null`（标题不动，不报错）。
 */
export async function loadRunTitle(threadId: string, runId: string, baseFetch: typeof fetch = fetch): Promise<RunTitle | null> {
  let response: Response;
  try {
    response = await baseFetch(`${agentThreadUrl(threadId)}/runs/${encodeURIComponent(runId)}/title`, {
      headers: { Accept: "application/json" },
    });
  } catch {
    return null;
  }
  if (!response.ok) return null;
  try {
    return parseRunTitle(await response.json());
  } catch {
    return null;
  }
}

export async function loadStoredThread(
  threadId: string,
  baseFetch: typeof fetch = fetch,
): Promise<StoredThread> {
  let response: Response;
  try {
    response = await baseFetch(agentThreadUrl(threadId), {
      headers: { Accept: "application/json" },
    });
  } catch {
    return { kind: "unsupported" };
  }
  if (response.status === 404) return { kind: "absent" };
  if (response.status === 422) {
    const body = await response.json().catch(() => null);
    const failure = classifyChatFailure(422, body);
    return failure.kind === "history_unreadable"
      ? { kind: "unreadable", message: failure.message }
      : { kind: "unsupported" };
  }
  if (!response.ok) return { kind: "unsupported" };
  const body = await response.json().catch(() => null);
  return parseStoredThread(body);
}

/** 问一次替身的结局：拿到了这一步；出错（照「出错说人话」那一套说的那一句、原文）；作者半路停了（请求掐掉了）。 */
export type AutoStepOutcome =
  | { kind: "ok"; reply: AutoStepReply }
  | { kind: "failed"; message: string; detail: string | null }
  | { kind: "aborted" };

/**
 * 替身那一次出错时说什么（CONTROL 10-21：「替身那一次出错回 502 `{error: "auto_step_failed", code, message, detail}`，照『出错说人话』摆」）：
 * 认得出的 `code` 照这一头那张表说（同 `classifyRunError`，不用后端 `message` 那一份），认不出说 `AUTO_STEP_UNKNOWN`，原文进「详情」。别的状态码
 * （没配模型的 503、连不上的 502 / 504、404……）照 `/agent/chat` 那一套分。
 */
export function autoStepFailure(status: number | null, body: unknown): { message: string; detail: string | null } {
  const record = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : null;
  if (status === 502 && record?.error === "auto_step_failed") {
    const code = record.code;
    const detail = typeof record.detail === "string" && record.detail !== "" ? record.detail : null;
    // 替身那一次已经自动重试过一次又失败了（合同 `contracts/auto-retry.json` 的 `autoStep.failure.autoRetried`）：同协作栏那一轮，前面加「已自动重试 1 次。」。
    const retried = record.autoRetried === true ? AUTO_RETRIED_PREFIX : "";
    if (typeof code === "string" && Object.prototype.hasOwnProperty.call(RUN_ERROR_SENTENCES, code)) {
      return { message: `${retried}${RUN_ERROR_SENTENCES[code as keyof typeof RUN_ERROR_SENTENCES]}`, detail };
    }
    return { message: `${retried}${AUTO_STEP_UNKNOWN}`, detail };
  }
  const failure = classifyChatFailure(status, body);
  return { message: failure.message, detail: failure.detail ?? null };
}

/**
 * 问一次替身（`POST /agent/threads/{threadId}/auto-step`，be 那一单）：第 `step` 步该怎么拍板、说什么。模型、思考深度照这一刻选择器上那一个
 * （`chosenAgent`，同一轮对话那一格）；`signal` 是作者半路停下时掐掉它的那一下。
 *
 * `needsAuthor`（H1 跟进单 order-fe-standin-needs-author，合同 `contracts/no-overwrite.json` 的 `autoStep.needsAuthor`）：这一刻这条对话待处理的
 * 提议里，替作者按的那只手会挡下、报 `needs_author` 的那几条（`needsAuthor.ts` 的 `needsAuthorMarks`，已经照合同截好）——替身拍板之前就知道，那一步
 * 说给作者听。**空的不带这一格**（合同：给空数组同不带），老请求照旧。不是一道闸：那只手照旧是最后一道。
 */
export async function requestAutoStep(
  threadId: string,
  body: { goal: string; runId: string; step: number; maxSteps: number | null; needsAuthor?: readonly NeedsAuthorMark[] },
  signal: AbortSignal,
  baseFetch: typeof fetch = fetch,
): Promise<AutoStepOutcome> {
  const { needsAuthor, ...rest } = body;
  let response: Response;
  try {
    response = await baseFetch(`${agentThreadUrl(threadId)}/auto-step`, {
      method: "POST",
      headers: { ...WRITE_HEADERS, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        ...rest,
        ...(needsAuthor === undefined || needsAuthor.length === 0
          ? {}
          : { needsAuthor: needsAuthor.map((one) => ({ itemId: one.itemId, why: one.why })) }),
        agentChoice: chosenAgent(),
      }),
      signal,
    });
  } catch (error) {
    if (signal.aborted) return { kind: "aborted" };
    const failure = autoStepFailure(null, null);
    return { kind: "failed", message: failure.message, detail: error instanceof Error ? error.message : String(error) };
  }
  const payload: unknown = await response.json().catch(() => null);
  if (signal.aborted) return { kind: "aborted" };
  if (!response.ok) return { kind: "failed", ...autoStepFailure(response.status, payload) };
  const reply = parseAutoStepReply(payload);
  if (reply === null) return { kind: "failed", message: AUTO_STEP_UNKNOWN, detail: `回包认不出：${JSON.stringify(payload)}` };
  return { kind: "ok", reply };
}

/*
  停下以后让后端收手、告诉前端它写完了什么（EXP-BATCH5 单 23 · R3，单子 order-fe-auto-stop；合同 `contracts/auto-stop.json`，前端这一侧对拍在
  `autoStop.contract.test.ts`）。前端掐断请求，后端不会因为断开停下（uvicorn 那一层只记一下断开、接口照跑完），所以要另发一次明说。
*/

/** 等后端答 stop 最多几秒（合同 `stop.waitSeconds`）：这一次有一步正在后端跑的，stop 等它收完再回，等满了照已经写进书的回。 */
export const AUTO_STOP_WAIT_SECONDS = 60;
/** 等这一轮在后端收完最多几秒（合同 `settled.waitSeconds`）：等满了回 `settled: false`。 */
export const RUN_SETTLE_WAIT_SECONDS = 30;
/** 后端那一头等满以后、回包走到这里之前再多给几秒；再不回就当没回来（换网、连接挂死）。 */
const ANSWER_MARGIN_MS = 15_000;

/** 全自动模式里点停止：`POST /agent/threads/{threadId}/auto-step/stop`（合同 `stop.path`）。 */
export function autoStopUrl(threadId: string): string {
  return `${agentThreadUrl(threadId)}/auto-step/stop`;
}

/** stop 的体（合同 `stop.body`）：这一次全自动的 id，同 `auto-step` 体里那一个。 */
export function autoStopBody(runId: string): { runId: string } {
  return { runId };
}

/** 聊天停下以后等这一轮收完：`GET /agent/threads/{threadId}/runs/{runId}/settled`（合同 `settled.path`），`runId` 是这一轮发出去时带的 AG-UI runId。 */
export function runSettledUrl(threadId: string, runId: string): string {
  return `${agentThreadUrl(threadId)}/runs/${encodeURIComponent(runId)}/settled`;
}

const isIdList = (value: unknown): value is string[] => Array.isArray(value) && value.every((one) => typeof one === "string");

/** stop 回包（合同 `stop.response`：`stopped` 恒为 `true`、`adopted` 是停下生效之前已经写进书的条目 id）；认不出是 `null`。 */
export function parseAutoStopReply(body: unknown): { adopted: string[] } | null {
  if (typeof body !== "object" || body === null) return null;
  const { stopped, adopted } = body as Record<string, unknown>;
  return stopped === true && isIdList(adopted) ? { adopted: [...adopted] } : null;
}

/** settled 回包（合同 `settled.response`：`runId`、`settled`、`adopted` 是这一轮 AI 采纳成了的条目 id）；认不出是 `null`。 */
export function parseRunSettled(body: unknown): { runId: string; settled: boolean; adopted: string[] } | null {
  if (typeof body !== "object" || body === null) return null;
  const { runId, settled, adopted } = body as Record<string, unknown>;
  return typeof runId === "string" && typeof settled === "boolean" && isIdList(adopted) ? { runId, settled, adopted: [...adopted] } : null;
}

/** 那两条的结局：认出回包了；没回来（连不上、换网、不是 2xx、等过了头、回包认不出），`detail` 是为什么（只进日志）。 */
export type StopAnswer<T> = { kind: "ok"; value: T } | { kind: "failed"; detail: string };

async function askWithin<T>(
  url: string,
  init: RequestInit,
  waitMs: number,
  parse: (body: unknown) => T | null,
  baseFetch: typeof fetch,
): Promise<StopAnswer<T>> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), waitMs);
  try {
    const response = await baseFetch(url, { ...init, signal: timeout.signal });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) return { kind: "failed", detail: `${response.status} ${JSON.stringify(payload)}` };
    const value = parse(payload);
    return value === null ? { kind: "failed", detail: `回包认不出：${JSON.stringify(payload)}` } : { kind: "ok", value };
  } catch (error) {
    return { kind: "failed", detail: timeout.signal.aborted ? `等了 ${waitMs} 毫秒没回来` : error instanceof Error ? error.message : String(error) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 全自动模式里作者点了停止（合同 `stop`）：后端记下这一次停了；这一次有一步正在后端跑的，写完手上那一条就收手，stop 等它收完才回。交回停下生效之前
 * 已经写进书的那几条。`keepalive`：关页面那一下（这一格跟着卸掉，`CollabThread` 卸载时也发它）也送得到，后端照样收手。
 */
export function requestAutoStop(threadId: string, runId: string, baseFetch: typeof fetch = fetch): Promise<StopAnswer<{ adopted: string[] }>> {
  return askWithin(
    autoStopUrl(threadId),
    {
      method: "POST",
      headers: { ...WRITE_HEADERS, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(autoStopBody(runId)),
      keepalive: true,
    },
    AUTO_STOP_WAIT_SECONDS * 1000 + ANSWER_MARGIN_MS,
    parseAutoStopReply,
    baseFetch,
  );
}

/** 聊天里点了「停止回复」以后，等这一轮在后端收完（合同 `settled`）：连同作者停下时还在线程里写书的那一笔 `decide_proposals`。 */
export function waitRunSettled(
  threadId: string,
  runId: string,
  baseFetch: typeof fetch = fetch,
): Promise<StopAnswer<{ runId: string; settled: boolean; adopted: string[] }>> {
  return askWithin(
    runSettledUrl(threadId, runId),
    { method: "GET", headers: { Accept: "application/json" } },
    RUN_SETTLE_WAIT_SECONDS * 1000 + ANSWER_MARGIN_MS,
    parseRunSettled,
    baseFetch,
  );
}

export const AGENT_THREADS_URL = `${API_BASE}/agent/threads`;

/** 目录里的一条脉络。`focus` 是从服务端那个自由形状的 `focus` 里认出来的。 */
export type ThreadSummary = {
  threadId: string;
  /**
   * 这一条第一轮钉在哪（服务端 `thread.focus_json` 是建起来那一轮的焦点）：某一章，或者整本书。
   * 认不出就是 `null`——**不是**丢掉这一条，见 `parseThreadList`。~~`chapterId`：只认章~~——空书上开的那一条
   * 钉在整本书上，只认章的话它和「认不出」长成同一个样子。
   */
  focus: AgentFocus | null;
  updatedAt: string;
  roundCount: number;
  /** 服务端截到 200 字；没有过任何一句话时是 `null`。 */
  firstMessage: string | null;
  /**
   * 最新一轮作者的话（协作主页每条第二行「最新：……」，作者 11-15 单子 order-tabs 5.1）：同 `firstMessage` 截 200 字、只算显示中的轮次；一轮都没有是 `null`。
   * 后端那一格（be-threadlast，同「协作对话管理」那个接口的 `lastMessage`，main 5058e55 起有）照可选读：老后端没有这一格——`undefined`，那一行不画。
   */
  lastMessage?: string | null;
  /**
   * AI 起的标题（作者 11-18，单子 order-ai-thread-title）：主页那一条第一行写它，没有（第一轮的还没回来、老对话从没起过）是 `null`、照旧写第一句。老后端没有这一格：
   * `undefined`。`titleAt` 是最近一次换标题那一刻（`threadTitles.ts` 拿它比新旧）。
   */
  title?: string | null;
  titleAt?: string | null;
  /**
   * 外部对话的来源（MCP 第一步 1b，`externalThread.ts`）：外面的 AI 工具开的这一条带客户端自报的名字，目录里标「来自 Claude Code」；网页里开的是 `null`。
   * 老后端没有这一格：`undefined`，当网页里的对话。
   */
  source?: ThreadSource | null;
};

export type ThreadList =
  | { kind: "ok"; threads: ThreadSummary[] }
  | { kind: "unsupported" };

function readString(row: Record<string, unknown>, key: string): string | null {
  const value = row[key];
  return typeof value === "string" ? value : null;
}

/**
 * 把 `GET /agent/threads` 的回包认成目录。
 *
 * `focus` 在生成出来的类型里是一个自由字典（`{[key: string]: unknown}`），所以
 * 「这条脉络钉在哪」只能在运行时认（`parseFocus`，和每一轮那边是同一个）。认不出来的照样留在目录里、`focus` 记
 * 成 `null`：一条脉络在界面上消失，比它显示成「不知道是哪一章」更难被发现。
 */
export function parseThreadList(body: unknown): ThreadSummary[] {
  if (!Array.isArray(body)) return [];
  const threads: ThreadSummary[] = [];
  for (const item of body) {
    if (typeof item !== "object" || item === null) continue;
    const row = item as Record<string, unknown>;
    const threadId = readString(row, "threadId");
    if (threadId === null) continue;
    threads.push({
      threadId,
      focus: parseFocus(row.focus),
      updatedAt: readString(row, "updatedAt") ?? "",
      roundCount:
        typeof row.roundCount === "number" && Number.isFinite(row.roundCount)
          ? row.roundCount
          : 0,
      firstMessage: readString(row, "firstMessage"),
      ...("lastMessage" in row ? { lastMessage: readString(row, "lastMessage") } : {}),
      // AI 起的标题（作者 11-18）：老后端没有这两格，`undefined`（照旧写第一句）。
      ...("title" in row ? { title: readString(row, "title"), titleAt: readString(row, "titleAt") } : {}),
      // 外部对话的来源（MCP 第一步 1b）：老后端没有这一格，`undefined`（当网页里的对话）。
      ...("source" in row ? { source: parseThreadSource(row.source) } : {}),
    });
  }
  return threads;
}

/**
 * 把整个作品包里的协作脉络目录读回来（服务端按 `updatedAt` 倒序给）。
 *
 * 只有两种结果：读到了，或者这一版读不了。`unsupported` 不能画成「一条都没
 * 有」——那会让作者以为自己以前的对话全没了。
 */
export async function loadThreadList(
  baseFetch: typeof fetch = fetch,
): Promise<ThreadList> {
  let response: Response;
  try {
    response = await baseFetch(AGENT_THREADS_URL, {
      headers: { Accept: "application/json" },
    });
  } catch {
    return { kind: "unsupported" };
  }
  if (!response.ok) return { kind: "unsupported" };
  const body = await response.json().catch(() => null);
  if (body === null) return { kind: "unsupported" };
  return { kind: "ok", threads: parseThreadList(body) };
}

/**
 * 删整条对话 / 删一轮（作者 10-07：「历史协作可以删除单轮，或删除整个thread」）。`DELETE /agent/threads/{id}`、
 * `DELETE /agent/threads/{id}/rounds/{roundId}`，只动协作库：已采纳进书里的改动留在书里。
 *
 * 结局分四种，界面各说各的：删成了（删了几轮、几条提议）；不在了（`404`，别处已经删掉——当它删成了，清单 / 对话读回来就对了）；
 * 还在跑（`409`，`detail` 原样说给作者：「这一轮还在进行，等它结束再删」）；别的失败。
 */
export type CollabDeleteOutcome =
  | { kind: "deleted"; deletedRounds: number; deletedItems: number }
  | { kind: "gone" }
  | { kind: "running"; message: string }
  | { kind: "failed"; message: string };

async function collabDelete(url: string, baseFetch: typeof fetch): Promise<CollabDeleteOutcome> {
  let response: Response;
  try {
    response = await baseFetch(url, { method: "DELETE", headers: { ...WRITE_HEADERS, Accept: "application/json" } });
  } catch {
    return { kind: "failed", message: "连不上后端，没有删。" };
  }
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (response.status === 404) return { kind: "gone" };
  if (response.status === 409) {
    const detail = typeof body?.detail === "string" ? body.detail : "这一轮还在进行，等它结束再删";
    return { kind: "running", message: detail };
  }
  if (!response.ok) {
    const detail = typeof body?.detail === "string" ? body.detail : `删除失败（${response.status}）。`;
    return { kind: "failed", message: detail };
  }
  const count = (key: string) => (typeof body?.[key] === "number" ? (body[key] as number) : 0);
  return { kind: "deleted", deletedRounds: count("deletedRounds"), deletedItems: count("deletedItems") };
}

export function deleteThread(threadId: string, baseFetch: typeof fetch = fetch): Promise<CollabDeleteOutcome> {
  return collabDelete(agentThreadUrl(threadId), baseFetch);
}

export function deleteRound(
  threadId: string,
  roundId: string,
  baseFetch: typeof fetch = fetch,
): Promise<CollabDeleteOutcome> {
  return collabDelete(`${agentThreadUrl(threadId)}/rounds/${encodeURIComponent(roundId)}`, baseFetch);
}

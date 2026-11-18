import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * 一个本地的 OpenAI 兼容服务商（`/v1/models`、流式 `/v1/chat/completions`），**记下每一次对话请求里的 `model` 和 `reasoning_effort`**。
 *
 * 用它问「这一轮真用的是哪个模型」：浏览器 → vite → uvicorn 一条都不拦，uvicorn 往外那一跳敲的是这里的真端口，收到什么由这里记。和
 * `profile-view-edit.spec.ts` 的那个假服务商同一个意思：不起真模型、不出本机。
 *
 * 回话带的 `model` 就是请求里的那个（真服务商回包里的 model 名就是它用的那一个）；`served` 给了就换成它，问「回包里的名字和请求的不一样」。
 * `hold` 打开时回话先吐一句、再停在闸上，`release()` 才说完——拿来做「生成中」。
 *
 * 每一轮的用量那一单（作者 2026-10-15）另加两样：`usage(…)` 让收尾那一块带上用量（OpenAI 的写法，`null` = 不带，像不回用量的中转）；
 * `pace(first, speaking)` 是回话的节奏——吐第一块之前停 `first` 毫秒、吐完头一句到说完之间停 `speaking` 毫秒（问耗时、首字、TPS）。
 * `trickle(count, every)`（作者 10-16：进行中那一行一直更新）：头一句之后再一个字一个字吐 `count` 块「字」，块与块之间停 `every` 毫秒——问「边跑边动」。
 * `parallelTools(calls, pieces)`（作者 10-21 转来的另一位用户的包：`gemini-4-argon` 走中转，一次并行调 5 个工具、参数片段交错着回）：照 Gemini
 * 中转那样回——每一轮头一次被问（请求里还没有工具结果）先一块一个把这几个调用都开起来（`tool_calls[i]` 带 id、名字、空参数），再把每一个的参数
 * 切成 `pieces` 截、倒着轮着发（最后一个、倒数第二个……第一个，再下一截）；工具结果回来之后那一次、不带工具的那种（读章顺手写摘要）照旧回话。
 * `leadTools(lead, calls)`（作者 10-28 版本卡组返修：「正在生成」只在第一个字到之前）：这一轮头一次被问（最后一条作者的话之后还没有工具结果——前几轮的
 * 工具结果在历史里也照样认得出是新的一轮，和 `parallelTools` 只看「有没有工具结果」不同）先吐 `lead` 这一句（空串就不吐），`hold` 开着就停在这一句
 * 之后，再一块调这几个工具；工具结果回来之后那一次照旧回话。拿来问「先出字、再出卡」那一路。`null` 还原。
 * `say(text)`（作者 10-21 转来的使用意见第 7 条：回复里的段号能点）：对话那一次（带工具的）回这一段话、不回「收到（…）。」；`null` 还原。
 * `fail(how)`（作者 10-21「出错说人话」）：对话那一次照服务商出错的样子回——`"empty"` 是 200 的流里一块都没有（模型那一层报「Streamed response
 * ended without content or tool calls」），`{ status, body }` 是那个状态码加一份 JSON 错误（401、429、带 context length 的 400……）。`null` 还原。
 * `standIn(answers)`（作者 10-21 自动模式）：替身那一次（`backend/auto_step.py`，pydantic-ai 结构化输出——请求里只有一个 `final_result` 工具、不流式）
 * 按先后一次回一份：`{decisions, next}` 照原样当 `final_result` 的参数回，`{ fail }` 照 `fail` 那两种回法。用完了回 `stop`「桩里没有了」。替身那几次
 * 不进 `seen`（那是对话那几次），记在 `standInSeen`。`holdStandIn()` 让之后到的替身那一次停在闸上，`releaseStandIn()` 放——拿来做「替身还在想」。
 * 索引那一次（作者 10-26 设置里的索引层，`backend/organizer.py`：pydantic-ai 结构化输出，手上也只有一个 `final_result` 工具，但它的参数里有
 * `summary`）：照交过来的那一章（「章标题：…」和一行一段的「[N] …」）回一份确定的摘要、关键事件、出场名字、埋下 / 回收（`organizerDigest`，
 * `organize(fn)` 换成用例自己的）。不进 `seen` / `standInSeen`，记在 `organizerSeen`；`holdOrganizer()` 让之后到的那一次停在闸上、
 * `releaseOrganizer()` 放——拿来做「正在索引第几章」。
 * 索引闲下来以后那几次（第 2a / 2b 步，be）：并叫法（`name_index`，参数是 `groups`）回「一组都不并」，段摘要（`book_map`，参数只有 `summary`）
 * 回一句固定的段摘要，记账（`open_threads`，参数是 `opened` / `resolved`）回「这一章什么都不记」（`ledger(fn)` 换成用例自己的，第 2d 步：
 * `recordAsIndexed` 照这一章索引里写的记）。都记在 `indexSideSeen`，不进 `organizerSeen`
 * （那是「索引一章」那几次）、不进 `standInSeen`。不认它们的话会落进替身那一支、回成格式不对：索引那一个照 1a 的规矩退避，下一章就晚 30 秒起。
 */
export type ChatSeen = {
  model: string;
  effort: string | null;
  at: number;
  closed: boolean;
  /** 这一次请求里带回来的工具结果（`role: "tool"` 那几条）：后端回给模型的原文（作者 10-21「锁定」：AI 收到的是不是那一句）。 */
  toolResults: { toolCallId: string; content: string }[];
  /** 这一次请求交给模型的工具名（`tools[].function.name`，按原样先后）：「只审不改」那一轮手上有没有会改书的工具（作者 10-21 转来的使用意见第 6 条）。 */
  tools: string[];
  /**
   * 这一次请求里每一条 user 消息的字，按先后、空一行接起来（字不是一整串的那种取其中的文字块）：开场清单（「本轮开场上下文清单」那一段）也在里面——
   * 作者 10-21 使用意见第 8 条「写作守则的适用范围」问的就是模型开场拿到的守则是全文还是只有开头。
   */
  userText: string;
};

/** `fail` 的回法：一块都没有的流，或者一个状态码加一份 JSON。 */
export type ChatFailureMode = "empty" | { status: number; body: unknown };

/** 替身那一次回什么：照原样当 `final_result` 的参数（`{decisions, next}`，形状不对后端自己报），或者照出错的样子回。 */
export type StandInAnswer =
  | {
      decisions?: readonly { itemId: string; decision: string }[];
      next: { kind: string; text?: string | null; chosenDirectionId?: string | null; reason?: string | null };
    }
  | { fail: ChatFailureMode };

/** 替身那一次请求：几时到的、交给模型的简报（用户那一条的原文）、请求关掉没有（后端那一头被掐了）。 */
export type StandInSeen = { at: number; brief: string; closed: boolean };

/** 索引那一次交过来的那一章：章标题、一段一项的正文（行首「[N] 」那几行，N 从 1 起，去掉了「[N] 」）。 */
export type OrganizerChapterInput = { title: string; paragraphs: string[] };

/** 索引那一次交回去的那一份：`final_result` 的参数，键照 `backend/organizer.py` 的 `ChapterDigestOutput`（段号 1 起）。 */
export type OrganizerDigest = {
  summary: string;
  key_events: { from_paragraph: number; to_paragraph: number; text: string }[];
  names: { name: string; kind: string }[];
  opened: { text: string; paragraph: number }[];
  resolved: { text: string; paragraph: number }[];
};

/** 索引那一次请求：几时到的、哪一章（交过来的原样）、用的哪个模型、思考深度带没带。 */
export type OrganizerSeen = { at: number; model: string; effort: string | null; chapter: OrganizerChapterInput };

/** 索引闲下来以后那几次：并叫法 / 段摘要 / 记账。 */
export type IndexSideSeen = { at: number; kind: "names" | "segment" | "ledger" };

/**
 * 记账那一次交过来的那一份（`backend/open_threads.py` 的 `prompt`，不给正文）：这一章、列出来的候选（开着的事里和这一章说的字面像的几件）、这一章索引里
 * 埋下的 / 回收的。
 */
export type LedgerPrompt = {
  chapter: string;
  candidates: { id: string; text: string }[];
  opened: { text: string; paragraph: number }[];
  resolved: { text: string; paragraph: number }[];
};

/** 记账那一次交回去的那一份：`final_result` 的参数，键照 `open_threads.output_type`（段号 1 起；`same_as` 空着是新的事）。 */
export type LedgerAnswer = {
  opened: { text: string; paragraph: number; same_as?: string }[];
  resolved: { id: string; paragraph: number }[];
};

/** 拆回记账那一次的 user 消息（`open_threads.prompt` 的几行）。 */
function ledgerPromptOf(text: string): LedgerPrompt {
  const chapter = /^这一章：(.*)$/m.exec(text)?.[1] ?? "";
  const candidates = [...text.matchAll(/^- \[(t\d+)\] (.*)（第 \d+ 章第 \d+ 段埋下）$/gm)].map((match) => ({ id: match[1], text: match[2] }));
  const section = (head: string) => {
    const from = text.indexOf(`${head}：`);
    if (from === -1) return [];
    const rest = text.slice(from + head.length + 1).split("\n");
    const items: { text: string; paragraph: number }[] = [];
    for (const line of rest.slice(1)) {
      const match = /^- (.*)（第 (\d+) 段）$/.exec(line);
      if (match === null) break;
      items.push({ text: match[1], paragraph: Number(match[2]) });
    }
    return items;
  };
  return { chapter, candidates, opened: section("埋下的"), resolved: section("回收的") };
}

/**
 * 照这一章的索引原样记（第 2d 步翻看伏笔那一块要看到真记下的账）：埋下的每一条记成一件新的事；回收的每一条，列出来的候选里字一样的那一件算回收了。
 */
export function recordAsIndexed(prompt: LedgerPrompt): LedgerAnswer {
  const resolved = prompt.resolved.flatMap((item) => {
    const found = prompt.candidates.find((one) => one.text === item.text);
    return found === undefined ? [] : [{ id: found.id, paragraph: item.paragraph }];
  });
  return { opened: prompt.opened.map((item) => ({ text: item.text, paragraph: item.paragraph, same_as: "" })), resolved };
}

/**
 * 缺省的那一份：摘要是「「章名」的摘要：第一段」，关键事件是开头两段和最后一段，名字是「沈砚」（人物）和「巡夜司」（地点），第一段埋下一件、
 * 最后一段回收一件。全由交过来的正文算出来：改了一章，交回的就跟着变。
 */
export function organizerDigest(chapter: OrganizerChapterInput): OrganizerDigest {
  const count = Math.max(1, chapter.paragraphs.length);
  const events = [{ from_paragraph: 1, to_paragraph: Math.min(2, count), text: `「${chapter.title}」开头那件事` }];
  if (count >= 3) events.push({ from_paragraph: count, to_paragraph: count, text: `「${chapter.title}」收尾那件事` });
  return {
    summary: `「${chapter.title}」的摘要：${chapter.paragraphs[0] ?? ""}`,
    key_events: events,
    names: [
      { name: "沈砚", kind: "人物" },
      { name: "巡夜司", kind: "地点" },
    ],
    opened: [{ text: `「${chapter.title}」埋下的事`, paragraph: 1 }],
    resolved: [{ text: `「${chapter.title}」回收的事`, paragraph: count }],
  };
}

/** 索引那一次的 user 消息（`organizer.chapter_prompt`）拆回那一章：「章标题：…」那一行、行首「[N] …」那几行（~~【N】~~，单子 order-be-paragraph-markers）。 */
function organizerChapterOf(text: string): OrganizerChapterInput {
  const title = /^章标题：(.*)$/m.exec(text)?.[1] ?? "";
  const paragraphs = [...text.matchAll(/^\[(\d+)\] (.*)$/gm)].map((match) => match[2]);
  return { title, paragraphs };
}

/**
 * 交接写正文（正文模型第 2 步，`handoff`；作者 10-26 再改：交接分两段）：
 *
 * - 对话那一边（带工具、手上有 `draft_handoff` 的那一次）：这条对话里还没写过交接单（历史里没有那一次调用的结果）就调一次 `draft_handoff`（参数 `args`），
 *   工具回来之后说一句 `drafted`；写过了（之后几轮、批准那一轮）就只说一句 `reply`。
 * - 正文那一边（**不带工具**、请求里有 `marker` 那一次）：回 `prose`，分 `pieces` 块流式吐，收尾那一块带 `usage`。`marker` 挑交接单里作者不会改的那一句
 *   （比如笔记里的一条细节）：作者在卡上改了「要完成什么」，交接包里就是改过的那一句，认 `goal` 认不出来。不认模型名：没选正文模型时交接打到的就是对话模型。
 */
export type HandoffPlan = {
  args: Record<string, unknown>;
  marker: string;
  prose: string;
  pieces?: number;
  /** 停在闸上时吐完前几块才停（缺省 1）。块与块之间停 `pace` 的 `speaking` 毫秒：后端进行中那一行最多一秒报一次，要看「已写 N 字」动起来，得隔一秒多再吐第二块。 */
  holdAfter?: number;
  usage?: Record<string, unknown> | null;
  drafted?: string;
  reply?: string;
  /**
   * 写交接单那一次调用的 id（缺省 `HANDOFF_CALL_ID`）。「这条对话里写过没有」认的就是它：同一条对话里要再起草一张新的（三个模式那一份：连贯写完一张，换回复核
   * 再起草一张），换一个 id 再 `handoff` 一次——历史里没有这个 id 的结果，就再调一次 `draft_handoff`（不带 `handoff_id`，后端新起一张）。
   */
  callId?: string;
};

/** 正文那一边的一次请求：问的哪个模型、带没带工具、整份请求里的字（说明、交接包都在里面），断没断。 */
export type WriterSeen = { at: number; model: string; effort: string | null; tools: string[]; text: string; closed: boolean };

/**
 * AI 人设改写那一次（单子 order-fe-persona；后端 `backend/persona.py`：不带工具、流式，user 那一条「【人设】…【作者这一轮说的话】…【原回复】…」）。
 * `reply`：改写交回的那段话（缺省：原回复前面加「（人设）」，引文原样在）；`fail`：照出错的样子回（`"empty"` = 一个字都不交）；`pieces`：切几块流。
 */
export type PersonaPlan = { reply?: string; fail?: "empty" | { status: number; body: unknown }; pieces?: number };
/** 人设改写那几次请求：`text` 是整份消息拼起来，`tools` 应该是空的。 */
export type PersonaSeen = { at: number; model: string; tools: string[]; text: string };

/**
 * 起标题那一次怎么回（单子 order-ai-thread-title；后端 `backend/thread_title.py`：一轮正常结束以后另问一次，不流式、不带工具，user 那一条里有「【现在的标题】」
 * 「【作者这一轮说的话】」「【AI 这一轮的回答】」）。`{ keep, title }`：照原样回 `{"keep": …, "title": …}` 那个 JSON；`{ raw }`：原样回这段字（拿来做
 * 「没按格式回」）；`{ fail }`：照出错的样子回（同 `fail`）。缺省是 `{ keep: true, title: "" }`——新对话照旧没有标题，原有的用例一个都不受影响。
 */
export type TitlePlan = { keep: boolean; title?: string } | { raw: string } | { fail: ChatFailureMode };
/** 起标题那几次请求：问的哪个模型、思考深度、问的时候的标题（「（还没有标题）」是 `null`）、作者这一轮的话、AI 这一轮的回答（都是发过来的样子，长的截过）、请求关掉没有。 */
export type TitleSeen = {
  at: number;
  model: string;
  effort: string | null;
  current: string | null;
  said: string;
  reply: string;
  text: string;
  closed: boolean;
};

/** 拆回起标题那一次的 user 那一条（`thread_title.title_prompt` 的三段）。 */
function titlePromptOf(text: string): Pick<TitleSeen, "current" | "said" | "reply"> {
  const between = (head: string, next: string | null) => {
    const from = text.indexOf(`${head}\n`);
    if (from === -1) return "";
    const start = from + head.length + 1;
    const end = next === null ? -1 : text.indexOf(`\n\n${next}`, start);
    return end === -1 ? text.slice(start) : text.slice(start, end);
  };
  const current = between("【现在的标题】", "【作者这一轮说的话】");
  return {
    current: current === "（还没有标题）" ? null : current,
    said: between("【作者这一轮说的话】", "【AI 这一轮的回答】"),
    reply: between("【AI 这一轮的回答】", null),
  };
}

/** 写交接单那一次工具调用的 id（对话那一边认「这条对话里写过交接单没有」）。 */
const HANDOFF_CALL_ID = "call-draft-handoff";

/** `parallelTools` 的一个调用：id、工具名、参数（整份，切截之前）。 */
export type ParallelCall = { id: string; name: string; args: Record<string, unknown> };

export type FakeChatProvider = {
  readonly baseUrl: string;
  /** 每一次 `POST /v1/chat/completions`，按到达先后。 */
  readonly seen: ChatSeen[];
  /** 之后到的对话请求先停在闸上（吐完头一句之后）。 */
  hold(): void;
  /** 放闸：停着的都说完，之后的也不再停。 */
  release(): void;
  /** 回包里的 model 名换成这个（`null` 还原成照请求回）。 */
  serve(name: string | null): void;
  /** 收尾那一块带的用量（`prompt_tokens` 那种写法）；`null`（缺省）= 不带。 */
  usage(value: Record<string, unknown> | null): void;
  /** 吐第一块之前停 `first` 毫秒，头一句到说完之间停 `speaking` 毫秒（缺省都是 0）。 */
  pace(first: number, speaking: number): void;
  trickle(count: number, every: number): void;
  /** 每一轮头一次被问时并行调这几个工具、参数切成 `pieces` 截交错着发（`null` 还原成只回话）。 */
  parallelTools(calls: readonly ParallelCall[] | null, pieces?: number): void;
  /** 每一轮头一次被问时先吐 `lead`（`hold` 开着就停在它后面），再调这几个工具（`null` 还原）。 */
  leadTools(plan: { lead: string; calls: readonly ParallelCall[] } | null): void;
  /**
   * 对话那一次照出错的样子回（`null` 还原）。`times`：只错这么多次，之后自己还原（自动重试一次那一单：第一次 503、第二次照常；不给 = 一直错）。
   */
  fail(how: ChatFailureMode | null, times?: number): void;
  /** 压缩写摘要那一次（不流式、不带工具）出错，后端记成模型出错、这次不换（单 33 第二步返修 a）；对话那一次照常。`false` 还原。 */
  failSummary(on: boolean): void;
  /** 对话那一次（带工具的）回这一段话（`null` 还原成「收到（模型名）。」）。 */
  say(text: string | null): void;
  /** 替身那几次按先后回的那几份（换掉还没用的）。 */
  standIn(answers: readonly StandInAnswer[]): void;
  /** 替身那几次请求，按到达先后。 */
  readonly standInSeen: StandInSeen[];
  /** 之后到的替身那一次先停在闸上。 */
  holdStandIn(): void;
  /** 放闸：停着的替身那几次回话，之后的也不再停。 */
  releaseStandIn(): void;
  /** 索引那几次请求，按到达先后。 */
  readonly organizerSeen: OrganizerSeen[];
  /** 并叫法、段摘要、记账那几次，按到达先后。 */
  readonly indexSideSeen: IndexSideSeen[];
  /** 索引那一次交回什么（缺省 `organizerDigest`）。 */
  organize(fn: (chapter: OrganizerChapterInput) => OrganizerDigest): void;
  /** 记账那一次交回什么（`null`，缺省：这一章什么都不记）。 */
  ledger(fn: ((prompt: LedgerPrompt) => LedgerAnswer) | null): void;
  /** 之后到的索引那一次先停在闸上（后端那一头就停在「正在索引这一章」）。 */
  holdOrganizer(): void;
  /** 交给正文模型写那一套（`null`，缺省：不调 `write_prose`，照旧回话）。 */
  handoff(plan: HandoffPlan | null): void;
  /** 正文那一边的请求，按到达先后。 */
  readonly writerSeen: WriterSeen[];
  /** 之后到的正文那一次吐完第一块就停在闸上（后端那一头就停在「正文模型在写」）。 */
  holdWriter(): void;
  /**
   * 正文那一边照出错的样子回（`{ status, body }`：那个状态码加一份 JSON 错误；`null` 还原）。拿来做「批准那一轮在正文模型开写之前就出错」（EXP-BATCH3 单 13 · U6：
   * 失败的「开始撰写」重试）：`fail` 只换对话那一次，批准那一轮对话模型开口之前正文那一边已经写完了。出错的那几次照样记进 `writerSeen`。
   */
  failWriter(how: { status: number; body: unknown } | null): void;
  /**
   * 对话那一次（带工具的）先说 `text` 这半句、再在流里报错（OpenAI 流式那种 `data: {"error": …}`），`null` 还原。拿来做「半路出错」（EXP-BATCH3 单 13 · U5）：
   * `fail` 是一开口就错，后端那一轮连存都不存；说了半句才错的那一轮后端存成 `ended: "failed"`。
   */
  breakAfter(text: string | null): void;
  /** 放闸：停着的正文那几次吐完，之后的也不再停。 */
  releaseWriter(): void;
  /** 人设改写那一次怎么回（`null` 还原成缺省：原回复前面加「（人设）」）。 */
  persona(plan: PersonaPlan | null): void;
  /** 人设改写那几次请求，按到达先后（不进 `seen`：那是对话那几次）。 */
  readonly personaSeen: PersonaSeen[];
  /** 之后到的人设改写那一次先停在闸上（一个字都还没交：屏幕上是「正在生成回复…」）。 */
  holdPersona(): void;
  /** 放闸：停着的人设改写那几次接着说。 */
  releasePersona(): void;
  /**
   * 起标题那一次怎么回（`null` 还原成缺省：保持 + 空标题，新对话就没有标题）。给一个函数就每一次照它问到的那一份现算（连着几轮各回各的）。
   */
  title(plan: TitlePlan | ((asked: TitleSeen) => TitlePlan) | null): void;
  /** 起标题那几次请求，按到达先后（不进 `seen`：那是对话那几次）。 */
  readonly titleSeen: TitleSeen[];
  /** 之后到的起标题那一次先停在闸上（后端那一头就是「这一轮已经结束、标题还没回来」）。 */
  holdTitle(): void;
  /** 放闸：停着的起标题那几次回话，之后的也不再停。 */
  releaseTitle(): void;
  /** 放闸：停着的索引那几次回话，之后的也不再停。 */
  releaseOrganizer(): void;
  close(): Promise<void>;
};

const chunk = (
  model: string,
  delta: Record<string, unknown> | null,
  finish: string | null = null,
  usage: Record<string, unknown> | null = null,
) =>
  `data: ${JSON.stringify({
    id: "fake",
    object: "chat.completion.chunk",
    created: 0,
    model,
    choices: delta === null ? [] : [{ index: 0, delta, finish_reason: finish }],
    ...(usage === null ? {} : { usage }),
  })}\n\n`;

const pause = (ms: number) => (ms > 0 ? new Promise<void>((done) => setTimeout(done, ms)) : Promise.resolve());

/** 一份参数切成 `pieces` 截（按字数，最后一截可以短）。 */
function slices(text: string, pieces: number): string[] {
  const size = Math.ceil(text.length / pieces);
  const out: string[] = [];
  for (let at = 0; at < text.length; at += size) out.push(text.slice(at, at + size));
  return out;
}

/** `parallelTools` 那一次回复的整串：开起来那几块、交错的参数那几块、收尾那一块（`finish_reason: tool_calls`）。 */
function interleavedToolCalls(model: string, calls: readonly ParallelCall[], pieces: number, usage: Record<string, unknown> | null): string {
  let out = chunk(model, { role: "assistant", content: "" });
  calls.forEach((call, index) => {
    out += chunk(model, { tool_calls: [{ index, id: call.id, type: "function", function: { name: call.name, arguments: "" } }] });
  });
  const parts = calls.map((call) => slices(JSON.stringify(call.args), pieces));
  for (let at = 0; at < pieces; at += 1) {
    for (let index = calls.length - 1; index >= 0; index -= 1) {
      const piece = parts[index][at];
      if (piece !== undefined) out += chunk(model, { tool_calls: [{ index, function: { arguments: piece } }] });
    }
  }
  return out + chunk(model, {}, "tool_calls", usage);
}

/** 替身那一次的回包（不流式的 `chat.completion`）：一次 `final_result` 调用，参数就是那一份。 */
function standInCompletion(model: string, args: unknown): string {
  return JSON.stringify({
    id: "fake-stand-in",
    object: "chat.completion",
    created: 0,
    model,
    choices: [
      {
        index: 0,
        finish_reason: "tool_calls",
        message: {
          role: "assistant",
          content: null,
          tool_calls: [{ id: "call-stand-in", type: "function", function: { name: "final_result", arguments: JSON.stringify(args) } }],
        },
      },
    ],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });
}

/** 用户那一条的原文（替身的简报）：字符串或者分段的那种都认。 */
function lastUserText(messages: readonly { role: string; content?: unknown }[]): string {
  const user = [...messages].reverse().find((message) => message.role === "user");
  if (user === undefined) return "";
  if (typeof user.content === "string") return user.content;
  if (Array.isArray(user.content)) {
    return user.content.map((part) => (typeof part === "object" && part !== null && "text" in part ? String(part.text) : "")).join("");
  }
  return "";
}

export async function startFakeChatProvider(models: readonly string[]): Promise<FakeChatProvider> {
  const seen: ChatSeen[] = [];
  const standInSeen: StandInSeen[] = [];
  let standIns: StandInAnswer[] = [];
  let holdingStandIn = false;
  const organizerSeen: OrganizerSeen[] = [];
  const indexSideSeen: IndexSideSeen[] = [];
  let organizing: (chapter: OrganizerChapterInput) => OrganizerDigest = organizerDigest;
  let ledgering: ((prompt: LedgerPrompt) => LedgerAnswer) | null = null;
  let holdingOrganizer = false;
  const organizerWaiting: (() => void)[] = [];
  const standInWaiting: (() => void)[] = [];
  let holding = false;
  let served: string | null = null;
  let usage: Record<string, unknown> | null = null;
  let rhythm = { first: 0, speaking: 0 };
  let drip = { count: 0, every: 0 };
  let parallel: { calls: readonly ParallelCall[]; pieces: number } | null = null;
  let leading: { lead: string; calls: readonly ParallelCall[] } | null = null;
  let failing: ChatFailureMode | null = null;
  /** `fail(how, times)` 还剩几次；`null` = 不限。 */
  let failsLeft: number | null = null;
  let summaryFailing = false;
  let writerFailing: { status: number; body: unknown } | null = null;
  let breaking: string | null = null;
  let saying: string | null = null;
  const waiting: (() => void)[] = [];
  let handing: HandoffPlan | null = null;
  const writerSeen: WriterSeen[] = [];
  let holdingWriter = false;
  const writerWaiting: (() => void)[] = [];
  let personaPlan: PersonaPlan | null = null;
  const personaSeen: PersonaSeen[] = [];
  let holdingPersona = false;
  const personaWaiting: (() => void)[] = [];
  let titlePlan: TitlePlan | ((asked: TitleSeen) => TitlePlan) | null = null;
  const titleSeen: TitleSeen[] = [];
  let holdingTitle = false;
  const titleWaiting: (() => void)[] = [];

  const answer = async (request: IncomingMessage, response: ServerResponse, raw: string) => {
    const body = JSON.parse(raw) as {
      model: string;
      stream?: boolean;
      reasoning_effort?: string;
      messages?: { role: string; tool_call_id?: string; content?: unknown }[];
      tools?: unknown[];
    };
    const toolResults = (body.messages ?? [])
      .filter((message) => message.role === "tool")
      .map((message) => ({
        toolCallId: String(message.tool_call_id ?? ""),
        content: typeof message.content === "string" ? message.content : JSON.stringify(message.content),
      }));
    const tools = (body.tools ?? [])
      .map((tool) => (tool as { function?: { name?: unknown } }).function?.name)
      .filter((name): name is string => typeof name === "string");
    /*
      索引那一次（`backend/organizer.py` 的 `_ask`）：手上也只有一个 `final_result`，认它的参数里有没有 `summary`（`ChapterDigestOutput`）。
      排在替身那一支前面。照不流式回（`Agent.run`）；万一是流式，就一块一个调用照流式回。
    */
    const outputSchema = (body.tools?.[0] as { function?: { parameters?: { properties?: Record<string, unknown> } } } | undefined)?.function?.parameters?.properties;
    if (tools.length === 1 && tools[0] === "final_result" && outputSchema !== undefined && "summary" in outputSchema && "key_events" in outputSchema) {
      const chapter = organizerChapterOf(lastUserText(body.messages ?? []));
      organizerSeen.push({ at: Date.now(), model: body.model, effort: body.reasoning_effort ?? null, chapter });
      if (holdingOrganizer) await new Promise<void>((done) => organizerWaiting.push(done));
      if (response.destroyed) return;
      const args = organizing(chapter);
      const name = served ?? body.model;
      if (body.stream === true) {
        response.writeHead(200, { "Content-Type": "text/event-stream" });
        response.end(interleavedToolCalls(name, [{ id: "call-organizer", name: "final_result", args }], 1, usage) + "data: [DONE]\n\n");
        return;
      }
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(standInCompletion(name, args));
      return;
    }
    // 索引闲下来以后那几次（抬头那一段）：认 `final_result` 的参数。排在替身那一支前面。
    const side =
      outputSchema === undefined
        ? null
        : "groups" in outputSchema
          ? ({ kind: "names", args: { groups: [] } } as const)
          : "summary" in outputSchema && !("key_events" in outputSchema)
            ? ({ kind: "segment", args: { summary: "这一段的段摘要。" } } as const)
            : "opened" in outputSchema && "resolved" in outputSchema && !("summary" in outputSchema)
              ? ({
                  kind: "ledger",
                  args: ledgering === null ? { opened: [], resolved: [] } : ledgering(ledgerPromptOf(lastUserText(body.messages ?? []))),
                } as const)
              : null;
    if (tools.length === 1 && tools[0] === "final_result" && side !== null) {
      indexSideSeen.push({ at: Date.now(), kind: side.kind });
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(standInCompletion(served ?? body.model, side.args));
      return;
    }
    // 替身那一次（自动模式）：手上只有 `final_result`，不流式。排在别的回法前面——它也「带着工具」。
    if (tools.length === 1 && tools[0] === "final_result") {
      const asked: StandInSeen = { at: Date.now(), brief: lastUserText(body.messages ?? []), closed: false };
      standInSeen.push(asked);
      request.on("close", () => {
        if (!response.writableEnded) asked.closed = true;
      });
      if (holdingStandIn) await new Promise<void>((done) => standInWaiting.push(done));
      if (response.destroyed) return;
      const answer = standIns.shift() ?? { next: { kind: "stop", reason: "桩里没有了" } };
      if ("fail" in answer) {
        if (answer.fail === "empty") {
          response.writeHead(200, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ id: "fake", object: "chat.completion", created: 0, model: body.model, choices: [] }));
        } else {
          response.writeHead(answer.fail.status, { "Content-Type": "application/json" });
          response.end(JSON.stringify(answer.fail.body));
        }
        return;
      }
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(standInCompletion(served ?? body.model, { decisions: answer.decisions ?? [], next: answer.next }));
      return;
    }
    /*
      不流式、不带工具的一次（`Agent(model, instructions=…).run(…)` 那种只要一段话的）：长对话压缩时 AI 归纳那一块（`backend/compaction.py` 的 `_ai_block`，
      单 33 第二步）。照不流式回一份 `chat.completion`，话同对话那一次缺省的「收到（模型名）。」，用量照 `usage` 给的带。~~落到最下面那一支回流式~~：
      不流式的客户端读不了 SSE，后端记成「模型那边出错了」、这次不换。`pace` 的那一截照样停（e2e 要看得见「正在压」）。不进 `seen`（那是对话那几次）。
    */
    /*
      起标题那一次（`backend/thread_title.py` 的 `title_prompt`）：不带工具、不流式，user 那一条里有「【现在的标题】」。排在压缩写摘要那两支前面（它也是不流式、
      不带工具的），不进 `seen`（那是对话那几次）。照 `titlePlan` 回，缺省保持 + 空标题。
    */
    const titleText = tools.length === 0 ? lastUserText(body.messages ?? []) : "";
    if (titleText.includes("【现在的标题】") && titleText.includes("【AI 这一轮的回答】")) {
      const asked: TitleSeen = {
        at: Date.now(),
        model: body.model,
        effort: body.reasoning_effort ?? null,
        ...titlePromptOf(titleText),
        text: titleText,
        closed: false,
      };
      titleSeen.push(asked);
      request.on("close", () => {
        if (!response.writableEnded) asked.closed = true;
      });
      if (holdingTitle) await new Promise<void>((done) => titleWaiting.push(done));
      if (response.destroyed) return;
      const plan = typeof titlePlan === "function" ? titlePlan(asked) : (titlePlan ?? { keep: true, title: "" });
      if ("fail" in plan) {
        if (plan.fail === "empty") {
          response.writeHead(200, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ id: "fake-title", object: "chat.completion", created: 0, model: body.model, choices: [] }));
        } else {
          response.writeHead(plan.fail.status, { "Content-Type": "application/json" });
          response.end(JSON.stringify(plan.fail.body));
        }
        return;
      }
      const content = "raw" in plan ? plan.raw : JSON.stringify({ keep: plan.keep, title: plan.title ?? "" });
      const name = served ?? body.model;
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(
        JSON.stringify({
          id: "fake-title",
          object: "chat.completion",
          created: 0,
          model: name,
          choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }],
          ...(usage === null ? {} : { usage }),
        }),
      );
      return;
    }
    if (body.stream !== true && tools.length === 0 && summaryFailing) {
      // `failSummary(true)`：压缩写摘要那一次出错（单 33 第二步返修 a）——照上面说的那种回法（流式回给不流式的客户端，后端读不了），对话那一次照常。
      await pause(rhythm.speaking);
      if (response.destroyed) return;
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.end("data: [DONE]\n\n");
      return;
    }
    if (body.stream !== true && tools.length === 0) {
      await pause(rhythm.speaking);
      if (response.destroyed) return;
      const name = served ?? body.model;
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(
        JSON.stringify({
          id: "fake-plain",
          object: "chat.completion",
          created: 0,
          model: name,
          choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: `收到（${name}）。` } }],
          ...(usage === null ? {} : { usage }),
        }),
      );
      return;
    }
    /*
      正文那一边（`handoff`）：不带工具、请求里有 `marker`。排在对话那一支前面——它不进 `seen`（那是对话那几次）。流式，一块一块吐，停在闸上时吐完
      第一块就停（后端那一头就是「正文模型在写」那一刻）。
    */
    const everything = (body.messages ?? [])
      .map((message) => (typeof message.content === "string" ? message.content : JSON.stringify(message.content ?? "")))
      .join("\n");
    /*
      人设改写那一次（`backend/persona.py` 的 `rewrite_prompt`）：不带工具，user 那一条里有「【人设】」「【原回复】」。排在正文那一支、对话那一支前面——它不进 `seen`
      （那是对话那几次，「关着人设时请求次数和现在一样」比的就是 `seen`）。流式，一块一块吐；停在闸上时一个字都还没交。
    */
    if (tools.length === 0 && everything.includes("【人设】") && everything.includes("【原回复】")) {
      personaSeen.push({ at: Date.now(), model: body.model, tools, text: everything });
      const plan = personaPlan ?? {};
      if (holdingPersona) await new Promise<void>((done) => personaWaiting.push(done));
      if (response.destroyed) return;
      if (plan.fail !== undefined) {
        if (plan.fail === "empty") {
          response.writeHead(200, { "Content-Type": "text/event-stream" });
          response.end("data: [DONE]\n\n");
        } else {
          response.writeHead(plan.fail.status, { "Content-Type": "application/json" });
          response.end(JSON.stringify(plan.fail.body));
        }
        return;
      }
      const original = everything.split("【原回复】").at(-1)?.replace(/^\n/, "") ?? "";
      const reply = plan.reply ?? `（人设）${original}`;
      const name = served ?? body.model;
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      const parts = slices(reply, Math.max(1, plan.pieces ?? 3));
      response.write(chunk(name, { role: "assistant", content: parts[0] }));
      for (let at = 1; at < parts.length; at += 1) {
        await pause(rhythm.speaking);
        if (response.destroyed) return;
        response.write(chunk(name, { content: parts[at] }));
      }
      response.write(chunk(name, {}, "stop", usage));
      response.end("data: [DONE]\n\n");
      return;
    }
    if (handing !== null && tools.length === 0 && everything.includes(handing.marker)) {
      const plan = handing;
      const asked: WriterSeen = { at: Date.now(), model: body.model, effort: body.reasoning_effort ?? null, tools, text: everything, closed: false };
      writerSeen.push(asked);
      request.on("close", () => {
        if (!response.writableEnded) asked.closed = true;
      });
      if (writerFailing !== null) {
        response.writeHead(writerFailing.status, { "Content-Type": "application/json" });
        response.end(JSON.stringify(writerFailing.body));
        return;
      }
      const name = served ?? body.model;
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      const parts = slices(plan.prose, Math.max(1, plan.pieces ?? 4));
      response.write(chunk(name, { role: "assistant", content: parts[0] }));
      for (let at = 1; at < parts.length; at += 1) {
        if (holdingWriter && at === (plan.holdAfter ?? 1)) await new Promise<void>((done) => writerWaiting.push(done));
        await pause(rhythm.speaking);
        if (response.destroyed) return;
        response.write(chunk(name, { content: parts[at] }));
      }
      if (response.destroyed) return;
      response.write(chunk(name, {}, "stop", plan.usage ?? null));
      response.end("data: [DONE]\n\n");
      return;
    }
    const userText = (body.messages ?? [])
      .filter((message) => message.role === "user")
      .map((message) =>
        typeof message.content === "string"
          ? message.content
          : Array.isArray(message.content)
            ? message.content
                .map((part) => (typeof part === "object" && part !== null && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : ""))
                .join("")
            : "",
      )
      .join("\n\n");
    const one: ChatSeen = { model: body.model, effort: body.reasoning_effort ?? null, at: Date.now(), closed: false, toolResults, tools, userText };
    seen.push(one);
    request.on("close", () => {
      if (!response.writableEnded) one.closed = true;
    });
    const name = served ?? body.model;
    const { first, speaking } = rhythm;
    // 只换对话那一次（带着工具的）：读章顺手写摘要那种照旧回话。
    if (failing !== null && (body.tools ?? []).length > 0) {
      const how = failing;
      if (failsLeft !== null) {
        failsLeft -= 1;
        if (failsLeft <= 0) {
          failing = null;
          failsLeft = null;
        }
      }
      if (how === "empty") {
        response.writeHead(200, { "Content-Type": "text/event-stream" });
        response.end("data: [DONE]\n\n");
      } else {
        response.writeHead(how.status, { "Content-Type": "application/json" });
        response.end(JSON.stringify(how.body));
      }
      return;
    }
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    if (breaking !== null && (body.tools ?? []).length > 0) {
      response.write(chunk(name, { role: "assistant", content: breaking }));
      response.end(`data: ${JSON.stringify({ error: { message: "上游半路断了", type: "server_error", code: "server_error" } })}\n\n`);
      return;
    }
    await pause(first);
    if (response.destroyed) return;
    // 先出字、再出卡（`leadTools`）：最后一条作者的话之后还没有工具结果，就是这一轮头一次被问。
    const messages = body.messages ?? [];
    let lastUser = -1;
    messages.forEach((message, index) => {
      if (message.role === "user") lastUser = index;
    });
    if (leading !== null && (body.tools ?? []).length > 0 && !messages.slice(lastUser + 1).some((message) => message.role === "tool")) {
      if (leading.lead !== "") response.write(chunk(name, { role: "assistant", content: leading.lead }));
      if (holding) await new Promise<void>((done) => waiting.push(done));
      if (response.destroyed) return;
      response.end(interleavedToolCalls(name, leading.calls, 1, usage) + "data: [DONE]\n\n");
      return;
    }
    // 只换对话那一次（带着工具的）；读章顺手写摘要那种不带工具的照旧回话。
    if (parallel !== null && (body.tools ?? []).length > 0 && !(body.messages ?? []).some((message) => message.role === "tool")) {
      response.end(interleavedToolCalls(name, parallel.calls, parallel.pieces, usage) + "data: [DONE]\n\n");
      return;
    }
    // 交接（`handoff`）：这条对话里头一次被问调 `draft_handoff`；那一次的结果回来了（这一轮接着问、之后几轮的历史里）就只说一句话。
    if (handing !== null && tools.includes("draft_handoff")) {
      const callId = handing.callId ?? HANDOFF_CALL_ID;
      const drafted = toolResults.some((one) => one.toolCallId === callId);
      if (!drafted) {
        response.end(interleavedToolCalls(name, [{ id: callId, name: "draft_handoff", args: handing.args }], 3, usage) + "data: [DONE]\n\n");
        return;
      }
      // 刚写完交接单（最后一条是那一次调用的结果）说 `drafted`；批准那一轮（最后一条是后端替它调的交给正文模型写的结果）、之后几轮说 `reply`。
      const last = (body.messages ?? []).at(-1);
      const justDrafted = last?.role === "tool" && last.tool_call_id === callId;
      response.write(chunk(name, { role: "assistant", content: justDrafted ? (handing.drafted ?? "交接单写好了，你看一眼。") : (handing.reply ?? "写好了，在清单里。") }));
      response.write(chunk(name, {}, "stop", usage));
      response.end("data: [DONE]\n\n");
      return;
    }
    // 只换对话那一次（带工具的）；读章顺手写摘要那种照旧回话。
    if (saying !== null && (body.tools ?? []).length > 0) {
      response.write(chunk(name, { role: "assistant", content: saying }));
      response.write(chunk(name, {}, "stop", usage));
      response.end("data: [DONE]\n\n");
      return;
    }
    response.write(chunk(name, { role: "assistant", content: `收到（${name}）` }));
    if (holding) await new Promise<void>((done) => waiting.push(done));
    for (let index = 0; index < drip.count; index += 1) {
      await pause(drip.every);
      if (response.destroyed) return;
      response.write(chunk(name, { content: "字" }));
    }
    await pause(speaking);
    if (response.destroyed) return;
    response.write(chunk(name, { content: "。" }));
    response.write(chunk(name, {}, "stop", usage));
    response.end("data: [DONE]\n\n");
  };

  const server: Server = createServer((request, response) => {
    if (request.method === "GET" && request.url === "/v1/models") {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ object: "list", data: models.map((id) => ({ id, object: "model", created: 0, owned_by: "e2e" })) }));
      return;
    }
    if (request.method === "POST" && request.url === "/v1/chat/completions") {
      let raw = "";
      request.on("data", (part) => (raw += part));
      request.on("end", () => void answer(request, response, raw));
      return;
    }
    response.writeHead(404, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: { message: "not here" } }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    seen,
    hold: () => {
      holding = true;
    },
    release: () => {
      holding = false;
      for (const done of waiting.splice(0)) done();
    },
    serve: (name) => {
      served = name;
    },
    usage: (value) => {
      usage = value;
    },
    pace: (first, speaking) => {
      rhythm = { first, speaking };
    },
    trickle: (count, every) => {
      drip = { count, every };
    },
    parallelTools: (calls, pieces = 3) => {
      parallel = calls === null ? null : { calls, pieces };
    },
    leadTools: (plan) => {
      leading = plan;
    },
    fail: (how, times) => {
      failing = how;
      failsLeft = how === null || times === undefined ? null : times;
    },
    failSummary: (on) => {
      summaryFailing = on;
    },
    say: (text) => {
      saying = text;
    },
    standIn: (answers) => {
      standIns = [...answers];
    },
    standInSeen,
    holdStandIn: () => {
      holdingStandIn = true;
    },
    releaseStandIn: () => {
      holdingStandIn = false;
      for (const done of standInWaiting.splice(0)) done();
    },
    organizerSeen,
    indexSideSeen,
    organize: (fn) => {
      organizing = fn;
    },
    ledger: (fn) => {
      ledgering = fn;
    },
    holdOrganizer: () => {
      holdingOrganizer = true;
    },
    releaseOrganizer: () => {
      holdingOrganizer = false;
      for (const done of organizerWaiting.splice(0)) done();
    },
    handoff: (plan) => {
      handing = plan;
    },
    writerSeen,
    holdWriter: () => {
      holdingWriter = true;
    },
    failWriter: (how) => {
      writerFailing = how;
    },
    breakAfter: (text) => {
      breaking = text;
    },
    releaseWriter: () => {
      holdingWriter = false;
      for (const done of writerWaiting.splice(0)) done();
    },
    persona: (plan) => {
      personaPlan = plan;
    },
    personaSeen,
    holdPersona: () => {
      holdingPersona = true;
    },
    releasePersona: () => {
      holdingPersona = false;
      for (const done of personaWaiting.splice(0)) done();
    },
    title: (plan) => {
      titlePlan = plan;
    },
    titleSeen,
    holdTitle: () => {
      holdingTitle = true;
    },
    releaseTitle: () => {
      holdingTitle = false;
      for (const done of titleWaiting.splice(0)) done();
    },
    close: () =>
      new Promise<void>((done) => {
        for (const go of waiting.splice(0)) go();
        for (const go of standInWaiting.splice(0)) go();
        for (const go of organizerWaiting.splice(0)) go();
        for (const go of writerWaiting.splice(0)) go();
        for (const go of personaWaiting.splice(0)) go();
        for (const go of titleWaiting.splice(0)) go();
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}

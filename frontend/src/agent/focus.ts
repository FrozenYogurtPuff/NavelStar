/**
 * 一条脉络钉在哪 —— 焦点，以及从焦点算出来的 thread id。
 *
 * ~~服务端把同一条 `thread_id` 的焦点当成不可变的……不一样就在流开始之前 409「这条协作已钉在
 * 另一个焦点上」。~~ 那把锁 2026-09-16（⑤-2）删了：**每一轮各带各的焦点**，一条对话可以跨章。
 *
 * 焦点里**只放不会跟着作者的编辑变的东西**这条结论留着，理由换成今天还成立的那一条：焦点要进
 * `x-agent-focus` header，而且**每一轮都要落库**（`round.focus_json`）。章的 id 改不了，章的标题
 * 作者随时能改——把标题放进去，同一条对话里改名前后的两轮就带着两个不同的焦点，历史里同一章会
 * 印成两条。
 *
 * ~~反过来，「换焦点＝换脉络」在这里不是一条要记得遵守的规矩，而是算出来的：`threadIdForFocus`
 * 是焦点的纯函数，两个焦点不可能落到同一条脉络上，同一个焦点重开作品也一定回到同一条。~~
 *
 * 整条都不成立了：2026-09-12 起同一章可以有好几条对话，⑤（2026-09-16）之后**一条对话还可以跨
 * 章**——换焦点不再换脉络，接着哪一条由发问那一刻的接续规则定（`agent/continuation.ts`）。
 * `threadIdForFocus` 今天只剩两个用处：一章一条都没有时认的那一条（旧 id 一律不变，作者现有的
 * 对话照样读得回、接得上），以及「＋ 新对话」那条 id 的前半截（`newThreadId`）。
 */

/**
 * ~~目前只有「章」这一种焦点。~~ 两种：章、整本书（作者 2026-10-01：「刚创建的书为什么不显示协作框……
 * 包括没有章节的时候，右侧也应该有协作侧边栏」）。
 *
 * **章**：页边协作跟着正文光标走，而光标在一章之内一直在动——选区、段落、节拍都跟着
 * 动。拿它们当焦点，作者每挪一次光标就换一条脉络，「重开还在、能接着说」就
 * 没了。章是**光标在里面移动而不会变**的最细的那一层，所以钉在章上。
 *
 * 本轮实际选中的那一段并没有丢：它在开场上下文清单里（`buildContextList` 的
 * `selection`），是**这一轮**的上下文，不是这条脉络的身份。
 *
 * **整本书**（`work`）：书里一章都没有时光标无处可落，~~焦点就是 `null`，发问、「＋ 新对话」一概挡住~~——那一挡
 * 让新建的书在三个页面上都协作不了。现在没有章就钉在整本书上；有了章照旧钉在光标所在那一章。**它不带 id**：一个
 * 包就是一本书，协作记录本来就存在这个包里（`collab.sqlite3`），再写一个书的 id 是同一件事说两遍，而书名是作者
 * 随时会改的（同章的标题不进焦点那条理由）。
 */
export type AgentFocusKind = "chapter" | "work";

export type AgentFocus =
  | { readonly kind: "chapter"; readonly id: string }
  | { readonly kind: "work" };

/** 整本书那一个焦点。只有一个，所以是常量。 */
export const WORK_FOCUS: AgentFocus = { kind: "work" };

/** 焦点在屏幕上的叫法（协作抬头那一行小字、每一轮抬头、协作主页那一条）。~~「整本书」~~——作者 11-15（单子 order-tabs 5.1）：「「整本书」 -> 「全书」」。 */
export const WHOLE_BOOK = "全书";

/**
 * 章删掉之后，焦点那一处写什么。
 *
 * 目录那一行、「接着哪条对话」那个框、每一轮的抬头都要提「是哪一章」，而那一章可能已经删了。几处各写一份
 * 「已删除的章」，改一次名就有一处会留在原地，所以住在这里（`CollabHistory` 原样转出去）。
 */
export const DELETED_CHAPTER = "已删除的章";

export function chapterFocus(chapterId: string | null | undefined): AgentFocus | null {
  if (chapterId === null || chapterId === undefined || chapterId === "") return null;
  return { kind: "chapter", id: chapterId };
}

/**
 * 协作这一格此刻钉在哪：光标所在那一章；**一章都没有**（`null`）就是整本书。
 *
 * 永远交回一个焦点，不交回 `null`：没有焦点就发不出话、开不了新对话，那正是空书上三页都协作不了的原因。
 */
export function collabFocus(chapterId: string | null | undefined): AgentFocus {
  return chapterFocus(chapterId) ?? WORK_FOCUS;
}

/** 焦点落在哪一章；整本书、或者认不出，是 `null`。 */
export function focusChapterId(focus: AgentFocus | null | undefined): string | null {
  return focus !== null && focus !== undefined && focus.kind === "chapter" ? focus.id : null;
}

/**
 * 焦点在屏幕上怎么叫：整本书就是「全书」（`WHOLE_BOOK`）；章是那一章现在的名字，删掉了是「已删除的章」。
 *
 * `chapterName` 回 `null` 只表示「这一章不在书里了」（同 `VariantAWrite` 的 `lookupChapterName`）。
 */
export function focusLabel(focus: AgentFocus, chapterName: (chapterId: string) => string | null): string {
  if (focus.kind === "work") return WHOLE_BOOK;
  return chapterName(focus.id) ?? DELETED_CHAPTER;
}

/**
 * 服务端那个自由形状的 `focus`（`round.focus_json` / `thread.focus_json`，生成出来的类型是一个自由字典）认成哪一种。
 * 认不出就是 `null`——**不是**丢掉那一轮 / 那一条。
 *
 * 目录（`transport.ts` 的 `parseThreadList`）和每一轮（`rounds.ts` 的 `parseStoredThread`）用这同一个：两处各写一套
 * 认法，迟早有一处把「整本书」和「认不出」判成同一件事（~~两处原来各写一套，都只认 `chapter`~~）。
 */
export function parseFocus(raw: unknown): AgentFocus | null {
  if (typeof raw !== "object" || raw === null) return null;
  const row = raw as Record<string, unknown>;
  if (row.kind === "chapter") return typeof row.id === "string" && row.id !== "" ? { kind: "chapter", id: row.id } : null;
  if (row.kind === "work") return WORK_FOCUS;
  return null;
}

/**
 * 一个 ASCII-only、键序固定的 JSON 串。
 *
 * 两件事在这里同时被解决：
 *
 * 1. **稳定**。服务端比的是 `json.loads` 之后再 `json.dumps(sort_keys=True)`
 *    的结果，所以真正要求的是「解析出来的对象每次一样」。键序固定让这件事在
 *    前端这一侧也看得见，不用去读服务端才知道它会不会介意。
 * 2. **能进 header**。`fetch` 的 header 值只收 ByteString，一个非 ASCII 字符
 *    就抛。导入进来的作品包不保证 id 都是 ULID，所以非 ASCII 一律写成
 *    `\uXXXX`——那仍然是合法 JSON，`json.loads` 解出来是同一个字符串。
 */
export function focusHeader(focus: AgentFocus): string {
  // 整本书只有 `kind` 一个键（见 `AgentFocusKind` 头上：它不带 id）。
  const record: Record<string, string> =
    focus.kind === "chapter" ? { id: focus.id, kind: focus.kind } : { kind: focus.kind };
  const body = Object.keys(record)
    .sort()
    .map((key) => `${asciiJsonString(key)}:${asciiJsonString(record[key])}`)
    .join(",");
  return `{${body}}`;
}

function asciiJsonString(value: string): string {
  return JSON.stringify(value).replace(
    /[\u0080-\uFFFF]/g,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/**
 * 脉络 id。`encodeURIComponent` 不是为了放进 URL——是为了让它和焦点 header 一
 * 样是 ASCII，`x-agent-thread-id` 同样只收 ByteString。
 */
export function threadIdForFocus(focus: AgentFocus): string {
  // 整本书只有一个，前半截就是 `work`（新对话那一枚是 `work~<ULID>`，`newThreadId`）。章的那一种一个字没动：旧 id 一律不变。
  return focus.kind === "chapter" ? `${focus.kind}:${encodeURIComponent(focus.id)}` : focus.kind;
}

export function sameFocus(a: AgentFocus | null, b: AgentFocus | null): boolean {
  if (a === null || b === null) return a === b;
  return a.kind === b.kind && focusChapterId(a) === focusChapterId(b);
}

/** 这道判断只看两件事，所以只收这两件。 */
export type TimeNodeIdentity = {
  readonly id: string;
  readonly kind: "point" | "folder";
};

/**
 * 这个 id 能不能当「此刻」送出去。
 *
 * 服务端**不校验** `x-agent-now-time-id`：传错了不会被挡下来，只会让这一轮的每
 * 个答案都悄悄偏掉——所以这一关只能在这一侧把住。而「能当此刻」是**两个**条件，
 * 不是一个：
 *
 * 1. **它还在。** 删掉的时间点传过去，五个工具会一致地答「此刻尚未出现」。
 * 2. **它是个时点，不是文件夹。** 这一条更隐蔽：文件夹的 id 是存在的，所以只查
 *    「在不在」会**放行**它；而后端 `point_ranks()` 根本不给文件夹 rank，
 *    `point_rank()` 返回 `-inf`，等同「初始」。于是**模型按初始时点作答，作者
 *    以为自己钉在某个时刻上，两边都不报错**。
 *    `08-15` design 第 2 节写死了：文件夹是一段时间不是一个时间点，不能被选作
 *    对应时间。
 *
 * 判断放在这里、而不是让调用方先筛一遍再把 id 传进来：这个函数存在的全部理由就
 * 是回答「这个 id 能不能当此刻」，把其中一半留给调用方去记得，就是把一条静默失
 * 效的路留在原地。**上一版正是那样写的**——调用方喂了一个含 folder 的全量 id
 * 集合，函数照单放行。
 *
 * 传 `null` 是有意义的一个值（「初始」），所以不合格时退回 `null` 而不是抛。
 */
export function liveNowTimeId(
  timeNodes: readonly TimeNodeIdentity[],
  nowTimeId: string | null,
): string | null {
  if (nowTimeId === null) return null;
  const usable = timeNodes.some(
    (node) => node.id === nowTimeId && node.kind === "point",
  );
  return usable ? nowTimeId : null;
}

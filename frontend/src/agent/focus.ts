/**
 * 一条脉络钉在哪 —— 焦点，以及从焦点算出来的 thread id。
 *
 * 服务端把同一条 `thread_id` 的焦点当成不可变的：拿 `json.dumps(focus,
 * sort_keys=True)` 和库里那一行比，不一样就在流开始之前 409
 * 「这条协作已钉在另一个焦点上」。所以焦点里**只放不会跟着作者的编辑变的
 * 东西**：章的 id 改不了，章的标题作者随时能改——把标题放进去，作者改一次名
 * 就把整条脉络锁死了，而且报的错还是「钉在另一个焦点上」，读起来像是他换了
 * 焦点，其实他只是改了个名字。
 *
 * 反过来，「换焦点＝换脉络」在这里不是一条要记得遵守的规矩，而是算出来的：
 * `threadIdForFocus` 是焦点的纯函数，两个焦点不可能落到同一条脉络上~~，同一个
 * 焦点重开作品也一定回到同一条~~。
 *
 * 后半句 2026-09-12 起不成立了：作者选「一章可有多条，手动开新的」。同一章可以有好几
 * 条对话，「重开之后接着哪一条」由目录里「最后说过话」那条定（`agent/activeThread.ts`），
 * `threadIdForFocus` 只剩两个用处：一章**一条都没有**时的那一条（也就是这一单之前每一
 * 章唯一那一条——旧 id 一律不变，作者现有的对话照样读得回、接得上），以及「＋ 新对话」
 * 那条 id 的前半截（`newThreadId`）。前半句还成立：两个焦点的 id 前缀不同，不会串到
 * 一起。
 */

/**
 * 目前只有「章」这一种焦点。
 *
 * 页边协作跟着正文光标走，而光标在一章之内一直在动——选区、段落、节拍都跟着
 * 动。拿它们当焦点，作者每挪一次光标就换一条脉络，「重开还在、能接着说」就
 * 没了。章是**光标在里面移动而不会变**的最细的那一层，所以钉在章上。
 *
 * 本轮实际选中的那一段并没有丢：它在开场上下文清单里（`buildContextList` 的
 * `selection`），是**这一轮**的上下文，不是这条脉络的身份。
 */
export type AgentFocusKind = "chapter";

export type AgentFocus = {
  readonly kind: AgentFocusKind;
  readonly id: string;
};

export function chapterFocus(chapterId: string | null | undefined): AgentFocus | null {
  if (chapterId === null || chapterId === undefined || chapterId === "") return null;
  return { kind: "chapter", id: chapterId };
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
  const record: Record<string, string> = { id: focus.id, kind: focus.kind };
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
  return `${focus.kind}:${encodeURIComponent(focus.id)}`;
}

export function sameFocus(a: AgentFocus | null, b: AgentFocus | null): boolean {
  if (a === null || b === null) return a === b;
  return a.kind === b.kind && a.id === b.id;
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

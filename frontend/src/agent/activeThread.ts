import { useEffect } from "react";
import { ulid } from "../ids";
import { chapterFocus, threadIdForFocus, type AgentFocus } from "./focus";
import { loadThreadList, type ThreadList } from "./transport";

/**
 * 「这一章此刻正在说哪一条对话」—— 一章可以有好几条之后，这件事唯一的来源。
 *
 * 作者 2026-09-12 选的是「一章可有多条，手动开新的」：
 *
 * > 「历史」旁边加一颗「＋ 新对话」。打开一章默认接着这章最近说过话的那条；点「新对话」
 * > 后，下一句起一条新的（AI 看不到旧那条说过什么），旧的收进历史。历史里同一章可以有
 * > 好几行，按最后说话时间排。只读那一格里「切换到该章继续对话」改成「接着这条说」：切到
 * > 那一章，并且接着的就是这一条。
 *
 * **存的只有一样东西：`ThreadPin`**，住在会话上（`session.threadPin`）。`CollabThread`
 * （跑哪一条）、`ChangeListTab`（页边提议卡读哪一条的清单）、历史里的「当前」、
 * `pendingAsk` 的比对，全都经 `activeThreadFor` 从它读。放在会话上而不是「协作」那一段
 * 里，是因为它得活过三件事：「协作」折起来（那一段的身体还挂着，但放在会话上就不必依赖
 * 这一点）、换页（`Workbench` 那个三元卸掉一页挂上另一页——作者在故事计划页点「让 agent
 * 按新原文重出」，话是对着那一刻钉着的那一条拟的，换到创作页之后收话那一头得还认得它）、
 * 以及摊开 / 收起历史。
 *
 * 一枚钉子**只管一次到访**：钉的是哪一章写在它自己身上，作者换到别的章，它就不再作数
 * （`activeThreadFor` 回 `null`），回来的时候重新认一遍——认的规矩就是作者那句「打开一章
 * 默认接着这章最近说过话的那条」。所以「点了新对话、一句没说就换走再回来」回到的是旧那
 * 条：空的新对话在服务端根本不存在（一条对话在库里「有」是从它的第一轮落库开始的），目录
 * 里就没有它。
 */
export type ThreadPin = { readonly chapterId: string; readonly threadId: string };

/**
 * 钉子作不作数：钉的就是眼下这一章才作数，否则 `null`（= 还在认，或者没有章）。
 *
 * **所有读的人都走这一句**，别在调用点上自己比 `chapterId`——比法写两遍，迟早有一处
 * 拿别的章的钉子去跑这一章。
 */
export function activeThreadFor(pin: ThreadPin | null, chapterId: string | null): string | null {
  if (pin === null || chapterId === null) return null;
  return pin.chapterId === chapterId ? pin.threadId : null;
}

/**
 * 一条新对话的 id：旧形状（`threadIdForFocus`）后面接一个 `~` 和一个 ULID。
 *
 * 三条硬约束，一条一条量过：
 *
 * - **ASCII**。它进 `x-agent-thread-id`，`fetch` 的 header 只收 ByteString。前半截本来就
 *   是 `encodeURIComponent` 过的，ULID 是 Crockford base32（`ids.ts`），`~` 是 ASCII。
 * - **不许有 `/`**。`GET /agent/threads/{thread_id}`（`backend/app.py`）不是 `:path`
 *   参数；`agentThreadUrl` 的 `encodeURIComponent` 会把 `/` 编成 `%2F`，服务端解码之后
 *   路由就对不上了。`~` 是 `encodeURIComponent` 原样放行的那几个字符之一，不会被编码。
 *   前半截里章 id 自己要是带 `/`，早被 `encodeURIComponent` 编成了 `%2F`——那是旧形状就
 *   有的事，今天照样读得回来。
 * - **同一章两次不撞**。ULID 前 48 位是毫秒时间、后 80 位随机。
 *
 * 旧形状的 id **一律不变**：作者现有的对话必须照样读得回、接得上，所以「一章一条都没有」
 * 时认的仍是 `threadIdForFocus`，新的只在作者点「＋ 新对话」时才长出来。服务端把 id 当
 * 成不透明的串（只要求非空、同一个 id 不许换焦点），这一侧**从不去拆它**：哪一章从
 * 目录里的 `focus` 认，不从 id 里认。
 */
export function newThreadId(focus: AgentFocus, token: string = ulid()): string {
  return `${threadIdForFocus(focus)}~${token}`;
}

/**
 * 打开一章时接着哪一条：目录里这一章**最后说过话**的那条；一条都没有、或者目录读不回来，
 * 就是旧形状那一条。
 *
 * 「最后说过话」认的是**服务端给的次序**（`list_thread_summaries` 按 `updated_at DESC`
 * 排），取这一章的第一条——不在这一侧再按 `updatedAt` 排一遍：那是第二套口径，而且
 * `updatedAt` 同一秒里两条时服务端还有一道 `rowid DESC` 兜着，这一侧没有。
 *
 * 读不回来（`unsupported`）退回旧形状，不是退回「不知道」：那正是这一单之前的样子，作者
 * 至少还接得上他一直在说的那一条。
 */
export function resolveThreadId(list: ThreadList, focus: AgentFocus): string {
  if (list.kind === "ok") {
    const latest = list.threads.find((entry) => entry.chapterId === focus.id);
    if (latest !== undefined) return latest.threadId;
  }
  return threadIdForFocus(focus);
}

/**
 * 眼下这一章还没有作数的钉子时，去目录里认一条钉上。
 *
 * 只在「没钉」的时候读：作者点了「＋ 新对话」、或者在目录里点了一行（~~「接着这条说」~~——
 * 那颗按钮 2026-09-16 删了，点一行就是进那条对话）之后钉子已经作数，这一下不再
 * 发生；换了章钉子失效，这一下再发生一次。读回来之前 `activeThreadFor` 一直是 `null`，
 * 对话那一格等着（不先拿旧形状顶上——先顶上再换，作者在那一瞬间发出去的那句就进了错的
 * 那一条）。
 *
 * `pinIfUnpinned` 是「这一章还没钉才钉」：读的这一趟在路上的时候作者要是已经在目录里点了
 * 一行，晚到的这一份不许把它盖掉。
 */
export function useResolveThreadPin(
  chapterId: string | null,
  pinned: boolean,
  pinIfUnpinned: (pin: ThreadPin) => void,
): void {
  useEffect(() => {
    const focus = chapterFocus(chapterId);
    if (focus === null || pinned) return;
    let alive = true;
    void loadThreadList().then((list) => {
      if (!alive) return;
      pinIfUnpinned({ chapterId: focus.id, threadId: resolveThreadId(list, focus) });
    });
    return () => {
      alive = false;
    };
  }, [chapterId, pinned, pinIfUnpinned]);
}

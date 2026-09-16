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
 * `pendingAsk` 的比对，全都从它读。放在会话上而不是「协作」那一段
 * 里，是因为它得活过三件事：「协作」折起来（那一段的身体还挂着，但放在会话上就不必依赖
 * 这一点）、换页（`Workbench` 那个三元卸掉一页挂上另一页——作者在故事计划页点「让 agent
 * 按新原文重出」，话是对着那一刻钉着的那一条拟的，换到创作页之后收话那一头得还认得它）、
 * 以及摊开 / 收起历史。
 *
 * ~~一枚钉子**只管一次到访**：钉的是哪一章写在它自己身上，作者换到别的章，它就不再作数
 * （`activeThreadFor` 回 `null`），回来的时候重新认一遍。~~
 *
 * **2026-09-17（⑤-3b）起钉子不带章了**：作者 ⑤ 取消了对话与章的归属关系，而接续规则的第三条
 * 「换了章、但离上一句没超过超时时间，还是这一条」离不开这一点——钉子按章失效的话，换一章
 * 光标一落，对话就已经换掉了，规则连判的机会都没有。于是：
 *
 * - **换章不动它**。接续的规矩在**发问那一刻**判（`continuation.ts`），不在切章那一刻判；
 * - 读的人直接 `session.threadPin?.threadId ?? null`，不再有一个「作不作数」的比法；
 * - 一次都还没钉时（刚开页）才去目录里认一条——认法照今天不变（见 `resolveThreadId`）。
 *   「开页停在哪一条」作者还没回话，等他定了再改这一处。
 */
export type ThreadPin = { readonly threadId: string };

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
 * 成不透明的串（只要求非空——~~同一个 id 不许换焦点~~ 那把锁 ⑤-2 删了，一条对话可以跨章），
 * 这一侧**从不去拆它**：哪一章从目录里的 `focus` 认，不从 id 里认。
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
 * **一次都还没钉**的时候（刚开页），去目录里认一条钉上。
 *
 * `pinned` 那一道就是「只认一次」：钉上之后——不管是这一趟认回来的、作者点了「＋ 新对话」、
 * 还是在目录里点了一行——这个 effect 再跑也当场 return。**换章因此不会重认**：⑤-3b 之前
 * 钉子按章失效，换一章就在这里重认一条，于是「换了章但没超时，还是这一条」那条规则根本没有
 * 机会成立；今天换章一个字都不动它，接续的事全部交给发问那一刻的 `continuation.ts`。
 *
 * 读回来之前 `threadPin` 一直是 `null`，对话那一格等着（不先拿旧形状顶上——先顶上再换，作者
 * 在那一瞬间发出去的那句就进了错的那一条）。
 *
 * `pinIfUnpinned` 是「还没钉才钉」：读的这一趟在路上的时候作者要是已经在目录里点了一行，
 * 晚到的这一份不许把它盖掉。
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
      pinIfUnpinned({ threadId: resolveThreadId(list, focus) });
    });
    return () => {
      alive = false;
    };
  }, [chapterId, pinned, pinIfUnpinned]);
}

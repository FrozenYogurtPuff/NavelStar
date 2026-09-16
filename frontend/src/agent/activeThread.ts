import { ulid } from "../ids";
import { threadIdForFocus, type AgentFocus } from "./focus";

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
 * - **开页不去目录里认任何一条**（⑤-3c，2026-09-17）：钉的是一条当场 mint 出来的空对话，视图
 *   停在目录。钉哪一条由 `VariantAWrite` 的 `CollabTab` 决定，这个文件只管「一条新的 id 长什么
 *   样」（`newThreadId`）。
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

/*
  ~~`resolveThreadId`（打开一章接着这一章最后说过话的那条；目录读不回来就退回旧形状那一条）~~
  ~~`useResolveThreadPin`（一次都还没钉时去目录里读一趟、认一条钉上）~~
  —— **两个一起删**（⑤-3c，2026-09-17）。

  **不是为了变绿抹掉的。** 作者 2026-09-16：「停在历史列表上，你自己点。」2026-09-17 又说了一遍
  「打开后默认显示协作消息列表」——「自动认一条」这件事本身被推翻了，而这两个函数存在的唯一理由
  就是它（`research/5-3-design.md` §1.2、§1.3，`design.md` §14 表最后一行）。

  开页改成**钉一条当场 mint 的空对话、视图停在目录**，那一句在 `VariantAWrite` 的 `CollabTab`
  里（连同「为什么还要钉一条」的理由）。它们读的那一趟目录（`loadThreadList`）也跟着不发了：
  目录那一片自己会读，开页时没人再需要它。

  守卫落在 `continuation-flow.test.tsx`「重开之后停在目录、什么都没钉，第一句开了一条新的」
  （§10.2），变异 15 反着咬它。
*/

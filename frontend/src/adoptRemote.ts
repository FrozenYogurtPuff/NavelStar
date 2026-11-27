import type { AdoptSeen, ChangeItemView } from "./api/writes";
import type { ChangeApply, ChangeVerdict, WorkText } from "./changeList";

/**
 * 采纳搬到后端（作者 11-01「按理说AI调用工具不需要走前端，你这样太耦合了」，设计 `docs/ai-decide/design-adopt-on-backend.md`）：页面这一侧
 * 不分类的那几样——哪几类已经搬过去、按下去要冻住哪几章、交给后端的「作者看到的是哪一种」。
 */

/**
 * 已经搬到后端采纳的提议类：同 `contracts/adopt-on-backend.json` 的 `kinds`（第 6 批收官 order-adopt-b6 后覆盖全部 69 类，
 * 后端 `ADOPT_KINDS` / `locks.PROPOSAL_TOUCHES` 与前端 `changeKinds()` 互核，防未来新加第 70 类漏接后端；`adoptRemote.test.ts`
 * 钉住这里和合同那一份一样）。前端运行时不再按名单分流，一律走后端采纳 / 撤回。
 *
 * 抄一份而不是 import 那份 json：产品代码不读仓库根上的 `contracts/`（开发服务只供 `frontend/` 里的文件）。
 */
export const ADOPT_ON_BACKEND: ReadonlySet<string> = new Set([
  "beat.add",
  "beat.fields",
  "beat.merge",
  "beat.move",
  "beat.range",
  "beat.remove",
  "beat.split",
  "card.add",
  "card.description",
  "card.existence",
  "card.field_values",
  "card.fields",
  "card.remove",
  "card_category.add",
  "card_category.move",
  "card_category.remove",
  "card_category.rename",
  "card_category.settings",
  "chapter.add",
  "chapter.merge",
  "chapter.move",
  "chapter.outline",
  "chapter.remove",
  "chapter.rename",
  "chapter.split",
  "material.add",
  "material.edit",
  "material.move",
  "material.remove",
  "note.add",
  "note.edit",
  "note.folder.add",
  "note.folder.move",
  "note.folder.remove",
  "note.folder.rename",
  "note.move",
  "note.remove",
  "plan.node.add",
  "plan.node.body",
  "plan.node.fields",
  "plan.node.move",
  "plan.node.ref.add",
  "plan.node.ref.remove",
  "plan.node.ref.update",
  "plan.node.remove",
  "relation.add",
  "relation.remove",
  "story_line.add",
  "story_line.move",
  "story_line.remove",
  "story_line.rename",
  "story_line.settings",
  // 第 4 批（单子 order-adopt-b4）：正文替换 / 插入。
  "text.insert",
  "text.replace",
  "time.folder.add",
  "time.folder.dissolve",
  "time.point.add",
  "time.point.move",
  "time.point.remove",
  "time.point.rename",
  "volume.add",
  "volume.move",
  "volume.outline",
  "volume.remove",
  "volume.rename",
  "work.title",
  "writing.rule.add",
  "writing.rule.edit",
  "writing.rule.remove",
]);

export function adoptsOnBackend(kind: string | undefined): boolean {
  return kind !== undefined && ADOPT_ON_BACKEND.has(kind);
}

/**
 * 按下「应用」到新的书接进来之间要冻住的那几章（设计 4.1 第 2 步那张小表）：这一条要写的、**有防抖、会被整格覆盖**的那几格在哪几章——正文、章纲、
 * 节拍。冻住以后往返途中这几章打不进字（会话的 `freezeChapters`，同拆 / 合），后端写完、页面接过来时就不会有「作者途中又打了字」。
 *
 * 分岔走 `apply.to`（写法分支），不认 kind 的名字：
 * - 正文两类（`chapter`）、章纲（`chapterOutline`）、新添 / 挪节拍（带着章 id）：那一章；
 * - 删章（`chapterRemove`）：那一章（整章连节拍删掉，往返途中打的字没处可去，同 10.2 那一种，只是按钮这一路先挡住）；
 * - 拆章 / 合章：那一章 / 那几章；
 * - 节拍那几类（删、改范围、改一格、拆、合）：那一拍现在所在的那一章（`work.beat`）；
 * - 别的类不碰正文、章纲、节拍：一章都不冻。卷纲那一类同样有防抖，可冻结是按章记的、卷纲不在任何一章上，这张表里没有它。
 *
 * 那一拍已经不在（判定会说「找不到」，后端也不会写）：不冻。
 */
export function chaptersTouchedBy(apply: ChangeApply, work: Pick<WorkText, "beat">): string[] {
  const holderOf = (beatId: string): string[] => {
    const chapterId = work.beat(beatId)?.chapterId;
    return chapterId === undefined ? [] : [chapterId];
  };
  switch (apply.to) {
    case "chapter":
    case "chapterOutline":
    case "chapterSplit":
    case "beatAdd":
    case "beatMove":
      return [apply.chapterId];
    case "chapterRemove":
      return [apply.id];
    case "chapterMerge":
      return [...apply.chapterIds];
    case "beatRemove":
      return holderOf(apply.id);
    case "beatRange":
    case "beatFields":
    case "beatSplit":
      return holderOf(apply.beatId);
    case "beatMerge":
      return apply.beatIds.length === 0 ? [] : holderOf(apply.beatIds[0]);
    default:
      return [];
  }
}

/**
 * 交给后端的「按下那一刻卡上是哪一种」（设计 2.2，`AdoptSeen`）：后端照它重判，取代前端的 `applyNow`——此刻判成 `drifted` 只在这里也是 `drifted`
 * 时写（作者对着「原文已变」按的「覆盖应用」）。卡上能按「应用」的只有 `ready` / `drifted` 两种；`ambiguous`（锚点不止一处）要作者先指一处，那一种
 * 走 `seenAtOccurrence`；别的回 `null`，调用方不该走到这里。
 */
export function seenOf(verdict: ChangeVerdict): AdoptSeen | null {
  if (verdict.outcome === "ready" || verdict.outcome === "drifted") return { outcome: verdict.outcome };
  return null;
}

/**
 * 一章正文的指纹（`AdoptSeen.textHash`）：UTF-8 的 sha256，十六进制小写——同后端 `adopt_text.text_hash`（CONTROL 11-26 定 A）。
 */
export async function textHash(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * 「目标不止一处」那张卡上作者指了第几处（「就用这一处」，`occurrence` 从 0 数）：交给后端带上第几处、按下那一刻那一章正文的指纹——后端此刻也判成
 * 「不止一处」、指纹一样才照那一处写，中间作者改过一个字就回「按下之后又被改过了」（第 4 批，单子 order-adopt-b4；CONTROL 11-26 定 A；
 * ~~前端 `applyNow` 比「那一章正文从按下到现在一个字没变」~~ 搬到了后端）。卡上判的不是 `ambiguous`、或者认不出是哪一章：`null`，照 `seenOf`。
 */
export async function seenAtOccurrence(
  item: ChangeItemView,
  verdict: ChangeVerdict,
  work: WorkText,
  occurrence: number,
): Promise<AdoptSeen | null> {
  if (verdict.outcome !== "ambiguous") return null;
  const chapterId = (item.target as Record<string, unknown>)["chapter_id"];
  const text = typeof chapterId === "string" ? work.chapters[chapterId] : undefined;
  if (text === undefined) return null;
  return { outcome: "ambiguous", occurrence, textHash: await textHash(text) };
}

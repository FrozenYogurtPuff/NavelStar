import type { ChangeStatus } from "../api/writes";
import { NOT_APPLIED, PENDING_MARK, pendingNamesOf, type PendingFamily, type PendingName } from "../pendingNames";
import type { RoundLookups } from "./CollabRound";
import type { Round } from "./rounds";

/**
 * 「过程」那一句（`toolSummary`）、每一步底下那一行（`stepDescription`）查名字的那几张表，外加这条对话里还待处理的提议（单子 fe-pending-names）：
 * 查书查不到的那个 id，是这条对话里还待处理的、新铸出它的那一条提议，就写那一条提议里的标题，后面跟一句「（还没应用）」——作者 10-15 贴的
 * 「排在「01M4XG9…」之后」，排在后面的那一条就是同一轮刚提的新节点。
 *
 * - **先查书**：书里有（已经应用了），照旧写书里现在的名字；书里没有才轮到提议。
 * - 提议从这条对话每一轮记下的那一份来（`ToolTrace.proposedItem`，提议那一刻的快照，标题就在 payload 里）；**是不是还待处理问现在的状态**
 *   （`statuses`，提议清单那一趟读）——快照里永远是 `pending`。状态还没读回来（`null`）就当都还待处理：已经应用的书里查得到、轮不到这里，
 *   拒绝了的那几条要等状态读回来才改口。
 * - 族照查表分：章名那一张也查卷、故事线、设定卡的分类（同 `toolSummary` 的 `chapterName`，分类那几句借的也是它），卡那一张认计划节点、
 *   设定卡、参考资料。
 */
export function withPendingLookups(
  lookups: RoundLookups,
  rounds: readonly Round[],
  statuses: ReadonlyMap<string, ChangeStatus> | null,
): RoundLookups {
  const items = rounds.flatMap((round) => round.tools.flatMap((tool) => (tool.proposedItem === null ? [] : [tool.proposedItem])));
  const names = pendingNamesOf(items, (item) => (statuses?.get(item.id) ?? "pending") === "pending");
  if (names.size === 0) return lookups;
  const named = (id: string, families: readonly PendingFamily[]): string | null => {
    const found = names.get(id);
    return found !== undefined && families.includes(found.family) ? `${found.title}${PENDING_MARK}` : null;
  };
  const card = (found: PendingName | undefined) => {
    if (found === undefined) return null;
    const kind = found.family === "planNode" ? "plan.node" : found.family === "concept" ? "concept" : found.family === "material" ? "material" : null;
    return kind === null ? null : { kind, label: `${found.title}${PENDING_MARK}` } as const;
  };
  return {
    ...lookups,
    lookupChapterName: (id) => lookups.lookupChapterName(id) ?? named(id, ["chapter", "volume", "storyLine", "cardCategory"]),
    lookupBeatTitle: (id) => lookups.lookupBeatTitle(id) ?? named(id, ["beat"]),
    lookupTimePointTitle: (id) => lookups.lookupTimePointTitle(id) ?? named(id, ["timePoint"]),
    lookupCardLabel: (id) => lookups.lookupCardLabel(id) ?? card(names.get(id)),
    lookupPendingName: (id) => {
      const found = names.get(id);
      // 那一行原句里本来就有「」（「没找到「…」」），这里只给名字和那一句。
      return found === undefined ? undefined : `${found.title}${NOT_APPLIED}`;
    },
  };
}

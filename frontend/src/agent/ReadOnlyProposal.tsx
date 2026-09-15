import type { ChangeItemView, ChangeStatus } from "../api/writes";
import { proposedText } from "../changeList";
import { TextChange } from "./changeText";

/**
 * 只读历史里的一张提议卡（B5，`design.md` §6.2；D21）：这一条**现在是什么状态**，加上它**提的时候**要把什么改成
 * 什么。没有任何按钮——没有应用 / 放弃 / 重出 / 改一改，也没有撤回。
 *
 * **为什么不是 `ChangeListPanel` 加一个 `readOnly`**：同 `CollabHistory` 抬头那一段。那张卡上会写的地方不止按钮
 * （采纳记账、打历史点、预览、热刷新），开关式的只读要每一处都记得看开关；这里结构上就没有写这回事——这个文件不
 * import `ChangeListPanel`、不 import 撤回、不碰会话。守卫见 `collab-history.test.tsx`「只读那两份文件的 import」。
 *
 * **「前→后」是提议自己记下的那一份，不对着作者现在的作品判定。** 页边那张活卡对待定的条目拿 `assess` 对着当前作品
 * 算，收了口的就只剩一行结论——`assess` 对一条已经采纳过的条目只会答出「目标已经找不到」（`ChangeListPanel` 的
 * `SETTLED` 那一段）。历史是回头翻的：作者要看的是「那一次提了什么、后来怎么样了」，所以前→后照条目自己的记录摆：
 *
 * - 改正文：原文是 `target.anchor`（要换掉的那一截），不是 `base.text`（那是整章）；
 * - 续写：原文是空的，整段都是新的；
 * - 改描述（设定卡、计划节点）：原文是提议那一刻记下的 `base.description`。
 *
 * 结构族（新增 / 删除 / 挪动时刻、计划节点、关系……）没有一段可比的正文，逐字段那几行要对着作品把 id 翻成名字
 * （`changeList.ts` 的 `facesOf`，不导出、要活的作品）——这里不画，抬头那一行工具摘要（「提议挪动时刻 · …」）就是它
 * 的「前→后」。B5 报告里写明了这一处降级。
 *
 * 「逐字 / 对照」「展开全文 / 收回」照旧在：那是看的方式，不是动作——原型 C / D 的只读卡上也留着看全文那一下
 * （作者看过的样子）。「在正文里看」不给：那是把正文区换成这一条的预览，只读历史不碰正文。
 */

/**
 * 状态那一格的字。文案同页边卡（`ChangeListPanel` 的 `SETTLED` 与抬头的「待你处理」，D3）。
 *
 * **按状态穷举**：BU-F 加「已撤回」时这里编译先红，逼着补上——不许落进一个缺省里说错话。
 */
const STATUS_LABEL: Readonly<Record<ChangeStatus, string>> = {
  pending: "待你处理",
  adopted: "已采纳",
  rejected: "已放弃",
  superseded: "已被同组另一条顶掉",
  stale: "已过期",
  reverted: "已撤回",
};

const STATUS_TONE: Readonly<Record<ChangeStatus, string>> = {
  pending: "bg-[#f6ead6] text-[#8b5716]",
  adopted: "bg-[#e3efe3] text-[#2f6b41]",
  rejected: "bg-[#eee8e0] text-[#8f8378]",
  superseded: "bg-[#eee8e0] text-[#8f8378]",
  stale: "bg-[#eee8e0] text-[#8f8378]",
  reverted: "bg-[#eee8e0] text-[#8f8378]",
};

function textField(record: unknown, key: string): string | null {
  if (typeof record !== "object" || record === null) return null;
  const value = (record as Record<string, unknown>)[key];
  return typeof value === "string" ? value : null;
}

/** 文本族那四类提议自己记下的「前→后」。不是文本族、或者记录里缺了那一截，就是 `null`（不编）。 */
function recordedText(item: ChangeItemView): { before: string; after: string } | null {
  const after = proposedText(item.kind, item.payload as Record<string, unknown>);
  if (after === null) return null;
  switch (item.kind) {
    case "text.replace": {
      const anchor = textField(item.target, "anchor");
      return anchor === null ? null : { before: anchor, after };
    }
    case "text.insert":
      return { before: "", after };
    case "card.description":
    case "plan.node.body":
      return { before: textField(item.base, "description") ?? "", after };
    default:
      return null;
  }
}

export function ReadOnlyProposal({
  item,
  summary,
}: {
  /** 清单上的这一条；`null` = 没读回来（全书清单读砸了，或者这一条已经不在清单上）。 */
  item: ChangeItemView | null;
  /** 提出它的那一次调用的人话摘要（`toolSummary`）；认不出来时调用方给工具名。 */
  summary: string;
}) {
  if (item === null) {
    return (
      <div className="rounded-xl border border-[#e8e1d9] bg-[#f4f1ea] px-4 py-3">
        <p className="text-[13px] font-medium text-[#81766d]">{summary}</p>
        <p className="mt-1 text-[12px] leading-5 text-[#a0958a]">这一条提议现在是什么状态没读回来。</p>
      </div>
    );
  }
  const faces = recordedText(item);
  return (
    <div
      data-read-only-proposal={item.id}
      data-fold-block=""
      className="overflow-clip rounded-xl border border-[#e8e1d9] bg-[#faf7f1] px-4 py-3"
    >
      <div className="flex items-start gap-2">
        <p className="min-w-0 flex-1 text-[13px] font-medium text-[#3f4844]">
          {summary}
          {item.editedByAuthor && (
            <span className="ml-2 rounded bg-[#ece5da] px-1.5 py-0.5 text-[11px] font-normal text-[#81766d]">
              作者已改
            </span>
          )}
        </p>
        <span
          className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS_TONE[item.status]}`}
        >
          {STATUS_LABEL[item.status]}
        </span>
      </div>
      {item.rationale !== "" && <p className="mt-1 text-[12px] leading-5 text-[#81766d]">{item.rationale}</p>}
      {faces !== null && (
        <div className={`mt-2 ${item.status === "rejected" ? "opacity-60" : ""}`}>
          <TextChange before={faces.before} after={faces.after} layoutKey={item.id} />
        </div>
      )}
    </div>
  );
}

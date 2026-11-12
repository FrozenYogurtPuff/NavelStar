import { useEffect, useState } from "react";
import type { Fetched } from "../api/writes";
import { Glyph } from "../ui";
import { ITEM_HISTORY, TAKE_BACK_VERSION, fetchItemHistory, itemVersionLine, type HistoryKind, type ItemHistory } from "./itemTakeBack";
import { clockLabel, failedLine, reasonOf, versionTitle } from "./versions";

/**
 * 一样东西的历史（单 31 第二步 ③：「每一章、每张卡、每个时间点、每个计划节点……能看自己在各份里的样子」）：`GET /history/item`，新的在前；
 * 每一份一行：那一份的名字和时间、这一样在那一份里怎么样（新加 / 改过 / 删掉 / 一样 / 没有它 / 读不出来）；有它的那几份「只拿回这一版」。
 * 历史面板右边那一栏摆它（比对里点开一条「这一样的历史」，或者从那一样自己的详情进来）。
 */
export function ItemHistoryView({
  kind,
  itemId,
  now,
  generation,
  onBack,
  onTakeBack,
}: {
  kind: HistoryKind;
  itemId: string;
  now: Date;
  /** 做成一次改动加一：照它重读。 */
  generation: number;
  onBack: () => void;
  onTakeBack: (versionId: string) => void;
}) {
  const [load, setLoad] = useState<Fetched<ItemHistory> | null>(null);
  useEffect(() => {
    let live = true;
    setLoad(null);
    void fetchItemHistory(kind, itemId).then((answered) => {
      if (live) setLoad(answered);
    });
    return () => {
      live = false;
    };
  }, [kind, itemId, generation]);

  const item = load !== null && load.ok ? load.value : null;
  return (
    <div data-item-history-view={`${kind}:${itemId}`} className="min-h-0 flex-1 overflow-y-auto px-8 py-7">
      <button type="button" onClick={onBack} className="-ml-1 mb-3 inline-flex items-center gap-1 text-[12px] text-[#8d8277] hover:text-[#3f3934]">
        <Glyph name="back" /> 返回
      </button>
      <h3 className="font-serif text-[20px] font-semibold text-[#273331]">
        {ITEM_HISTORY}
        {item !== null && <span className="ml-2 text-[15px] font-normal text-[#5c554e]">「{item.name}」</span>}
      </h3>
      {load === null && <p className="mt-4 text-[13px] text-[#a1968b]">正在加载…</p>}
      {load !== null && !load.ok && <p className="mt-4 text-[13px] text-[#9a5a00]">{failedLine(`读取${ITEM_HISTORY}失败：`, reasonOf(load.failure))}</p>}
      {item !== null && (
        <>
          <p data-item-current="" className="mt-2 text-[13px] leading-6 text-[#8d8277]">
            当前：{item.current.presence === "absent" ? "已删除" : (item.current.name ?? item.name)}
          </p>
          <ol className="mt-4 space-y-1.5">
            {item.versions.map((version) => (
              <li
                key={version.versionId}
                data-item-version={version.versionId}
                className="flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-lg px-2 py-2 hover:bg-[#f7f3ec]"
              >
                <span className="w-12 shrink-0 text-[12px] tabular-nums text-[#a1968b]">{clockLabel(version.createdAt, now)}</span>
                <span className="min-w-0 flex-1 text-[13px] text-[#3f3934]">
                  {versionTitle(version)}
                  <span className="ml-2 text-[12px] text-[#8d8277]">{itemVersionLine(version)}</span>
                  {version.presence === "present" && version.name !== null && version.name !== item.name && (
                    <span className="ml-2 text-[12px] text-[#a1968b]">（当时名为「{version.name}」）</span>
                  )}
                </span>
                {version.readable && version.presence === "present" && (
                  <button
                    type="button"
                    data-item-take-back={version.versionId}
                    onClick={() => onTakeBack(version.versionId)}
                    className="shrink-0 rounded-lg border border-[#d8cfc4] bg-white px-3 py-1 text-[12px] text-[#5c554e] transition hover:bg-white/60"
                  >
                    {TAKE_BACK_VERSION}
                  </button>
                )}
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  );
}

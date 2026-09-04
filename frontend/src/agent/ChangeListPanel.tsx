import { useEffect, useState } from "react";
import {
  listChangeItems,
  listChangeSets,
  type ChangeItemView,
  type ChangeSetView,
} from "../api/writes";
import { assess, type ChangeVerdict, type WorkText } from "../changeList";
import { diffChars } from "../diff";

/**
 * 变更清单 —— agent 提议改什么，作者逐条决定。
 *
 * 这一格只负责**说出来**和**收动作**；「这一条现在算什么情形」全部由
 * `changeList.ts` 的纯函数算好（`assess`），它脱离组件可测。判定逻辑不许在这里
 * 再算一遍：两份判定就是两个会各自漂的判定。
 *
 * 数据从两条 GET 来（`listChangeSets` / `listChangeItems`），不进写入链——
 * 清单写的是 `collab.sqlite3`，不是作品。
 */
export type ChangeListPanelProps = {
  /** 当前钉住的那根脉络。换一根就是另一份清单。 */
  threadId: string;
  /**
   * 清单能碰到的那几样东西的**当前**文本。由外面传进来而不是在这一层查作品树——
   * 和 `CollabThread` 的 `lookupChapterName` 同一条理由：这一格不该知道作品树长什么样。
   */
  work: WorkText;
};

/**
 * 一条判定对应的那一句话。**措辞只在这里组装**（写入通路规格 §4.1）。
 *
 * `ready` 的措辞只说到**这一段**：它意味着「这一段可以照原样替换」，不意味着
 * 「这一章没被作者动过」。判定按自然段比，本来就没算过整章——面板替它把话说满，
 * 就是拿一句应用无从知道的事去哄作者。
 */
function headline(verdict: ChangeVerdict): string {
  switch (verdict.outcome) {
    case "ready":
      return "这一段可以照原样替换";
    case "missing":
      return "目标已经找不到";
    case "ambiguous":
      return "目标不止一处";
    case "drifted":
      return verdict.changedField === null
        ? "原文已变"
        : `已经变过 · ${verdict.changedField}`;
    case "unrecognised":
      return "这一条我暂时不认识";
  }
}

/**
 * 逐字着色。三串 class 与 `VersionDiff.tsx:66-71` 是**同一套**，不另调一套颜色：
 * 同一个应用里「加了什么、删了什么」只该有一种长相，作者不必在两处各学一遍。
 */
function Marks({ before, after }: { before: string; after: string }) {
  return (
    <p className="font-serif text-[15px] leading-7 text-[#5a5149]">
      {diffChars(before, after).map((part, index) => (
        <span
          key={index}
          className={
            part.kind === "added"
              ? "rounded bg-[#dff0e2] text-[#2f6b41]"
              : part.kind === "removed"
                ? "rounded bg-[#f6e0e0] text-[#9c4c4c] line-through"
                : ""
          }
        >
          {part.text}
        </span>
      ))}
    </p>
  );
}

/** 一处命中的上下文。作者要能一眼认出哪一处是他要的那一处，所以前后都留着。 */
function Occurrence({
  before,
  hit,
  after,
}: {
  before: string;
  hit: string;
  after: string;
}) {
  return (
    <p className="font-serif text-[14px] leading-7 text-[#8b8177]">
      {before}
      <span className="rounded bg-[#f0ead9] px-0.5 text-[#5a5149]">{hit}</span>
      {after}
    </p>
  );
}

/** 一条条目在屏幕上的样子。判定已经算好，这里只是把它说出来。 */
function Item({ item, work }: { item: ChangeItemView; work: WorkText }) {
  const verdict = assess(item, work);
  const anchor =
    typeof (item.target as Record<string, unknown>)["anchor"] === "string"
      ? ((item.target as Record<string, unknown>)["anchor"] as string)
      : "";

  return (
    <li className="rounded-xl border border-[#e8e1d9] bg-[#faf7f1] px-4 py-3">
      <p className="text-[13px] font-medium text-[#3f4844]">{headline(verdict)}</p>
      {item.rationale !== "" && (
        <p className="mt-1 text-[12px] leading-5 text-[#81766d]">{item.rationale}</p>
      )}

      <div className="mt-2">
        {(verdict.outcome === "ready" || verdict.outcome === "drifted") && (
          <Marks before={verdict.current} after={verdict.proposed} />
        )}
        {verdict.outcome === "missing" && (
          <p className="font-serif text-[15px] leading-7 text-[#5a5149]">
            {verdict.proposed}
          </p>
        )}
        {verdict.outcome === "ambiguous" && (
          <ul className="space-y-1.5">
            {verdict.occurrences.map((occurrence) => (
              <li key={occurrence.index}>
                <Occurrence
                  before={occurrence.before}
                  hit={anchor}
                  after={occurrence.after}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    </li>
  );
}

/**
 * 一次提议里的全部条目。
 *
 * 条目按 `position` 排：agent 提的顺序就是作者该读的顺序，后端不保证返回顺序。
 */
function SetRows({ items, work }: { items: ChangeItemView[]; work: WorkText }) {
  return (
    <ul className="space-y-2">
      {[...items]
        .sort((left, right) => left.position - right.position)
        .map((item) => (
          <Item key={item.id} item={item} work={work} />
        ))}
    </ul>
  );
}

export function ChangeListPanel({ threadId, work }: ChangeListPanelProps) {
  const [sets, setSets] = useState<ChangeSetView[] | null>(null);
  const [itemsBySet, setItemsBySet] = useState<Record<string, ChangeItemView[]>>({});
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    // 换脉络就是换一份清单：旧的那次读回来时不许再写进 state。
    let live = true;
    setSets(null);
    setItemsBySet({});
    setFailure(null);
    void (async () => {
      const listed = await listChangeSets(threadId);
      if (!live) return;
      if (!listed.ok) {
        setFailure(listed.failure.detail);
        return;
      }
      setSets(listed.value);
      const loaded = await Promise.all(
        listed.value.map(async (set) => [set.id, await listChangeItems(set.id)] as const),
      );
      if (!live) return;
      const next: Record<string, ChangeItemView[]> = {};
      for (const [setId, items] of loaded) {
        if (items.ok) next[setId] = items.value;
        else setFailure(items.failure.detail);
      }
      setItemsBySet(next);
    })();
    return () => {
      live = false;
    };
  }, [threadId]);

  if (failure !== null) {
    return (
      <div className="rounded-xl border border-[#e1d8ce] bg-[#f7f4ef] px-3 py-2.5">
        <p className="text-[13px] font-medium text-[#3f4844]">清单没读出来</p>
        <p className="mt-1 text-[12px] leading-5 text-[#81766d]">{failure}</p>
      </div>
    );
  }

  if (sets === null) return null;

  if (sets.length === 0) {
    return (
      <p className="px-1 py-2 text-[12px] leading-5 text-[#81766d]">
        这根脉络上还没有提议。
      </p>
    );
  }

  return (
    <div className="space-y-3">
      {sets.map((set) => (
        <SetRows key={set.id} items={itemsBySet[set.id] ?? []} work={work} />
      ))}
    </div>
  );
}

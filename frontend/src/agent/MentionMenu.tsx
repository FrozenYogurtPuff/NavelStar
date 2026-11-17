import type { MentionCandidate } from "../atMention";

/**
 * 输入框里打 @ 弹出的那张选单（作者 11-14 批，单子 order-collab-layout-abcf · F；数在 `atMention.ts`）。浮在白胶囊上面（`bottom-full`），按类分组，
 * 当前那一行底色深一档。键盘在输入框上（↑↓ 挪、回车 / Tab 选、Esc 关，`Composer` 管），这里只画、接鼠标。
 *
 * - 鼠标按下不抢输入框的焦点（`onMouseDown` 拦掉），点一行就是选它。
 * - 已经手动加过的那几行照旧列着、挑不动，后面写「已添加」（同「＋ 添加」那几个框）。
 * - 一个都没搜到：一行灰字说没找到，回车照旧是发送。
 */
export function MentionMenu({
  query,
  candidates,
  active,
  added,
  onPick,
  onHover,
}: {
  query: string;
  candidates: readonly MentionCandidate[];
  active: number;
  /** 已经在清单里手动加过的条目 id（`ContextAddition.id`）。 */
  added: ReadonlySet<string>;
  onPick: (candidate: MentionCandidate) => void;
  onHover: (index: number) => void;
}) {
  return (
    <div
      data-mention-menu=""
      onMouseDown={(event) => event.preventDefault()}
      className="absolute inset-x-0 bottom-full z-20 mb-2 max-h-[280px] overflow-y-auto rounded-xl border border-(color:--c-ddd2c5) bg-(color:--c-fffdf9) p-1.5 shadow-xl"
    >
      {candidates.length === 0 ? (
        <p className="px-2 py-1.5 text-[12.5px] text-(color:--c-a0958a)">没有找到「{query}」：设定卡、章节、故事计划节点、参考资料、笔记里都没有这个名字。</p>
      ) : (
        <ul role="listbox" aria-label="引用到上下文" className="flex flex-col gap-[2px]">
          {candidates.map((candidate, index) => {
            const taken = added.has(candidate.addition.id);
            const head = index === 0 || candidates[index - 1].group !== candidate.group;
            return (
              <li key={candidate.key} role="presentation">
                {head && <div className="px-2 pb-0.5 pt-1.5 text-[11px] text-(color:--c-a0958a)">{candidate.group}</div>}
                <div
                  id={`mention-${candidate.key}`}
                  role="option"
                  aria-selected={index === active}
                  aria-disabled={taken || undefined}
                  data-mention-option={candidate.key}
                  onMouseEnter={() => onHover(index)}
                  onClick={() => {
                    if (!taken) onPick(candidate);
                  }}
                  className={`flex min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] ${
                    taken ? "cursor-default text-(color:--c-b3a89c)" : "cursor-pointer text-(color:--c-514840)"
                  } ${index === active ? "bg-(color:--c-f2ede5)" : ""}`}
                >
                  <span className="min-w-0 flex-1 truncate">{candidate.label}</span>
                  {taken && <span className="shrink-0 text-[11.5px]">已添加</span>}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

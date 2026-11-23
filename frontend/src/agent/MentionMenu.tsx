import type { MentionCandidate } from "../atMention";
import { cardGlyph } from "../cardTemplates";
import { Glyph } from "../ui";

/**
 * 输入框里打 @ 弹出的那张选单（作者 11-14 批，单子 order-collab-layout-abcf · F；数在 `atMention.ts`）。浮在白胶囊上面（`bottom-full`），按类分组，
 * 当前那一行底色深一档。键盘在输入框上（↑↓ 挪、回车 / Tab 选、Esc 关，`Composer` 管），这里只画、接鼠标。
 *
 * - 鼠标按下不抢输入框的焦点（`onMouseDown` 拦掉），点一行就是选它。
 * - 每一行名字前面一颗分类图标（作者 11-21，单子 order-mention-link：`cardGlyph`，同框里的链接、气泡里的链接一个样）。
 * - 已经在清单里的那几行**照样能选**（作者 11-21「照样能选但是优先级要下移」：排在这一类后面，`mentionCandidates`），后面照旧写「已添加」说清为什么排在后面；
 *   选了只在框里多一个链接，清单不重复加。~~挑不动~~（11-14）。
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
  /** 已经在清单里手动加过的条目 id（`ContextAddition.id`）：那几行后面写「已添加」（照样能选）。 */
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
                  data-mention-option={candidate.key}
                  data-mention-taken={taken ? "" : undefined}
                  onMouseEnter={() => onHover(index)}
                  onClick={() => onPick(candidate)}
                  className={`flex min-w-0 cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] text-(color:--c-514840) ${
                    index === active ? "bg-(color:--c-f2ede5)" : ""
                  }`}
                >
                  <Glyph name={cardGlyph(candidate.kind)} className="shrink-0 text-[12px] text-(color:--c-a0958a)" />
                  <span className="min-w-0 flex-1 truncate">{candidate.label}</span>
                  {taken && <span className="shrink-0 text-[11.5px] text-(color:--c-b3a89c)">已添加</span>}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

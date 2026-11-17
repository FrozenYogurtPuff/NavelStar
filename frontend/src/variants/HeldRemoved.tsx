import { useLayoutEffect, useRef } from "react";
import { CopyButton } from "../CopyButton";
import { goneWhat, type GoneWrite } from "../api/writeQueue";
import type { HeldRemoved } from "../session";
import { Glyph } from "../ui";

/**
 * 后端写书时删掉的章 / 节拍上，作者还没存进包里的字（采纳搬到后端 10.2，`session.tsx` 的 `HeldRemoved`）。
 *
 * **摆在创作页正文那一栏的最上面，不挂在哪一章的抬头里**：删掉的那一章已经不在章树里了，作者正看着它时光标已经落到接在它后面的那一章（同自己删
 * 一章），留在那一章抬头里的话换一章就看不见了。这一块跟着创作页走，换到哪一章都在，作者点「知道了」才收。
 *
 * 章：抬头一句（是谁删的、这几个字没存进去、撤回找回的是存进去的那一版），下面是删的那一刻屏幕上那一份正文，**没存进去的那一截标出来**（和包里存着的
 * 那一份比，首尾相同的那两截不标），能选中、能复制整章；章纲也没存进去的另起一格。节拍：删掉的是哪一拍、作者改了还没存的那个名字，能选中、能复制。
 *
 * 措辞是草稿（单子 order-fe-adopt-b1 第二步第 3 条：字和样子可以改，最后拿截图给作者定）。
 */
export function HeldRemovedNotices({
  held,
  onDismiss,
}: {
  held: readonly HeldRemoved[];
  onDismiss: (id: string) => void;
}) {
  if (held.length === 0) return null;
  return (
    <div data-held-removed="" className="shrink-0 space-y-3 border-b border-(color:--c-ead9c0) bg-(color:--c-fdf8ef) px-10 py-4">
      {held.map((one) =>
        one.of === "chapter" ? (
          <HeldChapter key={one.id} held={one} onDismiss={() => onDismiss(one.id)} />
        ) : (
          <HeldBeat key={one.id} held={one} onDismiss={() => onDismiss(one.id)} />
        ),
      )}
    </div>
  );
}

const who = (by: HeldRemoved["by"]) => (by === "ai" ? "AI 照你的话删掉了" : "这一条提议删掉了");

/** 两份正文不一样的那一截：首尾相同的部分去掉，剩下屏幕上那一份中间那一段（作者删了字、没加字时是空的）。 */
export function unsavedSpan(saved: string, text: string): { head: number; tail: number } {
  let head = 0;
  while (head < saved.length && head < text.length && saved[head] === text[head]) head += 1;
  let tail = 0;
  while (tail < saved.length - head && tail < text.length - head && saved[saved.length - 1 - tail] === text[text.length - 1 - tail]) {
    tail += 1;
  }
  return { head, tail };
}

const NOTICE_HEAD = "flex flex-wrap items-baseline gap-x-2 gap-y-1 text-[13px] leading-6 text-(color:--c-7c6a55)";
const TEXT_BOX =
  "mt-2 max-h-56 overflow-auto whitespace-pre-wrap rounded-lg border border-(color:--c-e8dcc8) bg-white px-4 py-3 font-serif text-[14px] leading-7 text-(color:--c-3f3a35) select-text";
const DISMISS = "rounded-md px-2 py-1 text-[12px] text-(color:--c-8a6d45) hover:bg-(color:--c-f3e8d6)";

function HeldChapter({ held, onDismiss }: { held: Extract<HeldRemoved, { of: "chapter" }>; onDismiss: () => void }) {
  const { head, tail } = unsavedSpan(held.saved, held.text);
  const box = useRef<HTMLDivElement>(null);
  const mark = useRef<HTMLElement>(null);
  // 正文很长时，框里先滚到没存进去的那一截（只滚这一格，页面不动）。
  useLayoutEffect(() => {
    const frame = box.current;
    const at = mark.current;
    if (frame === null || at === null) return;
    frame.scrollTop = Math.max(0, at.offsetTop - frame.offsetTop - frame.clientHeight / 3);
  }, [held.id]);
  return (
    <section role="status" aria-label={`${who(held.by)}「${held.label}」`} data-held-chapter={held.id}>
      <div className="flex items-start justify-between gap-4">
        <p className={NOTICE_HEAD}>
          <Glyph name="write" className="text-(color:--c-b87819)" />
          <strong className="font-medium text-(color:--c-69543a)">
            {who(held.by)}「{held.label}」
          </strong>
          <span>
            你在这一章刚打的字还没存进去，留在下面，可以选中复制走。要找回这一章，在提议卡上点「撤回」——找回的是存进去的那一版，不含这几个字。
          </span>
        </p>
        <div className="flex shrink-0 items-center gap-1">
          <CopyButton text={() => held.text} label="复制这一章屏幕上的全文" />
          <button type="button" className={DISMISS} onClick={onDismiss}>
            知道了
          </button>
        </div>
      </div>
      <div ref={box} data-held-text="" className={TEXT_BOX}>
        {held.text.slice(0, head)}
        <mark ref={mark} data-unsaved="" className="rounded-sm bg-(color:--c-f6e3b4) px-0.5 text-inherit">
          {held.text.slice(head, held.text.length - tail)}
        </mark>
        {held.text.slice(held.text.length - tail)}
      </div>
      {held.outline !== null && (
        <>
          <p className="mt-3 text-[12px] text-(color:--c-9a8c7e)">这一章的章纲也没存进去：</p>
          <div data-held-outline="" className={TEXT_BOX}>
            {held.outline}
          </div>
        </>
      )}
    </section>
  );
}

function HeldBeat({ held, onDismiss }: { held: Extract<HeldRemoved, { of: "beat" }>; onDismiss: () => void }) {
  return (
    <section role="status" aria-label={`${who(held.by)}节拍「${held.saved}」`} data-held-beat={held.id}>
      <div className="flex items-start justify-between gap-4">
        <p className={NOTICE_HEAD}>
          <Glyph name="write" className="text-(color:--c-b87819)" />
          <strong className="font-medium text-(color:--c-69543a)">
            {who(held.by)}这个节拍（{held.chapterLabel}「{held.saved}」）
          </strong>
          <span>你改的名字还没存进去，可以复制走：</span>
          <span data-held-text="" className="rounded-md border border-(color:--c-e8dcc8) bg-white px-2 py-0.5 text-(color:--c-3f3a35) select-text">
            {held.title}
          </span>
        </p>
        <div className="flex shrink-0 items-center gap-1">
          <CopyButton text={() => held.title} label="复制改的名字" />
          <button type="button" className={DISMISS} onClick={onDismiss}>
            知道了
          </button>
        </div>
      </div>
    </section>
  );
}

/**
 * 打字那一笔回「找不到」被扔掉时作者打的字（EXP-BATCH7 单 25 · R5，`Session.heldGone`，`writeQueue.ts` 的 `onGone`）：计划节点、设定卡、关系、时间点……
 * 那几格指着的东西已经不在书里了，那一笔存不进去、不再重试，字摆在这里，能选中、能复制走，作者点「知道了」才收。
 *
 * **挂在外壳上、失败横条下面**（`VariantA` 的 `HeldGoneNoticeSlot`），不跟上面那两种摆在创作页：打这几格的地方在故事计划、世界观，作者正看着那一页。
 * 横条那一句（`goneSentence`）说「字留在下面」，指的就是这一块；横条会被下一笔存成收走，这一块不会。
 *
 * 卡还在、这一笔写在的那个时间点不在了（EXP-BATCH8 单 26 · R6，`GoneWrite.moment`）：抬头说哪张卡、哪一刻、那个时间点不在了（`goneWhat`，同横条），
 * ~~「设定卡「沈砚」已经不在书里了」~~。
 */
export function HeldGoneNotices({ held, onDismiss }: { held: readonly GoneWrite[]; onDismiss: (key: string) => void }) {
  if (held.length === 0) return null;
  return (
    <div data-held-gone="" className="mx-6 mt-4 shrink-0 space-y-3 rounded-xl border border-(color:--c-ead9c0) bg-(color:--c-fdf8ef) px-4 py-3">
      {held.map((one) => (
        <section
          key={one.key}
          role="status"
          aria-label={`没存进去的字：${one.label}${one.moment === undefined || one.moment.name === "" ? "" : `在「${one.moment.name}」那一刻的${one.moment.cell}`}`}
          data-held-gone-item={one.key}
        >
          <div className="flex items-start justify-between gap-4">
            <p className={NOTICE_HEAD}>
              <Glyph name="write" className="text-(color:--c-b87819)" />
              <strong className="font-medium text-(color:--c-69543a)">{goneWhat(one)}</strong>
              <span>你最后打的这几个字没存进去，可以选中复制走：</span>
            </p>
            <div className="flex shrink-0 items-center gap-1">
              <CopyButton text={() => one.text} label="复制没存进去的字" />
              <button type="button" className={DISMISS} onClick={() => onDismiss(one.key)}>
                知道了
              </button>
            </div>
          </div>
          <div data-held-text="" className={TEXT_BOX}>
            {one.text}
          </div>
        </section>
      ))}
    </div>
  );
}

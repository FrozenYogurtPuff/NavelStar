import { type Ref, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { imeComposing } from "./ime";
import {
  applyTextEdits,
  findMatchesInChapter,
  replaceEveryMatch,
  type TextEdit,
} from "./findReplace";

/**
 * 章内查找替换那一条。编辑器上方，**不遮正文**。
 *
 * 它和左栏那颗「搜索全书」是一对，作者脑子里也是一对，但它们不是同一件事：那一颗
 * 盖住整屏、问的是「这本书里哪一章提过它」，回来的是一串跳转；这一条只认作者眼前
 * 这一章的字，改完就落回同一块正文。所以两边一行代码都不共用，连词都各存各的。
 *
 * **这一层不存正文。** 正文是父层给的 `text`，改完交出去，下一帧从 `text` 回来。
 * 自己存一份的话，作者在正文里敲字、或者采纳了一条提议，这一条上的命中数就会开始
 * 说另一份稿子的事。
 */
/** 父层在这一条已经开着时再按 ⌘F（`VariantAWrite` 的键盘那一层）用：光标回查找框、全选框里的字；给了 `seed` 就先换成它（正文里选着的那段字）。 */
export type FindReplaceBarHandle = { focusNeedle: (seed: string | null) => void };

export function FindReplaceBar({
  text,
  seed = "",
  onSeedUsed,
  onTextChange,
  onReveal,
  onClose,
  ref,
}: {
  /**
   * 打开这一条时查找框里先填的字（作者按 ⌘F 那一刻正文里选着的那段；空串 = 不填）。**只在这一条挂上的那一下读**：读完调
   * `onSeedUsed`，父层清掉，换章重挂（`key={chapter.id}`）时不再把上一章选的字带过去。
   */
  seed?: string;
  onSeedUsed?: () => void;
  ref?: Ref<FindReplaceBarHandle>;
  /** 当前这一章的正文。**只有这一章**——扫描的范围就是这一个字符串。 */
  text: string;
  /**
   * 改完的整章正文，外加这次改动落在**原文**上的每一处。
   *
   * 第二样不是可选的装饰：接收方拿它把节拍范围按累计位移挪准。只给新正文，它就只能
   * 去求公共前后缀，而那条路在散点替换上会把中间每一条节拍范围塌成一大条
   * （`manuscript.ts` 的 `shiftBeatRangesAcrossEdits` 抬头写了为什么）。
   */
  onTextChange: (text: string, edits: readonly TextEdit[]) => void;
  /** 当前停在哪一处：让正文那边把它选中、需要时滚进视野。 */
  onReveal: (match: { start: number; end: number }) => void;
  onClose: () => void;
}) {
  const [needle, setNeedle] = useState("");
  const [replacement, setReplacement] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  /**
   * 停在第几处。存序号而不是存那一处的偏移：替换之后正文变了，偏移当场作废，而「作者
   * 刚才停在第 2 处」这件事还在——替完第 2 处，他要看的就是新的第 2 处。
   */
  const [cursor, setCursor] = useState(0);
  const needleRef = useRef<HTMLInputElement>(null);
  /**
   * 「光标回查找框并全选」的号：每要一次加一。全选放在提交之后的 layout effect 里做——同一下里换了框里的字（`seed`）的话，
   * React 改 `value` 会把选区挪到末尾，先选后改就白选了。
   */
  const [selectAll, setSelectAll] = useState(0);
  useLayoutEffect(() => {
    if (selectAll === 0) return;
    needleRef.current?.focus();
    needleRef.current?.select();
  }, [selectAll]);

  // 这一条一出现，光标就在查找框里。作者按 ⌘F 是为了打字，不是为了再点一下。正文里选着字时先填进来（`seed`）。
  useEffect(() => {
    needleRef.current?.focus();
    if (seed !== "") retarget(seed, caseSensitive);
    setSelectAll((value) => value + 1);
    onSeedUsed?.();
    // 只在挂上的那一下：之后再按 ⌘F 走 `focusNeedle`。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * 已经开着时再按 ⌘F（同浏览器、常见编辑器）：光标回查找框、全选框里的字，接着打的字换掉它。~~什么都不做~~：光标留在正文里，接着打的字
   * 写进了正文（通读清单 11，CONTROL 12-22 手试）。替换为那一格的字、区分大小写照留；正文里选着字（`seed`）就换成它、从第一处数起。
   */
  useImperativeHandle(ref, () => ({
    focusNeedle: (next) => {
      if (next !== null && next !== "" && next !== needle) retarget(next, caseSensitive);
      setSelectAll((value) => value + 1);
    },
  }));

  /**
   * 当前这一章里的每一处命中。**每次输入都重算**：命中数是屏幕上唯一一处告诉作者
   * 「全部替换会动多少字」的地方，它落后一拍就是在骗人。
   */
  const matches = useMemo(
    () => findMatchesInChapter(text, needle, caseSensitive),
    [caseSensitive, needle, text],
  );
  const total = matches.length;
  const index = total === 0 ? -1 : Math.min(cursor, total - 1);

  /** 换了词、或者拨了大小写开关：从头数，并且当场停到第一处上。 */
  const retarget = (nextNeedle: string, nextCaseSensitive: boolean) => {
    setNeedle(nextNeedle);
    setCaseSensitive(nextCaseSensitive);
    setCursor(0);
    const found = findMatchesInChapter(text, nextNeedle, nextCaseSensitive);
    if (found.length > 0) onReveal(found[0]);
  };

  /** ↑↓ / Enter / Shift+Enter：**循环**，走到头绕回去，不是停在那里不动。 */
  const step = (delta: 1 | -1) => {
    if (total === 0) return;
    const next = (index + delta + total) % total;
    setCursor(next);
    onReveal(matches[next]);
  };

  /**
   * 只替当前停着的那一处，替完停到**换上去的字后面**的第一处（EXP-BATCH4 单 20 · B5）：作者按一下「替换」就能接着替下去。
   *
   * ~~替完停在原地那个序号上——它现在指的是下一处~~：换上去的字里还找得到要找的字时（张三 → 张三丰；不区分大小写时 iphone → iPhone），原地那个序号
   * 指的还是刚换上去的那一处——张三丰点三次成「张三丰丰丰」，iPhone 永远停在原处。从 `start + 换上去的字数` 往后找；后面一处都没有了（替的是最后一处），
   * 照旧停在原地那个序号上（最后一处），同从前那样收尾。
   */
  const replaceCurrent = () => {
    if (index < 0) return;
    const edit = {
      start: matches[index].start,
      end: matches[index].end,
      text: replacement,
    };
    const nextText = applyTextEdits(text, [edit]);
    onTextChange(nextText, [edit]);
    const after = findMatchesInChapter(nextText, needle, caseSensitive);
    if (after.length === 0) return;
    const ahead = after.findIndex((one) => one.start >= edit.start + replacement.length);
    const stop = ahead >= 0 ? ahead : Math.min(index, after.length - 1);
    setCursor(stop);
    onReveal(after[stop]);
  };

  /**
   * **一次扫描，一次交付。**
   *
   * 按命中数发 N 次，就是 N 次自动保存加 N 次节拍重映射，中间任何一步都可能被作者
   * 的下一次输入截断，作者会得到一份替了一半的稿子。扫描也只做一次，做在原文上——
   * 找一处替一处再从头找会在自己的输出里再命中（「老鸦」→「老鸦儿」）。
   */
  const replaceAll = () => {
    if (total === 0) return;
    const done = replaceEveryMatch(text, needle, replacement, caseSensitive);
    onTextChange(done.text, done.edits);
    setCursor(0);
  };

  /**
   * ↑ / ↓、「区分大小写」按下去不把焦点从查找框里拿走（同浏览器自己的查找条）：作者点完接着打字，字还进查找框。点「替换」「全部替换」
   * 照旧会拿走焦点，那两下是写正文，本来就不接着打字。
   */
  const keepTyping = (event: { preventDefault: () => void }) => event.preventDefault();
  /**
   * 「区分大小写」按下去那一刻焦点在哪：勾完放回去。点 label 时浏览器把焦点交给那颗勾选框（按下去那一下拦得住，勾的那一下拦不住，
   * e2e 量到过），不放回去的话作者点完接着打的字就没地方落了。
   */
  const focusBeforeToggle = useRef<HTMLElement | null>(null);

  const tally =
    needle === ""
      ? "输入要找的字"
      : total === 0
        ? "没有找到"
        : `第 ${index + 1} / 共 ${total} 处`;

  const field =
    "w-[140px] rounded-lg border border-(color:--c-e0d7cc) bg-white px-2 py-1 text-[13px] text-(color:--c-4f4842) outline-none focus:border-(color:--c-c9b393)";
  const action =
    "rounded-lg px-2 py-1 text-[12px] text-(color:--c-756b62) ring-1 ring-(color:--c-e3dbd2) transition hover:ring-(color:--c-d7c4a8) disabled:opacity-40";

  return (
    <div
      role="search"
      aria-label="章内查找"
      onKeyDown={(event) => {
        // 输入法选字时的回车 / Esc 是给输入法的，不是给这个框的（`ime.ts`）。
        if (imeComposing(event)) return;
        if (event.key === "Escape") {
          // 关掉就是关掉：这里一个字都不许写回正文。
          event.stopPropagation();
          onClose();
          return;
        }
        if (event.key !== "Enter") return;
        event.preventDefault();
        step(event.shiftKey ? -1 : 1);
      }}
      className="flex flex-wrap items-center gap-2 border-b border-(color:--c-ece4d9) bg-(color:--c-faf7f1) px-6 py-2"
    >
      <input
        ref={needleRef}
        aria-label="查找"
        value={needle}
        onChange={(event) => retarget(event.target.value, caseSensitive)}
        className={field}
      />
      <input
        aria-label="替换为"
        value={replacement}
        onChange={(event) => setReplacement(event.target.value)}
        className={field}
      />
      <span className="min-w-[92px] text-[12px] tabular-nums text-(color:--c-9a8c7e)">
        {tally}
      </span>
      <button
        type="button"
        aria-label="上一处"
        disabled={total === 0}
        onMouseDown={keepTyping}
        onClick={() => step(-1)}
        className={action}
      >
        ↑
      </button>
      <button
        type="button"
        aria-label="下一处"
        disabled={total === 0}
        onMouseDown={keepTyping}
        onClick={() => step(1)}
        className={action}
      >
        ↓
      </button>
      <button
        type="button"
        disabled={index < 0}
        onClick={replaceCurrent}
        className={action}
      >
        替换
      </button>
      <button
        type="button"
        disabled={total === 0}
        onClick={replaceAll}
        className={action}
      >
        全部替换
      </button>
      <label
        onMouseDown={(event) => {
          keepTyping(event);
          focusBeforeToggle.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        }}
        className="flex items-center gap-1 text-[12px] text-(color:--c-756b62)"
      >
        <input
          type="checkbox"
          checked={caseSensitive}
          onChange={(event) => {
            retarget(needle, event.target.checked);
            const back = focusBeforeToggle.current;
            focusBeforeToggle.current = null;
            back?.focus({ preventScroll: true });
          }}
        />
        区分大小写
      </label>
      <button
        type="button"
        aria-label="关闭章内查找"
        onClick={onClose}
        className={`${action} ml-auto`}
      >
        ×
      </button>
    </div>
  );
}

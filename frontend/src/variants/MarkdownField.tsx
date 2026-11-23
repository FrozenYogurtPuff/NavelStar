import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { MarkdownField } from "../agent/markdown";
import { looksLikeMarkdown } from "../markdownDetect";
import { MarkdownBlockDiff } from "../markdownDiff";
import { LiveCharDiff } from "./liveShadowUi";
import { useTextCellEdit } from "./proposalCellEdit";

/**
 * 参考资料正文、笔记正文、设定卡描述这三格（MDFIELDS，作者 11-22；单子 order-markdown-fields 口径 3）：
 *
 * - **平时**认出是 Markdown（`looksLikeMarkdown`）就画出来；认不出照现在一样是输入框。
 * - **点「编辑」，或者点在画出来的那一块上**（原来点进输入框就是在改，这一下照旧）换回输入框改原文；**离开输入框**（失焦）再画回去。
 * - **存的永远是原文**：这里只读 `text`、不写；输入框还是原来那一个（`renderEditor`），改一个字照旧走它原来那条写入。
 * - 改不动的时候（live 锁着、沿用别的时间点那一版）不给「编辑」，点了也不换。
 */
export function MarkdownTextField({
  text,
  label,
  editable,
  boxClassName,
  boxStyle,
  renderEditor,
}: {
  text: string;
  /** 那一格叫什么（「参考资料正文」「笔记正文」「描述」）：画出来那一块和「编辑」那颗钮的读屏名。 */
  label: string;
  /** 此刻能不能改。 */
  editable: boolean;
  /** 画出来那一块的框：同输入框那一份（高、边、字号、行距、底色），换来换去版面不跳。 */
  boxClassName: string;
  /** 同上，写在 `style` 上的那几样（浮窗里输入框的底色按滑条走，`FloatCard` 的 `LongTextEditor`）。 */
  boxStyle?: CSSProperties;
  /** 原来那个输入框。`autoFocus`：从画出来那一块换回来时挂上就拿到光标；`onLeave` 接在它自己的 `onBlur` 后面。 */
  renderEditor: (editor: { autoFocus: boolean; onLeave: () => void }) => ReactNode;
}) {
  const markdown = useMemo(() => looksLikeMarkdown(text), [text]);
  const [editing, setEditing] = useState(false);
  if (!markdown || editing) return <>{renderEditor({ autoFocus: editing, onLeave: () => setEditing(false) })}</>;
  const enter = () => {
    if (editable) setEditing(true);
  };
  return (
    // 只有给「编辑」时才 `relative`（那颗钮挂在右上角）：改不动时外面那一格可能自己在框上压着东西（设定卡沿用别的时间点那一版时左上角那颗
    // 「跳转到当前版本起始位置」），这一层一 `relative`、又带着底色，就排到它上面把它盖住了。
    <div className={editable ? "relative" : undefined}>
      <div
        role="document"
        aria-label={label}
        data-md-field=""
        onClick={() => {
          // 拖着选了一截字（要复制）不算要改。
          const selection = window.getSelection();
          if (selection !== null && !selection.isCollapsed) return;
          enter();
        }}
        style={boxStyle}
        className={`${boxClassName} overflow-y-auto ${editable ? "cursor-text" : ""}`}
      >
        <MarkdownField text={text} />
      </div>
      {editable && (
        <button
          type="button"
          aria-label={`编辑${label}`}
          onClick={enter}
          className="absolute right-2 top-2 rounded-md border border-(color:--c-e0d6c9) bg-white/90 px-2 py-0.5 font-sans text-[12px] leading-5 text-(color:--c-8b7f72) transition hover:border-(color:--c-c69745) hover:text-(color:--c-5a5149) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(color:--c-b87819)"
        >
          编辑
        </button>
      )}
    </div>
  );
}

/**
 * 这三格在 live 里画 AI 的改动（原地那一份，单子口径 4）：**两边都认得出是 Markdown** 才按块比（`MarkdownBlockDiff`），有一边不是就照现在的
 * 逐字对照（`LiveCharDiff … editable`）。
 *
 * 按块比的那一份只读：在画好的表格上打字对不上原文。认得出这一格是哪一条提议的哪一格（`useTextCellEdit`，同 `LiveCharDiff` 那一支）时给一颗
 * 「编辑」，点了换回现在这份能直接改的逐字对照（作者 10-15 第 4 条那一份，悬停「撤销这一处」照旧）；离开那一格（失焦）再画回按块比。
 */
export function LiveMarkdownDiff({ before, after, label }: { before: string; after: string; label: string }) {
  const markdown = useMemo(() => looksLikeMarkdown(before) && looksLikeMarkdown(after), [before, after]);
  const edit = useTextCellEdit(after);
  const [editing, setEditing] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const showEditor = !markdown || (editing && edit !== null);
  useEffect(() => {
    if (showEditor && editing) host.current?.querySelector<HTMLElement>("[data-diff-edit-cell]")?.focus();
  }, [showEditor, editing]);
  if (showEditor) {
    return (
      <div
        ref={host}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setEditing(false);
        }}
      >
        <LiveCharDiff before={before} after={after} editable />
      </div>
    );
  }
  return (
    <div className="relative" data-md-live-diff="">
      {edit !== null && (
        <div className="mb-1 flex justify-end">
          <button
            type="button"
            aria-label={`编辑${label}`}
            onClick={(event) => {
              // 外面那一层多半是 `LiveHit`（点一下回侧栏看那张卡）：这一下是要改字，不往外冒。
              event.stopPropagation();
              setEditing(true);
            }}
            onKeyDown={(event) => event.stopPropagation()}
            className="rounded-md border border-(color:--c-e0d6c9) bg-white/90 px-2 py-0.5 font-sans text-[12px] leading-5 text-(color:--c-8b7f72) transition hover:border-(color:--c-c69745) hover:text-(color:--c-5a5149)"
          >
            编辑
          </button>
        </div>
      )}
      <MarkdownBlockDiff before={before} after={after} />
    </div>
  );
}

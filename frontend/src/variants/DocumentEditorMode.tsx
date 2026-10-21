import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type RefCallback,
  type RefObject,
} from "react";

import { CHARACTER_COUNT_RULE } from "../manuscript";
import { TOOLBAR_ACTION_CLASS } from "../ManuscriptToolbar";
import { SQUEEZE_CLASS, squeezeProps } from "./centerSqueeze";
import { PlainTextManuscript } from "../PlainTextManuscript";
import { TypographyPanel } from "../TypographyPanel";

export function FullscreenIcon({ mode }: { mode: "expand" | "shrink" }) {
  return (
    <svg
      aria-hidden="true"
      data-testid={`fullscreen-${mode}-icon`}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-4 w-4"
    >
      {mode === "expand" ? (
        <>
          {/* 只留右上与左下两支向外箭头；四角框会读成「进入全屏」。 */}
          <path d="M9.5 2.5h4v4M13.5 2.5 9 7" />
          <path d="M6.5 13.5h-4v-4M2.5 13.5 7 9" />
        </>
      ) : (
        <>
          <path d="M13.5 2.5 9 7M9 3v4h4" />
          <path d="M2.5 13.5 7 9M3 9h4v4" />
        </>
      )}
    </svg>
  );
}

export type DocumentEditorController = {
  documentId: string | null;
  listScrollRef: RefObject<HTMLDivElement | null>;
  holdExpandButton: (id: string) => RefCallback<HTMLButtonElement>;
  openDocument: (id: string) => void;
  /**
   * 单编模式里换一篇接着编（侧栏点另一章 / 卷 / 资料）。**先排空这一篇的写入再换**：
   * 指针点侧栏时编辑器失焦也会排空一次，但键盘、读屏、程序触发的点击不经过失焦，
   * 这一句是唯一守着那几条路的闸门。不在单编模式里时什么都不做——总览里侧栏点下去是
   * 滚动，不是打开。
   */
  switchDocument: (id: string) => void;
  markDocumentChanged: () => void;
  flushDocumentWrites: () => void;
  closeDocument: () => void;
};

/**
 * 清单与独立文档态之间只有这一套往返控制。
 *
 * 单编模式（作者 2026-09-23：「全屏=单章/卷编辑模式，缩小后是总览编辑模式」）只换掉中间
 * 那一块，两侧栏与协作栏都在原位，侧栏还能换篇（`switchDocument`）；Escape、换 pane、目标被删和组件卸载
 * 都必须先排空各自的写入队列。把这些控制留在两个页面里各写一遍，最容易漏掉的恰好
 * 是作者没有按「收起」、而是从别处离开的那些路，所以它们和滚动/回焦一起收在这里。
 */
export function useDocumentEditorMode({
  documentId,
  onDocumentIdChange,
  documentExists,
  active,
  flushWrites,
}: {
  documentId: string | null;
  onDocumentIdChange: (id: string | null) => void;
  documentExists: boolean;
  active: boolean;
  flushWrites: () => void;
}): DocumentEditorController {
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const listScrollTopRef = useRef(0);
  const returnFocusIdRef = useRef<string | null>(null);
  const hadDocumentOpenRef = useRef(false);
  const expandButtonsRef = useRef(new Map<string, HTMLButtonElement>());
  const documentIdRef = useRef(documentId);
  const flushWritesRef = useRef(flushWrites);
  const documentNeedsFlushRef = useRef(false);
  /** 从总览点开的是哪一篇。缩小时拿它判「中途换没换过」，两种情形复原的规矩不同。 */
  const openedIdRef = useRef<string | null>(null);

  documentIdRef.current = documentId;
  flushWritesRef.current = flushWrites;

  const holdExpandButton = useCallback(
    (id: string): RefCallback<HTMLButtonElement> =>
      (button) => {
        if (button === null) expandButtonsRef.current.delete(id);
        else expandButtonsRef.current.set(id, button);
      },
    [],
  );

  const openDocument = useCallback(
    (id: string) => {
      listScrollTopRef.current = listScrollRef.current?.scrollTop ?? 0;
      returnFocusIdRef.current = id;
      openedIdRef.current = id;
      // 即使正文没改，进入前那个 compact 字段也可能还有一笔等在同一条队列里。
      documentNeedsFlushRef.current = true;
      onDocumentIdChange(id);
    },
    [onDocumentIdChange],
  );

  const markDocumentChanged = useCallback(() => {
    documentNeedsFlushRef.current = true;
  }, []);

  const flushDocumentWrites = useCallback(() => {
    if (!documentNeedsFlushRef.current) return;
    documentNeedsFlushRef.current = false;
    flushWritesRef.current();
  }, []);

  const switchDocument = useCallback(
    (id: string) => {
      const current = documentIdRef.current;
      if (current === null || current === id) return;
      flushDocumentWrites();
      returnFocusIdRef.current = id;
      // 同 `openDocument`：新那一篇进来时也当作可能有一笔在队列里。
      documentNeedsFlushRef.current = true;
      onDocumentIdChange(id);
    },
    [flushDocumentWrites, onDocumentIdChange],
  );

  const closeDocument = useCallback(() => {
    if (documentIdRef.current === null) return;
    // 指针点收起时，按钮拿到焦点会先触发 editor blur；这里只消费还没被 blur 消费的那一笔。
    flushDocumentWrites();
    onDocumentIdChange(null);
  }, [flushDocumentWrites, onDocumentIdChange]);

  useEffect(() => {
    if (documentId === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      closeDocument();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [closeDocument, documentId]);

  /* `useLayoutEffect` 让换 pane 那一帧仍先排空再把文档面换走，避免先露出另一格再提交。 */
  useLayoutEffect(() => {
    if (documentId === null || (active && documentExists)) return;
    closeDocument();
  }, [active, closeDocument, documentExists, documentId]);

  useLayoutEffect(() => {
    if (documentId !== null) {
      hadDocumentOpenRef.current = true;
      return;
    }
    if (!hadDocumentOpenRef.current) return;
    hadDocumentOpenRef.current = false;
    const pane = listScrollRef.current;
    const id = returnFocusIdRef.current;
    const button = id === null ? undefined : expandButtonsRef.current.get(id);
    if (pane !== null) {
      pane.scrollTop = listScrollTopRef.current;
      /*
        单编里换过篇：点开前那个滚动位置对着的是**第一篇**，焦点却要回到**最后编的那一篇**
        的展开按钮上——只还原滚动，焦点就落在屏幕外面。所以换过篇时改成把那一颗按钮滚进
        这一格的中间。自己算 `scrollTop`，不用 `scrollIntoView`（后者会连带滚动外面那几层
        `overflow: hidden`，见 `VolumesWorkbench` 的 `listRef` 那一段）。
      */
      if (button !== undefined && id !== openedIdRef.current) {
        const rect = button.getBoundingClientRect();
        const paneRect = pane.getBoundingClientRect();
        pane.scrollTop = Math.max(
          0,
          rect.top -
            paneRect.top +
            pane.scrollTop -
            (paneRect.height - rect.height) / 2,
        );
      }
    }
    button?.focus({ preventScroll: true });
  }, [documentId]);

  /*
   * 离开整个 surface 会直接卸载持有者，没有下一帧可供上面的 active 分支收尾。
   * 必须是 layout cleanup：passive cleanup 要等卸载提交之后，晚于“离开前排空”的边界，
   * 也可能和 SessionProvider 里写入队列自己的卸载清理次序打架。
   */
  useLayoutEffect(
    () => () => {
      if (documentIdRef.current !== null) flushDocumentWrites();
    },
    [flushDocumentWrites],
  );

  return {
    documentId,
    listScrollRef,
    holdExpandButton,
    openDocument,
    switchDocument,
    markDocumentChanged,
    flushDocumentWrites,
    closeDocument,
  };
}

export function DocumentEditorMode({
  regionLabel,
  eyebrow,
  title,
  countLabel,
  closeLabel,
  onClose,
  chapterKey,
  chapterTitle,
  text,
  editorLabel,
  placeholder,
  onTextChange,
  onBlur,
  readOnly = false,
  body,
  aside,
  style,
  rootRef,
  squeezed = false,
}: {
  regionLabel: string;
  eyebrow: string;
  title: string;
  countLabel: string;
  closeLabel: string;
  onClose: () => void;
  chapterKey: string;
  chapterTitle: string;
  text: string;
  editorLabel: string;
  placeholder: string;
  onTextChange: (text: string) => void;
  onBlur: () => void;
  readOnly?: boolean;
  /**
   * 编辑区那一块整个换掉（抬头和收起照旧）。给「预览一条提议」留的位置：diff 要整块替换
   * 编辑器、不能盖在 contenteditable 上面，理由同 `PreviewManuscript` 抬头。不传就是编辑器。
   */
  body?: ReactNode;
  /**
   * 抬头底下横着的一条（章纲单编里当前章的节拍，`OutlineBeats` 的 `strip`）：只占一行高，编辑区的宽度一点不动。不传就没有这一条。
   */
  aside?: ReactNode;
  /**
   * 这一块直接是一页那一行的一格时（世界观页单编参考资料），和右边协作栏换位置的摆法（`paneSwap.ts`）从这里递进来。故事计划页的
   * 章纲 / 卷纲单编套在那一页的主体里，换的是主体，不用递。
   */
  style?: CSSProperties;
  /** 同上：这一块直接是那一行的中间那一格时，挤小糊上那一层（`centerSqueeze.ts`）要拿着它。 */
  rootRef?: (node: HTMLElement | null) => void;
  /** 中间那一格此刻挤小了：盖模糊、`inert`（`centerSqueeze.ts`）。 */
  squeezed?: boolean;
}) {
  return (
    <section
      ref={rootRef}
      aria-label={regionLabel}
      data-document-editor-mode=""
      style={style}
      {...squeezeProps(squeezed)}
      className={`flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[#f8f1e5] ${SQUEEZE_CLASS}`}
    >
      <div className="flex shrink-0 items-center gap-5 border-b border-[#dfd2c2] bg-[#fbf6ec] px-8 py-4">
        <div className="min-w-0 flex-1">
          <div className="text-[12px] font-medium tracking-[0.08em] text-[#9a7c59]">
            {eyebrow}
          </div>
          <h1 className="mt-1 truncate font-serif text-[21px] font-semibold text-[#3f352d]">
            {title}
          </h1>
        </div>
        {/* 「章纲 / 卷纲 / 正文 N 字」都是同一把尺（`manuscriptCharacterCount`），悬停说怎么数（作者 10-21 转来的使用意见第 10 条）。 */}
        <span title={CHARACTER_COUNT_RULE} className="shrink-0 text-[12px] tabular-nums text-[#8f8174]">
          {countLabel}
        </span>
        {/*
          正文按钮条上那颗「字」（作者 2026-10-01：「章纲卷纲、参考资料等编辑器页面也应该有工具栏上的那些字体、布局调整的按钮」）。
          **同一个组件、同一份设置**：下面这块编辑器本来就按 `appearance.ts` 那一份画字，这一颗改的也是那一份——这里调了字号，
          正文页跟着变，反过来一样。只搬「字」这一样：撤销、查找、历史版本作者没要。

          **摆在抬头这一条里**，不另起一条按钮条：单编有自己的抬头，正文页那颗也是长在「编辑区上头那一条」上。贴着「收起」
          的左边，这一片往左长（`align="end"`）。

          **预览一条提议时不画**（`body` 占着编辑区）：同正文页——那里预览时整条按钮条不画（`VariantAWrite` 的 `!previewing`），
          那一屏是提议改完的样子，不是作者的稿子。
        */}
        {body === undefined && (
          <TypographyPanel buttonClassName={TOOLBAR_ACTION_CLASS} align="end" />
        )}
        <button
          type="button"
          aria-label={closeLabel}
          title={closeLabel}
          onClick={onClose}
          className="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-[#75695e] transition hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#b87819]"
        >
          <FullscreenIcon mode="shrink" />
        </button>
      </div>
      {aside !== undefined && (
        <div className="flex shrink-0 items-center gap-3 border-b border-[#e7dccd] bg-[#fbf6ec]/70 px-8 py-2">
          <span className="shrink-0 text-[12px] font-medium tracking-[0.08em] text-[#9a7c59]">本章节拍</span>
          {aside}
        </div>
      )}
      {body ?? (
      <PlainTextManuscript
        chapterKey={chapterKey}
        chapterTitle={chapterTitle}
        text={text}
        resetSelectionToken={0}
        ariaLabel={editorLabel}
        placeholder={placeholder}
        autoFocus
        readOnly={readOnly}
        onTextChange={onTextChange}
        onBlur={onBlur}
      />
      )}
    </section>
  );
}

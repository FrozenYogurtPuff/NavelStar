import { COPY_KEYS, FIND_KEYS, PASTE_KEYS, REDO_KEYS, UNDO_KEYS, keysLabel } from "./shortcuts";
import { CHAPTER_HISTORY } from "./history/itemHistoryRequest";
import { useState } from "react";
import { setAppearance, useHeaderPinned, usePageOnRight } from "./appearance";
import { ChapterStructureButtons, type ChapterStructureControls } from "./ChapterStructureControls";
import { CopyButton, PasteIcon } from "./CopyButton";
import { Glyph } from "./ui";
import { TypographyPanel } from "./TypographyPanel";

/**
 * 正文上头那一条编辑按钮条。
 *
 * 作者 2026-09-09 实测提的（原话）：「可以仿照富文本编辑器等设计，添加编辑按钮条。
 * 当然本正文区域仍然不是富文本，只是可以仿照富文本编辑器的编辑栏添加相关按钮，如
 * 撤销、重做、查找、复制、粘贴、AI辅助 ✦ 、查看历史版本等。」
 *
 * **仿的是那一条的位置，不是它的内容。** 这里没有加粗、斜体、字号、对齐——正文不是
 * 富文本，摆一颗加粗上去就是承诺一件这块正文做不到的事。七颗按钮（~~八颗~~：10-28 加了「复制本章全文」，10-29 作者又把两颗复制合成一颗）全是「对这一章做
 * 一件事」，没有一颗改字的样子。
 *
 * ## 七颗全是图标（2026-09-09 改的）
 *
 * ~~**只写字，不画图标。** 仓库里那套 `Glyph` 是一张有限的字符表（`ui.tsx`），撤销、
 * 重做、复制、粘贴四件事在里面一个对应的记号都没有。给它们各编一个记号，作者就得
 * 先猜「⇱ 是复制还是粘贴」。~~
 *
 * 作者实测第三波直接裁了：「改成 icon 按钮」。上面那条反对意见里**有一半是真问题**
 * ——记号确实要新编，编出来确实有人得猜。所以不是把它删掉了事，是把它答掉：
 *
 * - **每一颗都带 `aria-label`（中文名）和 `title`（中文名＋快捷键）。** 鼠标停上去
 *   就报名字，读屏器也报得出来。猜这件事因此有一个一秒钟就问得到的答案；从前七颗
 *   里只有三颗有 `title`，那时候「先猜」才是真的没处问。
 * - **记号尽量复用，不新编。** 查找用现成的 `search`；~~历史版本用现成的 `file`——顶栏菜单里「历史版本…」用的就是它~~，本章历史用图标栏
 *   「历史」那一颗同一个钟形图标（`railHistory`，作者 11-15「正文按钮上的▤：改成历史时间的icon，点击变成打开本章的历史，应该切换到历史按钮的界面里」）——
 *   点下去去的就是那一页，同一件事同一个记号。
 * - **躲开同屏上已经有主的记号。** 本章历史没有用 `history` 那个 `↺`：创作页上
 *   「重置上下文清单」和「退回默认时点」已经在用它，一个记号两个意思比新编一个还贵。
 *
 * ✦ 那一颗仍旧是 ✦：那是作者自己在正文里认得的那个记号，也是这颗按钮要打开的那张
 * 卡上的记号，写成别的反而对不上。
 *
 * ## 剪贴板这两颗，坑在浏览器那边
 *
 * `navigator.clipboard.readText()` 是要权限的，被拒、没有这个 API、不在安全上下文，
 * 三种情况都会当场失败——**这是常态，不是意外**。所以这一层不假装成功：失败就在
 * 原地说一句人话，告诉作者改用 ⌘V。静默失败最贵：作者会以为粘上了，然后接着往下写。
 *
 * 写剪贴板（复制那一颗）走全应用那一个函数（`copyText`：`writeText` 不行退回 `execCommand("copy")`，单子 order-fe-copy-everywhere），两样都不行
 * 按钮上换成 ✕「复制失败」，同各处那一颗（~~两样都不行才在这一条下面说那一句「选中之后按 ⌘C」~~：10-29 两颗复制合成各处那一颗，失败的说法跟着它走）。
 * 这一条下面那一行只剩粘贴那几句。
 *
 * ## 复制：一颗（作者 10-28：「所有正文工具栏，都要添加一个复制全部的icon」；10-29：「合并成一个吧，但是复制和粘贴位置改到最后，icon也用新的。没有选中
 * 的时候，默认复制全部。」）
 *
 * 各处同一颗 `CopyButton`（两个叠着的圆角方块），一直点得动：
 * - **正文里选着一段**：复制选中的那段，名字「复制选中的字（⌘C）」。选区用的是会话上记着的那一份（`selectedText`，正文那一层报上来的）——点按钮那一下
 *   正文失焦、原生选区可能已经搬走了（先点过协作栏的框），会话上那一份还在、正文里那层浮层也还画着，复制的就是画着的那一段。不在点的那一刻去读原生选区。
 * - **没选**：复制这一章此刻在编辑器里的那一份（`chapterText`，含还没存下去的字），名字「复制本章全文」。
 * - 复制什么在点的那一刻定（`CopyButton` 点下去才调 `text`），用的是这一拍画出来的那一份选区。成了图标换成 ✓，不成换成 ✕，不弹框。
 *
 * ~~复制选区那一颗（字符 ⧉，「复制（⌘C）」，没选区灰着）+ 旁边一颗「复制本章全文」~~：作者 10-29 合成上面那一颗。
 *
 * 复制、粘贴挪到左边那一段的最后（「字」后面，前面一道竖线），粘贴的图标照复制那一颗的画法画（剪贴板：板子 + 顶上夹子，`PasteIcon`），两颗是一套。
 */

/*
 * ~~`CLIPBOARD_WRITE_DENIED`「浏览器不让网页写剪贴板。选中之后按 ⌘C（Windows 用 Ctrl+C）直接复制。」~~：复制写不进去时说的那句。10-29 两颗复制合成
 * 各处那一颗 `CopyButton`，写不进去按钮上换成 ✕「复制失败」，同各处。
 */

/** 合成的那一颗复制，正文里选着一段时叫什么。 */
// 键照这台电脑印（Mac ⌘C、别的 Ctrl+C，FINDWRITE 第 6 节；~~写死 ⌘C~~）。
export const COPY_SELECTION_LABEL = `复制选中的字（${keysLabel(COPY_KEYS)}）`;

/** 合成的那一颗复制，没选时叫什么。 */
export const COPY_CHAPTER_LABEL = "复制本章全文";

/** 右头那颗图钉的名字（按下去 / 没按下去都是这个名字，`aria-pressed` 说按没按）。 */
export const PIN_HEADER_LABEL = "固定标题栏";

/** 粘贴读不到剪贴板时说的话。 */
// ~~「按 ⌘V（Windows 用 Ctrl+V）」~~：照这台电脑印一种（FINDWRITE 第 6 节）。
export const CLIPBOARD_READ_DENIED = `浏览器不让网页读剪贴板。把光标放在正文里，按 ${keysLabel(PASTE_KEYS)} 直接粘贴。`;

/** 读到了，但里面没有字。 */
export const CLIPBOARD_EMPTY = "剪贴板里现在没有文字。";

/** 读剪贴板（粘贴那一颗）要的那一样。~~`writeText`~~：写剪贴板走 `copyText`。 */
type ClipboardLike = {
  readText?: () => Promise<string>;
};

/*
 * 图标位是正方的：一排一样宽，那条按钮条才读得出是一排同级的东西。
 *
 * **28 → 36（作者 2026-09-20：「现有的工具栏按钮可以扩大一点，有点太小了」）。**
 * 36 不是随手挑的：这一行里已经有的可点方块——侧栏那两颗 ↗ 是 24、页边那些小按钮是
 * 28——再往上一档、又不至于让这条按钮条压过正文的，就是 36。桌面上的图标按钮惯例也
 * 落在 32–40 之间。图标跟着从 14 走到 16，不然方块变大而里面的记号还是原来那么小，
 * 看着像按钮四周长了一圈白边。
 *
 * **导出给单编抬头那颗「字」用**（作者 2026-10-01：「章纲卷纲、参考资料等编辑器页面也应该有工具栏上的那些字体、布局调整的
 * 按钮」，见 `DocumentEditorMode`）：同一颗按钮长在两个地方，样子只写这一份。
 */
export const TOOLBAR_ACTION_CLASS =
  "grid h-9 w-9 shrink-0 place-items-center rounded-lg text-[16px] text-(color:--c-6f6459) ring-1 ring-transparent transition hover:bg-white hover:ring-(color:--c-e3dbd2) disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:ring-transparent";

function clipboard(): ClipboardLike | null {
  // `navigator.clipboard` 在 jsdom 里、在非安全上下文里都可能整个不存在。读之前
  // 不问一句，这两颗按钮就会抛一个作者看不见的 TypeError。
  const board = (navigator as Navigator & { clipboard?: ClipboardLike })
    .clipboard;
  return board ?? null;
}

export function ManuscriptToolbar({
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  finding,
  onToggleFind,
  selectedText,
  hasCaret,
  onPaste,
  onOpenVersions,
  chapterText,
  structure,
}: {
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  /** 查找那一条开着没有。这颗按钮是个开关，不是只管开不管关的入口。 */
  finding: boolean;
  onToggleFind: () => void;
  /** 当前选中的那段字；没有选区（或只有一个光标）时是 `null`。 */
  selectedText: string | null;
  /**
   * 正文里有没有一个落点。粘贴要有它才知道往哪儿插。（~~粘贴和 ✦ 都要有它才知道往哪儿去。~~
   * ✦ 2026-09-12 起改成把光标放进底栏输入框，不再要落点。）
   */
  hasCaret: boolean;
  /** 剪贴板里读到的字，交给上层往光标处插。这一层不碰正文。 */
  onPaste: (text: string) => void;
  /** 「本章历史」：换到历史页、单项、选中这一章（~~开历史版本面板~~，作者 11-15）。 */
  onOpenVersions: () => void;
  /** 这一章此刻在编辑器里的全文（含没存下去的字）：没选的时候复制它，点的那一刻取。 */
  chapterText: () => string;
  /**
   * 拆章、合章那两颗（EXP-BATCH10 单 29；作者 11-12 重做，`ChapterStructureControls.tsx`）。不给就不画。按不下去时灰着（`aria-disabled`，不是 `disabled`——
   * 灰着也点得动，点了在这一条下面说为什么，悬停也说）。~~`split`：「从光标处拆成两章」一颗，点了开起名的那个窗~~。
   */
  structure?: ChapterStructureControls;
}) {
  /**
   * 粘贴失败时的那句话（~~剪贴板那两颗~~：复制失败 10-29 起换成按钮上的 ✕）。**在这一条上原地说**，不是浮层也不是控制台：作者
   * 的眼睛就在这一行上，他刚按的那颗按钮也在这一行上。
   */
  const [notice, setNotice] = useState<string | null>(null);
  /** 正文那一列换到了最右边那一格（`variants/paneSwap.ts`）：「字」那一片往左长，往右长会伸出窗口。 */
  // 贴着窗口右边时「字」那一片往左长（`usePageOnRight`：换过位置，或标签页里在右组）。
  const panesSwapped = usePageOnRight();
  const headerPinned = useHeaderPinned();

  /** 选着的那段；没选（或只有一个光标）是 `null`，复制全文。 */
  const selection = selectedText !== null && selectedText !== "" ? selectedText : null;
  /*
   * ~~`copy()`：有选区才写（`canCopy`），写不进去说 `CLIPBOARD_WRITE_DENIED`~~——作者 10-29 两颗复制合成一颗（下面那颗 `CopyButton`）。
   */

  const paste = async () => {
    if (!hasCaret) return;
    const board = clipboard();
    if (board?.readText === undefined) {
      setNotice(CLIPBOARD_READ_DENIED);
      return;
    }
    let value: string;
    try {
      value = await board.readText();
    } catch {
      setNotice(CLIPBOARD_READ_DENIED);
      return;
    }
    if (value === "") {
      setNotice(CLIPBOARD_EMPTY);
      return;
    }
    setNotice(null);
    onPaste(value);
  };

  /* 方块多大、为什么，写在 `TOOLBAR_ACTION_CLASS` 上。 */
  const action = TOOLBAR_ACTION_CLASS;

  return (
    <div className="shrink-0 border-b border-(color:--c-ece4d9) bg-(color:--c-fffdf9) px-8 py-1.5">
      <div
        role="toolbar"
        aria-label="正文编辑"
        className="flex flex-wrap items-center gap-1"
      >
        <button
          type="button"
          disabled={!canUndo}
          onClick={onUndo}
          className={action}
          aria-label="撤销"
          title={`撤销（${keysLabel(UNDO_KEYS)}）`}
        >
          <Glyph name="undo" />
        </button>
        <button
          type="button"
          disabled={!canRedo}
          onClick={onRedo}
          className={action}
          aria-label="重做"
          title={`重做（${keysLabel(REDO_KEYS)}）`}
        >
          <Glyph name="redo" />
        </button>
        <span className="mx-1 h-4 w-px bg-(color:--c-e6ded4)" />
        {/* 名字比上面那句派工里的「查找」多两个字：屏幕另一头的「搜索全书」也是查找，
            读屏器把这颗念成「查找」就等于两样东西同一个名字。`title` 从一开始写的
            就是「章内查找」，这里只是让听到的和看到的对上。 */}
        <button
          type="button"
          aria-pressed={finding}
          onClick={onToggleFind}
          className={`${action} ${finding ? "bg-white ring-(color:--c-dfd2bd)" : ""}`}
          aria-label="章内查找"
          title={`章内查找（${keysLabel(FIND_KEYS)}）`}
        >
          <Glyph name="search" />
        </button>
        {/* ~~复制（字符 ⧉，没选区就 disabled）、复制本章全文、粘贴三颗挨着查找~~：作者 10-29「复制和粘贴位置改到最后」，挪到「字」后面。 */}
        <span className="mx-1 h-4 w-px bg-(color:--c-e6ded4)" />
        {/* 排版设置（作者 2026-09-20）。**摆在这一段里、不摆在最右边**：它和查找、
            复制一样是「对眼前这块正文做一件事」，而最右边那一格留给「离开这块正文」
            的历史版本。 */}
        <TypographyPanel buttonClassName={action} align={panesSwapped ? "end" : undefined} />
        <span className="mx-1 h-4 w-px bg-(color:--c-e6ded4)" />
        {/* 复制：一颗，一直点得动（~~没选区就 disabled~~，作者 10-29「没有选中的时候，默认复制全部」）。选着一段复制那一段，没选复制全文；用的是这一拍
            画出来的那一份选区（会话上记着的），点下去正文失焦也不丢。 */}
        <CopyButton
          text={() => selection ?? chapterText()}
          label={selection === null ? COPY_CHAPTER_LABEL : COPY_SELECTION_LABEL}
          look={action}
        />
        {/* 粘贴要有落点：没有光标就不知道往哪儿插。整段追加到章末不是作者按这颗
            按钮时想的那件事。 */}
        <button
          type="button"
          disabled={!hasCaret}
          onClick={() => void paste()}
          className={action}
          aria-label="粘贴"
          title={`粘贴（${keysLabel(PASTE_KEYS)}）`}
        >
          <PasteIcon />
        </button>
        {structure !== undefined && (
          <>
            <span className="mx-1 h-4 w-px bg-(color:--c-e6ded4)" />
            {/* 拆章（单 29）、合章：对这一章做一件事，同这一条上别的几颗；摆在剪贴板那一段后面、历史版本前面。拆章那一颗在原来那一格（作者 11-12
                「保留工具栏拆章 icon 位置不变」），合章那一颗挨着它（~~章树每一行「和下一章合并」~~）。 */}
            <ChapterStructureButtons look={action} controls={structure} />
          </>
        )}
        <span className="mx-1 h-4 w-px bg-(color:--c-e6ded4)" />
        {/*
          ~~「AI 辅助 ✦」：把光标放进底栏那个输入框。~~ **2026-09-19 作者删掉了**（「工具栏上
          AI辅助按钮删除」）。它底下那条「把光标送进输入框」的通道（`CollabDock` 的
          `useFocusComposer`）没有第二个调用方，一并清掉了——留着就是一条谁也走不到的路。
          要说话直接点底栏那个框；引用条本来就跟着正文当前的选区走，不靠这颗按钮。
        */}
        {/*
          固定标题栏（作者 11-19「添加pin固定钉按钮在历史按钮旁边」，单子 order-1119-layout-text C）：按下去章节抬头一直在；不按（缺省）往下滚时抬头收起、
          只剩这一条。跟着这台电脑记住（`appearance.ts` 的 `headerPinned`）。摆在「本章历史」左边，右头那一格（`ml-auto`）从历史挪到它身上，两颗挨着。
          图标同历史版本列表里「一直留着」那枚别针（`pin`）；按下去同查找那颗开着时的样子（白底 + 一圈边）。
        */}
        <button
          type="button"
          aria-pressed={headerPinned}
          onClick={() => setAppearance({ headerPinned: !headerPinned })}
          className={`${action} ml-auto ${headerPinned ? "bg-white text-(color:--c-9a5a00) ring-(color:--c-dfd2bd)" : ""}`}
          aria-label={PIN_HEADER_LABEL}
          title={headerPinned ? "取消固定标题栏（往下滚时收起）" : "固定标题栏（往下滚时不收起）"}
          data-header-pin=""
        >
          <Glyph name="pin" />
        </button>
        <button
          type="button"
          onClick={onOpenVersions}
          className={action}
          aria-label={CHAPTER_HISTORY}
          title={CHAPTER_HISTORY}
        >
          <Glyph name="railHistory" />
        </button>
      </div>
      {notice !== null && (
        <div
          role="status"
          className="mt-1 flex items-start gap-2 text-[12px] leading-5 text-(color:--c-8a6a3c)"
        >
          <span>{notice}</span>
          <button
            type="button"
            aria-label="收起剪贴板提示"
            onClick={() => setNotice(null)}
            className="ml-auto shrink-0 text-(color:--c-a99e93) hover:text-(color:--c-6f6459)"
          >
            ×
          </button>
        </div>
      )}
    </div>
  );
}

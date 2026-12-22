import type { ReactNode, RefObject } from "react";
import { imeComposing } from "../ime";

/**
 * 左栏章那一行的就地改名：「＋ 添加章」和空书引导那颗「建第一章」（2026-10-05 起同一条，`createUnnamedChapterIn`）建出来的那一章，
 * 那一行当场变成它。作者 2026-10-04：「点击添加章的时候，先创建好新章
 * 节（默认名 未命名）、再进入章名编辑模式 默认全选文本，可以直接输入文字替换，旁边仍然有 ✅ 号」。
 *
 * 路数照节拍那一行的改名（`editingBeatId` / `confirmRename`）：进编辑那一下 `focus()` + `select()`（在 `StructureTree` 的
 * effect 里），回车和 ✓ 是同一件事——落名字、退出编辑；Esc 是不落、退出。
 *
 * - **空的时候 ✓ 按不下去、回车也不落**，照「＋ 添加章」原来那一格（`AddRowField` 的 `addable`）：看不看得见、按不按得下读的是
 *   **同一句**判断（`namable`），藏用 `invisible`、不撤（撤了这一行会左右跳）。来由都写在 `AddRowField` 那颗 ✓ 里。
 * - **点别处和 Esc 一样：不改名、退出编辑**，那一章就叫「未命名」（作者原话没说点别处，这一条是 CONTROL 10-04 派单时定的）。
 *   不算确认，照节拍那一行：它没有 `onBlur`，点别处从来不落名字（它点别处也不一定关框，要等选中那一拍被撤掉；这里单子要「退出
 *   编辑」，所以关）。正文抬头那个章名框是反过来的（`onBlur` 落名字），这里没照它：两处挨着却一处点走就存、一处点走就丢，是这
 *   一条的代价，记在这儿。
 * - **切到别的程序不算点别处**：窗口失焦也会给框派一次 `blur`，那一刻 `document.hasFocus()` 是 `false`。不挡的话作者切出去查个
 *   名字，回来框没了、敲了一半的字跟着丢；挡住之后焦点还在框里，切回来接着敲。
 * - **✓ 按下去时框不失焦**（`onMouseDown` 里 `preventDefault`）：不然按下那一刻框先 `blur`、上面那一条把编辑关了，✓ 跟着这一
 *   行一起撤掉，松手时 `click` 落了空，这颗 ✓ 永远点不着。（只在真浏览器里会：jsdom 的 `fireEvent.click` 不挪焦点，e2e 点的那一
 *   下守着它。）
 *
 * 12-23 从 `VariantAWrite.tsx` 搬到这里（单子 UIPOLISH 1）：卷改名（章树、大纲页卷头）、故事线改名（左栏、正页段头）用的是同一个框，「和章改名同一套写法」。
 * `className` 给那几处换外形（字号、内边距跟着那一行），不给照章那一行。
 */
export function ChapterNameField({
  lead,
  label,
  inputRef,
  value,
  onChange,
  onConfirm,
  onCancel,
  className = "flex min-w-0 flex-1 items-center gap-1.5 self-stretch py-1 pl-0 pr-0.5",
  inputClassName = "min-w-0 flex-1 border-0 bg-transparent p-0 text-[14px] font-semibold text-(color:--c-2c3734) outline-none",
}: {
  /** 外面那一层的外形（不给照章那一行）。 */
  className?: string;
  /** 输入框的字号字色（不给照章那一行）。 */
  inputClassName?: string;
  /** 名字左边那两格（「·」/ ▼ 和号），照章那一行原样摆，进出编辑这一行左边不挪。 */
  lead: ReactNode;
  /** 输入框的可访问名；✓ 的是它前面加「确认」。 */
  label: string;
  inputRef: RefObject<HTMLInputElement | null>;
  value: string;
  onChange: (value: string) => void;
  /** 落名字。空的到不了这里。 */
  onConfirm: () => void;
  /** 不落、退出编辑（Esc、点别处）。 */
  onCancel: () => void;
}) {
  const namable = value.trim() !== "";
  const confirm = () => {
    if (!namable) return;
    onConfirm();
  };
  return (
    /* 外形照章那一行那颗主按钮（`gap-1.5`、`py-1`、`pr-0.5`、撑满行高），名字那一格换成输入框、字数那一格换成 ✓。 */
    <div className={className}>
      {lead}
      <input
        ref={inputRef}
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          // 输入法选字时的回车 / Esc 是给输入法的，不是给这个框的（`ime.ts`）。
          if (imeComposing(event)) return;
          if (event.key === "Enter") {
            event.preventDefault();
            confirm();
          }
          if (event.key === "Escape") onCancel();
        }}
        onBlur={() => {
          if (!document.hasFocus()) return;
          onCancel();
        }}
        className={inputClassName}
      />
      <button
        type="button"
        aria-label={`确认${label}`}
        disabled={!namable}
        onMouseDown={(event) => event.preventDefault()}
        onClick={confirm}
        className={`${
          namable ? "" : "invisible "
        }grid h-5 w-5 shrink-0 place-items-center rounded-md bg-white/80 text-[14px] text-(color:--c-8e651f) shadow-sm`}
      >
        ✓
      </button>
    </div>
  );
}

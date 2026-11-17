import { useEffect, useRef, useState } from "react";
import {
  FONTS,
  FONT_SIZES,
  INDENTS,
  MEASURES,
  PARAGRAPH_SPACINGS,
  setAppearance,
  useAppearance,
} from "./appearance";
import { PAPER_SWATCHES } from "./theme/choice";
import { customFrom, themeValue, type PaperChoice, type ThemeChoice } from "./theme/engine";
import { LAYER } from "./layers";
import { Glyph } from "./ui";

/**
 * 正文按钮条上那颗「排版」，和它打开的那一小片设置。
 *
 * 作者 2026-09-20：「可以在一些工具栏添加一些排版设置，比如设置正文字体，字号，宽度
 * （也就是每一行首尾的 width 占正文面积的比例，可以选择宽、标准、窄），正文背景颜色，
 * 首行缩进字数（现在默认是0）等。」09-28 加了第六样段距：「在「字」中加一个段落间距的控制，现在的可以算宽，再来一个标准和窄。」
 *
 * ## 六样都是**挑一个**，没有一个是自由输入
 *
 * 字体是一份列表，背景是几个预设，字号、宽度、缩进、段距都是档位。理由分别写在
 * `appearance.ts` 的那几张表上，归总起来是同一句：自由输入能输进一个屏幕上看不出错、
 * 面板上却显示正常的值（找不到的字体名、黑底黑字、一行五个字的宽度）。
 *
 * ## 它改的是那份**程序设置**，不是这本书
 *
 * 点下去只调用 `setAppearance`。那一份落在 localStorage，不进作品包、不发任何请求——
 * 换一本书还是这个排版。理由写在 `appearance.ts` 头上。
 *
 * ## 长在两个地方，是同一个组件（作者 2026-10-01）
 *
 * 正文按钮条（`ManuscriptToolbar`）一颗；章纲 / 卷纲 / 参考资料正文的单编抬头（`DocumentEditorMode`）一颗。两颗改的都是
 * `appearance.ts` 那**一份**——在章纲里调了字号，回到正文也是这个字号，反过来一样。不另开一份「文档排版」。
 *
 * `align`：这一片从按钮的哪一边往外长。正文按钮条上那颗在左半边，往右长（默认）；单编抬头那颗贴着右边的「收起」，往右长
 * 会被那一栏的 `overflow-hidden` 切掉一大半，所以往左长。
 */
export function TypographyPanel({
  buttonClassName,
  align = "start",
}: {
  buttonClassName: string;
  align?: "start" | "end";
}) {
  const appearance = useAppearance();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  /*
   * 点到别处就收起来。**在 `pointerdown` 上收，不是 `click`**：作者多半是要去点正文
   * 里的某一处，`click` 要等到松手，那一下的落点已经被这一片盖住了。
   */
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      const root = rootRef.current;
      if (root !== null && !root.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  /*
   * Esc 只收这一片，**不往下传**。~~`document` 冒泡阶段上听，收起来就完了~~：单编模式（`DocumentEditorMode`）在同一个
   * `document` 上听 Esc 退出整个单编，两个都听得见——作者按 Esc 想收起「字」，结果连单编一起退了。所以照 `SearchLayer` 那一处：
   * 装在 `window` 的**捕获阶段**（所有监听里最先那一拍），接住、收起、不再往下传。正文页上同样受益：查找条开着时按 Esc 先收这一片，
   * 再按一下才轮到查找条。
   *
   * 焦点在这一片里（刚点过某一档）时还给按钮：这一片一收，焦点所在的那颗按钮就不在了，键盘的人会被扔回页面最顶上。
   */
  useEffect(() => {
    if (!open) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      const focusInside = rootRef.current?.contains(document.activeElement) === true;
      setOpen(false);
      if (focusInside) buttonRef.current?.focus();
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [open]);

  /** 一格里的一颗小按钮。选中的那一颗靠 `aria-pressed`，不是只靠底色。 */
  const choice = (
    label: string,
    picked: boolean,
    onPick: () => void,
    extra?: string,
  ) => (
    <button
      key={label}
      type="button"
      aria-pressed={picked}
      onClick={onPick}
      className={`rounded-md px-2 py-1 text-[13px] transition ${extra ?? ""} ${
        picked
          ? "bg-(color:--c-f3e6d2) font-medium text-(color:--c-5a4526) ring-1 ring-(color:--c-dcc49a)"
          : "text-(color:--c-6f6459) hover:bg-(color:--c-f4efe8)"
      }`}
    >
      {label}
    </button>
  );

  const row = (label: string, children: React.ReactNode) => (
    <div role="group" aria-label={label} className="flex items-start gap-3">
      <span className="mt-1 w-[52px] shrink-0 text-[12px] text-(color:--c-a1968b)">{label}</span>
      <div className="flex flex-wrap gap-1">{children}</div>
    </div>
  );

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-label="排版设置"
        title="排版设置（字体、字号、宽度、背景、首行缩进、段距）"
        onClick={() => setOpen((held) => !held)}
        className={`${buttonClassName} ${open ? "bg-white ring-(color:--c-dfd2bd)" : ""}`}
      >
        <Glyph name="typography" />
      </button>
      {open && (
        <div
          role="group"
          aria-label="排版"
          /* `pb-3.5` 比 `p-3` 多 2px：~~底下原来还有一块脚注~~（作者 2026-09-20：
             「删除这个描述，不需要下面的这个section」），它连着那条分隔线一起撤了，
             最后一行少了那块垫底就贴着边。**只补内边距，不补一句新的说明**。

             那几样照旧跟着人走不跟着书走——撤掉的只是屏幕上这句话，理由写在
             `appearance.ts` 头上，判据在 `appearance.test.tsx`「换一本书，这几样一个
             都不跟着换」，两处都没动。 */
          className={`absolute ${align === "end" ? "right-0" : "left-0"} top-[calc(100%+6px)] ${LAYER.popup} w-[320px] rounded-xl border border-(color:--c-e3dbd2) bg-white p-3 pb-3.5 shadow-[0_12px_32px_var(--c-r73-58-43-0_16)]`}
        >
          <div className="flex flex-col gap-2.5">
            {row(
              "字体",
              FONTS.map((one) =>
                choice(
                  one.label,
                  appearance.font === one.id,
                  () => setAppearance({ font: one.id }),
                ),
              ),
            )}
            {row(
              "字号",
              FONT_SIZES.map((size) =>
                choice(
                  `${size}`,
                  appearance.fontSize === size,
                  () => setAppearance({ fontSize: size }),
                ),
              ),
            )}
            {row(
              "宽度",
              MEASURES.map((one) =>
                choice(
                  one.label,
                  appearance.measure === one.id,
                  () => setAppearance({ measure: one.id }),
                ),
              ),
            )}
            {row(
              "背景",
              /*
                ~~纸白 / 纯白 / 米黄 / 豆绿 / 夜间五档、每档连着墨色（`appearance.ts` 的 `BACKGROUNDS`）~~——并进了主题的「正文纸面」（主题第 2 段，单子补：两样管的
                是同一块）：这一排是它的快捷入口。「跟主题」= 正文纸面跟主配色（预设那一套自己的纸面）；别的几块 = 「自定义」里的正文纸面（从眼前这一套出发，
                设置 → 外观里看得到）。墨色按纸面自己的深浅算，色块里那个「字」就是那一块上的墨色。
              */
              [
                { id: "theme", label: "跟主题", paper: undefined },
                ...PAPER_SWATCHES.map((one) => ({ id: one.id, label: one.label, paper: one.paper as PaperChoice })),
              ].map((one) => {
                const picked = samePaper(currentPaper(appearance.theme), one.paper);
                const preview = withPaper(appearance.theme, one.paper);
                return (
                  <button
                    key={one.id}
                    type="button"
                    aria-pressed={picked}
                    aria-label={one.label}
                    title={one.label}
                    onClick={() => setAppearance({ theme: preview })}
                    /* 色块自己就是那一档的样子：底色是底色，里面那个「字」是墨色。
                       只画底色的话，深色那一档看不出字还读不读得出来。 */
                    style={{ background: themeValue(preview, "fffdf9", "paper"), color: themeValue(preview, "302d2a", "paper") }}
                    className={`grid h-7 w-7 place-items-center rounded-md text-[12px] ring-1 transition ${
                      picked
                        ? "ring-2 ring-(color:--c-b87819)"
                        : "ring-(color:--c-e0d8ce) hover:ring-(color:--c-c9bcae)"
                    }`}
                  >
                    字
                  </button>
                );
              }),
            )}
            {row(
              "首行缩进",
              INDENTS.map((count) =>
                choice(
                  count === 0 ? "无" : `${count} 字`,
                  appearance.indent === count,
                  () => setAppearance({ indent: count }),
                ),
              ),
            )}
            {row(
              "段距",
              PARAGRAPH_SPACINGS.map((one) =>
                choice(
                  one.label,
                  appearance.paragraphSpacing === one.id,
                  () => setAppearance({ paragraphSpacing: one.id }),
                ),
              ),
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** 眼前的正文纸面：预设、或者自定义里没动过 / 选「跟主配色」，都是「跟主题」（`undefined`）。 */
function currentPaper(theme: ThemeChoice): PaperChoice | undefined {
  const paper = theme.id === "custom" ? theme.custom.paper : undefined;
  return paper?.mode === "derived" ? undefined : paper;
}

function samePaper(a: PaperChoice | undefined, b: PaperChoice | undefined): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/** 换成这一块纸面以后的主题：「跟主题」在预设上什么都不变；别的是「自定义」（从眼前这一套出发）里的正文纸面。 */
function withPaper(theme: ThemeChoice, paper: PaperChoice | undefined): ThemeChoice {
  if (paper === undefined) {
    if (theme.id !== "custom") return theme;
    const { paper: _drop, ...rest } = theme.custom;
    return { id: "custom", custom: rest };
  }
  return { id: "custom", custom: { ...customFrom(theme), paper } };
}

import { useEffect, useRef, useState } from "react";
import {
  BACKGROUNDS,
  FONTS,
  FONT_SIZES,
  INDENTS,
  MEASURES,
  PARAGRAPH_SPACINGS,
  setAppearance,
  useAppearance,
} from "./appearance";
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
 */
export function TypographyPanel({ buttonClassName }: { buttonClassName: string }) {
  const appearance = useAppearance();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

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
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", escape);
    };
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
          ? "bg-[#f3e6d2] font-medium text-[#5a4526] ring-1 ring-[#dcc49a]"
          : "text-[#6f6459] hover:bg-[#f4efe8]"
      }`}
    >
      {label}
    </button>
  );

  const row = (label: string, children: React.ReactNode) => (
    <div role="group" aria-label={label} className="flex items-start gap-3">
      <span className="mt-1 w-[52px] shrink-0 text-[12px] text-[#a1968b]">{label}</span>
      <div className="flex flex-wrap gap-1">{children}</div>
    </div>
  );

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        aria-expanded={open}
        aria-label="排版设置"
        title="排版设置（字体、字号、宽度、背景、首行缩进、段距）"
        onClick={() => setOpen((held) => !held)}
        className={`${buttonClassName} ${open ? "bg-white ring-[#dfd2bd]" : ""}`}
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
          className={`absolute left-0 top-[calc(100%+6px)] ${LAYER.popup} w-[320px] rounded-xl border border-[#e3dbd2] bg-white p-3 pb-3.5 shadow-[0_12px_32px_rgba(73,58,43,0.16)]`}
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
              BACKGROUNDS.map((one) => (
                <button
                  key={one.id}
                  type="button"
                  aria-pressed={appearance.background === one.id}
                  aria-label={one.label}
                  title={one.label}
                  onClick={() => setAppearance({ background: one.id })}
                  /* 色块自己就是那一档的样子：底色是底色，里面那个「字」是墨色。
                     只画底色的话，深色那一档看不出字还读不读得出来。 */
                  style={{ background: one.background, color: one.ink }}
                  className={`grid h-7 w-7 place-items-center rounded-md text-[12px] ring-1 transition ${
                    appearance.background === one.id
                      ? "ring-2 ring-[#b87819]"
                      : "ring-[#e0d8ce] hover:ring-[#c9bcae]"
                  }`}
                >
                  字
                </button>
              )),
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

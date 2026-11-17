import { useRef, useState, type ReactNode } from "react";
import type { LiveFaint, LiveRowMark } from "../liveShadow";
import type { CardKind } from "../session";
import type { CardCategory } from "../types";
import { LiveWholeDiff } from "./CardFieldValues";

/**
 * 设定卡分类、关系的值那几样共用的小件（作者 10-06，order-fe-card-categories）：
 *
 * - `RelationArrow`：关系两端中间那一截。**值写在箭头上面**，下面一根线，有向的带箭头头、无向的就是一根线（作者原话：「在UI中，可以直接
 *   将值写在箭头的上面」）。卡片那一列、关系卡那一段、关系卡抬头那张图都用它——三处说的是同一条线，画法只写这一份。
 * - `CategoryTag`：行上的分类小标签，空就不挂。
 * - `CategoryField`：卡片编辑里的分类那一格，能挑清单里的、也能直接打一个新名字，空着就是未分类。
 *
 * live 那两格（分类、值）按判定层 `Fields` 的键认：分类是 `cardType`（同「新添设定卡」那一类早就用着的键），值是 `value`。
 */

/** 两种卡的分类小标签各一个颜色：同卡片抬头上那颗（概念绿、关系琥珀），一眼分得出是哪一种卡的分类。 */
const TAG_TONE: Record<CardKind, string> = {
  concept: "bg-emerald-700/10 text-emerald-800",
  relation: "bg-(color:--c-f4b942)/20 text-(color:--c-9a5a00)",
};

/** 「未分类」：分类那一格空着时屏幕上的叫法（卡片那一列按分类时那一组、分类那一段里那一行、分类那一格的占位字）。 */
export const UNCATEGORIZED = "未分类";

/**
 * 线上那个字的样子（字号、颜色、留白），大小两档。`RelationArrow` 自己画字用它，关系卡抬头那张图就地改值的那一格（`RelationValueInline`）
 * 也用它——按钮、输入框和平时那一行字是同一个样子，点进去位置不跳。
 */
export function relationValueClass(large: boolean, faint = false): string {
  // `faint`：值空着时那行「还没有值」——同一个位置、同一个字号，颜色和字重淡下去（两套颜色不叠在一串类名里：谁赢看样式表的先后）。
  const tone = faint ? "text-(color:--c-c5b8a8)" : "text-(color:--c-9a5a00)";
  const size = large ? `pb-1.5 font-sans text-[15px] ${faint ? "font-normal" : "font-medium"}` : "pb-0.5 text-[11px]";
  return `whitespace-nowrap px-1.5 text-center leading-none ${tone} ${size}`;
}

export function RelationArrow({
  value,
  directed,
  pointing = "right",
  large = false,
  live,
  editor,
}: {
  /** 线上的字。空串就只有一根线。 */
  value: string;
  directed: boolean;
  /** 有向时箭头朝哪边：从 b 端那张卡看过去，箭头是指回自己的（`relationFacing` 的「←」）。 */
  pointing?: "right" | "left";
  /** 关系卡抬头那张图：字大一号、线长一截。 */
  large?: boolean;
  /** live 正画着「改值」时替掉线上的字（逐字 diff）。 */
  live?: ReactNode;
  /**
   * 线上的字那一格换成一个能就地改的控件（关系卡抬头那张图，作者 10-07：「在黄色框中的部分可以点击文本修改」）。给了就**总占着那一格**——
   * 值空时也占（控件自己摆「还没有值」那行淡字），好让作者点着填。live 正画着（`live` 给了）时不用它，照旧画 diff。
   */
  editor?: ReactNode;
}) {
  const head = (side: "right" | "left") => (
    <svg
      width={large ? 9 : 7}
      height={large ? 10 : 8}
      viewBox="0 0 7 8"
      className={`shrink-0 ${side === "right" ? "-ml-px" : "-mr-px rotate-180"}`}
    >
      <path d="M0 0L7 4L0 8z" fill="currentColor" />
    </svg>
  );
  const editing = live === undefined && editor !== undefined;
  const shown = live !== undefined || value !== "";
  return (
    <span
      data-relation-arrow={directed ? pointing : "none"}
      className={`inline-flex shrink-0 flex-col items-stretch align-middle ${large ? "mx-2 min-w-16" : "mx-1 min-w-8"}`}
    >
      {editing ? (
        <span className="flex justify-center">{editor}</span>
      ) : (
        shown && (
          <span data-relation-value="" className={relationValueClass(large)}>
            {live ?? value}
          </span>
        )
      )}
      <span aria-hidden="true" className="flex items-center text-(color:--c-b3a594)">
        {directed && pointing === "left" && head("left")}
        <span className={`flex-1 bg-current ${large ? "h-[1.5px]" : "h-px"}`} />
        {directed && pointing === "right" && head("right")}
      </span>
    </span>
  );
}

/**
 * 行上的分类小标签。分类空着、也没在画改分类的影子，就不挂（作者：「每行带分类小标签（空就不挂）」）。
 *
 * live 正画着改分类（`cardType` 那一格）时画前后，**整格换**：「人物」划掉、「人物关系」绿（同卡上分类那一格，`VariantA.tsx` 的
 * `CardCategorySlot`；同字段值那几格，`LiveWholeDiff`）。~~逐字 diff~~：「人物」→「人物关系」逐字画读成「人物」后面多了「关系」两个字，像是
 * 在名字上添了字，而它说的是换成另一个分类（fe 留下的尾巴，D 收）。空着的那一侧写「未分类」（同那一格空着时的叫法），从空改成有也挂上标签。
 *
 * 最宽 9rem，**也不宽过它那一格**（`max-w-[min(9rem,100%)]`），放不下就截成「…」。~~只封 9rem~~：世界观清单 10-12 起能拖到 180（返修
 * 拿掉了那一页 224 的夹），那一行的字只剩 43px 宽，「组织机构」这样四个字的标签 60px、又不缩，伸出那一格 17px，正好压在悬停出来的 ↗ 底下
 * （真浏览器量的；样例书的分类都是两个字，原来看不出）。
 */
export function CategoryTag({
  kind,
  name,
  mark,
}: {
  kind: CardKind;
  name: string;
  mark?: LiveRowMark & LiveFaint;
}) {
  const changing = mark?.of === "changed" ? mark.fields.find((one) => one.key === "cardType") : undefined;
  if (name === "" && changing === undefined) return null;
  return (
    <span
      data-category-tag={kind}
      className={`inline-block max-w-[min(9rem,100%)] shrink-0 truncate rounded-full px-2 py-px align-middle text-[11px] font-medium leading-4 ${TAG_TONE[kind]}`}
    >
      {changing === undefined ? (
        name
      ) : (
        <LiveWholeDiff
          diff={{
            ...changing,
            faint: mark?.faint,
            before: changing.before === "" ? UNCATEGORIZED : changing.before,
            after: changing.after === "" ? UNCATEGORIZED : changing.after,
          }}
        />
      )}
    </span>
  );
}

/**
 * 卡片编辑里的分类那一格。
 *
 * **不跟着每一下键盘写**：分类名一变，后端就会自动加 / 删清单里的分类、套模板（spec「自动跟着卡走」「模板怎么套」），打「人物关系」四个字
 * 要是每一下都写，清单里会先后冒出「人」「人物」「人物关」又被删掉，正文也会跟着一个个半截名字换模板。所以字先留在这一格里，**回车、
 * 挑一项、离开这一格**才算定下来（`onCommit`），Esc 放弃。
 *
 * 点进去下面摊开同一类的分类清单（按清单的先后）外加「未分类」；打字时只列名字里有这几个字的。清单里没有的名字照样能定——后端会把它
 * 加进清单（作者：「对于此前未声明过的分类，仍然支持设定卡新增」）。
 */
export function CategoryField({
  kind,
  value,
  categories,
  locked,
  onCommit,
  label = "分类",
}: {
  kind: CardKind;
  value: string;
  categories: readonly CardCategory[];
  locked: boolean;
  onCommit: (name: string) => void;
  label?: string;
}) {
  const [draft, setDraftState] = useState<string | null>(null);
  /**
   * 打着的字也记一份在 ref 里：回车 / 挑一项 / Esc 之后紧跟着就是失焦，失焦那一下拿到的还是上一拍的 `draft`——不看 ref 的话，回车定下来
   * 的名字会在失焦时再定一次，Esc 放弃的字会在失焦时被定下来。
   */
  const draftRef = useRef<string | null>(null);
  const setDraft = (next: string | null) => {
    draftRef.current = next;
    setDraftState(next);
  };
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const shown = draft ?? value;
  const own = categories
    .filter((one) => one.kind === kind)
    .sort((a, b) => a.position - b.position)
    .map((one) => one.name);
  const typed = draft === null ? "" : draft.trim();
  const options = typed === "" || own.includes(typed) ? own : own.filter((name) => name.includes(typed));

  const commit = (name: string) => {
    setDraft(null);
    setOpen(false);
    if (locked) return;
    const next = name.trim();
    if (next !== value) onCommit(next);
  };

  return (
    <span className="relative inline-block">
      <input
        ref={inputRef}
        aria-label={label}
        role="combobox"
        aria-expanded={open && !locked}
        aria-autocomplete="list"
        readOnly={locked}
        value={shown}
        placeholder={UNCATEGORIZED}
        onFocus={() => {
          if (!locked) setOpen(true);
        }}
        onChange={(event) => {
          if (locked) return;
          setDraft(event.target.value);
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            commit(shown);
            inputRef.current?.blur();
          } else if (event.key === "Escape") {
            event.preventDefault();
            setDraft(null);
            setOpen(false);
            inputRef.current?.blur();
          }
        }}
        onBlur={() => {
          if (draftRef.current !== null) commit(draftRef.current);
          else setOpen(false);
        }}
        className={`w-32 rounded-full px-3 py-1 text-center text-[12px] font-medium outline-none placeholder:font-normal placeholder:text-(color:--c-a79b8d) ${
          shown === "" ? "bg-(color:--c-efe9e1) text-(color:--c-6d6258)" : TAG_TONE[kind]
        } focus:ring-1 focus:ring-(color:--c-c69745)`}
      />
      {open && !locked && (
        <span
          role="listbox"
          aria-label={`${label}清单`}
          className="absolute left-0 top-full z-20 mt-1 block max-h-64 w-48 overflow-y-auto rounded-xl border border-(color:--c-e0d6c9) bg-white p-1 text-left shadow-lg"
        >
          {options.map((name) => (
            <span
              key={name}
              role="option"
              aria-selected={name === value}
              // 按下就定：等到 click 时这一格已经失焦、`onBlur` 先拿半截字定下来了。
              onMouseDown={(event) => {
                event.preventDefault();
                commit(name);
                inputRef.current?.blur();
              }}
              className={`block cursor-pointer truncate rounded-lg px-2.5 py-1.5 text-[13px] ${name === value ? "bg-(color:--c-f4efe8) font-medium text-(color:--c-4d4540)" : "text-(color:--c-5a5149) hover:bg-(color:--c-f7f3ee)"}`}
            >
              {name}
            </span>
          ))}
          {typed !== "" && !own.includes(typed) && (
            <span
              role="option"
              aria-selected={false}
              onMouseDown={(event) => {
                event.preventDefault();
                commit(typed);
                inputRef.current?.blur();
              }}
              className="block cursor-pointer truncate rounded-lg px-2.5 py-1.5 text-[13px] text-(color:--c-927044) hover:bg-(color:--c-f7f3ee)"
            >
              ＋ 新分类「{typed}」
            </span>
          )}
          <span
            role="option"
            aria-selected={value === ""}
            onMouseDown={(event) => {
              event.preventDefault();
              commit("");
              inputRef.current?.blur();
            }}
            className={`block cursor-pointer rounded-lg px-2.5 py-1.5 text-[13px] ${value === "" ? "bg-(color:--c-f4efe8) font-medium text-(color:--c-4d4540)" : "text-(color:--c-8b8177) hover:bg-(color:--c-f7f3ee)"}`}
          >
            {UNCATEGORIZED}
          </span>
        </span>
      )}
    </span>
  );
}

import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { useDataColor } from "../theme/dataColor";
import { Glyph } from "../ui";
import { useBookElsewhere } from "../session";
import { elsewhereStep } from "../bookReadOnly";

/**
 * 列表栏的骨架（作者 11-14 批的左侧导航，单子 order-left-rail 第 3 节）：七页同一套零件，样子照 exp 原型 `proto-rail4.mjs` 的 css 那一段——
 * 「让它们的列表布局与元素相似（甚至按钮等操作也相仿），有一致感」。
 *
 * 从上到下：① 书名行（`VariantA.tsx` 的 `BookTitleRow`，列表栏自己画）② 页名 +「＋ 新建…」主按钮（`ListHead`）③ 搜索框（`ListSearch`，
 * 快捷键画成键帽）④ 单选的筛选做成分段选择器（`ListSegments`）⑤ 分组标题：灰字 + 条数 + 右边淡色「＋」（`ListSection`）⑥ 列表行（`LIST_ROW`
 * 那几样）：30 高，左边圆点或序号、名字、右边灰字数字或小标签；选中白底细边框、名字加粗；子项用一条细竖线连着（`ListKids`）。
 *
 * 颜色全是仓库里已有的色值（CONTROL 11-15：后面有一单「主题配色」，新写的界面不添新色），对照表在 RAIL 报告里。
 */

export function ListHead({ title, action }: { title: string; action?: ReactNode }) {
  return (
    <div data-list-head="" className="flex shrink-0 items-center justify-between gap-2 pb-3 pl-[18px] pr-[10px] pt-[15px]">
      <h2 className="min-w-0 truncate text-[15px] font-semibold tracking-[0.01em] text-(color:--c-38332e)">{title}</h2>
      {action}
    </div>
  );
}

/** 「＋ 新建…」那颗主按钮：浅琥珀底、细边框（原型 `.cta`）。 */
export function ListAction({ children, className = "", disabled, title, ...rest }: ComponentPropsWithoutRef<"button">) {
  // 「＋ 新建…」都是往书里加东西：这一页只能看（单子 order-fix-readonly-import）时灰着、悬停说那一句。
  const elsewhere = useBookElsewhere();
  return (
    <button
      type="button"
      data-list-action=""
      {...rest}
      disabled={disabled === true || elsewhere}
      title={elsewhere ? elsewhereStep("新建") : title}
      className={`inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] border border-(color:--c-e6d3ae) bg-(color:--c-fbf3e6) pl-[7px] pr-[9px] text-[12px] text-(color:--c-8b5716) shadow-sm transition-colors hover:bg-(color:--c-fdf7ec) disabled:cursor-not-allowed disabled:opacity-50 ${className}`}
    >
      <Glyph name="plus" className="text-[13px]" />
      {children}
    </button>
  );
}

/**
 * 搜索 / 筛选框：放大镜、输入框。~~右边可选的键帽（「⌘K」这一类）~~：快捷键只在创作页「搜索全书」那一颗上（它是按钮、自己印 `accelLabel`），
 * 别的页这一格没有接键，不印——印着按了没反应（09-29 修过的「印着 ⌘ K 却没接键」）。
 */
export function ListSearch({
  className = "",
  ...input
}: ComponentPropsWithoutRef<"input">) {
  return (
    <label
      data-list-search=""
      className={`mx-[10px] mb-[10px] flex h-8 shrink-0 items-center gap-[7px] rounded-[9px] border border-(color:--c-e1d8ce) bg-(color:--c-fffdf9) pl-[10px] pr-2 text-[12.5px] text-(color:--c-978c82) focus-within:border-(color:--c-c59a62) ${className}`}
    >
      <Glyph name="search" className="text-[14px]" />
      <input {...input} className="min-w-0 flex-1 bg-transparent text-(color:--c-4d4540) outline-none placeholder:text-(color:--c-a1968b)" />
    </label>
  );
}

/**
 * 单选的筛选：分段选择器，选中的那段白底浮起（原型 `.seg`）。
 * - 缺省（`kind="buttons"`）一组按钮、选中的那颗 `aria-pressed`：原来各页那几排筛选（时间轴「全部 / 有节点…」、设定卡「按标题 / 按分类…」）
 *   就是按钮，换个样子不换它是什么。
 * - `kind="tabs"`：原来就是页签的（设定卡「分类 / 卡片」）照旧 `tablist` / `tab` + `aria-selected`。
 */
export function ListSegments<T extends string>({
  label,
  options,
  value,
  onChange,
  kind = "buttons",
  className = "",
}: {
  label: string;
  options: readonly { id: T; label: string }[];
  value: T;
  onChange: (next: T) => void;
  kind?: "buttons" | "tabs";
  className?: string;
}) {
  const tabs = kind === "tabs";
  return (
    <div role={tabs ? "tablist" : "group"} aria-label={label} data-list-segments="" className={`mx-[10px] mb-3 flex shrink-0 gap-[2px] rounded-[9px] bg-(color:--c-ece5db) p-[2px] ${className}`}>
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          role={tabs ? "tab" : undefined}
          aria-selected={tabs ? value === option.id : undefined}
          aria-pressed={tabs ? undefined : value === option.id}
          onClick={() => onChange(option.id)}
          className={`flex-1 whitespace-nowrap rounded-[7px] px-1 text-center text-[11.5px] leading-[22px] transition-colors ${
            value === option.id ? "bg-(color:--c-fffdf9) font-semibold text-(color:--c-38332e) shadow-sm" : "text-(color:--c-81766d) hover:text-(color:--c-4d4540)"
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** 分组标题：灰字 + 条数 + 右边淡色「＋」（原型 `.sec`）。`add` 不给就不画那颗「＋」。 */
export function ListSection({
  title,
  count,
  add,
  className = "",
}: {
  title: ReactNode;
  count?: ReactNode;
  add?: { label: string; onClick: () => void; disabled?: boolean };
  className?: string;
}) {
  // 组标题右边那颗「＋」也是往书里加东西：这一页只能看时灰着（单子 order-fix-readonly-import）。
  const elsewhere = useBookElsewhere();
  return (
    <div data-list-section="" className={`mb-1 mt-3 flex h-[22px] items-center gap-1.5 pl-[18px] pr-3 text-[11.5px] text-(color:--c-81766d) ${className}`}>
      <b className="min-w-0 truncate font-semibold text-(color:--c-6b6058)">{title}</b>
      {count !== undefined && <span className="shrink-0 text-(color:--c-8d8277)">{count}</span>}
      {add !== undefined && (
        <button
          type="button"
          aria-label={add.label}
          title={elsewhere ? elsewhereStep("新建") : add.label}
          disabled={add.disabled === true || elsewhere}
          onClick={add.onClick}
          className="ml-auto grid h-5 w-5 shrink-0 place-items-center rounded-md text-[13px] text-(color:--c-8d8277) transition-colors hover:bg-(color:--c-fffdf9) hover:text-(color:--c-6b6058) disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Glyph name="plus" />
        </button>
      )}
    </div>
  );
}

/** 列表行那一身（原型 `.row`）：30 高、圆角、左右各留 10。 */
export const LIST_ROW = "relative mx-[10px] flex h-[30px] items-center gap-2 rounded-lg border px-2 text-[13.5px]";
/** 没选中：透明边、悬停半透明白底。 */
export const LIST_ROW_OFF = "border-transparent text-(color:--c-4d4540) hover:bg-(color:--c-fffdf9)/60";
/** 选中：白底细边框，名字加粗（名字那一格自己加 `font-semibold`，或者用 `LIST_ROW_NAME_ON`）。 */
export const LIST_ROW_ON = "border-(color:--c-e1d8ce) bg-(color:--c-fffdf9) text-(color:--c-38332e) shadow-sm";
/** 行首那一格（序号 / 圆点）：18 宽、右对齐、淡字（8d8277：默认主题对比度单 CONTRAST，对列表栏底 3.3:1；~~a1968b~~ 只有 2.6）。行尾那一格、分组条数、分组「＋」、底下那句说明同。 */
export const LIST_ROW_MARK = "inline-flex w-[18px] shrink-0 justify-end text-[11.5px] text-(color:--c-8d8277)";
/** 名字那一格。 */
export const LIST_ROW_NAME = "min-w-0 flex-1 truncate";
/** 右边那一格（数字 / 「N 个节点」）。 */
export const LIST_ROW_META = "shrink-0 whitespace-nowrap text-[11.5px] text-(color:--c-8d8277)";

/** 行首的小圆点。`color` 是作者给的线色（数据色）：深色主题下只调明暗（`theme/dataColor.ts`），传进来的是原值。 */
export function ListDot({ color }: { color: string }) {
  const shown = useDataColor("list");
  return <span aria-hidden="true" className="inline-block h-[7px] w-[7px] rounded-full" style={{ backgroundColor: shown(color) }} />;
}

/** 子项（当前章的节拍、时间点文件夹里的点）：往里缩、左边一条细竖线连着（原型 `.kids`）。 */
export function ListKids({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div
      data-list-kids=""
      className={`relative ml-[34px] before:absolute before:bottom-[6px] before:left-[5px] before:top-[2px] before:w-px before:bg-(color:--c-e1d8ce) ${className}`}
    >
      {children}
    </div>
  );
}

/** 列表底下的一句说明（原型 `.note`）。 */
export function ListNote({ children }: { children: ReactNode }) {
  return <p className="mx-4 my-2 text-[11.5px] leading-[17px] text-(color:--c-8d8277)">{children}</p>;
}

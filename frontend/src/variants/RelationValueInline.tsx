import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { relationValueClass } from "./cardCategoryUi";

/** 值空着时箭头上那一行淡字（作者 10-07：「在无文本的时候……有淡色的 placeholder 提示这里还没有值」）。 */
export const NO_VALUE = "还没有值";

/**
 * 关系卡抬头那张图里、箭头上方那个字：点了就地改（作者 10-07：「删掉绿色框的部分，改为在黄色框中的部分可以点击文本修改」——
 * ~~抬头那一行「值」那一格输入框~~）。只用在这一处；卡片那一列、概念卡上的关系那一段照旧只显示（`RelationArrow` 不给 `editor`）。
 *
 * - 平时：一颗按钮，样子就是箭头上的字（`relationValueClass`，同字号、同颜色），悬停 / 键盘聚焦铺一层淡底、光标是 text，说「这里能改」。
 *   值空时摆「还没有值」那行淡字，点它就是填写。
 * - 点它（或聚焦后回车 / 空格，按钮自带）→ 原地换成输入框，字号、颜色、位置不变（多一圈细细的琥珀边，和悬停那一层淡底分得开），宽度
 *   跟着字走（同一格里垫一份看不见的字撑宽，箭头那根线跟着变长 / 变短），光标落在末尾。
 * - **回车或失焦定下来**，首尾空白去掉，和原来一样就不发；**Esc 放弃**，回到原来的字、一笔不发。回车、Esc 之后焦点回到那颗按钮上。
 *
 * 锁着（画着 live 的影子）时不用它：调用方不给 `RelationArrow` 这个 `editor`，那一格照旧是一行字、点不进。
 */
export function RelationValueInline({ value, onCommit }: { value: string; onCommit: (next: string) => void }) {
  /** `null` = 没在改；在改时是输入框里那一份。 */
  const [draft, setDraft] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  /**
   * 这一轮已经定下 / 放弃了。**防一手**：回车、Esc 之后输入框被换掉，要是浏览器在那一下补一次失焦，不许再算一次「失焦定下来」——不然
   * Esc 放弃的字会被写进去、回车写两笔。实测 jsdom 和 Chromium 都不会补（拿掉这道闸，vitest、e2e 数请求的那一条都不红：被换掉的输入框
   * 那一下失焦到不了 React），别的内核没量过（本机没装 WebKit）。真要守的行为——回车只发一笔、Esc 一笔不发——由 e2e 在真浏览器里数请求守着。
   */
  const settled = useRef(true);
  /** 这一轮是按键收的（回车 / Esc）：收完把焦点还给按钮。点别处失焦收的不抢焦点。 */
  const byKey = useRef(false);
  const editing = draft !== null;

  useLayoutEffect(() => {
    if (editing) {
      const field = input.current;
      if (field === null) return;
      field.focus();
      const end = field.value.length;
      field.setSelectionRange(end, end);
    } else if (byKey.current) {
      byKey.current = false;
      button.current?.focus();
    }
  }, [editing]);

  const start = () => {
    settled.current = false;
    setDraft(value);
  };
  const finish = (commit: boolean) => {
    if (settled.current || draft === null) return;
    settled.current = true;
    const next = draft.trim();
    setDraft(null);
    if (commit && next !== value) onCommit(next);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter" && event.key !== "Escape") return;
    // 输入法正在拼字时的回车是选字，不是定下来。
    if (event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    byKey.current = true;
    finish(event.key === "Enter");
  };

  if (!editing) {
    const empty = value === "";
    return (
      <button
        ref={button}
        type="button"
        data-relation-value=""
        data-relation-value-empty={empty ? "" : undefined}
        aria-label={empty ? `关系的值：${NO_VALUE}，点击填写` : `关系的值：${value}，点击修改`}
        onClick={start}
        className={`${relationValueClass(true, empty)} cursor-text rounded-sm transition-colors hover:bg-(color:--c-f4b942)/15 focus-visible:bg-(color:--c-f4b942)/15 focus-visible:outline-none`}
      >
        {empty ? NO_VALUE : value}
      </button>
    );
  }
  return (
    <span data-relation-value-editing="" className="inline-grid">
      {/* 撑宽的那一份：看不见，和输入框叠在同一格里，输入框跟着它一样宽。 */}
      <span aria-hidden="true" className={`invisible col-start-1 row-start-1 ${relationValueClass(true, draft === "")}`}>
        {draft === "" ? NO_VALUE : draft}
      </span>
      {/*
        `size={1}`：输入框自己带一个约 20 个字宽的固有宽度，格子会按它撑开（量过：一改就把「程录事」挤到下一行）。压到一个字，宽度就只听
        旁边那份看不见的字的。
      */}
      <input
        ref={input}
        size={1}
        aria-label="关系的值"
        value={draft}
        placeholder={NO_VALUE}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
        onBlur={() => finish(true)}
        className={`col-start-1 row-start-1 w-full min-w-0 rounded-sm bg-(color:--c-f4b942)/15 outline-none ring-1 ring-(color:--c-e3c27e) placeholder:font-normal placeholder:text-(color:--c-c5b8a8) ${relationValueClass(true)}`}
      />
    </span>
  );
}

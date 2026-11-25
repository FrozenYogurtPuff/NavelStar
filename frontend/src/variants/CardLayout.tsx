import type { ReactNode } from "react";

import { Tag } from "../ui";

/**
 * 参考资料与设定卡的**版式**：哪几格、按什么先后、各自什么字号间距。
 *
 * ## 为什么把它抽出来
 *
 * 作者 2026-09-20：「参考资料的提议新增，应该界面和正常新增界面一样，在这个基础上显示
 * diff，将字段插入到正确的位置」。要让「提议中的那一张」和「书里那一张」长得一样，
 * 版式就只能有一份——两处各写一遍的话，改了一处另一处不会跟着变，而屏幕上那两张卡
 * 从此各长各的。
 *
 * ## 它收的是槽，不是回调
 *
 * **这两个组件的 props 里没有任何函数类型。** 真卡片往槽里塞 `<input>` / `<textarea>`
 * （它自己带 session），提议那一块往同一个槽里塞纯文本 + diff。于是「谁能写」完全取决
 * 于塞进去的那一份，而版式本身**没有笔可递**。
 *
 * CONTROL 2026-09-20 的要求原话是「用真版式，但**在结构上就写不出去**——不是再加一道
 * 锁」。`87b3e7e` 那一版不这么做的理由是「塞进 `MaterialCard` 会把输入框绑在一个
 * `planWork` 里不存在的 id 上，今天靠 `worldLocked` 挡着，哪天那条闸换了位置就是静默
 * 写到一张不存在的卡上」——那条理由针对的是「复用带输入框的那个组件」，抽成只收槽的
 * 版式件之后它不再成立：提议那一块根本拿不到 session（见 `ProposedCard`）。
 *
 * ## 字段的先后是结构上的一份
 *
 * 槽的名字和先后写死在下面的 JSX 里，两边不可能排出两种顺序。「字段要插在正确的位置」
 * 这件事因此不靠任何一张顺序表——没有表，也就没有第二张表。
 */

/** 参考资料：标题 / 何时参考 / 正文。先后照 `MaterialCard` 原样。 */
export function MaterialCardLayout({
  title,
  useWhen,
  useWhenLabelFor,
  body,
  footnote,
  headAction,
}: {
  title: ReactNode;
  /** 抬头右边那一格（真卡片摆锁定那颗锁，作者 10-21）；提议那一块不给。没锁时指到抬头这一块才显，所以这一行带 `group/head`。 */
  headAction?: ReactNode;
  useWhen: ReactNode;
  /** 真卡片把 `<label>` 挂到它那个输入框上；提议那一块没有输入框，不给。 */
  useWhenLabelFor?: string;
  body: ReactNode;
  footnote?: ReactNode;
}) {
  return (
    <>
      <div className="group/head flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <Tag tone="accent">参考资料</Tag>
          <div className="mt-3">{title}</div>
        </div>
        {headAction}
      </div>
      <div className="mt-8 rounded-xl bg-(color:--c-f6f0e4) p-4">
        {useWhenLabelFor === undefined ? (
          <div className="text-[12px] text-(color:--c-8d8277)">何时参考</div>
        ) : (
          <label htmlFor={useWhenLabelFor} className="text-[12px] text-(color:--c-8d8277)">
            何时参考
          </label>
        )}
        <div className="mt-1">{useWhen}</div>
      </div>
      <div className="mt-6">{body}</div>
      {footnote === undefined ? null : (
        <div className="mt-3 text-[12px] text-(color:--c-978c82)">{footnote}</div>
      )}
    </>
  );
}

/**
 * 设定卡：**类型 / 标题 / 登场时间 / 退场时间 / 描述**。
 *
 * 先后照真卡片从上往下量出来的那一份（`ConceptCard` 的那颗分类胶囊在标题上面，
 * `TensedEditor` 的登场 / 退场那一行在描述上面）——2026-09-20 在真浏览器里量过，
 * 不是照判定层交出来的顺序摆。
 */
export function ConceptCardLayout({
  cardType,
  title,
  existsFrom,
  existsUntil,
  description,
  fields,
}: {
  cardType: ReactNode;
  title: ReactNode;
  existsFrom: ReactNode;
  existsUntil: ReactNode;
  description: ReactNode;
  /**
   * 字段值那一块（C2）：真卡片上它在描述**下面**（`TensedEditor` 的 `FieldValuesSection`）。不给就没有这一块（分类没有字段、或者这一份
   * 提议没带字段值）。同别的槽，收的是节点不是回调。
   */
  fields?: ReactNode;
}) {
  return (
    <>
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <div>{cardType}</div>
          <div className="mt-3">{title}</div>
        </div>
      </div>
      <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-2">
        <div className="flex items-center gap-2">
          <span className="text-[13px] text-(color:--c-a0958a)">登场时间</span>
          <div>{existsFrom}</div>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[13px] text-(color:--c-a0958a)">退场时间</span>
          <div>{existsUntil}</div>
        </div>
      </div>
      <div className="mt-6">{description}</div>
      {fields === undefined ? null : <div className="mt-6">{fields}</div>}
    </>
  );
}

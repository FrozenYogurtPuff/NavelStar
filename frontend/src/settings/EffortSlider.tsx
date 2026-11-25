import { useEffect, useId, useRef, useState } from "react";
import { REASONING_EFFORTS, type ReasoningEffort } from "../api/settings";
import { LAYER } from "../layers";
import { Chevron } from "../ui";
import { EFFORT_LABELS } from "./panel";

/**
 * 协作框底栏那一格「思考深度」：平时是一颗写着当前那一档的小按钮，点开是一条五档的滑动条（作者 10-05：「不用列表，用一个
 * 滑动条的方式显示，点击下拉框后出现，通过滑动显示对应的思维强度进行选择」）。~~原生 `<select>`，「不指定」+ 低 / 中 / 高~~。
 *
 * 几件这里要做对的事：
 *
 * - **什么时候保存：跟着原生 `change` 走。** 鼠标拖着走的时候只动这一格显示的那一档（React 的 `onChange`，即 `input` 事件），
 *   松手才保存；键盘左右键每挪一格，浏览器也派一次 `change`——正好是「松手或者键盘选定就保存」。不靠 `pointerup` 自己判，
 *   那样键盘、触屏、点在轨道上各要一套。
 * - **Esc、点外面只关浮层，一个请求都不发。** 该存的已经在 `change` 上存过了；Esc 之后焦点还给那颗按钮（同 `TypographyPanel`）。
 * - **保存中不锁滑动条。** 键盘连按两格就是接连两次保存，锁上的话第二下按在一个 disabled 的控件上，丢了，焦点也被浏览器拿走。
 *   先后顺序归 `AgentPicker` 的 `commit`（排队、后一次为准）。
 * - **屏幕上的五个词是 `EFFORT_LABELS`**（`medium` 写作 `mid`），发出去的是 `REASONING_EFFORTS` 里那个值。
 * - 浮层的层级是 `LAYER.popup`（`layers.ts`：临时弹出、贴着某一处、要作者当下处理的）；往上弹——底栏在页面最底下。
 * - **「不指定」那一档只在给了 `unset` 时有**（设置里的索引模型，作者 10-26 起；be 1a：`null` = 不发、走服务商默认）：它排在最左，
 *   五档往右挪一格，发出去的是 `null`。对话那一格（`AgentPicker`）不给，照旧五档、没有「不指定」（作者 10-05）。
 */
export function EffortSlider({
  value,
  saving,
  inline,
  onCommit,
  unset,
  name = "思考深度",
  align = "right",
}: {
  /** 现在这一档（`AgentPicker` 算好的：后端说的，或者作者刚选、后端还没回的那一个）。`null` 只在给了 `unset` 时出现。 */
  value: ReasoningEffort | null;
  saving: boolean;
  /** 坐进输入框底栏（不画边框、不铺白底），同 `AgentPicker` 的 `variant`。 */
  inline: boolean;
  onCommit: (next: ReasoningEffort | null) => void;
  /** 给了就多一档「不指定」（这几个字就是它在屏幕上的名字），值是 `null`。 */
  unset?: string;
  /** 这一格叫什么（按钮、滑块的可及名，浮层里那一行小字）。一屏上有两格时分得清是谁的。 */
  name?: string;
  /** 浮层贴着按钮的哪一边往外长：底栏那一格贴右（右边是发送按钮），设置里那一格在一行的开头，贴左才不出框。 */
  align?: "left" | "right";
}) {
  /** 滑块上的几个停点，从左到右。 */
  const stops: readonly (ReasoningEffort | null)[] = unset === undefined ? REASONING_EFFORTS : [null, ...REASONING_EFFORTS];
  const labelOf = (level: ReasoningEffort | null): string => (level === null ? (unset ?? "") : EFFORT_LABELS[level]);
  const [open, setOpen] = useState(false);
  /*
    拖动中滑块停在哪一格；**不拖的时候是 `null`，跟着 `value` 走**。

    ~~一直存一份 `draft`、`value` 变了再让 effect 把它拉回来~~：保存失败退回原档时，「切到 max、再退回 mid」要是在同一拍里落定，
    `value` 前后都是 mid，那个 effect 不跑，滑块就停在 max 上，旁边写着一档后端根本没存的（全量跑测试时撞见过一次）。现在
    松手 / 键盘保存的那一下就把它清回 `null`，屏幕上要么是手底下那一格，要么是 `AgentPicker` 说的那一档，没有第三种。
  */
  const [draft, setDraft] = useState<number | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const sliderRef = useRef<HTMLInputElement>(null);
  const ticksId = useId();
  /** 原生 `change` 的监听装一次；它要拿的是最新的那两样，不是装上那一拍的。 */
  const latest = useRef({ value, onCommit });
  latest.current = { value, onCommit };

  // 打开的那一下从现在这一档起，焦点落到滑块上：键盘的人点开就能左右键挪。
  useEffect(() => {
    if (!open) return;
    setDraft(null);
    sliderRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const slider = sliderRef.current;
    if (slider === null) return;
    const settle = () => {
      const next = stops[Number(slider.value)];
      // 手松开了：不管存没存，滑块从此跟着 `value` 走（存的那一下 `value` 就是这一档；失败了它退回去，滑块跟着退）。
      setDraft(null);
      if (next === undefined || next === latest.current.value) return;
      latest.current.onCommit(next);
    };
    slider.addEventListener("change", settle);
    return () => slider.removeEventListener("change", settle);
    // 装的那一拍的 `stops` 就够：它只跟 `unset` 有没有走，一个组件挂上以后不变。
  }, [open]);

  // 点到别处就收起来。在 `pointerdown` 上收，不是 `click`——理由同 `TypographyPanel`。
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      const root = rootRef.current;
      if (root !== null && !root.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  // Esc 只收这一片、不往下传、不保存：装在 `window` 的捕获阶段（同 `TypographyPanel`），焦点在里面就还给按钮。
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

  const at = draft ?? stops.indexOf(value);
  const shown = at >= 0 && at < stops.length ? stops[at] : value;
  /*
    宽度定死、不随那一档的字变：从 `low` 换到 `xhigh`，底栏那一行不该跟着抖一下、把模型那一格挤来挤去。量的是最长那个词
    `xhigh`（12px 下约 30）+ 箭头 14 + 内边距——`inline` 56、`bar` 64；`AgentPicker` 头上那段宽度账按这个数算（这一格的预算是 64）。
  */
  const button = inline
    ? "inline-flex w-[56px] items-center justify-between gap-0.5 rounded-md border-0 bg-transparent px-1 py-0.5 text-[12px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f2ede5)"
    : `inline-flex ${unset === undefined ? "w-[64px]" : "w-[76px]"} items-center justify-between gap-0.5 rounded-lg border border-(color:--c-d8cfc4) bg-white px-2 py-1 text-[12px] text-(color:--c-3f3934)`;

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="true"
        aria-expanded={open}
        // 可及名带着现在那一档：读屏的人不点开也知道停在哪。点开之后滑块自己叫「思考深度」。
        aria-label={`${name}：${labelOf(value)}`}
        onClick={() => setOpen((held) => !held)}
        className={button}
      >
        <span>{labelOf(value)}</span>
        <Chevron open={open} className="text-(color:--c-978c82)" />
      </button>
      {open && (
        <div
          data-effort-popover=""
          className={`absolute bottom-[calc(100%+6px)] ${align === "left" ? "left-0" : "right-0"} ${LAYER.popup} ${unset === undefined ? "w-[248px]" : "w-[288px]"} rounded-xl border border-(color:--c-e3dbd2) bg-white px-3.5 pt-3 pb-3 shadow-[0_12px_32px_var(--c-r73-58-43-0_16)]`}
        >
          <div className="mb-2 flex items-baseline justify-between">
            <span className="text-[12px] text-(color:--c-8d8277)">{name}</span>
            {/* 滑到哪一档，旁边就写那一档。保存中照旧说一声——这一格不锁，只能靠这几个字告诉作者还在路上。 */}
            <span className="flex items-baseline gap-2">
              {saving && <span className="text-[11px] text-(color:--c-a0958a)">保存中…</span>}
              <span data-effort-current="" className="text-[14px] font-medium text-(color:--c-3f3934)">
                {labelOf(shown)}
              </span>
            </span>
          </div>
          <input
            ref={sliderRef}
            type="range"
            min={0}
            max={stops.length - 1}
            step={1}
            value={at}
            list={ticksId}
            aria-label={name}
            aria-valuetext={labelOf(shown)}
            /*
              拖动中的显示只听 `input`。**不写在 `onChange` 里**：React 把 range 的原生 `change`（松手、键盘那一下）也派给
              `onChange`，而它冒泡到根上、排在上面那个原生 `change` 监听**之后**——那边刚把 `draft` 清回 `null`，这边又把它设
              回松手那一格，保存失败退回原档时滑块就停在没存上的那一格（单测撞见的）。`onChange` 留空只为受控 input 不报警告。
            */
            onInput={(event) => setDraft(Number(event.currentTarget.value))}
            onChange={() => {}}
            className="block w-full accent-(color:--c-172c2a)"
          />
          {/* 五个刻度（浏览器在轨道下画小竖线）和五个词：两头的词贴着两头，中间的按格均分，和滑块的五个停点对齐。 */}
          <datalist id={ticksId}>
            {stops.map((level, index) => (
              <option key={level ?? "unset"} value={index} />
            ))}
          </datalist>
          <div aria-hidden="true" className="mt-1 flex justify-between px-0.5 text-[11px]">
            {stops.map((level, index) => (
              <span key={level ?? "unset"} className={index === at ? "font-medium text-(color:--c-3f3934)" : "text-(color:--c-a0958a)"}>
                {labelOf(level)}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

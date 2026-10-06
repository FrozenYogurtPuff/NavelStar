import { useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent } from "react";
import { imeComposing } from "../ime";

/** 同卡片上别的按钮（`ChangeListPanel` 的 `BUTTON`）。 */
const BUTTON =
  "rounded-lg border border-[#d8cfc4] bg-white px-2.5 py-1 text-[12px] text-[#5c554e] transition hover:bg-[#f7f3ec] disabled:opacity-40";

/**
 * 点「放弃」之后开的那个框：可以写一句为什么，也可以什么都不写直接放弃（作者 2026-09-23：
 * 「放弃卡片的时候有可选对话框可以输入原因，也可以什么都不输入直接放弃。这个行为也继承到
 * 胶囊的决策按钮设计中」）。
 *
 * ~~它不挡路：「放弃」照旧是一下点完，想说话的人先点「写一句为什么」把框打开~~——那是 09-18
 * 那一版（P2），理由是「反过来做会给每一次放弃都加一下点击，而绝大多数放弃是没话可说的」。
 * 作者 09-23 改了：「写一句为什么」合并进「放弃」，点「放弃」就开这个框。
 *
 * 这句话不是写给作者自己看的备忘：下一轮开场时后端把这条对话里各条提议的结局连同它
 * 一起喂给 AI（`0d7539a`），所以「太直白了」会真的改变下一版的写法。卡上也留着它。
 *
 * **侧栏卡片和 live 胶囊用的是这一个组件**，放弃走的也是同一条路（`decideCard`）：框里
 * 按「放弃」只交出那句话，真正放弃由调用的那一头去做。
 *
 * 键盘：框一开光标就在输入框里；Esc = 取消；⌘/Ctrl+Enter = 放弃（普通 Enter 是换行——
 * 理由可能不止一句）。
 */
export function RejectNote({
  onConfirm,
  onCancel,
  disabled = false,
}: {
  /** 按「放弃」。`note` 已经 trim 过；空串 = 没写，调用方照旧不发那一格。 */
  onConfirm: (note: string) => void;
  onCancel: () => void;
  disabled?: boolean;
}) {
  const [text, setText] = useState("");
  const confirm = () => {
    if (disabled) return;
    onConfirm(text.trim());
  };
  // 框里的点击、按钮都不许冒泡到卡片那一整条上：那一条的点击是「在正文上看它」。
  const stop = (run: () => void) => (event: ReactMouseEvent) => {
    event.stopPropagation();
    run();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // 输入法选字时的键是给输入法的（`ime.ts`）：选字时按 Esc 是撤掉拼了一半的字，不是收起这个框、丢掉写好的理由。
    if (imeComposing(event)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      // 胶囊那一侧 Esc 还关着别的东西（全屏编辑），这一下只管这个框。
      event.stopPropagation();
      onCancel();
      return;
    }
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      confirm();
    }
  };
  return (
    <div className="mt-2" data-reject-note="">
      <textarea
        aria-label="放弃的理由"
        placeholder="为什么不要？例如：太直白了（可以不写）"
        className="w-full rounded-lg border border-[#d8cfc4] bg-white px-2 py-1.5 text-[13px] leading-6 text-[#5a5149]"
        rows={2}
        // 框是作者点「放弃」才开的：他下一个动作就是写（或者直接确认），光标先放进去。
        autoFocus
        value={text}
        onClick={(event) => event.stopPropagation()}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className="mt-1 flex items-center gap-2">
        {/*
          **确认那一颗就叫「放弃」**，而框开着的时候外面那一颗「放弃」不画（调用方负责）：
          同一个名字屏幕上只出现一次，作者不用先判断按哪个才带得上理由。空着也按得下去。
        */}
        <button type="button" className={BUTTON} disabled={disabled} onClick={stop(confirm)}>
          放弃
        </button>
        <button type="button" className={BUTTON} onClick={stop(onCancel)}>
          取消
        </button>
      </div>
    </div>
  );
}

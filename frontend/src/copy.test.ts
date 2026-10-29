import { afterEach, describe, expect, it, vi } from "vitest";
import { copyText } from "./copy";

/*
  全应用那一个写剪贴板的函数（单子 order-fe-copy-everywhere）：先走 `navigator.clipboard.writeText`，没有 / 被拒退回 `execCommand("copy")`（一个看不见的
  `textarea` 装上字、选中、复制、拿掉），两样都不行回 `false`。老路那一下复制的必须是要复制的那几个字（不是页面上原来选着的），复制完焦点、选区还回去。
*/

const board = (writeText: ((text: string) => Promise<void>) | undefined) =>
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: writeText === undefined ? undefined : { writeText } });

/** jsdom 没有 `execCommand`：装一个假的，记下它被叫的那一刻选着的是什么（`textarea` 里选中的那一截）。 */
function command(result: boolean) {
  const seen: { name: string; selected: string | null }[] = [];
  const exec = vi.fn((name: string) => {
    const active = document.activeElement;
    seen.push({
      name,
      selected: active instanceof HTMLTextAreaElement ? active.value.slice(active.selectionStart, active.selectionEnd) : null,
    });
    return result;
  });
  Object.defineProperty(document, "execCommand", { configurable: true, value: exec });
  return { exec, seen };
}

afterEach(() => {
  Reflect.deleteProperty(navigator, "clipboard");
  Reflect.deleteProperty(document, "execCommand");
  document.body.innerHTML = "";
});

describe("copyText", () => {
  it("有 `writeText` 就用它：原样交进去、回 `true`，不走老路", async () => {
    const writeText = vi.fn(async () => undefined);
    board(writeText);
    const { exec } = command(true);
    expect(await copyText("第一段\n\n第二段")).toBe(true);
    expect(writeText).toHaveBeenCalledWith("第一段\n\n第二段");
    expect(exec).not.toHaveBeenCalled();
  });

  it("没有 `writeText`：退回 `execCommand(\"copy\")`，那一下选中的正是要复制的字；用完 `textarea` 拿掉，焦点回到原来那颗按钮", async () => {
    board(undefined);
    const { seen } = command(true);
    const button = document.createElement("button");
    document.body.appendChild(button);
    button.focus();
    expect(await copyText("沈砚把信翻过来。")).toBe(true);
    expect(seen).toEqual([{ name: "copy", selected: "沈砚把信翻过来。" }]);
    expect(document.querySelector("textarea")).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("`writeText` 被拒：退回老路，老路成了照样算成", async () => {
    board(vi.fn(async () => Promise.reject(new DOMException("denied", "NotAllowedError"))));
    const { seen } = command(true);
    expect(await copyText("一句")).toBe(true);
    expect(seen.map((one) => one.selected)).toEqual(["一句"]);
  });

  it("两样都不行：回 `false`（调用方说「复制失败」），不抛", async () => {
    board(vi.fn(async () => Promise.reject(new Error("denied"))));
    command(false);
    expect(await copyText("一句")).toBe(false);
    Reflect.deleteProperty(document, "execCommand");
    board(undefined);
    expect(await copyText("一句")).toBe(false);
  });
});

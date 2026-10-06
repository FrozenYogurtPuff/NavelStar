import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { RejectNote } from "./agent/RejectNote";
import { COMPOSING } from "./ime.testkit";
import { NameDialog } from "./NameDialog";
import { ReviseBox } from "./variants/LiveHead";

/**
 * 输入法选字时的键是给输入法的（`ime.ts`）。这一份放的是能直接渲染、不用整页走到的那几个框；别的框各在自己那一份测试里
 * （清单见 `ime.ts` 的调用点，和 fe-ime-new-line 的报告）。
 *
 * 每条先按带选字标记的键（两种说法各一遍），再按一下不带标记的同一个键：「同一下不带标记会提交」先成立，「带了不提交」才有分量。
 */

describe("起名的小窗（NameDialog）· 输入法选字时回车不确认", () => {
  it.each(COMPOSING)("选字时回车（%s）不确认，不带选字标记的回车确认", (_name, composing) => {
    const onConfirm = vi.fn();
    render(
      <NameDialog
        title="新建作品"
        fieldLabel="作品名"
        problem={(value) => (value.trim() === "" ? "名字不能空着" : null)}
        onCancel={() => {}}
        onConfirm={onConfirm}
      />,
    );
    const field = screen.getByRole("textbox", { name: "作品名" });
    fireEvent.change(field, { target: { value: "青绫记" } });

    fireEvent.keyDown(field, { key: "Enter", ...composing });
    expect(onConfirm).not.toHaveBeenCalled();

    fireEvent.keyDown(field, { key: "Enter" });
    expect(onConfirm).toHaveBeenCalledWith("青绫记");
  });
});

/**
 * ⌘/Ctrl+Enter 送出、Esc 收起的那两个框。普通回车本来就不提交（是换行），守卫在这里管的是 **Esc**：选字时按 Esc 是撤掉拼了一半的
 * 字，不守的话整个框跟着收起、写好的话没了；⌘+Enter 一并守住。
 */
describe("「在此基础上修改」（ReviseBox）· 输入法选字时不送出、不收起", () => {
  it.each(COMPOSING)("选字时（%s）⌘+Enter 不送、Esc 不收；不带选字标记的照常", (_name, composing) => {
    const onSend = vi.fn();
    const onCancel = vi.fn();
    render(<ReviseBox onSend={onSend} onCancel={onCancel} />);
    const field = screen.getByRole("textbox", { name: "在此基础上修改" });
    fireEvent.change(field, { target: { value: "这段再收一点" } });

    fireEvent.keyDown(field, { key: "Enter", metaKey: true, ...composing });
    fireEvent.keyDown(field, { key: "Escape", ...composing });
    expect(onSend).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();

    fireEvent.keyDown(field, { key: "Enter", metaKey: true });
    expect(onSend).toHaveBeenCalledWith("这段再收一点");
    fireEvent.keyDown(field, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe("「放弃的理由」（RejectNote）· 输入法选字时不确认、不收起", () => {
  it.each(COMPOSING)("选字时（%s）⌘+Enter 不确认、Esc 不收；不带选字标记的照常", (_name, composing) => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(<RejectNote onConfirm={onConfirm} onCancel={onCancel} />);
    const field = screen.getByRole("textbox", { name: "放弃的理由" });
    fireEvent.change(field, { target: { value: "太直白了" } });

    fireEvent.keyDown(field, { key: "Enter", metaKey: true, ...composing });
    fireEvent.keyDown(field, { key: "Escape", ...composing });
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();

    fireEvent.keyDown(field, { key: "Enter", metaKey: true });
    expect(onConfirm).toHaveBeenCalledWith("太直白了");
    fireEvent.keyDown(field, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

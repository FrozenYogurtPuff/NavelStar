import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { lockStateOf, type LockStateWork } from "./lockTouches";
import { lockViewOf, type LockView } from "./lockView";
import type { LockRef } from "./types";
import { LockButton } from "./variants/LockToggle";

/**
 * 锁定（作者 10-21）那颗锁的四种样子（单子：「vitest：四种样子各一条」）：没锁、自己锁着、继承来的、部分锁定；外加在途那一格和「底下全锁了、
 * 自己没锁」那一档（fe 定的：照样是部分锁定）。样子按的是同一份作品里的显式锁（`lockStateOf`），层级那一套是后端的规矩搬过来的
 * （`lockTouches.ts`，和后端对拍）；点一下谁加谁减不在这里，见 `e2e/locks-ui.spec.ts`。
 */

/** 一卷两章、第 1 章三个节拍；另一条故事线一个节点（看「这个节点」的说法）。 */
function work(locks: LockRef[]): LockStateWork {
  const beat = (id: string, title: string, position: number) => ({ id, title, position });
  return {
    volumes: [{ id: "v1", title: "第一卷", position: 0 }],
    chapters: [
      { id: "c1", title: "雨夜", volumeId: "v1", position: 0, beats: [beat("b1", "潜入", 0), beat("b2", "对峙", 1), beat("b3", "脱身", 2)] },
      { id: "c2", title: "天明", volumeId: "v1", position: 1, beats: [] },
    ],
    lines: [{ id: "l1", title: "主线", position: 0 }],
    nodes: [{ id: "n1", title: "起", lineId: "l1", parentId: null, position: 0 }],
    timeNodes: [],
    concepts: [],
    relations: [],
    materials: [],
    locks,
  } as unknown as LockStateWork;
}

const lock = (kind: LockRef["kind"], id: string): LockRef => ({ kind, id, versionKey: null });
const view = (locks: LockRef[], kind: LockRef["kind"], id: string, pending?: boolean) =>
  lockViewOf(lockStateOf(work(locks)), { kind, id }, { pending });

function drawn(shown: LockView) {
  const toggled = vi.fn();
  render(<LockButton view={shown} onToggle={toggled} />);
  const button = screen.getByRole("button", { name: shown.action });
  return { button, toggled, icon: button.querySelector("[data-icon]")?.getAttribute("data-icon") };
}

describe("四种样子", () => {
  it("没锁：打开的锁，平时透明（指到那一行才显），aria-pressed=false，点一下是「锁定这一章」", () => {
    const shown = view([], "chapter", "c1");
    expect(shown).toMatchObject({ look: "none", locked: false, action: "锁定这一章" });
    const { button, icon, toggled } = drawn(shown);
    expect(icon).toBe("lock-open");
    expect(button).toHaveAttribute("aria-pressed", "false");
    expect(button.className).toContain("opacity-0");
    expect(button.className).toContain("group-hover:opacity-60");
    expect(button.title).toContain("锁定这一章");
    fireEvent.click(button);
    expect(toggled).toHaveBeenCalledTimes(1);
  });

  it("自己锁着：实心锁，一直显示，aria-pressed=true，点一下是「解锁这一章」", () => {
    const shown = view([lock("chapter", "c1")], "chapter", "c1");
    expect(shown).toMatchObject({ look: "own", locked: true, action: "解锁这一章" });
    const { button, icon } = drawn(shown);
    expect(icon).toBe("lock");
    expect(button).toHaveAttribute("aria-pressed", "true");
    expect(button.className).not.toContain("opacity-0");
    expect(button.title).toContain("已锁定");
  });

  it("继承来的：淡一点的实心锁，一直显示，悬停写随哪一级锁的；点一下解它自己、同一章里其余节拍保持锁定", () => {
    const shown = view([lock("chapter", "c1")], "beat", "b2");
    expect(shown).toMatchObject({ look: "inherited", locked: true, cause: "第1章「雨夜」" });
    expect(shown.action).toBe("解锁这个节拍（同一章里其余节拍保持锁定）");
    const { button, icon } = drawn(shown);
    expect(icon).toBe("lock");
    expect(button).toHaveAttribute("aria-pressed", "true");
    expect(button.className).not.toContain("opacity-0");
    expect(button.className).toContain("opacity-35");
    expect(button.title.split("\n")[0]).toBe("随第1章「雨夜」锁定");

    // 隔了一级（锁的是卷）：写出是哪一卷，其余的是「卷里其余的」。
    const deep = view([lock("volume", "v1")], "beat", "b2");
    expect(deep).toMatchObject({ look: "inherited", cause: "卷「第一卷」" });
    expect(deep.title.split("\n")[0]).toBe("随卷「第一卷」锁定");
    expect(deep.action).toBe("解锁这个节拍（卷「第一卷」里其余的保持锁定）");
  });

  it("部分锁定：底下有锁、自己没锁——小一圈的空心锁带个点，一直显示，悬停「有 N 项锁定」，点一下锁上它自己", () => {
    const shown = view([lock("beat", "b1"), lock("beat", "b3")], "chapter", "c1");
    expect(shown).toMatchObject({ look: "partial", locked: false, count: 2, full: false, action: "锁定这一章" });
    expect(shown.title.split("\n")[0]).toBe("有 2 项锁定");
    const { button, icon } = drawn(shown);
    expect(icon).toBe("lock-partial");
    expect(button).toHaveAttribute("aria-pressed", "false");
    expect(button.className).not.toContain("opacity-0");
    // 卷那一级数的也是作者点上的那几把（两个节拍），不是连带锁着的。
    expect(view([lock("beat", "b1"), lock("beat", "b3")], "volume", "v1")).toMatchObject({ look: "partial", count: 2 });
    // 别的章没碰。
    expect(view([lock("beat", "b1")], "chapter", "c2").look).toBe("none");
  });
});

describe("fe 定的两档", () => {
  it("底下全锁了、自己没锁：照样是部分锁定（后端不往上并，AI 还能往这一章里加），悬停多说一句", () => {
    const shown = view([lock("beat", "b1"), lock("beat", "b2"), lock("beat", "b3")], "chapter", "c1");
    expect(shown).toMatchObject({ look: "partial", locked: false, count: 3, full: true });
    expect(shown.title.split("\n")[0]).toBe("有 3 项锁定（底下全锁了，这一章本身没锁，AI 还能往里加）");
  });

  it("点了还没落定：被点的那一个照点完的样子画，别的照旧", () => {
    expect(view([], "beat", "b1", true)).toMatchObject({ look: "own", locked: true, pending: true });
    // 继承来的那一个点了：在途时画成没锁；它的兄弟等回包才变。
    expect(view([lock("chapter", "c1")], "beat", "b1", false)).toMatchObject({ look: "none", locked: false, pending: true });
    expect(view([lock("chapter", "c1")], "beat", "b2")).toMatchObject({ look: "inherited" });
  });

  it("说法跟着种类：节点、故事线", () => {
    expect(view([], "plan_node", "n1").action).toBe("锁定这个节点");
    expect(view([lock("story_line", "l1")], "plan_node", "n1").action).toBe("解锁这个节点（同一故事线里其余节点保持锁定）");
  });
});

import { fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { forgetGesture, GESTURE_WINDOW, noteOpenRequest, takeOpenRequest, watchGestures } from "./lastGesture";

/**
 * 「作者点了一下要开那一页」（单子 order-1119-layout-text D 第 2 条，`lastGesture.ts`）：入口报一声，**只在派发作者那一下的时候报的才算**；贴着点的那一个可点的东西弹。
 * 接起来以后（章树点一章弹、`act` 里程序调不弹）在 `TabsWorkbench.test.tsx`、各页的测试里。
 */
let unwatch: () => void = () => {};
beforeEach(() => {
  forgetGesture();
  unwatch = watchGestures();
});
afterEach(() => {
  unwatch();
  document.body.innerHTML = "";
});

function button(label = "第3章 青绫纸"): HTMLButtonElement {
  const row = document.createElement("button");
  row.type = "button";
  const inner = document.createElement("span");
  inner.textContent = label;
  row.append(inner);
  document.body.append(row);
  return row;
}

describe("入口报一声：只在派发作者那一下时算", () => {
  it("点下去、在点击处理里报：认领得到，贴着的是那颗按钮（点在按钮里头的字上也往上找到按钮）；认领一次就作废", () => {
    const row = button();
    row.addEventListener("click", () => noteOpenRequest());
    fireEvent.click(row.firstElementChild!);
    const asked = takeOpenRequest();
    expect(asked?.anchor).toBe(row);
    expect(asked?.rect).not.toBeNull();
    expect(takeOpenRequest()).toBeNull();
  });

  it("不在派发里报（程序里、点完以后才调）：不算", () => {
    const row = button();
    fireEvent.click(row);
    noteOpenRequest();
    expect(takeOpenRequest()).toBeNull();
    noteOpenRequest();
    expect(takeOpenRequest()).toBeNull();
  });

  it("回车 / 空格（键盘点按钮）、带修饰键的快捷键算；打字不算", () => {
    const row = button();
    let typed: ReturnType<typeof takeOpenRequest> = null;
    row.addEventListener("keydown", (event) => {
      noteOpenRequest();
      if (event.key === "a") typed = takeOpenRequest();
    });
    fireEvent.keyDown(row, { key: "Enter" });
    expect(takeOpenRequest()?.anchor).toBe(row);
    fireEvent.keyDown(row, { key: "k", metaKey: true });
    expect(takeOpenRequest()?.anchor).toBe(row);
    fireEvent.keyDown(row, { key: "a" });
    expect(typed).toBeNull();
  });

  it("报了没人认领：过了 GESTURE_WINDOW 作废", () => {
    const row = button();
    row.addEventListener("click", () => noteOpenRequest());
    fireEvent.click(row);
    expect(takeOpenRequest(performance.now() + GESTURE_WINDOW + 1)).toBeNull();
  });

  it("报了没人认领（那一下没换到哪，点的是眼前这一章那一行）：作者再点一下（这一下不报，提议卡 ↗ 进预览），认领不到上一下那一声", () => {
    const row = button();
    row.addEventListener("click", () => noteOpenRequest());
    const preview = button("在正文里看这一处");
    fireEvent.click(row);
    fireEvent.click(preview);
    expect(takeOpenRequest()).toBeNull();
    // 再点一下报的那一声照旧认领得到、贴着的是这一下点的那一个。
    fireEvent.click(row);
    expect(takeOpenRequest()?.anchor).toBe(row);
  });

  it("报了没人认领：到下一个任务作废，不留给后面程序里换的那一处（live 落点……）", async () => {
    const row = button();
    row.addEventListener("click", () => noteOpenRequest());
    fireEvent.click(row);
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    expect(takeOpenRequest()).toBeNull();
  });

  it("有人 stopPropagation（冒不上来清不掉）：下一个任务也清掉，不一直把后面程序里的调用算成作者点的", async () => {
    const row = button();
    row.addEventListener("click", (event) => event.stopPropagation());
    fireEvent.click(row);
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    noteOpenRequest();
    expect(takeOpenRequest()).toBeNull();
  });

  it("没装上（不在标签页那一层里）：报了也不算", () => {
    unwatch();
    const row = button();
    row.addEventListener("click", () => noteOpenRequest());
    fireEvent.click(row);
    expect(takeOpenRequest()).toBeNull();
    unwatch = watchGestures();
  });
});

import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { STORY_LINE_MIN_WIDTH, STORY_LINE_SIDE_BY_SIDE_WIDTH } from "./paneFit";
import { VariantA } from "./VariantA";

/**
 * 「这一块」按自己的宽度排（`paneFit.ts`）。真的排成什么样只有真浏览器量得出（`e2e/narrow-plan-views.spec.ts`）；这里只钉一件 jsdom
 * 看得见的事：**换摆法的那个宽度写在类名里**（Tailwind 的类名得是字面量，写不成变量），它要和那个具名常量是同一个数——两边各改各的，
 * 报告里写的数和屏幕上换摆法的地方就分家了。
 */
describe("故事线主列 + 详情并排的门槛", () => {
  it("类名里写的就是那个具名常量；那一块自己是容器，换摆法的是它里面那一层", () => {
    render(
      <SessionProvider work={work} initialSurface="plan">
        <VariantA />
      </SessionProvider>,
    );
    const pane = document.querySelector<HTMLElement>('[data-pane-fit="故事线"]')!;
    expect(pane.className.split(/\s+/)).toContain("@container");
    const layout = pane.firstElementChild as HTMLElement;
    expect(layout.className.split(/\s+/)).toContain(`@min-[${STORY_LINE_SIDE_BY_SIDE_WIDTH}px]:grid`);
    // 并排的门槛比「再窄就没法用」宽：两者之间是上下排的那一段。
    expect(STORY_LINE_SIDE_BY_SIDE_WIDTH).toBeGreaterThan(STORY_LINE_MIN_WIDTH);
  });
});

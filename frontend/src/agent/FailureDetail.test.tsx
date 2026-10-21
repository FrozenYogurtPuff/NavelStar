import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { FailureDetail } from "./FailureDetail";

/** 失败的原文收在「详情」里（作者 10-21「出错说人话」）：平时收着，点开才看得到；没有原文就不出这一格。 */
describe("FailureDetail", () => {
  it("没有原文什么都不画", () => {
    const { container } = render(<FailureDetail detail={null} />);
    expect(container.innerHTML).toBe("");
  });

  it("有原文：收在「详情」里，平时收着（点开那一下在真浏览器里点：e2e/friendly-errors.spec.ts）", () => {
    const { container } = render(<FailureDetail detail="error=UnexpectedModelBehavior detail=Streamed response ended" />);
    const details = container.querySelector("details[data-failure-detail]") as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.querySelector("summary")?.textContent).toBe("详情");
    expect(details.querySelector("pre")?.textContent).toBe("error=UnexpectedModelBehavior detail=Streamed response ended");
  });
});

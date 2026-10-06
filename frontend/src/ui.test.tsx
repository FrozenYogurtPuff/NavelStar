import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import {
  CARET_DOWN,
  CARET_RIGHT,
  CARET_UP,
  Caret,
  DrawerCaret,
  Glyph,
  Meter,
  Tag,
  TinyButton,
} from "./ui";

describe("Glyph", () => {
  it("is hidden from assistive technology", () => {
    const { container } = render(<Glyph name="clock" />);
    expect(container.firstChild).toHaveAttribute("aria-hidden", "true");
  });

  it("renders a neutral placeholder for an unknown name", () => {
    const { container } = render(<Glyph name="not-a-glyph" />);
    expect(container.textContent).toBe("·");
  });

  /*
   * 撤销 / 重做是画的一对（作者 10-07：「所有undo和redo的tool icon换个比例正常一点的」，~~字符 ↶ ↷~~）。重做是撤销**翻过来**画的同一条
   * 路径——两颗永远一样大、一样粗；`1em` 见方跟着字号，颜色跟着字色。
   */
  it("undo / redo are one drawn pair: same path, redo mirrored, 1em, currentColor — no ↶ ↷", () => {
    const undo = render(<Glyph name="undo" />).container;
    const redo = render(<Glyph name="redo" />).container;
    const undoSvg = undo.querySelector('svg[data-icon="undo"]');
    const redoSvg = redo.querySelector('svg[data-icon="redo"]');
    expect(undoSvg).not.toBeNull();
    expect(redoSvg).not.toBeNull();
    for (const svg of [undoSvg!, redoSvg!]) {
      expect(svg.getAttribute("class")).toContain("h-[1em]");
      expect(svg.getAttribute("class")).toContain("w-[1em]");
      expect(svg.getAttribute("stroke")).toBe("currentColor");
    }
    const paths = (svg: Element) => [...svg.querySelectorAll("path")].map((one) => one.getAttribute("d"));
    expect(paths(redoSvg!)).toEqual(paths(undoSvg!));
    expect(redoSvg!.querySelector("g")?.getAttribute("transform")).toBe("matrix(-1 0 0 1 16 0)");
    expect(`${undo.textContent}${redo.textContent}`).not.toMatch(/[↶↷]/);
  });
});

describe("Tag", () => {
  it("renders its children", () => {
    render(<Tag tone="accent">青绫抵司</Tag>);
    expect(screen.getByText("青绫抵司")).toBeInTheDocument();
  });
});

describe("TinyButton", () => {
  it("defaults to type=button so it never submits a form", () => {
    render(<TinyButton>预览差异</TinyButton>);
    expect(screen.getByRole("button", { name: "预览差异" })).toHaveAttribute(
      "type",
      "button",
    );
  });

  it("forwards click handlers", () => {
    const onClick = vi.fn();
    render(<TinyButton onClick={onClick}>再要一版</TinyButton>);
    screen.getByRole("button", { name: "再要一版" }).click();
    expect(onClick).toHaveBeenCalledOnce();
  });
});

describe("Meter", () => {
  it("clamps values into the 0–100 range", () => {
    const { container: low } = render(<Meter value={-20} />);
    expect((low.firstChild?.firstChild as HTMLElement).style.width).toBe("0%");

    const { container: high } = render(<Meter value={140} />);
    expect((high.firstChild?.firstChild as HTMLElement).style.width).toBe(
      "100%",
    );
  });
});

/**
 * 折叠标记从 ▼/► 两个字符改成画出来的实心三角。造型要和原来一样，所以几何对不对
 * 是拿截图比的，不是这里能断的；这几条守的是别的东西：没有退回字符、没有变成
 * 描边、两个状态确实是两条不同的路径。
 */
describe("Caret", () => {
  const drawn = (open: boolean) => {
    const { container } = render(<Caret open={open} />);
    return container;
  };

  it("draws the mark instead of spelling it with a character", () => {
    const box = drawn(true);

    expect(box.textContent).not.toMatch(/[▼►]/);
    // 「不含 ▼」把整个标记删掉也满足，所以还要它真在那儿。
    expect(box.querySelector("svg")).not.toBeNull();
  });

  it("keeps its ink: filled, not stroked like the chevron family", () => {
    const svg = drawn(true).querySelector("svg")!;

    expect(svg.getAttribute("fill")).toBe("currentColor");
    expect(svg.getAttribute("stroke")).toBeNull();
  });

  it("points down when open", () => {
    expect(drawn(true).querySelector("path")?.getAttribute("d")).toBe(CARET_DOWN);
  });

  it("points right when closed, from a second path rather than a rotation", () => {
    const shut = drawn(false);

    expect(shut.querySelector("path")?.getAttribute("d")).toBe(CARET_RIGHT);
    expect(shut.querySelector("svg")?.getAttribute("class")).not.toContain("rotate");
  });

  it("scales with the font size, so the 13px caller still gets 13px", () => {
    expect(drawn(true).querySelector("svg")).toHaveClass("h-[1em]", "w-[1em]");
  });
});

/**
 * 摊开 / 收回一整块的那一颗（「上下文」卡）。作者 2026-09-17：「上下文·X项旁边的展开按钮改成向下的
 * 箭头，收回改成向上的箭头，现在有点看不懂」。
 */
describe("DrawerCaret", () => {
  const drawn = (open: boolean) => render(<DrawerCaret open={open} />).container;

  it("收着朝下、摊开朝上——按朝向那一格和路径判，两个状态各一条路径", () => {
    const shut = drawn(false);
    expect(shut.querySelector("[data-caret-points]")).toHaveAttribute("data-caret-points", "down");
    expect(shut.querySelector("path")?.getAttribute("d")).toBe(CARET_DOWN);

    const open = drawn(true);
    expect(open.querySelector("[data-caret-points]")).toHaveAttribute("data-caret-points", "up");
    expect(open.querySelector("path")?.getAttribute("d")).toBe(CARET_UP);
    // 朝上是自己的一条路径，不是朝下那条转过去。
    expect(open.querySelector("svg")?.getAttribute("class")).not.toContain("rotate");
    expect(CARET_UP).not.toBe(CARET_DOWN);
  });

  it("和 Caret 同一族：画出来的、实心、1em，不带自己的字号（那一格要 11px）", () => {
    const box = drawn(false);
    expect(box.textContent).toBe("");
    const svg = box.querySelector("svg");
    expect(svg?.getAttribute("fill")).toBe("currentColor");
    expect(svg).toHaveClass("h-[1em]", "w-[1em]");
    expect(box.querySelector("[data-caret]")?.getAttribute("class")).not.toMatch(/text-\[\d+px\]/);
  });
});

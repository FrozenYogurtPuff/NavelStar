import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { Glyph, Meter, ScrollXPane, Tag, TinyButton } from "./ui";

describe("Glyph", () => {
  it("is hidden from assistive technology", () => {
    const { container } = render(<Glyph name="clock" />);
    expect(container.firstChild).toHaveAttribute("aria-hidden", "true");
  });

  it("renders a neutral placeholder for an unknown name", () => {
    const { container } = render(<Glyph name="not-a-glyph" />);
    expect(container.textContent).toBe("·");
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

describe("ScrollXPane", () => {
  function pane(contentWidth: number, viewportWidth: number) {
    const { container } = render(
      <ScrollXPane>
        <div style={{ width: contentWidth }}>内容</div>
      </ScrollXPane>,
    );
    // The pane renders an outer flex column whose first child is the viewport.
    const viewport = container.firstElementChild!
      .firstElementChild! as HTMLElement;
    Object.defineProperty(viewport, "clientWidth", { value: viewportWidth });
    Object.defineProperty(viewport, "scrollWidth", { value: contentWidth });
    return { container, viewport };
  }

  it("stays out of the way when everything already fits", () => {
    pane(200, 400);
    expect(screen.queryByRole("scrollbar")).toBeNull();
  });

  it("shows a bar as soon as content runs past the edge", () => {
    const { viewport } = pane(1200, 400);
    fireEvent.scroll(viewport);
    expect(screen.getByRole("scrollbar", { name: "横向滚动" })).toBeInTheDocument();
  });

  it("sizes the thumb to the share of content on screen", () => {
    const { viewport } = pane(1200, 400);
    fireEvent.scroll(viewport);
    const thumb = screen.getByRole("scrollbar").firstElementChild as HTMLElement;
    expect(thumb.style.width).toBe(`${(400 / 1200) * 100}%`);
  });

  it("reports how far along the author has scrolled", () => {
    const { viewport } = pane(1200, 400);
    viewport.scrollLeft = 400;
    fireEvent.scroll(viewport);
    // 400 of a possible 800.
    expect(screen.getByRole("scrollbar")).toHaveAttribute("aria-valuenow", "50");
  });
});

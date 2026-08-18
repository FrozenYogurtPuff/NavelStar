import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { Glyph, Meter, Tag, TinyButton } from "./ui";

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


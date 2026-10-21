import { act, render, screen } from "@testing-library/react";
import { StrictMode, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFieldSizingFallback } from "./fieldSizingFallback";

/**
 * `field-sizing: content` 的兜底（`fieldSizingFallback.ts`，大纲节点标题那一格用）。jsdom 不排版：一格多宽（`clientWidth`）、字有多高
 * （`scrollHeight`，按字数和宽度算几行、一行 24）手工给；`ResizeObserver` 换成一个记着回调、手动派的。认不认看算出来的 `field-sizing`：jsdom 不认
 * 这一项（读到空串，就是不认的浏览器的样子），「认」靠把 `getComputedStyle` 那一项改成回 `content`。
 */

let width = 240;
const CHAR = 12;
const LINE = 24;
/** 不折行时一个字量出来多宽（`stubTextWidth`）：平常同 `CHAR`；网页字体后到那一条把它换掉。 */
let glyph = CHAR;

/** 手动派的 `ResizeObserver`：记着每一个还连着的观察器。 */
const observers = new Set<{ callback: ResizeObserverCallback; targets: Set<Element> }>();
class FakeResizeObserver {
  private entry: { callback: ResizeObserverCallback; targets: Set<Element> };
  constructor(callback: ResizeObserverCallback) {
    this.entry = { callback, targets: new Set() };
    observers.add(this.entry);
  }
  observe(target: Element) {
    this.entry.targets.add(target);
  }
  unobserve(target: Element) {
    this.entry.targets.delete(target);
  }
  disconnect() {
    this.entry.targets.clear();
    observers.delete(this.entry);
  }
}

/** 宽度变成 `next`，像浏览器那样给观察着它的观察器派一次。 */
function resizeTo(element: Element, next: number) {
  width = next;
  act(() => {
    for (const one of observers) {
      if (one.targets.has(element)) one.callback([{ target: element } as ResizeObserverEntry], one as unknown as ResizeObserver);
    }
  });
}

beforeEach(() => {
  width = 240;
  glyph = CHAR;
  observers.clear();
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  Object.defineProperty(HTMLTextAreaElement.prototype, "clientWidth", { configurable: true, get: () => width });
  Object.defineProperty(HTMLTextAreaElement.prototype, "scrollHeight", {
    configurable: true,
    get(this: HTMLTextAreaElement) {
      return Math.max(1, Math.ceil((this.value.length * CHAR) / width)) * LINE;
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(HTMLTextAreaElement.prototype, "clientWidth");
  Reflect.deleteProperty(HTMLTextAreaElement.prototype, "scrollHeight");
  Reflect.deleteProperty(HTMLTextAreaElement.prototype, "scrollWidth");
  Reflect.deleteProperty(document, "fonts");
});

function Title({ value, width = false }: { value: string; width?: boolean }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useFieldSizingFallback(ref, value, { width });
  return <textarea aria-label="标题" ref={ref} rows={1} value={value} placeholder="新节点" readOnly />;
}

/** 「认 field-sizing」：算出来那一项回 `content`。 */
function sizesToContentEverywhere() {
  const real = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => {
    const style = real(element, pseudo);
    return new Proxy(style, {
      get: (target, key) =>
        key === "getPropertyValue"
          ? (name: string) => (name === "field-sizing" ? "content" : target.getPropertyValue(name))
          : Reflect.get(target, key, target),
    });
  });
}

/** 字不折行时多宽（`white-space: pre` 时量 `scrollWidth`）：一个字 12。平常折着行，`scrollWidth` 就是那一格的宽。 */
function stubTextWidth() {
  Object.defineProperty(HTMLTextAreaElement.prototype, "scrollWidth", {
    configurable: true,
    get(this: HTMLTextAreaElement) {
      return this.style.whiteSpace === "pre" ? this.value.length * glyph : width;
    },
  });
}

const field = () => screen.getByRole("textbox", { name: "标题" }) as HTMLTextAreaElement;

describe("field-sizing 的兜底", () => {
  it("认 field-sizing（算出来是 content）：一笔高度都不写，也不挂观察器；要跟着字写宽的那一种也一笔宽都不写", () => {
    sizesToContentEverywhere();
    stubTextWidth();
    const { rerender } = render(<Title value={"长".repeat(60)} />);
    expect(field().style.height).toBe("");
    rerender(<Title value={"长".repeat(90)} />);
    expect(field().style.height).toBe("");
    expect(observers.size).toBe(0);
    const wide = render(<Title value="当众揭穿" width />);
    expect(wide.container.querySelector("textarea")!.getAttribute("style")).toBeNull();
  });

  it("宽也跟着字（`width`，大纲节点标题，作者 10-21「标题先占满第一行」）：不认时先写宽（不折行的字宽 + 光标那 2px），再按新的宽写高；字变了重写；空的按占位字给 em", () => {
    stubTextWidth();
    const { rerender } = render(<Title value="当众揭穿" width />);
    // 4 字 × 12 + 光标 2：一行。量的时候临时挂的 `white-space: pre` 还原了。
    expect(field().style.width).toBe(`${4 * CHAR + 2}px`);
    expect(field().style.whiteSpace).toBe("");
    expect(field().style.height).toBe(`${LINE}px`);
    rerender(<Title value={"长".repeat(10)} width />);
    expect(field().style.width).toBe(`${10 * CHAR + 2}px`);
    // 空的：量不到占位字（Firefox 109 量出来是 0），「新节点」三个字给三个 em。
    rerender(<Title value="" width />);
    expect(field().style.width).toBe("calc(3em + 2px)");
    // 不要宽的那一种（默认）：只写高。
    render(<Title value="当众揭穿" />);
    expect(screen.getAllByRole("textbox", { name: "标题" })[1].style.width).toBe("");
  });

  it("网页字体后到（`document.fonts` 派 `loadingdone`）：字和宽度都没变，照样按新字体重写宽；卸掉之后不再写", () => {
    /*
      10-21 Firefox 109 量到：头一次按后备字体量（书名号在那里一个字宽，Noto Sans SC 里半个），框比字宽出 16px；字、宽度都没变，
      上面两路（字变了、`ResizeObserver`）都不会重写。
    */
    const fonts = new EventTarget();
    Object.defineProperty(document, "fonts", { configurable: true, value: fonts });
    stubTextWidth();
    const { unmount } = render(<Title value="当众揭穿" width />);
    expect(field().style.width).toBe(`${4 * CHAR + 2}px`);
    glyph = 10;
    act(() => {
      fonts.dispatchEvent(new Event("loadingdone"));
    });
    expect(field().style.width).toBe(`${4 * 10 + 2}px`);
    const gone = field();
    unmount();
    glyph = 14;
    fonts.dispatchEvent(new Event("loadingdone"));
    expect(gone.style.width).toBe(`${4 * 10 + 2}px`);
  });

  it("框带边框（`border-box`）：写的高是字高再加上下两道边框，不比字矮（设定卡标题那一格带 1px 透明边框，10-21 e2e 量到矮 2px、最后一行被切）", () => {
    function Bordered({ value }: { value: string }) {
      const ref = useRef<HTMLTextAreaElement>(null);
      useFieldSizingFallback(ref, value);
      return (
        <textarea
          aria-label="标题"
          ref={ref}
          rows={1}
          value={value}
          readOnly
          style={{ boxSizing: "border-box", borderTop: "1px solid", borderBottom: "1px solid" }}
        />
      );
    }
    render(<Bordered value={"长".repeat(60)} />);
    // 60 字 × 12 = 720，宽 240：三行字高，再加上下两道 1px。
    expect(field().style.height).toBe(`${3 * LINE + 2}px`);
  });

  it("宽也跟着字：没排版（`scrollHeight` 为 0，藏着）就一笔都不写", () => {
    stubTextWidth();
    Object.defineProperty(HTMLTextAreaElement.prototype, "scrollHeight", { configurable: true, get: () => 0 });
    render(<Title value="当众揭穿" width />);
    expect(field().style.width).toBe("");
    expect(field().style.height).toBe("");
  });

  it("不认：挂上就按字高写高度；字变了重写；那一格变窄（观察器派一次）重写；宽度没变的那一次不写", () => {
    const { rerender } = render(<Title value={"长".repeat(60)} />);
    // 60 字 × 12 = 720，宽 240：三行。
    expect(field().style.height).toBe(`${3 * LINE}px`);
    rerender(<Title value={"长".repeat(90)} />);
    expect(field().style.height).toBe(`${5 * LINE}px`);
    resizeTo(field(), 120);
    expect(field().style.height).toBe(`${9 * LINE}px`);
    field().style.height = "1px";
    resizeTo(field(), 120);
    expect(field().style.height).toBe("1px");
  });

  it("StrictMode 下照样：先卸一次再挂之后，那一格变窄照样重写（观察器没被那一下卸断）", () => {
    render(
      <StrictMode>
        <Title value={"长".repeat(60)} />
      </StrictMode>,
    );
    expect(field().style.height).toBe(`${3 * LINE}px`);
    resizeTo(field(), 120);
    expect(field().style.height).toBe(`${6 * LINE}px`);
  });
});

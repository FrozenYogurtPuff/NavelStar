import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { VariantA } from "../variants/VariantA";
import { indexStatus } from "./indexStatus.fixture";
import { organizerStatus } from "./organizerStatus.fixture";
import { SettingsModal } from "./SettingsModal";
import { focusables } from "./focusTrap";

/**
 * 只有键盘的作者能不能进得去、出得来。
 *
 * `role="dialog"` + `aria-modal="true"` 是**声明**，不是实现——读屏软件据此把背景
 * 藏起来，浏览器对键盘焦点一个字都不管。所以这四条全是自己写的行为，四条都得有人
 * 盯着：Esc 关闭、打开时焦点搬进来、关闭时还给开框的那个控件、Tab 出不去。
 *
 * **jsdom 不实现原生 Tab 移动**，所以最后一条问的是「按下 Tab 之后焦点在哪」，
 * 而不是模拟一串真实按键。顺序本身在 `focusTrap.test.ts` 里钉。
 */

/** 一个档案，加上后端摊平出来的那张 `models` 表。这个文件问的是焦点，不是模型。 */
const STORED = {
  models: [
    {
      qualified: "profile-1:gpt-4o-mini",
      profileId: "profile-1",
      providerName: "OpenAI 正式",
      model: "gpt-4o-mini",
    },
  ],
  model: "profile-1:gpt-4o-mini",
  modelStatus: { usable: true, reason: null },
  embeddingModel: null,
  embeddingModelStatus: { usable: false, reason: "这本书还没有选择嵌入模型" },
  organizerModel: null,
  organizerReasoningEffort: null,
  organizerModelStatus: { usable: false, reason: "还没指定索引模型" },
  reasoningEffort: "medium",
  configPath: "/Users/an/.config/navelstar/settings.json",
  profiles: [
    {
      id: "profile-1",
      name: "OpenAI 正式",
      baseUrl: "https://api.example.com/v1",
      apiKey: { configured: true, hint: "…cdef" },
      enabledModels: ["gpt-4o-mini"],
      availableModels: ["gpt-4o-mini", "gpt-4o"],
      keyless: false,
      enabled: true,
      protocol: "openai",
    },
  ],
};

function stubBackend(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/settings/model")) {
        return new Response(JSON.stringify(STORED), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      // 「模型」那一类最下面那一段挂上去就读一次索引状态。
      if (url.endsWith("/search/index")) {
        return new Response(JSON.stringify(indexStatus()), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      // 再往下「索引层」那一节挂上去就读一次索引进度（之后每 5 秒一次，开着才问）。
      if (url.endsWith("/organizer/status")) {
        return new Response(JSON.stringify(organizerStatus()), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`没有预料到的请求：${url}`);
    }),
  );
}

/** 按键打在当前焦点上，靠冒泡走到 `document` —— 和真键盘同一条路。 */
function press(key: string, shiftKey = false): void {
  fireEvent.keyDown(document.activeElement ?? document.body, { key, shiftKey });
}

/** 光把框渲染出来，不经过作品菜单。 */
async function mountModal(onClose = vi.fn()) {
  render(<SettingsModal onClose={onClose} />);
  const dialog = await screen.findByRole("dialog", { name: "项目设置" });
  // 设置读回来了：档案那一行出现。（2026-10-04 起谁都没选时没有 Base URL 那一格，不能再拿它当信号。）
  await screen.findByRole("radio", { name: "OpenAI 正式" });
  return { dialog, onClose };
}

/** 走真实的那条路：作品菜单 → 「项目设置」。返回的 `trigger` 就是被点的那个按钮。 */
async function openFromWorkMenu() {
  render(
    <SessionProvider work={work}>
      <VariantA />
    </SessionProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "作品菜单" }));
  const trigger = screen.getByRole("button", { name: "项目设置" });
  fireEvent.click(trigger);
  const dialog = await screen.findByRole("dialog", { name: "项目设置" });
  // 设置读回来了：档案那一行出现。（2026-10-04 起谁都没选时没有 Base URL 那一格，不能再拿它当信号。）
  await screen.findByRole("radio", { name: "OpenAI 正式" });
  return { trigger, dialog };
}

describe("模态框的键盘出入口", () => {
  it("Esc 关闭 —— 焦点在框里、在框外都算", async () => {
    stubBackend();
    const { onClose } = await mountModal();

    press("Escape");
    expect(onClose).toHaveBeenCalledTimes(1);

    // 监听器挂在 `document` 上而不是对话框上，为的就是这一种：焦点已经不在框里了
    // （点过遮罩、或者从别的窗口切回来），而那正是最需要一条退路的时刻。
    (document.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);
    press("Escape");
    expect(onClose).toHaveBeenCalledTimes(2);

    // 别的键不关。Esc 之外还关，作者敲 Base URL 的时候框会自己消失。
    press("Enter");
    press("a");
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("打开时焦点搬进对话框，落在第一个可聚焦控件上", async () => {
    stubBackend();
    const { dialog } = await mountModal();

    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).toBe(focusables(dialog)[0]);
    // 不搬，只有键盘的作者按下第一次 Tab 是从整页第一个控件重新开始的——他要一路
    // Tab 到框里才能填第一个字。
    expect(document.activeElement).toHaveAccessibleName("关闭项目设置");
  });

  it("关闭时焦点回到打开它的那个按钮", async () => {
    stubBackend();
    const { trigger, dialog } = await openFromWorkMenu();

    // 先钉住「焦点确实离开过它」——否则「回到它」是白送的。
    expect(document.activeElement).not.toBe(trigger);
    expect(dialog.contains(document.activeElement)).toBe(true);

    press("Escape");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "项目设置" })).toBeNull(),
    );

    // 断言的是**那一个按钮**，不是「有某个元素被聚焦了」：焦点掉回 `<body>` 时
    // 也有一个「被聚焦的元素」，而那正是要防的情况。
    expect(document.activeElement).toBe(trigger);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "项目设置" }));
  });

  it("Tab 绕回对话框内部，走不到框外的控件上", async () => {
    stubBackend();
    const { dialog } = await openFromWorkMenu();

    const outside = screen.getByRole("button", { name: "作品菜单" });
    expect(dialog.contains(outside)).toBe(false);

    const inside = focusables(dialog);
    expect(inside.length).toBeGreaterThan(1);
    const first = inside[0];
    const last = inside[inside.length - 1];

    // 正向：停在最后一个再按 Tab，绕回第一个，而不是继续往框外面走。
    last.focus();
    press("Tab");
    expect(document.activeElement).toBe(first);
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(outside);

    // 反向：停在第一个再 shift+Tab，跳到最后一个。
    press("Tab", true);
    expect(document.activeElement).toBe(last);

    // 焦点已经跑到框外了（点了遮罩，或者上一次渲染把当时聚焦的控件换掉了）——
    // 下一次 Tab 把它拉回框里，而不是让它从框外面继续往下走。
    outside.focus();
    expect(dialog.contains(document.activeElement)).toBe(false);
    press("Tab");
    expect(document.activeElement).toBe(first);
    expect(dialog.contains(document.activeElement)).toBe(true);
  });
});

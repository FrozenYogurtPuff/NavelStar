import { act, fireEvent, screen, within } from "@testing-library/react";

/**
 * 挂上整台工作台以后，在右组协作主页上点「＋ 新对话」，开一个新对话标签（还没建的那一条），并核右组当前标签真的成了「新对话」。
 *
 * 为什么要这一下：作者 11-16「回到主页就收掉」（order-tabs2-fixups ②A）——协作主页不是哪一条对话，live 不跟它：提议条、审阅胶囊、预览、点改动定位侧栏那张卡都只在看得见的
 * **对话**标签上。新书缺省右组是协作主页，那几份直接往会话上喂提议、问胶囊的测试（~~主页那一份就是 live 的~~）得先有一个对话标签看得见。新对话标签手上那一枚草稿同从前主页那一枚
 * 一样写到会话上。目录那一片在有的夹具里还藏着（读回来之前），按钮照样点得到（`hidden: true`），点完核标签。只给测试用。
 */
export function openConversationTab(): void {
  const sidebar = screen.getByRole("complementary", { name: "统一侧边栏" });
  const button = within(sidebar).getAllByRole("button", { name: /新对话/, hidden: true })[0];
  act(() => {
    fireEvent.click(button);
  });
  const selected = document.querySelector('[data-tab-group="right"] [role="tab"][aria-selected="true"]');
  if (selected?.getAttribute("aria-label") !== "新对话") throw new Error(`右组没换成新对话标签（是「${selected?.getAttribute("aria-label") ?? "空"}」）`);
}

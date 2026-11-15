import { act, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { work as sampleWork } from "../fixture";
import { PageMemoryProvider } from "../pageMemory";
import { SessionProvider, useSession, type Session } from "../session";
import type { Work } from "../types";
import type { SettingsCategoryId, SettingsLanding } from "./panel";
import { SettingsPage } from "./SettingsPage";

/**
 * 单元测试里挂书里的设置页（作者 11-15 起书里的设置是图标栏「设置」那一页）。~~`render(<SettingsModal />)`（缺省 `scope="work"`，框叫「项目设置」）~~——
 * 书里那个框删了（CONTROL 11-15），原来拿它测各类面板的那几份测试改挂这一页：会话 + 这本书的记忆 + 设置页，照 `session.openSettingsAt` 换到设置页、落到那一类。
 *
 * - `nav()`：列表栏里「设置分类」那一列（原来框左边那一列）。
 * - `main()`：中间那一块（`[data-settings-page]`，原来框右边那一半）。
 * - `session()`：再要落一次（`openSettingsAt`）、或者离开设置页（`closeSettings`）时用。
 * - `wrap`：设置页外面要再包一层（例：`ParagraphLinkContext`，段号跳正文那一层）时给。
 */
export function renderSettingsPage(
  options: { category?: SettingsCategoryId; landing?: SettingsLanding; work?: Work; wrap?: (page: ReactNode) => ReactNode } = {},
) {
  let session: Session | null = null;
  function Harness() {
    session = useSession();
    return session.page === "settings" ? <SettingsPage /> : null;
  }
  const view = render(
    <SessionProvider work={options.work ?? sampleWork}>
      <PageMemoryProvider>
        {options.wrap === undefined ? <Harness /> : options.wrap(<Harness />)}
      </PageMemoryProvider>
    </SessionProvider>,
  );
  act(() => session!.openSettingsAt(options.category ?? "model", options.landing));
  return {
    ...view,
    session: (): Session => {
      if (session === null) throw new Error("会话还没挂上");
      return session;
    },
    nav: (): HTMLElement => screen.getByRole("navigation", { name: "设置分类" }),
    main: (): HTMLElement => {
      const found = document.querySelector<HTMLElement>("[data-settings-page]");
      if (found === null) throw new Error("不在设置页上");
      return found;
    },
  };
}

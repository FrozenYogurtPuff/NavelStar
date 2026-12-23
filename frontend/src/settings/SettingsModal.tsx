import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Glyph } from "../ui";
import { focusables, trapTarget } from "./focusTrap";
import { LAYER } from "../layers";
import { AppearancePanel } from "./AppearancePanel";
import { TypographySettingsPanel } from "./TypographySettingsPanel";
import { AboutPanel } from "./AboutPanel";
import { DeveloperPanel } from "./DeveloperPanel";
import { ShortcutsPanel } from "./ShortcutsPanel";
import { UsagePanel } from "./UsagePanel";
import { ModelPanel } from "./ModelPanel";
import { PersonaPanel } from "./PersonaPanel";
import { SkillsPanel } from "./SkillsPanel";
import { BackupRootPanel } from "./BackupRootPanel";
import { WorksRootPanel } from "./WorksRootPanel";
import { ConnectPanel } from "./ConnectPanel";
import { categoriesFor, GENERAL_SETTINGS_TITLE, type SettingsCategoryId } from "./panel";

/**
 * 书架上的「设置」框：左分类、右面板，只有通用那几类（模型、技能、智能体人设、作品文件夹）。~~「项目设置」模态框（书里面开的那一支，`scope="work"`）~~——
 * 作者 11-15「设置也做成全局页面吧」：书里的设置是图标栏「设置」那一页（`SettingsPage`），这个框只剩书架上那一处开（`WorkHome`）；书里那一支（框叫「项目设置」、
 * 有写作守则那一类、落到「上下文窗口设置」那一节）连同 `SETTINGS_TITLE` 删了（CONTROL 11-15），那几样本事守在设置页上（HISTPAGE 报告补记）。
 *
 * 两件形状上的事：
 *
 * - **`createPortal` 在组件内部。** ~~有两个地方要开这个框（作品菜单里那一项，和对话停用时那句「去设置里配」）~~——现在只剩书架上那一处，
 *   portal 照旧留在这里：调用方只写 `<SettingsModal … />`。
 * - **左侧由 `SETTINGS_CATEGORIES` 驱动。** 第一版只有「模型」一项，看起来像是
 *   多余的一层；但一个分类的加法必须是往数组里加一条，不是往 JSX 里再嵌一层
 *   if（design 8.7）。**没有灰掉的占位**：点不开的分类在作者眼里不是「以后会
 *   有」，是「这里坏了」。
 *
 * 以及键盘这一半。`role="dialog"` + `aria-modal="true"` 是**声明**：读屏软件据此
 * 把背景藏起来，浏览器对键盘焦点一个字都不管。所以下面四件全都是自己写的，
 * 一件都不能靠属性白送：Esc 关闭、打开时把焦点搬进来、关闭时还回去、Tab 出不去。
 * 少任何一件，这个框对只有键盘的作者来说都是一个进得去出不来的地方。
 */

export type SettingsModalProps = {
  /** 打开时先落在哪一类（书架上那颗落在「作品文件夹」）。 */
  initialCategory?: SettingsCategoryId;
  /*
    ~~`scope`（缺省 `"work"`：在一本书里面，框叫「项目设置」）~~、~~`landing`（落到「上下文窗口设置」那一节）~~——书里那一支删了（作者 11-15 起书里是设置页），
    这个框只在书架上开：框叫「设置」，跟某一本书绑定的那几样不画（写作守则那一类、`ModelPanel` 里这本书的索引进度）。
  */
  /**
   * 从书架上「未设置备份文件夹。…」那一句后面的「设置」开的（SHELFSEARCHBOLD 第 1 条）：「作品文件夹」那一页上，「备份文件夹」那一格滚进眼前、
   * 光标放进它的路径框（`BackupRootPanel` 的 `land`）。右上角那颗「设置」开的不落（缺省 `false`，照旧停在最上面）。
   */
  landOnBackupRoot?: boolean;
  onClose: () => void;
};

export function SettingsModal({ initialCategory = "model", landOnBackupRoot = false, onClose }: SettingsModalProps) {
  const title = GENERAL_SETTINGS_TITLE;
  /*
    左边那一列照书架那一份挑（写作守则那一栏跟着书走，书架上没有打开的书）。判断在 `panel.ts` 里，不在这儿：同下面那条「加一类是加一行数据」，
    「哪几类算数」也是数据上的事。
  */
  const categories = categoriesFor("home");
  const [active, setActive] = useState<SettingsCategoryId>(initialCategory);
  const dialogRef = useRef<HTMLDivElement>(null);

  /*
    打开时焦点搬进来，关闭时**原样**还给开框的那个控件。

    还回去这一半才是难的那一半：不还，焦点就掉回 `<body>`，只有键盘的作者按下一次
    Tab 会从整页的第一个控件重新开始——他刚才在作品菜单里的位置没了。所以这里记的
    是**开框那一瞬间的 `document.activeElement`**，不是「随便找个能聚焦的」。

    `isConnected` 那一道：开框的控件有可能在框开着的时候被卸载掉（菜单收起、页面
    切走）。往一个已经脱离文档的节点上 `focus()` 是无声的空操作，焦点会停在
    `<body>` 上——判一次比让它悄悄失效强。
  */
  useEffect(() => {
    const opener = document.activeElement;
    const dialog = dialogRef.current;
    // 第一个可聚焦控件；真没有就退到对话框容器自己（它带 `tabIndex={-1}`）。
    if (dialog !== null) (focusables(dialog)[0] ?? dialog).focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  /* ~~落到那一节（`landing`）~~：书里「前往设置」那一支的事，搬到设置页（`SettingsPage`）。 */

  /*
    Esc 与 Tab。**挂在 `document` 上，不是挂在对话框上**：焦点有可能不在对话框里
    （作者点了遮罩，或者上一次渲染把当时聚焦的控件换掉了），而那正是最需要 Esc
    和「把焦点拉回来」的时刻——挂在对话框上的监听器在那一刻收不到任何按键。
  */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab") return;
      const dialog = dialogRef.current;
      if (dialog === null) return;
      // 每一次按键重新查一遍环：面板里的控件随状态出现和消失。
      const target = trapTarget(focusables(dialog), document.activeElement, event.shiftKey);
      // `null` ＝ 环内的普通一步，交给浏览器；只有要绕回去时才接管。
      if (target === null) return;
      event.preventDefault();
      target.focus();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return createPortal(
    <div
      className={`fixed inset-0 ${LAYER.modal} grid place-items-center bg-(color:--c-172c2a)/35 p-6 backdrop-blur-[2px]`}
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className="relative flex max-h-full w-[640px] max-w-full flex-col overflow-hidden rounded-2xl border border-(color:--c-d8cfc4) bg-(color:--c-fffdf9) shadow-2xl outline-none"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-(color:--c-e1d8ce) px-6 py-4">
          <div className="font-serif text-[17px] font-semibold text-(color:--c-273331)">
            {title}
          </div>
          <button
            type="button"
            aria-label={`关闭${title}`}
            onClick={onClose}
            className="rounded-lg px-2 py-1 text-(color:--c-8d8277) transition hover:bg-(color:--c-f5f1eb)"
          >
            <Glyph name="close" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1">
          <nav
            aria-label="设置分类"
            className="w-36 shrink-0 border-r border-(color:--c-e1d8ce) bg-(color:--c-f7f4ef) p-2"
          >
            {categories.map((category) => (
              <button
                key={category.id}
                type="button"
                aria-current={category.id === active ? "page" : undefined}
                onClick={() => setActive(category.id)}
                className={`flex w-full items-center rounded-lg px-2.5 py-2 text-left text-[13px] transition ${
                  category.id === active
                    ? "bg-white text-(color:--c-273331) shadow-sm"
                    : "text-(color:--c-6d635a) hover:bg-(color:--c-efe9e0)"
                }`}
              >
                {category.label}
              </button>
            ))}
          </nav>

          {/* `data-settings-scroll`：会滚的就是这一栏（「备份文件夹」那一格落地时只滚它，`BackupRootPanel` 的 `land`）。 */}
          <div data-settings-scroll="" className="min-w-0 flex-1 overflow-y-auto px-6 py-5">
            {active === "model" && <ModelPanel scope="home" onLeave={onClose} />}
            {/*
              和上面一行同一个形状：**右边这一半由 `active` 选，左边那一列由
              `SETTINGS_CATEGORIES` 生成。** 加一类是加一行，不是改结构（design 8.7）。
            */}
            {/* 「在 AI 工具里连接」（MCP 第一步 1b）：钥匙、地址跟着这台电脑走，书架上的设置框里也有。 */}
            {active === "connect" && <ConnectPanel />}
            {/* 备份文件夹（EXP-BATCH46 第 1 条）：和作品文件夹同一页，放在它下面；书架上的设置框里也有。 */}
            {active === "works" && (
              <>
                <WorksRootPanel />
                <BackupRootPanel land={landOnBackupRoot} />
              </>
            )}
            {/* ~~「协作」（`CollabPanel`：超时时间、跨章直接开新对话）~~：单 32 整类拿掉了（`panel.ts` 那一段）。 */}
            {/* ~~「写作守则」（`WritingRulesPanel`）~~：跟着书走，书架上没有这一类（`categoriesFor("home")` 滤掉了）；书里在设置页上。 */}
            {/*
              「技能」书架上、设置页上都画（技能跟着人走）。~~清单里写作守则那一项上的「去管理」换到左边「写作守则」那一栏~~：作者 10-11
              把写作守则从技能列表里拿掉了（在「写作守则」那一栏管），那一项和那颗按钮都不在了，这一栏也就不用分书架、书里。
            */}
            {active === "skills" && <SkillsPanel />}
            {active === "persona" && <PersonaPanel />}
            {/* 「快捷键」（FINDWRITE 第 6 节）：书架上的设置框里也有。 */}
            {active === "shortcuts" && <ShortcutsPanel />}
            {/* 「开发者」（单子 order-debug-mode 第 1 节）：书架上的设置框里也有。 */}
            {active === "developer" && <DeveloperPanel />}
            {/* 「关于」（EXP-BATCH46 第 2 条）：版本号 + 这一版的更新说明，书架上的设置框里也有。 */}
            {active === "about" && <AboutPanel />}
            {active === "usage" && <UsagePanel />}
            {active === "appearance" && <AppearancePanel />}
            {active === "typography" && <TypographySettingsPanel />}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

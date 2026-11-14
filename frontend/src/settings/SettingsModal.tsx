import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Glyph } from "../ui";
import { focusables, trapTarget } from "./focusTrap";
import { LAYER } from "../layers";
import { ModelPanel } from "./ModelPanel";
import { PersonaPanel } from "./PersonaPanel";
import { SkillsPanel } from "./SkillsPanel";
import { WorksRootPanel } from "./WorksRootPanel";
import { WritingRulesPanel } from "./WritingRulesPanel";
import {
  categoriesFor,
  GENERAL_SETTINGS_TITLE,
  SETTINGS_TITLE,
  type SettingsCategoryId,
  type SettingsLanding,
  type SettingsScope,
} from "./panel";

/**
 * 「项目设置」模态框：左分类、右面板。
 *
 * 两件形状上的事：
 *
 * - **`createPortal` 在组件内部。** 有两个地方要开这个框（作品菜单里那一项，和
 *   对话停用时那句「去设置里配」），把 portal 留给调用方就意味着这两处各写一遍
 *   `document.body`，迟早只有一处跟着改。调用方只写 `<SettingsModal … />`。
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
  /** 打开时先落在哪一类。停用态那句「去设置里配」直接落到「模型」。 */
  initialCategory?: SettingsCategoryId;
  /**
   * 从哪儿打开的。缺省 `"work"`（在一本书里面），框叫「项目设置」、每一块都在，和从前一个字不差。作品选择
   * 主页传 `"home"`：框叫「设置」，跟某一本书绑定的那一节不画（见 `ModelPanel`）。
   */
  scope?: SettingsScope;
  /**
   * 打开以后落到哪一节（`panel.ts` 的 `SettingsLanding`）：「上下文窗口设置」要先点开那一档（`ModelPanel` 的 `initialProfileId`），那一节画出来以后滚到它。
   * 只在打开的那一下用；作者之后自己换分类、换档照常。
   */
  landing?: SettingsLanding;
  onClose: () => void;
};

/** 每一节在面板里认哪一个元素。 */
export const LANDING_TARGET: Readonly<Record<SettingsLanding["section"], string>> = {
  "context-windows": "[data-context-windows]",
};
/** 那一节等多久还没画出来就不等了（设置要从后端读回来）。 */
export const LANDING_WAIT_MS = 10_000;

export function SettingsModal({ initialCategory = "model", scope = "work", landing, onClose }: SettingsModalProps) {
  const title = scope === "home" ? GENERAL_SETTINGS_TITLE : SETTINGS_TITLE;
  /*
    左边那一列**按 scope 挑过**（写作守则那一栏跟着书走，主页上没有打开的书）。判断在
    `panel.ts` 里，不在这儿：同下面那条「加一类是加一行数据」，「哪几类算数」也是数据上的事。
  */
  const categories = categoriesFor(scope);
  const [active, setActive] = useState<SettingsCategoryId>(initialCategory);
  /** 落到哪一档（`landing.profileId`）：作者自己点过左边任何一类就不再带（换回「模型」照旧谁都不选）。 */
  const [landingProfile, setLandingProfile] = useState<string | null>(landing?.profileId ?? null);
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

  /*
    落到那一节（`landing`）：那一节要等设置读回来、那一档点开才画，所以先看一眼、没有就盯着框里的变化，画出来那一下滚过去（只滚一次），等满
    `LANDING_WAIT_MS` 不等了。~~挂上时找一次~~：那一刻多半还没读回来，找不到就再也不找了。
  */
  const landingSection = landing?.section;
  useEffect(() => {
    if (landingSection === undefined) return;
    const dialog = dialogRef.current;
    if (dialog === null) return;
    const land = (): boolean => {
      const target = dialog.querySelector<HTMLElement>(LANDING_TARGET[landingSection]);
      if (target === null) return false;
      target.scrollIntoView?.({ block: "start" });
      target.setAttribute("data-settings-landed", "");
      return true;
    };
    if (land()) return;
    const observer = new MutationObserver(() => {
      if (land()) observer.disconnect();
    });
    observer.observe(dialog, { childList: true, subtree: true });
    const giveUp = setTimeout(() => observer.disconnect(), LANDING_WAIT_MS);
    return () => {
      observer.disconnect();
      clearTimeout(giveUp);
    };
  }, [landingSection]);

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
      className={`fixed inset-0 ${LAYER.modal} grid place-items-center bg-[#172c2a]/35 p-6 backdrop-blur-[2px]`}
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className="relative flex max-h-full w-[640px] max-w-full flex-col overflow-hidden rounded-2xl border border-[#d8cfc4] bg-[#fffdf9] shadow-2xl outline-none"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-[#e1d8ce] px-6 py-4">
          <div className="font-serif text-[17px] font-semibold text-[#273331]">
            {title}
          </div>
          <button
            type="button"
            aria-label={`关闭${title}`}
            onClick={onClose}
            className="rounded-lg px-2 py-1 text-[#8d8277] transition hover:bg-[#f5f1eb]"
          >
            <Glyph name="close" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1">
          <nav
            aria-label="设置分类"
            className="w-36 shrink-0 border-r border-[#e1d8ce] bg-[#f7f4ef] p-2"
          >
            {categories.map((category) => (
              <button
                key={category.id}
                type="button"
                aria-current={category.id === active ? "page" : undefined}
                onClick={() => {
                  setActive(category.id);
                  setLandingProfile(null);
                }}
                className={`flex w-full items-center rounded-lg px-2.5 py-2 text-left text-[13px] transition ${
                  category.id === active
                    ? "bg-white text-[#273331] shadow-sm"
                    : "text-[#6d635a] hover:bg-[#efe9e0]"
                }`}
              >
                {category.label}
              </button>
            ))}
          </nav>

          <div className="min-w-0 flex-1 overflow-y-auto px-6 py-5">
            {active === "model" && <ModelPanel scope={scope} onLeave={onClose} initialProfileId={landingProfile} />}
            {/*
              和上面一行同一个形状：**右边这一半由 `active` 选，左边那一列由
              `SETTINGS_CATEGORIES` 生成。** 加一类是加一行，不是改结构（design 8.7）。
            */}
            {active === "works" && <WorksRootPanel />}
            {/* ~~「协作」（`CollabPanel`：超时时间、跨章直接开新对话）~~：单 32 整类拿掉了（`panel.ts` 那一段）。 */}
            {/*
              「写作守则」跟着书走：`categoriesFor` 在主页上已经把这一类整个滤掉了，所以这一
              支在主页上不可能被选中——它读的是会话（`useSession`），主页上根本没有会话。
            */}
            {active === "rules" && <WritingRulesPanel />}
            {/*
              「技能」两个页面上都画（技能跟着人走）。~~清单里写作守则那一项上的「去管理」换到左边「写作守则」那一栏~~：作者 10-11
              把写作守则从技能列表里拿掉了（在「写作守则」那一栏管），那一项和那颗按钮都不在了，这一栏也就不用分主页、书里。
            */}
            {active === "skills" && <SkillsPanel />}
            {active === "persona" && <PersonaPanel />}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

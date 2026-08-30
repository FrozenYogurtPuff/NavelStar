import { useState } from "react";
import { createPortal } from "react-dom";
import { Glyph } from "../ui";
import { ModelPanel } from "./ModelPanel";
import {
  SETTINGS_CATEGORIES,
  SETTINGS_TITLE,
  type SettingsCategoryId,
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
 */

export type SettingsModalProps = {
  /** 打开时先落在哪一类。停用态那句「去设置里配」直接落到「模型」。 */
  initialCategory?: SettingsCategoryId;
  onClose: () => void;
};

export function SettingsModal({ initialCategory = "model", onClose }: SettingsModalProps) {
  const [active, setActive] = useState<SettingsCategoryId>(initialCategory);

  return createPortal(
    <div
      className="fixed inset-0 z-40 grid place-items-center bg-[#172c2a]/35 p-6 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={SETTINGS_TITLE}
        className="relative flex max-h-full w-[640px] max-w-full flex-col overflow-hidden rounded-2xl border border-[#d8cfc4] bg-[#fffdf9] shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-[#e1d8ce] px-6 py-4">
          <div className="font-serif text-[17px] font-semibold text-[#273331]">
            {SETTINGS_TITLE}
          </div>
          <button
            type="button"
            aria-label={`关闭${SETTINGS_TITLE}`}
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
            {SETTINGS_CATEGORIES.map((category) => (
              <button
                key={category.id}
                type="button"
                aria-current={category.id === active ? "page" : undefined}
                onClick={() => setActive(category.id)}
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
            {active === "model" && <ModelPanel />}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

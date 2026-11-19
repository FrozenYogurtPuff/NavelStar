import { TextSettingsFields } from "../TextSettings";

/**
 * 设置 →「通用 · 所有书都用这一份」→「正文排版」（作者 11-19：「这一部分可以也同步在设置中提供，双方共享相同的设置值」，单子 order-1119-layout-text B 第 1 条）。
 * 摆的是正文工具栏「字」那一片的同一套（`TextSettings.tsx`），读写 `appearance.ts` 那**一份**：在这里改了，回到正文当场是新的样子；在「字」里改了，这里跟着变。
 * 书里的设置页、书架上的设置框都是这一块。背景那一排不在这里（在「外观 · 正文纸面」），预览放大一点（这里地方宽）。
 */
export function TypographySettingsPanel() {
  return (
    <div data-typography-panel="" className="flex max-w-[560px] flex-col">
      {/* 不再写一遍「正文排版」：设置页抬头那一行大字就是它。 */}
      <p className="text-[12.5px] text-(color:--c-8d8277)">和正文工具栏里「排版设置」是同一份，改哪一处都一样。只对这台电脑生效。</p>
      <div className="mt-3">
        <TextSettingsFields previewScale={0.6} />
      </div>
    </div>
  );
}

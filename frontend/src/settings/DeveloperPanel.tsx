import { setDeveloperMode, useDeveloperMode } from "../developerMode";
import { DEVELOPER_MODE_HINT, DEVELOPER_MODE_LABEL } from "./panel";

/**
 * 设置 →「通用 · 所有书都用这一份」→「开发者」（单子 order-debug-mode 第 1 节）：一个开关「开发者模式」+ 一句说明。书里的设置页、书架上的设置框都是这一块。
 * 开关样子同「智能体人设」那一类的「启用」（勾选框 + 一行字 + 一句灰字说明），读屏读成开关（`role="switch"`）。存在这台电脑上（`developerMode.ts`），点了当场生效、
 * 不用保存。
 */
export function DeveloperPanel() {
  const on = useDeveloperMode();
  return (
    <div data-developer-panel="" className="flex flex-col gap-4">
      <div>
        <label className="flex items-center gap-2 text-[13px] font-medium text-(color:--c-3f3934)">
          <input type="checkbox" role="switch" data-developer-mode="" checked={on} onChange={(event) => setDeveloperMode(event.target.checked)} />
          {DEVELOPER_MODE_LABEL}
        </label>
        <p className="mt-1 text-[12px] leading-5 text-(color:--c-a09585)">{DEVELOPER_MODE_HINT}</p>
      </div>
    </div>
  );
}

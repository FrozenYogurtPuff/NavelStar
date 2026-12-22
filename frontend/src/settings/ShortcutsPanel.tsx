import { SHORTCUT_GROUPS, keysLabel } from "../shortcuts";

/**
 * 设置里「快捷键」那一页（单子 FINDWRITE 第 6 节）：一组一张表，左边做什么、右边按什么。只列表，不写说明文字。这台电脑是 Mac 印 ⌘，别的印 Ctrl（`keysLabel`）。
 * 列哪几条在 `shortcuts.ts`（照代码里真的在听的列）。
 */
export function ShortcutsPanel() {
  return (
    <div data-shortcuts="" className="flex flex-col gap-6">
      {SHORTCUT_GROUPS.map((group) => (
        <section key={group.title} aria-label={group.title}>
          <h2 className="mb-2 text-[13px] font-semibold text-(color:--c-4d4540)">{group.title}</h2>
          <table className="w-full border-collapse text-[13px]">
            <tbody>
              {group.rows.map((row) => (
                <tr key={row.action} className="border-b border-(color:--c-eee5da) last:border-b-0">
                  <td className="py-2 pr-4 text-(color:--c-5c554e)">{row.action}</td>
                  <td className="py-2 text-right">
                    {row.keys.map((keys, index) => (
                      <span key={index}>
                        {index > 0 && <span className="px-1.5 text-(color:--c-b2a79c)">/</span>}
                        <kbd className="rounded-md border border-(color:--c-e1d8ce) bg-(color:--c-f6f2ea) px-1.5 py-0.5 font-sans text-[12px] text-(color:--c-4d4540)">
                          {keysLabel(keys)}
                        </kbd>
                      </span>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </div>
  );
}

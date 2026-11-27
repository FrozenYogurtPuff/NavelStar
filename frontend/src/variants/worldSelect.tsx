import { useMemo, type ReactNode } from "react";
import { useLiveLock, useSession } from "../session";
import type { Work } from "../types";
import { materialBatchMessage } from "../worldBatchAsk";
import { SelectBar, SelectBox, SelectToggle, useBatchDelete, useListSelection } from "./listSelection";

/*
  世界观两页（设定卡、参考资料）的多选删除（BATCHDELETE 第 4 步 4b，单子 `orders/order-batch-delete-4.md`，PLAN 8.2）。共用件在 `listSelection.tsx`（4a）；
  这里只交这两页「多选」那一颗和「资料那一列」。设定卡那一列在 `WorldSettingRail.tsx` 的 `CardList`（撤回记进它自己那一行）。

  勾选按页共用一份（`scope`：设定卡「setting」、参考资料「material」）：点另一张卡 / 另一份资料是换标签、左栏卸了再挂，勾的还在；「多选」那一颗和那一列是两个组件，
  也靠这一份对上。换页（那一页的抬头和列表都不挂了）清空。
*/

const NO_ROWS: readonly string[] = [];

/**
 * 搜索框右边那一颗「多选」（同时间轴那一页，be 4d 84cb1b0；~~页名那一行~~：最窄 180 宽放不下）。画着 AI 影子时灰着、悬停说为什么（`useLiveLock().step("删除")`）；
 * 已经开着的照样能关。
 */
export function WorldSelectToggle({ scope }: { scope: "setting" | "material" }) {
  const session = useSession();
  const lock = useLiveLock();
  const selection = useListSelection(NO_ROWS, scope);
  return <SelectToggle selection={selection} blocked={session.writeLocked ? lock.step("删除") : null} />;
}

/**
 * 资料那一行要的：多选开没开、行前那一个勾（没开是 `null`）。开着时那一行外面那一层是弹性的一行（勾 + 行那颗按钮），按钮要带 `min-w-0`：资料名不折行（`truncate`），
 * 不然按钮缩不下去，最窄 180 宽时被勾挤出栏外（探针量出来过）。
 */
export type MaterialPick = { on: boolean; box: (id: string, title: string) => ReactNode };

/**
 * 参考资料那一列的多选：「全选」/「删除 N 项」那一行 + 那一个框，行由调用方照旧画（`children` 拿到每一行前面那一个勾）。`ids` 是筛出来的那几份、照屏幕上的先后
 * （「全选」只管它们）。删成了记进底下那一行（同单删一份资料），一笔整批撤回；开着的那一份被删落到还在的第一份（`session.deleteMany`，同单删）。
 * 锁着的照样勾得上、删得掉（锁只管 AI 的提议）。
 */
export function MaterialSelectList({ work, ids, children }: { work: Work; ids: readonly string[]; children: (pick: MaterialPick) => ReactNode }) {
  const session = useSession();
  const lock = useLiveLock();
  const orderKey = ids.join("\n");
  const order = useMemo(() => (orderKey === "" ? [] : orderKey.split("\n")), [orderKey]);
  const selection = useListSelection(order, "material");
  const batchDelete = useBatchDelete(selection);
  const blocked = session.writeLocked ? lock.step("删除") : null;
  const deletePicked = () => {
    if (session.writeLocked) return;
    const picked = order.filter((id) => selection.picked.has(id));
    void batchDelete.run(
      picked.map((id) => ({ kind: "material" as const, id })),
      (impact) => ({ title: "删除参考资料", message: materialBatchMessage(work, picked, impact) }),
    );
  };
  const pick: MaterialPick = {
    on: selection.on,
    box: (id, title) =>
      selection.on ? (
        <SelectBox label={`选中「${title}」`} state={selection.stateOf([id])} onPick={(checked, shift) => selection.pick([id], checked, shift)} className="ml-1" />
      ) : null,
  };
  return (
    <>
      <SelectBar selection={selection} blocked={blocked} busy={batchDelete.busy} note={batchDelete.note} onDelete={deletePicked} className="mx-[10px] mb-2" />
      {batchDelete.dialog}
      {children(pick)}
    </>
  );
}

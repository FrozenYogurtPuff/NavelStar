import { useSyncExternalStore } from "react";

/**
 * 协作栏包着整页的那一层（`CollabDock` 的 `[data-collab-dock-root]`）挂在哪。挂在 `App` 那一层、够不着 `DockContext` 的浮层（删完底下
 * 那一条 `DeleteUndoBar`）画进这一层里。~~`--collab-dock-space`（底栏此刻多高）写在它身上，浮层底边跟着这个变量排到底栏上方~~——
 * 作者 11-14 · A：输入框挪进协作栏最底下，不再浮在中间那一栏上。
 * 那一层挂上时登记、卸下时清掉；没挂（没开书、这一页没有协作栏）是 `null`，浮层照旧贴着窗口底。
 */
let root: HTMLElement | null = null;
const listeners = new Set<() => void>();

/** `CollabDock` 那一层的 `ref`：挂上给节点、卸下给 `null`。 */
export function setCollabDockRoot(element: HTMLElement | null): void {
  if (root === element) return;
  root = element;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const read = () => root;
const readOnServer = () => null;

export function useCollabDockRoot(): HTMLElement | null {
  return useSyncExternalStore(subscribe, read, readOnServer);
}

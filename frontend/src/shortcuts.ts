import { isApplePlatform } from "./platform";

/**
 * 快捷键怎么印、设置里「快捷键」那一页列哪几条（单子 FINDWRITE 第 6 节：「快捷键没处查。设置里加一页「快捷键」，一张表列出现有的，照代码里真的监听列，
 * 不写没有的。Mac 显示 ⌘，Windows 显示 Ctrl；别处写死 ⌘ 的提示一起改。只列表，不写说明文字」）。
 *
 * **只列代码里真的在听的**，每一条后面注着是哪一处在听（改了那一处的键，这里跟着改）。菜单里、弹框里的上下键 / Esc 这一类各处通用的不列。
 *
 * 苹果那一边印符号连写（⇧⌘Z，同 macOS 菜单），别的印「Ctrl+Shift+Z」。正文、大纲那几处认 ⌘ 也认 Ctrl（`metaKey || ctrlKey`），表里照这台电脑该按的那个印。
 */
export type Keys = {
  /** ⌘（苹果）/ Ctrl（别的）。 */
  readonly mod?: boolean;
  readonly shift?: boolean;
  readonly alt?: boolean;
  /** 字母写大写；方向键写 ↑ ↓；别的写名字（Enter、Esc、Tab、Backspace）。 */
  readonly key: string;
};

const APPLE_KEY_NAMES: Readonly<Record<string, string>> = { Backspace: "Delete" };

export function keysLabel(keys: Keys, apple = isApplePlatform()): string {
  if (apple) {
    // macOS 菜单的次序：⌥ ⇧ ⌘ 再键。
    return `${keys.alt ? "⌥" : ""}${keys.shift ? "⇧" : ""}${keys.mod ? "⌘" : ""}${APPLE_KEY_NAMES[keys.key] ?? keys.key}`;
  }
  return [keys.mod ? "Ctrl" : null, keys.alt ? "Alt" : null, keys.shift ? "Shift" : null, keys.key].filter((part) => part !== null).join("+");
}

export const UNDO_KEYS: Keys = { mod: true, key: "Z" };
export const REDO_KEYS: Keys = { mod: true, shift: true, key: "Z" };
export const FIND_KEYS: Keys = { mod: true, key: "F" };
export const COPY_KEYS: Keys = { mod: true, key: "C" };
export const PASTE_KEYS: Keys = { mod: true, key: "V" };

export type ShortcutRow = {
  /** 做什么（同按钮上的说法）。 */
  readonly action: string;
  /** 几种按法都行的，逐个列（重做：⇧⌘Z 或 ⌘Y）。 */
  readonly keys: readonly Keys[];
};

export type ShortcutGroup = { readonly title: string; readonly rows: readonly ShortcutRow[] };

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  // `searchHotkey.ts`（开着书时哪一页都在听）。
  { title: "全书", rows: [{ action: "搜索全书", keys: [{ mod: true, key: "K" }] }] },
  // `SearchLayer.tsx`：搜索框里。
  {
    title: "全书搜索",
    rows: [
      { action: "选上一条 / 下一条结果", keys: [{ key: "↑" }, { key: "↓" }] },
      { action: "打开选中的结果", keys: [{ key: "Enter" }] },
      { action: "关闭搜索", keys: [{ key: "Esc" }] },
    ],
  },
  // `VariantAWrite.tsx` 正文那一列的键盘那一层；`FindReplaceBar.tsx`。
  {
    title: "正文",
    rows: [
      { action: "撤销", keys: [UNDO_KEYS] },
      { action: "重做", keys: [REDO_KEYS, { mod: true, key: "Y" }] },
      { action: "章内查找", keys: [FIND_KEYS] },
      { action: "下一处", keys: [{ key: "Enter" }] },
      { action: "上一处", keys: [{ shift: true, key: "Enter" }] },
      { action: "关闭章内查找", keys: [{ key: "Esc" }] },
    ],
  },
  // `agent/CollabThread.tsx` 协作输入框；`agent/CollabRound.tsx`、`variants/LiveHead.tsx` 那两个框。
  {
    title: "协作",
    rows: [
      { action: "发送", keys: [{ key: "Enter" }] },
      { action: "换行", keys: [{ shift: true, key: "Enter" }] },
      { action: "发送自己写的方向、继续抽卡", keys: [{ mod: true, key: "Enter" }] },
    ],
  },
  // `outline/OutlineWorkbench.tsx` 节点名那一格（`onTitleKey`）、整栏（`onPaneKey`）。
  {
    title: "故事计划 · 大纲",
    rows: [
      { action: "新建下一个节点", keys: [{ key: "Enter" }] },
      { action: "转到摘要", keys: [{ shift: true, key: "Enter" }] },
      { action: "降一级 / 升一级", keys: [{ key: "Tab" }, { shift: true, key: "Tab" }] },
      { action: "上移 / 下移节点", keys: [{ alt: true, key: "↑" }, { alt: true, key: "↓" }] },
      { action: "删除空节点", keys: [{ key: "Backspace" }] },
      { action: "撤销", keys: [UNDO_KEYS] },
      { action: "重做", keys: [REDO_KEYS, { mod: true, key: "Y" }] },
    ],
  },
  // `variants/worldUndo.ts`：删完底下那一行「撤回删除」（`history/DeleteUndoBar.tsx`）、设定卡页，焦点不在输入框里时。
  { title: "其他", rows: [{ action: "撤回删除", keys: [UNDO_KEYS] }] },
];

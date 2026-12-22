/**
 * 最近一次全书替换（单子 FINDWRITE 第 5 节，作者 12-22：「替换完关掉面板，「撤回替换」就没了」）：按书记在这一页里，关掉搜索那一层（面板整个卸掉）再打开，
 * 「撤回替换」还在，直到撤回过。撤回能不能成照旧由后端说（撤过一次的、之后改过的那几样，`book_replace.undo_replace`）。
 *
 * 只在这一页的内存里：刷新、关掉页面就没了（同原来面板开着时那一份）；不进书、不落本机。**不 import 任何东西**：`test-setup.ts` 每条用例前清它。
 */
export type LastReplace = { readonly replaceId: string; readonly find: string; readonly replace: string };

const byBook = new Map<string, LastReplace>();

export function lastReplaceOf(book: string): LastReplace | null {
  return byBook.get(book) ?? null;
}

/** 换完记下这一次；撤回过交 `null` 收掉。 */
export function rememberReplace(book: string, last: LastReplace | null): void {
  if (last === null) byBook.delete(book);
  else byBook.set(book, last);
}

export function resetLastReplacesForTests(): void {
  byBook.clear();
}

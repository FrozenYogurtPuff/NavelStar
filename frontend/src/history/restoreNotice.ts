/**
 * 还原成功那句话，怎么活过一次整页重载。
 *
 * ## 为什么需要这个东西
 *
 * 还原成功之后整个应用必须换掉手里那份状态。**主路今天不重载了**——调用点走
 * `session.reloadWork()`，横幅当场显示（见 `VariantA.tsx` 里 `afterRestore`）。
 * 这个文件守的是**另一半**：`reloadWork()` 读不回来的时候，唯一确定正确的路仍然是
 * 整页重载，而重载会把两样东西一起带走：那句「已经换回…可以再撤销回去」（它在
 * `reload()` 被调用的那一刻还没进 DOM），以及面板本身（`versionsOpen` 是组件本地
 * state）。结果是作者按下这一格里唯一一个破坏性动作，页面一闪，**什么都没说**。
 *
 * 所以这套东西从「主路」降级成了「兜底路」，**但它守的那件事一个字都没变**。
 *
 * ## 第二个用户：导入作品包
 *
 * 这个文件叫 `restoreNotice`、键叫 `…history.restore-notice`，但现在借它的还有
 * 「导入作品包」成功那句回执（`VariantA.tsx` 里 `afterWorkReplaced`，两条路共用的那
 * 个函数）。**没有改名**：改名要动一个存在 `sessionStorage` 里的键，而正在升级的那
 * 一次里，旧标签页存的是旧键、新代码读的是新键，那句话就丢在中间——为一个名字丢掉
 * 一句回执不划算。这里记一笔，是因为下一个人读到「还原」两个字时，它的调用点已经有
 * 两个了：**这一格守的是「作品被整个换掉之后那句话怎么活过一次重载」**，还原和导入
 * 都属于这件事。
 *
 * **不能靠「先把提示显示完再重载」来修**：那会把还原后到重载前这段窗口重新打开，
 * 而链手里还攥着还原前的已确认状态，在途的写入会落到新世界上——那正是整页重载要防的事。
 * 所以修法是反过来的：**让那句话穿过重载**。
 *
 * ## 为什么是 `sessionStorage`
 *
 * 这条信息的寿命应该正好是「这个标签页这一次」：它是一次动作的回执，不是偏好，
 * 不该跟着作者到下一次打开程序，也不该串到另一个标签页。`sessionStorage` 的寿命
 * 恰好就是这个，所以这里不需要自己写过期逻辑——**没有可以忘记的步骤**。
 *
 * ## 为什么读和清是两个函数
 *
 * 应用跑在 `StrictMode` 下（`main.tsx`），初始挂载时组件函数与 effect 都会跑两次。
 * 一个「读出来顺手删掉」的函数在第二次调用时会回 `null`，那句话会不会被显示出来
 * **取决于 React 保留的是哪一次的结果**——那不是一个答案，那是一个偶然。
 * 拆成「读是纯的、清是幂等的」之后，跑几次都是同一个结果。
 */

/** 带命名空间，免得和别人放在同一个 `sessionStorage` 里的键撞上。 */
export const RESTORE_NOTICE_KEY = "navelstar.history.restore-notice";

/**
 * `sessionStorage` 在无痕窗口、或作者在浏览器里关掉了站点数据时**取用本身就会抛**，
 * 不只是回 null。历史版本的回执再重要，也不值得为它把整个顶栏炸掉。
 */
function storeOf(store: Storage | null | undefined): Storage | null {
  if (store !== undefined) return store;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** 重载之前把话存下。存不下就算了——那只是少一句提示，不是错误。 */
export function stashRestoreNotice(
  message: string,
  store?: Storage | null,
): void {
  const target = storeOf(store);
  if (target === null) return;
  try {
    target.setItem(RESTORE_NOTICE_KEY, message);
  } catch {
    // 配额满、或写入被拦。没有值得升级的后果。
  }
}

/** 纯读，不带副作用。空串当作没有——一条没有内容的回执不该占一整条横幅。 */
export function readRestoreNotice(store?: Storage | null): string | null {
  const target = storeOf(store);
  if (target === null) return null;
  try {
    const held = target.getItem(RESTORE_NOTICE_KEY);
    return held === null || held === "" ? null : held;
  } catch {
    return null;
  }
}

/** 幂等：清一次和清三次是同一个结果。 */
export function clearRestoreNotice(store?: Storage | null): void {
  const target = storeOf(store);
  if (target === null) return;
  try {
    target.removeItem(RESTORE_NOTICE_KEY);
  } catch {
    // 同上。
  }
}

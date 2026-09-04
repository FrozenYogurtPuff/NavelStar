import { assertRealSettingsUntouched } from "./lib/guards";
import { recallRealSettings } from "./lib/tripwire";
import { disposeAllWorlds } from "./lib/world";

/**
 * 收尾，顺序不能反。
 *
 * 先把还活着的世界关掉——没关的那些进程还在，还可能再写一次；对指纹要对在「谁都
 * 不动了」之后。
 *
 * 然后对绊线。**这里抛出去会让整套非零码退出**，这正是想要的：e2e 全绿但作者的
 * key 被改写了，是这一单里最糟的结果，比任何一条用例红都糟。
 */
export default async function globalTeardown(): Promise<void> {
  await disposeAllWorlds();
  assertRealSettingsUntouched(recallRealSettings());
}

import { test as base } from "@playwright/test";

import { startWorld, type World } from "./lib/world";

/**
 * 每条用例拿到的东西：一套刚起好的真实世界，和它包的路径。
 *
 * `baseURL` 覆盖成这个世界的 vite 地址，所以用例里写 `page.goto("/")` 就行——端口
 * 是每次现要的，不该出现在用例正文里。
 */
export const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const world = await startWorld();
    try {
      await use(world);
    } finally {
      // 用例红了也要收：临时目录里有一个真的包和两个真的服务进程。
      await world.dispose();
    }
  },
  baseURL: async ({ world }, use) => {
    await use(world.baseURL);
  },
});

export { expect } from "@playwright/test";

import fs from "node:fs";
import path from "node:path";

import { expect, test } from "./fixtures";
import { assertConfigHome, assertRealSettingsUntouched } from "./lib/guards";
import { recallRealSettings } from "./lib/tripwire";

/**
 * 安全线的那条用例。
 *
 * `backend/settings.py` 的 `user_settings_path()` 在没有 `NAVELSTAR_CONFIG_HOME`
 * 时落在仓库（运行文件夹）的 `data/settings.json`（2026-09-29 之前是 `~/.config/navelstar/`）——**作者真实的 provider 档案和真实的
 * API key 就在那个文件里**。这一套会起真后端，界面上又点得到设置面板；只要起后端
 * 那一步继承了空环境，跑一次 e2e 就把作者的真 key 改写掉了。
 *
 * `lib/world.ts` 起后端时设了那个变量，`lib/guards.ts` 在浏览器出现之前问过一次
 * 后端「你会写哪」。这条用例比那两步再进一格：**让后端真的写一次**，然后看那一次
 * 写落在了哪。
 *
 * 为什么值得多这一格：`configPath` 是后端**说**的，写完之后磁盘上多出来的那个文件
 * 是它**做**的。这一整套的口径从头到尾是同一句——界面说的、服务说的、和磁盘上那份
 * 真东西说的，是三件事，收尾只认最后一件。安全线是这里最贵的一条，没有理由在它身
 * 上退回去只听后端自报。
 *
 * ## 写之前的两道闩
 *
 * 这条用例主动去写那个受保护的文件，所以它必须先证明自己在写别人。两道闩都在写之
 * 前，任何一道不成立就当场抛，`fetch` 那一行根本走不到：
 *
 * 1. `assertConfigHome`：后端报出来的路径必须**等于**本次临时目录里的那条；
 * 2. 那条路径必须**不等于**作者真实的那条。
 *
 * 判据 6（拆掉 `world.ts` 里设 `NAVELSTAR_CONFIG_HOME` 的那一行）会在世界起来的时
 * 候就被第 1 道拦住，这条用例连开始都开始不了——那正是它该有的样子。
 */

/** 一个连不上的地址。这条用例只关心「写到哪」，不关心「写进去的东西能不能用」。 */
const HARMLESS_BASE_URL = "http://127.0.0.1:1/v1";

test("后端真的写一次全局设置，写在本次的临时目录里，作者那份一个字节都没动", async ({ world }) => {
  const expected = path.join(world.configHome, "settings.json");
  const real = recallRealSettings();

  // —— 闩一：后端自己说它要写哪。——
  await assertConfigHome(world.backendBase, expected);

  // —— 闩二：那条路径不是作者的那条。——
  // 上面一句已经把 `configPath` 钉在临时目录上了，这一句是从另一头再看一眼：万一
  // 哪天临时目录的算法出了岔子，正好算成了作者的家目录，闩一是看不出来的。
  expect(path.resolve(expected)).not.toBe(path.resolve(real.path));

  // —— 现在才动手。keyless，不带任何 key：这条用例要问的是「写去哪了」，
  // 一个真的 key 出现在这里没有任何用处，只会多一份能泄漏的东西（PRD 5.2）。——
  const response = await fetch(`${world.backendBase}/settings/provider`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      baseUrl: HARMLESS_BASE_URL,
      profileId: "e2e-safety-guard",
      name: "e2e 安全线",
      enabledModels: [],
      keyless: true,
    }),
  });
  expect(response.ok).toBe(true);
  expect(await response.json()).toMatchObject({ saved: true });

  // 落在临时目录里了——这一句是磁盘说的。
  expect(fs.existsSync(expected)).toBe(true);
  expect(fs.readFileSync(expected, "utf8")).toContain(HARMLESS_BASE_URL);

  // 作者那份没动。`globalTeardown` 结束时还会再对一次；这里先对一次，是为了让
  // 「谁弄脏的」有一个确切的答案——是这条用例，还是后面某一条。
  assertRealSettingsUntouched(real);
});

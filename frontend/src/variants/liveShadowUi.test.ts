import { describe, expect, it } from "vitest";

import type { LiveFaint, LiveRowMark } from "../liveShadow";
import { liveMarkClass } from "./liveShadowUi";

/**
 * **浅到什么程度不写死，写的是关系**（CONTROL 2026-09-20：「『很浅』具体多浅你定，但要
 * 能和当前这一条一眼分开，判据写成关系，别写死颜色值」）。
 *
 * 所以这一组一个色值都不断。断的是两件事：浅的和正常的**长得不一样**，以及浅**只落在
 * 底色上、一个字都不碰**。
 */
describe("浅影的样子", () => {
  const marks: (LiveRowMark & LiveFaint)[] = [
    { of: "removed", into: null, moved: false, faint: false },
    { of: "focus", faint: false },
    { of: "changed", fields: [], faint: false },
  ];

  for (const mark of marks) {
    it(`${mark.of}：浅的和正常的一眼分得开`, () => {
      const full = liveMarkClass(mark);
      const faint = liveMarkClass({ ...mark, faint: true });
      /*
        只断「不一样」，不断具体是什么：色值是设计选择、会改；「两层分得开」是这一单的
        口径，不会改。两个都非空——某一档忘了给样子的话，`toBe("")` 才拦得住。
      */
      expect(full).not.toBe("");
      expect(faint).not.toBe("");
      expect(faint).not.toBe(full);
    });

    it(`${mark.of}：浅只落在底色上，一个字都不碰`, () => {
      /*
        **这一条是承重的，不是审美。** 作者那本书一章一万多字、一轮可能几十条提议，叠到
        十几层时整页都是浅底——字要是也跟着淡，他就读不了稿子了（CONTROL 点名要当心的
        正是这件事）。

        所以浅用的是**底色的 alpha**（`bg-…/30`），不是 `opacity-*`：`opacity` 会把整行
        连字一起淡掉。顺带也不许动字色（`text-…`）——那是另一条把字弄淡的路。
      */
      const faint = liveMarkClass({ ...mark, faint: true });
      expect(faint, "浅影用了 opacity-*，会把这一行的字一起淡掉").not.toMatch(/\bopacity-/);
      expect(faint, "浅影动了字色").not.toMatch(/\btext-/);
      // 而且它确实动了底色——不然「浅」这件事没发生。
      expect(faint).toMatch(/\bbg-(?:\[[^\]]+\]|\([^)]+\))\/\d+/);
    });
  }
});

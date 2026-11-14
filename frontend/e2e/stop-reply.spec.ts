import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test as base, type Page } from "@playwright/test";
import { startStopWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 发送后发送键变成「停止」，回答到一半能停下（作者 2026-10-15：「发送消息后，发送栏的按钮变成停止，实装回答中停止功能，可以停止回复。」）。
 *
 * 真浏览器、真后端，模型换成一步一停的那一份（`backend/e2e_fixture.py` 的 `_stop_model`）：一轮里先提一条节拍「节拍甲」，工具回来之后
 * 说到一半（「第一条提好了，」）停在闸上——第二条节拍要放闸之后才提。作者这时点「停止回复」：
 *
 * - 发送键当场变回发送；已经出来的字留着，这一轮气泡底下写「已停止」；
 * - 第一条在、能应用，第二条没有（清单里一条都没多）；
 * - 桩那一侧收到了取消（`cancelledAt(2)`：后端那一轮真停了，不是前端不显示了）；这一轮在库里记成 stopped；
 * - 马上再发一轮，正常回答。
 *
 * 不拦网络（README 第 1 条）。真的 HTTP 模型请求被关掉，由 `backend/tests/test_stop_reply.py` 的 `test_stopping_closes_the_model_request` 证。
 */

const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const world = await startStopWorld();
    try {
      await use(world);
    } finally {
      await world.dispose();
    }
  },
  baseURL: async ({ world }, use) => {
    await use(world.baseURL);
  },
});

test.use({ viewport: { width: 1440, height: 900 } });

/** `collab.sqlite3` 里每一轮怎么结束的（`round_end`，没停没错是 null），和清单里的条目（种类、标题、状态），按先后。 */
function onDisk(world: World): { ended: (string | null)[]; items: [string, string, string][] } {
  const db = new DatabaseSync(join(world.packagePath, "collab.sqlite3"), { readOnly: true, timeout: 5000 });
  try {
    const ended = db
      .prepare("SELECT e.ended FROM round r LEFT JOIN round_end e ON e.round_id = r.id ORDER BY r.created_at, r.rowid")
      .all() as { ended: string | null }[];
    const items = db.prepare("SELECT kind, payload_json, status FROM change_item ORDER BY position").all() as {
      kind: string;
      payload_json: string;
      status: string;
    }[];
    return {
      ended: ended.map((row) => row.ended),
      items: items.map((row) => [row.kind, (JSON.parse(row.payload_json) as { title: string }).title, row.status]),
    };
  } finally {
    db.close();
  }
}

async function send(page: Page, text: string): Promise<void> {
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill(text);
  await page.getByRole("button", { name: "发送", exact: true }).click();
}

test("流到一半点停止：键变回发送、字留着、写「已停止」；第一条提议在、能应用，第二条没有；桩收到取消；马上再发一轮正常回答", async ({
  page,
  world,
}) => {
  try {
    await page.goto("/");
    await railItem(page, "正文").click();
    await send(page, "提两条节拍");

    // 第一条节拍记好了、第二句说到一半，模型停在闸上：这一轮还在跑，发送键是「停止回复」。
    await world.waitForStep!(2);
    await expect(page.getByText("第一条提好了，")).toBeVisible({ timeout: 15_000 });
    const card = page.locator("li[data-fold-block]", { hasText: "停止验收第一条" });
    await expect(card).toBeVisible({ timeout: 15_000 });
    const stop = page.getByRole("button", { name: "停止回复", exact: true });
    await expect(stop).toBeEnabled();
    // 跑着的时候框里照旧能打字：打的字留着，停了再发。
    await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("先打好的下一句");

    await stop.click();
    await expect(page.getByRole("button", { name: "发送", exact: true })).toBeVisible();
    await expect(stop).toHaveCount(0);
    await expect(page.getByText("第一条提好了，")).toBeVisible();
    await expect(page.locator("[data-round-stopped]")).toHaveText("已停止");
    await expect(page.getByRole("textbox", { name: "对这一章说点什么" })).toHaveValue("先打好的下一句");
    // 桩那一侧收到了取消：后端那一轮真停了（变异点：前端只是收掉显示、不真掐断请求，这里一直是 false）。
    await expect.poll(() => world.cancelledAt!(2), { timeout: 10_000 }).toBe(true);
    // 库里：这一轮记成 stopped；清单里只有第一条，第二条一点影子都没有。
    await expect.poll(() => onDisk(world).ended).toEqual(["stopped"]);
    expect(onDisk(world).items).toEqual([["beat.add", "节拍甲", "pending"]]);

    // 第一条照旧能应用。
    await card.getByRole("button", { name: "应用", exact: true }).click();
    await expect(card.locator("[data-settled-tag]")).toHaveText("已采纳", { timeout: 15_000 });

    // 马上再发一轮：不撞「上一轮还没结束」，正常回答。
    await send(page, "再说一句");
    await expect(page.getByText("第二轮正常回答。")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("button", { name: "发送", exact: true })).toBeVisible();
    await expect.poll(() => onDisk(world).ended).toEqual(["stopped", null]);
  } finally {
    world.releaseStep!(2);
  }
});

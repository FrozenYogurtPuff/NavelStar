import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test as base, type Page } from "@playwright/test";
import { openMore, openSettingsCategory } from "./lib/nav";
import { REPO_ROOT } from "./lib/paths";
import { resolvePython } from "./lib/python";
import { startSampleWorld, type World } from "./lib/world";

/**
 * EXPORTUSE 的截图（单子「交活」：1440×900、`VITE_AGENTATION=off`——e2e 打包时本来就关着；样例书，不用真书）。
 * 导出框：缺省 / 选卷 / 选章节；用量页：没填单价 / 填了单价 / 有一本读不出来（浅色），再一张深色。
 * `EXPORTUSE_SHOTS_DIR` 放哪；没给目录就不跑（同 `uipolish-shots.spec.ts`）。
 *
 * 用量的数直接写进作品文件夹里两本书的协作库（形状同 `backend/tests/test_usage_summary.py`），时刻落在这个月里。
 */

const DIR = process.env.EXPORTUSE_SHOTS_DIR;

const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const world = await startSampleWorld();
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

const SEED = String.raw`
import sqlite3, sys
from datetime import UTC, datetime, timedelta
from backend.collab import _connect
from backend.storage import closed_after, create_package

works = sys.argv[1]
at = lambda minutes: (datetime.now(UTC) - timedelta(minutes=minutes)).isoformat()

def book(name, title, chats, spends):
    path = f"{works}/{name}"
    create_package(path, {"title": title})
    with closed_after(_connect(path)):
        pass
    db = sqlite3.connect(f"{path}/collab.sqlite3")
    db.execute("INSERT INTO thread(id, focus_json, created_at, updated_at) VALUES ('t1', '{}', ?, ?)", (at(90), at(90)))
    for index, (model, tokens) in enumerate(chats):
        rid = f"r{index}"
        db.execute("INSERT INTO round(id, thread_id, created_at, user_message, messages_json, focus_json) VALUES (?, 't1', ?, '问', '[]', '{}')", (rid, at(60 - index)))
        db.execute("INSERT INTO round_usage(round_id, run_id, requests, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, elapsed_ms) VALUES (?, ?, 1, ?, ?, ?, ?, 1000)", (rid, rid, *tokens))
        db.execute("INSERT INTO round_model(round_id, source, model, sent_efforts_json, responded_json) VALUES (?, 'settings', ?, '[]', '[]')", (rid, model))
    for kind, model, tokens in spends:
        db.execute("INSERT INTO spend_record(kind, model, calls, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, ended_at) VALUES (?, ?, 1, ?, ?, ?, ?, ?)", (kind, model, *tokens, at(5)))
    db.commit()
    db.close()

book("巡夜录.navelstar", "巡夜录",
     [("claude-sonnet-4-5", (182_400, 9_120, 151_300, 12_800)), ("claude-sonnet-4-5", (201_900, 10_450, 176_200, 8_400)),
      ("claude-sonnet-4-5", (96_200, 4_310, 80_100, None)), ("deepseek-chat", (58_300, 2_140, None, None)),
      ("deepseek-chat", (None, None, None, None))],
     [("compaction", "claude-sonnet-4-5", (64_000, 1_820, 0, 0)), ("organizer_digest", "deepseek-chat", (12_500, 880, None, None)),
      ("organizer_digest", "deepseek-chat", (11_900, 910, None, None))])
book("青灯记.navelstar", "青灯记",
     [("gpt-4.1", (40_200, 3_050, 32_000, None)), ("gpt-4.1", (52_800, 2_960, 41_600, None))],
     [("auto_step", "gpt-4.1", (18_400, 640, 0, None))])
`;

async function python(world: World, code: string, ...args: string[]): Promise<void> {
  await promisify(execFile)(resolvePython(), ["-c", code, ...args], {
    cwd: REPO_ROOT,
    env: { ...process.env, NAVELSTAR_CONFIG_HOME: world.configHome, NAVELSTAR_HOME: world.runFolder },
  });
}

async function shoot(page: Page, name: string) {
  await page.mouse.move(2, 450);
  await page.waitForTimeout(250);
  await page.screenshot({ path: resolve(DIR!, `${name}.png`), animations: "disabled" });
}

test.use({ viewport: { width: 1440, height: 900 } });

test("导出框：缺省 / 选卷 / 选章节", async ({ page }) => {
  test.skip(DIR === undefined, "没给 EXPORTUSE_SHOTS_DIR");
  await mkdir(DIR!, { recursive: true });
  await page.goto("/");
  await openMore(page, "导出整书…");
  const dialog = page.getByRole("dialog", { name: "导出整书" });
  await expect(dialog.getByRole("radio", { name: "TXT" })).toBeChecked();
  await shoot(page, "export-1-缺省");
  await dialog.getByRole("radio", { name: "Word" }).check();
  await dialog.getByRole("radio", { name: "选卷" }).check();
  await dialog.getByRole("radio", { name: "每章一个文件" }).check();
  await expect(dialog.locator("[data-export-volumes]")).toBeVisible();
  await shoot(page, "export-2-选卷");
  await dialog.getByRole("radio", { name: "选章节" }).check();
  await dialog.getByLabel("从第几章").fill("2");
  await dialog.getByLabel("到第几章").fill("5");
  await shoot(page, "export-3-选章节");
});

for (const theme of ["light", "dark"] as const) {
  test(`用量页 · ${theme}`, async ({ page, world }) => {
    test.skip(DIR === undefined, "没给 EXPORTUSE_SHOTS_DIR");
    await mkdir(DIR!, { recursive: true });
    const works = join(world.runFolder, "data");
    await mkdir(works, { recursive: true });
    await python(world, SEED, works);
    if (theme === "dark") {
      await page.addInitScript(() =>
        window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ theme: { id: "night", custom: { from: "night", bg: null } } })),
      );
    }
    await page.goto("/");
    await openSettingsCategory(page, "用量");
    const usage = page.locator("[data-usage]");
    await expect(usage.locator('[data-usage-book="巡夜录.navelstar"] [data-usage-row]').first()).toBeVisible();
    await expect(usage.locator('[data-usage-book="青灯记.navelstar"] [data-usage-row]').first()).toBeVisible();
    if (theme === "dark") {
      await shoot(page, "usage-4-深色");
      return;
    }
    await shoot(page, "usage-1-没填单价");

    for (const [model, input, output, read, write, currency] of [
      ["claude-sonnet-4-5", "3", "15", "0.3", "3.75", "USD"],
      ["deepseek-chat", "2", "8", "0.5", "", "CNY"],
      ["gpt-4.1", "2", "8", "0.5", "", "USD"],
    ] as const) {
      const row = usage.locator(`[data-usage-price="${model}"]`);
      await row.getByLabel(`${model} 输入单价`).fill(input);
      await row.getByLabel(`${model} 输出单价`).fill(output);
      await row.getByLabel(`${model} 缓存读单价`).fill(read);
      await row.getByLabel(`${model} 缓存写单价`).fill(write);
      await row.getByLabel(`${model} 货币`).fill(currency);
      await row.getByRole("button", { name: "保存" }).click();
      await expect(row.getByRole("button", { name: "保存" })).toBeDisabled();
    }
    await expect(usage.locator("[data-usage-amount-total]")).toBeVisible();
    await page.locator("[data-settings-page]").evaluate((element) => element.scrollTo(0, 0));
    await shoot(page, "usage-2-填了单价");
    await page.locator("[data-settings-page]").evaluate((element) => element.scrollTo(0, element.scrollHeight));
    await shoot(page, "usage-2b-填了单价-单价那一节");

    await python(
      world,
      "import sys\nfrom pathlib import Path\nfrom backend.storage import create_package\np = Path(sys.argv[1]) / '旧稿.navelstar'\ncreate_package(p, {'title': '旧稿'})\n(p / 'collab.sqlite3').write_bytes(b'not a database' * 64)",
      works,
    );
    await openSettingsCategory(page, "作品文件夹");
    await openSettingsCategory(page, "用量");
    await expect(usage.locator('[data-usage-book="旧稿.navelstar"] [data-usage-unreadable]')).toBeVisible();
    await page.locator("[data-settings-page]").evaluate((element) => element.scrollTo(0, 0));
    await shoot(page, "usage-3-有一本读不出来");
  });
}

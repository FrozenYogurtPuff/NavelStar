import path from "node:path";

import { expect, test } from "./fixtures";
import { readWorkFromDisk } from "./lib/db";
import { REPO_ROOT } from "./lib/paths";
import { railItem } from "./lib/nav";

/**
 * 从 Word 导入，真浏览器 + 真后端走一遍（作者 2026-09-29：「做一个从word文档导入的功能，解析方案可以和txt保持类似」）。
 *
 * 选的是 `backend/tests/fixtures/word/sample.docx`——LibreOffice 真存出来的 docx，不是手拼的 XML。里面有一处**修订删除**
 * （「被删掉的一句，不该出现在正文里。」）和一个**页码字段**（字段代码 `PAGE`，结果是 `1`），两样都是 Word 读成字时最容易
 * 读错的地方；同一份内容的 `sample.txt` 是它该读成的样子（后端 `test_word_import.py` 逐项比过）。
 *
 * 这一条问的是**接起来**：前端认出这是 Word → 交给 `/import/manuscript/extract` → 读出来的字进预览，卷章认得出来 → 按导入 →
 * 章进了目录、落进了包。单元测试那一层（`wordImport.test.tsx`）后端是桩，接没接上它答不出来。
 */

const SAMPLE_DOCX = path.join(REPO_ROOT, "backend/tests/fixtures/word/sample.docx");

test("选一份 docx：预览认出卷和章，导进来之后章在目录里", async ({ page, world }) => {
  await page.goto("/");
  await railItem(page, "更多").click();
  await page.getByRole("button", { name: "导入 TXT / Word" }).click();
  const panel = page.getByRole("dialog", { name: "导入 TXT / Word" });

  await panel.getByLabel("要导入的 TXT 或 Word 文件").setInputFiles(SAMPLE_DOCX);

  // 预览那一头：两卷三章，卷名章名是后端从 docx 里读出来、再按 TXT 那一套切出来的。
  const tree = panel.getByRole("list", { name: "认出来的卷和章" });
  for (const title of ["雨夜", "火起", "青绫纸", "逃（上）", "逃（下）"]) {
    await expect(tree.getByText(title, { exact: true })).toBeVisible();
  }
  await expect(panel.getByText(/^认出 2 卷 3 章/)).toBeVisible();
  // 灰字那一行是作者选的那个文件名。
  await expect(panel.getByText("sample.docx", { exact: true })).toBeVisible();
  // 删掉的那一句、字段代码，都不在预览里（正文第一行摘要里也不许有）。
  await expect(panel.getByText(/被删掉的一句/)).toHaveCount(0);
  await expect(panel.getByText(/PAGE/)).toHaveCount(0);

  await panel.getByRole("button", { name: "把这 3 章导进来" }).click();
  await expect(page.getByText(/已经接进来 2 卷 3 章/)).toBeVisible();

  // 目录里：两卷，三章按顺序编号（导完跳到新进来的第一章，创作页左边就是目录）。目录那一行的名字是「▼ 1 青绫纸 93」这样
  // 的——前面那个记号跟着展开 / 收起变，后面是字数，所以只钉「序号 + 章名」。
  // 卷那一行的折叠按钮：~~名字就是卷名（exact）~~——作者 11-14 批的左侧导航，卷名后面跟着「N 章」（骨架的分组标题带条数），按卷名那一截找。
  for (const volume of ["雨夜", "火起"]) {
    await expect(page.locator("[data-tree-head] button[aria-expanded]", { hasText: volume })).toBeVisible();
  }
  for (const [index, title] of ["青绫纸", "逃（上）", "逃（下）"].entries()) {
    await expect(
      page.getByRole("button", { name: new RegExp(`^\\S ${index + 1} ${title} \\d+$`) }),
    ).toBeVisible();
  }

  // 落进包里那一头：章名、正文都是 sample.txt 那一份——删掉的那句没进来，页码字段只剩结果。
  // `readWorkFromDisk` 按 `position` 排，而 `position` 是卷内的序号（第二卷的「逃（下）」也是 0），所以这里只比有哪几章；
  // 阅读顺序由上面目录里那三个序号钉着。
  const chapters = readWorkFromDisk(world.packagePath).chapters;
  expect(chapters.map((chapter) => chapter.title).sort()).toEqual(
    ["青绫纸", "逃（上）", "逃（下）"].sort(),
  );
  const first = chapters.find((chapter) => chapter.title === "青绫纸")?.text ?? "";
  expect(first).toContain("雨落到第三更才停。");
  expect(first).toContain("（本页是第1页）");
  expect(first).not.toContain("被删掉的一句");
  expect(first).not.toContain("PAGE");
});

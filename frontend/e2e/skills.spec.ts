import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { readWritingRulesFromDisk } from "./lib/db";
import { readSettingsFile } from "./lib/settingsFile";
import type { World } from "./lib/world";

/**
 * 项目设置「技能」一栏在真后端上（`docs/skills-design.md` §4 §5）。
 *
 * jsdom 那一半（`src/settings/skills.test.tsx`）用的是照 §5 写的夹具；这里问的是夹具答不了的几件事：后端真的去
 * `<运行文件夹>/data/skills` 里扫、扫出来的先后和原因、开关真的落进全局设置文件、书里加了守则（后端照旧回写作守则那一项）屏幕上
 * 两类里都没有它、主页上也没有；以及两条失败路——列出来之后作者在磁盘上把技能改坏了（422）、挪走了（404），
 * 屏幕上说的是不是后端那句人话 / 前端那句、开关有没有退回去。
 *
 * 技能文件是**这条用例自己往临时运行文件夹里写的**（`world.runFolder`，`NAVELSTAR_HOME` 指着它），不碰仓库的 `data/`。
 * 写之前先核屏幕上那条路径就是临时的那一条——万一后端读的是别处，这里当场红，一个字都不往那儿写。
 *
 * 不拦网络（README 第 1 条）：开关发了什么用 `waitForRequest` 只听；改坏 / 挪走都是真的动磁盘。
 *
 * 截图放 `.tmp/skills-ui/`：书里「外部技能」那一类（两个文件技能 + 一个认不出的）、展开看正文、主页那一版、内置技能那一版。
 *
 * 作者 10-11：分割线以下并排两颗「内置技能」「外部技能」，点哪颗列哪一类、缺省「内置技能」、不记；写作守则那一项两类里都不列，
 * ~~「去管理」~~跟着没了。作者放进 `data/skills` 的在「外部技能」那一类（`showKind`）。
 *
 * 内置技能（`backend/builtin_skills`）在这一套里指到本次的临时目录（`world.builtinSkills`，`NAVELSTAR_BUILTIN_SKILLS`）：
 * 前两条一个内置技能都没有，第三条自己往里放。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/skills-ui");

const FIGHT_BODY = "写之前先定三件事：谁占上风、谁受了伤、这一场结束时局面变成什么样。\n\n- 一招一行，动作写结果。\n- 伤势要延续到下一场。";

const FIGHT = [
  "---",
  "name: 打斗场面",
  "description: 写打斗、对决、追逐场面时用——节奏、视角、伤势怎么写。",
  "---",
  FIGHT_BODY,
  "",
].join("\n");

const DIALOGUE = ["---", "name: 对话", "description: 写多人对话时用：谁先开口、怎么打断。", "---", "少用「说道」。", ""].join(
  "\n",
);

/** 列出来之后作者把它改坏了：开头那段里没写说明。 */
const FIGHT_WITHOUT_DESCRIPTION = ["---", "name: 打斗场面", "---", FIGHT_BODY, ""].join("\n");

const RULE = "人物对白里不用「说道」。";

function skillsDir(world: World): string {
  return join(world.runFolder, "data", "skills");
}

function putSkill(world: World, folder: string, files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) {
    const file = join(skillsDir(world), folder, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text, "utf-8");
  }
}

function putBuiltin(world: World, folder: string, files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) {
    const file = join(world.builtinSkills, folder, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text, "utf-8");
  }
}

/** 全局设置里记着关掉了哪几个技能（`skills.disabled`）；文件还没有时就是一个都没关。 */
function disabledOnDisk(world: World): string[] {
  // 读到后端写了一半的那一份会隔一会儿再读（`lib/settingsFile.ts`）。
  const settings = readSettingsFile(world) as { skills?: { disabled?: string[] } } | null;
  return settings?.skills?.disabled ?? [];
}

async function shoot(target: Locator, page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(5, 5);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/** 作品菜单 →「项目设置」→ 左边「技能」。 */
async function openSkills(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "作品菜单" }).click();
  await page.getByRole("button", { name: "项目设置" }).click();
  const settings = page.getByRole("dialog", { name: "项目设置" });
  await settings.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "技能" }).click();
  return settings;
}

const skillList = (scope: Locator) => scope.getByRole("list", { name: "技能清单" });
/** 一项文件技能那一行：认它的开关（名字里带技能名，作者看得见那几个字）。 */
const fileRow = (scope: Locator, name: string) =>
  skillList(scope).getByRole("listitem").filter({ has: scope.page().getByRole("checkbox", { name: `启用技能「${name}」` }) });
const kindTab = (scope: Locator, label: "内置技能" | "外部技能") =>
  scope.getByRole("tablist", { name: "技能分类" }).getByRole("tab", { name: label, exact: true });

/** 分割线下面那一组里点一颗。 */
async function showKind(scope: Locator, label: "内置技能" | "外部技能") {
  await kindTab(scope, label).click();
  await expect(kindTab(scope, label)).toHaveAttribute("aria-selected", "true");
}

test("技能：放进文件夹 → 重新读取、外部那一类列出来 → 关掉一个记进全局设置 → 看正文；书里加了守则，两类里都没有写作守则那一项；主页上同样", async ({
  page,
  world,
}) => {
  await page.goto("/");
  await expect(page.getByText("还没有卷章。这个包是空的——从下面三件事里挑一件开始，顺序随你。")).toBeVisible();
  const settings = await openSkills(page);

  // —— 文件夹还没有：照样写路径（就是临时运行文件夹那一条），说一句「建一个就行」，**不替作者建** ——
  await expect(settings.getByText("还没有这个文件夹，建一个就行。")).toBeVisible();
  await expect(settings.getByText(skillsDir(world), { exact: true })).toBeVisible();
  expect(existsSync(skillsDir(world))).toBe(false);
  // 缺省停在「内置技能」（这一套里一个内置的都没有）；「外部技能」那一类说怎么加。
  await expect(kindTab(settings, "内置技能")).toHaveAttribute("aria-selected", "true");
  await expect(skillList(settings).getByRole("listitem")).toHaveCount(0);
  await showKind(settings, "外部技能");
  await expect(settings.getByText("还没有外部技能：在上面的技能文件夹里建一个文件夹、放一个 SKILL.md，就会出现在这里。", { exact: true })).toBeVisible();

  // —— 作者往文件夹里放了两个好技能、一个认不出的（只有一份笔记、没有 SKILL.md），按「重新读取」——
  putSkill(world, "fight-scenes", { "SKILL.md": FIGHT, "refs/招式.md": "劈、挑、抹。\n" });
  putSkill(world, "dialogue", { "SKILL.md": DIALOGUE });
  putSkill(world, "旧笔记", { "笔记.txt": "还没整理。\n" });
  await settings.getByRole("button", { name: "重新读取" }).click();

  // 停在「外部技能」那一类：按名字（拼音：打 < 对 < 旧）。
  await expect(skillList(settings).getByRole("listitem")).toHaveText([/^打斗场面/, /^对话/, /^旧笔记/]);
  await expect(settings.getByText("还没有这个文件夹，建一个就行。")).toBeHidden();
  await expect(fileRow(settings, "打斗场面")).toContainText("skills/fight-scenes");
  await expect(settings.getByRole("checkbox", { name: "启用技能「打斗场面」" })).toBeChecked();
  // 认不出的：写原因（后端那句原话）、开关灰着、没勾。
  await expect(fileRow(settings, "旧笔记")).toContainText("认不出这个技能：这个文件夹里没有 SKILL.md");
  await expect(settings.getByRole("checkbox", { name: "启用技能「旧笔记」" })).toBeDisabled();
  await expect(settings.getByRole("checkbox", { name: "启用技能「旧笔记」" })).not.toBeChecked();
  // 内置那一类里没有作者的。
  await showKind(settings, "内置技能");
  await expect(skillList(settings).getByRole("listitem")).toHaveCount(0);
  await showKind(settings, "外部技能");

  // —— 关掉「对话」：发出去的只有 {enabled: false}，落进全局设置文件 ——
  const dialogue = settings.getByRole("checkbox", { name: "启用技能「对话」" });
  await expect(dialogue).toBeChecked();
  const sent = page.waitForRequest((request) => request.method() === "PUT" && request.url().endsWith("/api/skills/dialogue/enabled"));
  await dialogue.click();
  expect((await sent).postDataJSON()).toEqual({ enabled: false });
  await expect(dialogue).not.toBeChecked();
  await expect(dialogue).toBeEnabled();
  await expect.poll(() => disabledOnDisk(world)).toEqual(["dialogue"]);
  // 重读一遍还是关着的：屏幕上那个勾是后端那一份，不是这一页自己记的。
  await settings.getByRole("button", { name: "重新读取" }).click();
  await expect(skillList(settings).getByRole("listitem")).toHaveText([/^打斗场面/, /^对话/, /^旧笔记/]);
  await expect(dialogue).not.toBeChecked();

  // —— 书里加一条守则（后端的技能清单里写作守则那一项就有了 1 条）：回到「技能」，两类里都没有它，也没有「去管理」 ——
  await settings.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "写作守则" }).click();
  await settings.getByRole("button", { name: "＋ 新增一条" }).click();
  await settings.getByRole("textbox", { name: "新的写作守则" }).fill(RULE);
  await settings.getByRole("button", { name: "添加", exact: true }).click();
  // 等的是库里真有这一条，不是屏幕上那一行（屏幕是先画的）。
  await expect.poll(() => readWritingRulesFromDisk(world.packagePath)).toEqual([{ text: RULE, enabled: true }]);
  const listed = (await (await page.request.get(`${world.baseURL}/api/skills`)).json()) as { skills: { id: string; ruleCount: number | null }[] };
  expect(listed.skills.find((one) => one.id === "managed:writing-rules")?.ruleCount).toBe(1);
  await settings.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "技能" }).click();
  // 换栏回来是新挂上的：不记，缺省「内置技能」。
  await expect(kindTab(settings, "内置技能")).toHaveAttribute("aria-selected", "true");
  await expect(skillList(settings).getByRole("listitem")).toHaveCount(0);
  await showKind(settings, "外部技能");
  await expect(skillList(settings).getByRole("listitem")).toHaveText([/^打斗场面/, /^对话/, /^旧笔记/]);
  await expect(settings.getByRole("button", { name: "去管理" })).toHaveCount(0);
  await expect(settings.locator('[data-skill="managed:writing-rules"]')).toHaveCount(0);
  await shoot(settings, page, "skills-list.png");

  // —— 点一行看正文：开头那段去掉了，文件夹里别的文件列出来 ——
  const fight = fileRow(settings, "打斗场面");
  await fight.getByRole("button", { name: /^打斗场面/ }).click();
  await expect(fight.getByText("一招一行，动作写结果。", { exact: false })).toBeVisible();
  await expect(fight).not.toContainText("description:");
  await expect(fight.getByText("refs/招式.md", { exact: true })).toBeVisible();
  await shoot(settings, page, "skills-expanded.png");
  await fight.getByRole("button", { name: /^打斗场面/ }).click();

  // —— 主页：后端手里还开着这本书、照样回写作守则那一项，屏幕上不许有 ——
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();
  await page.getByRole("button", { name: "回到书架" }).click();
  await page.getByRole("button", { name: /^⚙?\s*设置$/ }).click();
  const general = page.getByRole("dialog", { name: "设置" });
  await general.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "技能" }).click();
  await expect(kindTab(general, "内置技能")).toHaveAttribute("aria-selected", "true");
  await showKind(general, "外部技能");
  await expect(skillList(general).getByRole("listitem")).toHaveText([/^打斗场面/, /^对话/, /^旧笔记/]);
  await expect(general.getByRole("button", { name: "去管理" })).toHaveCount(0);
  await shoot(general, page, "skills-home.png");
});

test("技能：列出来之后磁盘上改坏了（422 后端那句原样上屏）、挪走了（404 说已经不在了），开关都退回去、设置里什么都没记", async ({
  page,
  world,
}) => {
  putSkill(world, "fight-scenes", { "SKILL.md": FIGHT });
  putSkill(world, "dialogue", { "SKILL.md": DIALOGUE });
  await page.goto("/");
  await expect(page.getByText("还没有卷章。这个包是空的——从下面三件事里挑一件开始，顺序随你。")).toBeVisible();
  const settings = await openSkills(page);
  await showKind(settings, "外部技能");
  await expect(skillList(settings).getByRole("listitem")).toHaveText([/^打斗场面/, /^对话/]);

  // —— 422：作者在磁盘上删掉了说明，再点开关 ——
  writeFileSync(join(skillsDir(world), "fight-scenes", "SKILL.md"), FIGHT_WITHOUT_DESCRIPTION, "utf-8");
  const fight = settings.getByRole("checkbox", { name: "启用技能「打斗场面」" });
  const refused = page.waitForResponse((response) => response.url().endsWith("/api/skills/fight-scenes/enabled"));
  await fight.click();
  expect((await refused).status()).toBe(422);
  await expect(fileRow(settings, "打斗场面").getByRole("status")).toHaveText(
    "这个技能认不出来（缺少说明（description）），改好了才能启用或停用。",
  );
  await expect(fight).toBeChecked();
  await expect(fight).toBeEnabled();

  // —— 404：作者把「对话」整个文件夹挪走了，再点开关 ——
  rmSync(join(skillsDir(world), "dialogue"), { recursive: true });
  const dialogue = settings.getByRole("checkbox", { name: "启用技能「对话」" });
  const missing = page.waitForResponse((response) => response.url().endsWith("/api/skills/dialogue/enabled"));
  await dialogue.click();
  expect((await missing).status()).toBe(404);
  await expect(fileRow(settings, "对话").getByRole("status")).toHaveText(
    "这个技能已经不在了——可能刚从文件夹里挪走了。按「重新读取」看看。",
  );
  await expect(dialogue).toBeChecked();
  expect(disabledOnDisk(world)).toEqual([]);

  // —— 照那句话按「重新读取」：挪走的不在了，改坏的写原因、开关灰着 ——
  await settings.getByRole("button", { name: "重新读取" }).click();
  await expect(skillList(settings).getByRole("listitem")).toHaveText([/^打斗场面/]);
  await expect(fileRow(settings, "打斗场面")).toContainText("认不出这个技能：缺少说明（description）");
  await expect(fight).toBeDisabled();
  await expect(fight).not.toBeChecked();
});

const OPENING = ["---", "name: 开书构思", "description: 开一本新书、定核心卖点和主线时用。", "---", "先写一句话卖点，再定主角要什么。", ""].join(
  "\n",
);
const FIGHT_BUILTIN = ["---", "name: 打斗（内置版）", "description: 内置的打斗写法。", "---", "内置那一份的正文。", ""].join("\n");

test("内置技能：来源写「内置」、能关能开、展开看得到参考文件；作者放一个同名文件夹 → 换成作者那份、挪到「外部技能」那一类", async ({ page, world }) => {
  // 先核这一套的内置技能文件夹是临时的那一个，才往里写。
  expect(world.builtinSkills.startsWith(world.dir)).toBe(true);
  putBuiltin(world, "开书构思", { "SKILL.md": OPENING, "refs/卖点.md": "一句话说清这本书凭什么好看。\n" });
  putBuiltin(world, "fight-scenes", { "SKILL.md": FIGHT_BUILTIN });
  await page.goto("/");
  await expect(page.getByText("还没有卷章。这个包是空的——从下面三件事里挑一件开始，顺序随你。")).toBeVisible();
  const settings = await openSkills(page);

  // —— 作者的技能文件夹还没有，内置的照样列出来（缺省就是「内置技能」那一类），来源写「内置」，不写 skills/… ——
  await expect(kindTab(settings, "内置技能")).toHaveAttribute("aria-selected", "true");
  await expect(skillList(settings).getByRole("listitem")).toHaveText([/^打斗（内置版）/, /^开书构思/]);
  await expect(settings.getByText("还没有这个文件夹，建一个就行。")).toBeVisible();
  const opening = fileRow(settings, "开书构思");
  await expect(opening.getByText("内置", { exact: true })).toBeVisible();
  await expect(opening).not.toContainText("skills/");
  await expect(fileRow(settings, "打斗（内置版）").getByText("内置", { exact: true })).toBeVisible();

  // —— 展开：正文和 refs/卖点.md ——
  await opening.getByRole("button", { name: /^开书构思/ }).click();
  await expect(opening.getByText("先写一句话卖点，再定主角要什么。")).toBeVisible();
  await expect(opening.getByText("refs/卖点.md", { exact: true })).toBeVisible();
  await shoot(settings, page, "skills-builtin.png");
  await opening.getByRole("button", { name: /^开书构思/ }).click();

  // —— 关掉内置的「开书构思」：按 id 落进全局设置；重读还是关着 ——
  const toggle = settings.getByRole("checkbox", { name: "启用技能「开书构思」" });
  await expect(toggle).toBeChecked();
  const sent = page.waitForRequest(
    (request) => request.method() === "PUT" && decodeURIComponent(request.url()).endsWith("/api/skills/开书构思/enabled"),
  );
  await toggle.click();
  expect((await sent).postDataJSON()).toEqual({ enabled: false });
  await expect.poll(() => disabledOnDisk(world)).toEqual(["开书构思"]);
  await settings.getByRole("button", { name: "重新读取" }).click();
  await expect(skillList(settings).getByRole("listitem")).toHaveText([/^打斗（内置版）/, /^开书构思/]);
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect.poll(() => disabledOnDisk(world)).toEqual([]);
  await expect(toggle).toBeChecked();

  // —— 作者往自己的文件夹里放一个同名的 fight-scenes：内置那一份整个让开（内置那一类里没了），作者那份在「外部技能」那一类，
  //    来源换成 skills/fight-scenes、正文是作者的 ——
  putSkill(world, "fight-scenes", { "SKILL.md": FIGHT });
  await settings.getByRole("button", { name: "重新读取" }).click();
  await expect(skillList(settings).getByRole("listitem")).toHaveText([/^开书构思/]);
  await showKind(settings, "外部技能");
  await expect(skillList(settings).getByRole("listitem")).toHaveText([/^打斗场面/]);
  const fight = fileRow(settings, "打斗场面");
  await expect(fight).toContainText("skills/fight-scenes");
  await expect(fight).not.toContainText("内置");
  await fight.getByRole("button", { name: /^打斗场面/ }).click();
  await expect(fight.getByText("一招一行，动作写结果。", { exact: false })).toBeVisible();
  await expect(fight).not.toContainText("内置那一份的正文。");
});

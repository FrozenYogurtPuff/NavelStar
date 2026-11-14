import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { readChapterTextFromDisk } from "./lib/db";
import type { World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 丙 #7 的后一半：**还原之后，写入链手上那份「已确认状态」有没有跟着换世界。**
 *
 * `restore.spec.ts` 守的是前一半——还原那一刻压在防抖里的字，不会到点自己发出去。
 * 这一条守的是它后面那一步。链上指着「旧包」的东西不止一样：除了待发的补丁，还有
 * 每一槽的**已确认值**，和上一次失败留下的**痕迹**（`keepFailed`、那句话、顶栏那
 * 颗点）。包换了、这些不跟着换，作者会撞上两件事：
 *
 * 1. 还原前那批发不出去的字，事后自己钻回**还原出来的**那个包里——磁盘上悄悄回到
 *    还原前，屏幕上一个字都不说（场景甲，所以收尾那一句问磁盘）；
 * 2. 还原之后再有一次别的失败回滚，链拿**旧包的**已确认值去对账，对不上，于是重
 *    新排一笔根本没人碰过的正文写入——作者刚才动的是作品名，却看到一句讲正文的话
 *    （场景乙的后半段）。
 *
 * 组件层各有一条对着它们：`src/timeline.test.tsx` 的
 * 「回滚放回来的是还原后的那一份，还原前压在防抖里的字也不会再发出去」和
 * 「还原把还原前那次失败的痕迹一并收起来」。那一层守得住，这一层此前看不见。
 *
 * ## 「让写入失败」这件事是怎么造出来的
 *
 * **把后端真的停掉，没有拦网络。** 页面是 vite 发的，vite 一直活着；停掉的是
 * `/api` 那一端。请求照旧走同一个地址、同一条反代，反代自己在 `vite.config.ts` 的
 * `proxy.on("error")` 里回 503 `backend_unreachable`——那是产品的配置，不是这一层
 * 写的；前端照 `api/writes.ts` 把 502–504 翻成 `unreachable`，作者读到的是产品自己
 * 那句「无法连接本机服务。」。从头到尾没有一行测试代码站在请求路上。
 * 两个动作在 `lib/world.ts` 的 `stopBackend()` / `startBackend()`，那里写了为什么。
 */

// ~~〔＋新建章〕给的默认名~~——那颗按钮 2026-09-12（129-FE）撤了；今天空包上的「建第一章」建出来的就叫这个
// （和「＋ 添加章」同一条 `createUnnamedChapterIn`；~~「新的一章」~~ 2026-10-05 起不再用）。建完左栏那一行是章名框，
// 这一条没在那儿起名、直接点了正文：点别处不改名，那一章就叫「未命名」。
const CHAPTER_TITLE = "未命名";
const LABEL = "开工那一版";
const FIRST = "他推开门，海风把桌上的纸吹得翻了个身。";
const SECOND = "后来他把门关上了，风就停在窗外。";
const THIRD = "这一段是后端关掉之后打的，它一次都没能进包。";

/**
 * 作者读到的那两句，产品自己拼的（`api/writeQueue.ts` 的 `failureSentence`）。
 *
 * 正文那一句里章的名字带号：主语是 `chapterLabel` 拼的（`session.tsx` 正文槽的 `describe`，
 * 那里写了为什么——横条上一个孤零零的章名，作者不知道丢的是哪一章）。~~从前写的是
 * 「正文「新的一章」…」~~，那是章号还不上屏的时候；2026-09-10 起章号是系统管的派生字段
 * （作者：「就不允许章名写第几章。直接替章名做主。」），空包上建出来的第一章就是「第1章」。
 */
const MANUSCRIPT_KEPT = `正文「第1章 ${CHAPTER_TITLE}」还没存进包里——你写的字还在，没有丢。原因：无法连接本机服务。`;
const titleRolledBack = (title: string) =>
  `作品「${title}」的改动没能存进包里，刚才的改动已经还原。原因：无法连接本机服务。`;

// 下面三个助手是从 `restore.spec.ts` 原样抄过来的。**故意抄而不是抽出去共用**：
// 抽出去要改那条已经在跑的用例，而这一单要拿它当「我没碰现有那四条」的字节证据。
// 它们认的是同一批作者看得见的文字，不是另起一套说法。

function saveStatus(page: Page) {
  return page.locator("[data-book-title-row]").getByText(/^(已保存|保存中|未保存)$/);
}

async function waitSaved(page: Page) {
  await expect(saveStatus(page)).toHaveText("保存中");
  await expect(saveStatus(page)).toHaveText("已保存");
}

async function openHistory(page: Page) {
  await railItem(page, "更多").click();
  await page.getByRole("button", { name: "历史版本…" }).click();
  return page.getByRole("dialog", { name: "历史版本" });
}

/**
 * 列表里叫这个名字的那一行。**认名字那一格、整句相等**：按无障碍名找是子串，H2b 起「当前」那一行的摘要
 * 「与「开工那一版」相同」里也有这个名字。
 */
function versionRow(history: Locator, label: string): Locator {
  return history.getByRole("option").filter({
    has: history.page().locator("[data-row-title]").getByText(label, { exact: true }),
  });
}

/**
 * 两条用例共同的前半段：**把链带到「手上真的压着一段发不出去的字」那一刻。**
 *
 * README 里那句「还原那一刻链上是空的」说的是 `restore.spec.ts` 那条老用例的走法
 * （它一路都写得进去，链上只剩防抖里那一批）。这两条问的是另一件事，所以这里要的
 * 是**链上真的有东西**：一段 keep 失败、被放回合并器等重发的正文。
 *
 * 顺序里有两处是有讲究的，写在下面各自那一步上。
 */
async function parkAFailedParagraph(page: Page, world: World) {
  await page.goto("/");

  // 空包上唯一的建章入口：结构树里那颗「建第一章」（~~〔＋新建章〕~~ 2026-09-12 撤了；
  // 卷上的〔＋〕要先有卷或「未分卷」那一行，空包上两样都没有）。
  await page.getByRole("button", { name: "建第一章" }).click();
  const manuscript = page.getByRole("textbox", { name: "章节正文" });
  await expect(manuscript).toBeVisible();

  // ① 第一段，存住。**还原要回到的就是这一份。**
  await manuscript.click();
  await manuscript.pressSequentially(FIRST);
  await waitSaved(page);

  // ② 手动保存一份，起个名字（~~「存一份」~~，2026-09-30 面板重做：顶栏「手动保存」就地起名，回车就存）。
  const history = await openHistory(page);
  await history.locator("header").getByRole("button", { name: "手动保存" }).click();
  const name = history.getByRole("textbox", { name: "版本名称" });
  await name.fill(LABEL);
  await name.press("Enter");
  await expect(history.getByRole("status")).toBeVisible();
  await expect(versionRow(history, LABEL)).toBeVisible();
  await history.getByRole("button", { name: "关闭历史版本" }).click();
  await expect(history).toBeHidden();

  /**
   * ③ 第二段，**也存住**。
   *
   * 这一段是给「已确认值」用的，不是给屏幕用的：存住之后链手上那份已确认的正文
   * 就走到了第一段＋第二段，比那个存档点新。还原会把包退回只有第一段的那一份，
   * 于是「已确认值有没有跟着换世界」这句话才有一个看得出来的答案——少了这一步，
   * 已确认值和还原出来的包碰巧一样，换不换都看不出区别。
   */
  await manuscript.click();
  await page.keyboard.press("End");
  await manuscript.pressSequentially(SECOND);
  await waitSaved(page);

  // ④ 把后端真的停掉。往后每一笔写入都会失败，页面照样活着。
  await world.stopBackend();

  // ⑤ 第三段：这一笔必失败。正文是 keep（决策 A2）——屏幕上留着，那一项回到合并器
  // 里等重发。等的是产品自己那句话，不是计时器。
  await manuscript.click();
  await page.keyboard.press("End");
  await manuscript.pressSequentially(THIRD);
  await expect(page.getByRole("alert")).toContainText(MANUSCRIPT_KEPT);

  /**
   * ⑥ 作者看到顶栏变红，点过去看是哪一笔没存住。
   *
   * **这一下不是装饰，它决定后面那一步问的是什么。** 光标离开任何一格可打字的地
   * 方，会话就把压着的写入 flush 一次（`session.tsx` 那个 capture 阶段的 blur
   * 监听）。而下一步是「把后端起回来、再去开历史版本」——开菜单要点一下，那一下
   * 同样会把光标从正文里带走。两件事的差别只在**那一次 flush 发生时后端在不在**：
   * 让它发生在这里（后端还关着），那一项失败之后原样回到合并器；让它拖到后端起
   * 回来之后，它会当场成功，链上就空了——这条用例要问的东西也就跟着没了。
   *
   * 上面那句断言已经证明前一轮失败落了地（`handleFailure` 是先把这一项放回合并器
   * 再喊那句话的），所以这里点下去的时候链上确实还压着东西。
   */
  // ~~顶栏（`banner`）那颗保存状态~~：作者 11-14 批的左侧导航拆了顶栏，保存状态挪到列表栏最上面那一行（书名右边）。
  await page
    .locator("[data-book-title-row]")
    .getByRole("button", { name: "未保存——去看是哪一笔没存住" })
    .click();

  return manuscript;
}

/**
 * 开历史版本、把那个名字的那一行还原回来：点那一行，详情里「还原到此版本」，确认。
 *
 * 2026-09-30 起还原之后面板不关：等面板里那句回执出来（还原落了地、列表刷新了、「当前」下面多出「还原前」），再把面板
 * 关掉——后面那几步要点正文、点顶栏，面板开着会挡住。
 */
async function restoreTo(page: Page, label: string) {
  const history = await openHistory(page);
  await versionRow(history, label).click();
  await history.getByRole("button", { name: "还原到此版本" }).click();
  const confirm = page.getByRole("dialog", { name: "还原确认" });
  await confirm.getByRole("button", { name: "还原" }).click();
  await expect(history.getByRole("status")).toContainText(`已还原到「${label}」`);
  await expect(history.getByRole("listbox").getByRole("option").nth(1)).toContainText("还原前");
  await history.getByRole("button", { name: "关闭历史版本" }).click();
  await expect(history).toBeHidden();
}

test("还原前那批发不出去的字，还原之后不会再钻进包里", async ({ page, world }) => {
  /*
    EXP-BATCH2 单 4 起：后端回来以后那一批会自己存上（M1 自动重试），还原之前也先等存完（B8）——所以那一批落在「还原前」那一份里，
    ~~一直挂在链上到还原那一刻~~。这条问的还是同一件事：还原出来的那个包里没有它们，之后也不会再被谁发进去。
  */
  const manuscript = await parkAFailedParagraph(page, world);

  // 后端起回来。同一个端口、同一个包、同一份 env——起回来的这一个和刚才停掉的那
  // 个是同一套世界，不是另起一摊。
  await world.startBackend();

  await restoreTo(page, LABEL);

  // 屏幕先说一遍：回到第一段。
  const restored = page.getByRole("textbox", { name: "章节正文" });
  await expect(restored).toContainText(FIRST);
  await expect(restored).not.toContainText(SECOND);
  await expect(restored).not.toContainText(THIRD);

  /**
   * 还原完，作者点进正文，又去翻了一眼历史版本。
   *
   * **这两下就是这条用例的手术刀。** 点进正文再点走，光标离开可打字的那一格，会话
   * 把合并器里压着的东西 flush 一次——而这一次后端是活着的，发得出去。链上要是还留
   * 着还原前那一批（属于旧包的第一段＋第二段＋第三段），它这时候就会落进**还原出来
   * 的**那个包里，把作者刚还原回来的第一段盖掉。
   *
   * 屏幕上什么都不会变：正文那一槽的已确认值不上屏（决策 A2），顶栏也只会从「已
   * 保存」走一趟再回到「已保存」。所以收尾那一句必须问磁盘。
   */
  await manuscript.click();
  const reopened = await openHistory(page);
  await reopened.getByRole("button", { name: "关闭历史版本" }).click();
  await expect(reopened).toBeHidden();

  /**
   * 等的是可观察状态，不是时长：**「已保存」意味着链空了**——在途为 0、合并器里没
   * 有待发的、也没有挂着的失败（`writeQueue.ts` 的 `submit` 那句 finally）。链上真
   * 有东西被刚才那一下发出去，这一句会等它落地；链上本来就是空的，它当场就成立。
   */
  await expect(saveStatus(page)).toHaveText("已保存");

  // —— 屏幕说完了。下面这一句是作品说的。——
  const onDisk = readChapterTextFromDisk(world.packagePath, CHAPTER_TITLE);
  expect(onDisk).toContain(FIRST);
  expect(onDisk).not.toContain(SECOND);
  expect(onDisk).not.toContain(THIRD);
});

test("还原把还原前那次失败的痕迹收起来，链手上那份已确认值也跟着换了世界", async ({
  page,
  world,
}) => {
  const RENAMED = "暂定的名字";
  const BEFORE_RESTORE = "还原前改的名字";
  const renameWork = async (title: string) => {
    await page.locator("[data-book-title-row]").getByRole("button", { name: "给作品起名" }).click();
    await page.getByRole("textbox", { name: "作品名" }).fill(title);
    await page.getByRole("textbox", { name: "作品名" }).press("Enter");
  };

  await parkAFailedParagraph(page, world);
  await world.startBackend();

  /*
    ~~还原之前，那道痕迹（停着的那一段正文）在屏幕上~~：EXP-BATCH2 单 4 起后端回来那一段自己就存上了（M1 自动重试），而挂着一笔还能重发的失败时
    整书还原是拦下的（B8，同切换书那一道）——「还原时还挂着一段没存上的正文」这条路不再有。还原前能挂着的只剩已经退回的那一种失败：先等那一段
    存上，再关后端改一次作品名（立刻发出、失败回滚），起回后端——那道痕迹（横条那句话、顶栏的「未保存」）还在屏幕上，还原照常放行
    （`leaveGate`：按下之前就挂着、已经退回的那种放行）。还原要收起来的就是它。
  */
  await expect(page.getByRole("alert")).toBeHidden({ timeout: 45_000 });
  await expect(saveStatus(page)).toHaveText("已保存");
  await world.stopBackend();
  await renameWork(BEFORE_RESTORE);
  await expect(page.getByRole("alert")).toContainText(titleRolledBack(BEFORE_RESTORE));
  await world.startBackend();
  await expect(page.getByRole("alert")).toContainText(titleRolledBack(BEFORE_RESTORE));

  await restoreTo(page, LABEL);

  /**
   * 一、**看得见的那一半：痕迹收起来了。**
   *
   * 那句话讲的是一个已经不存在的包里的一笔写入。新包是刚从磁盘读出来的，屏幕上每
   * 一个字都在包里——横条、顶栏那颗点、链自己记着的那个 `failed` 是同一件事的三个
   * 说法，留下任意一个，作者读到的都是一句讲旧世界的话。
   */
  await expect(page.getByRole("alert")).toBeHidden();
  await expect(saveStatus(page)).toHaveText("已保存");
  const restored = page.getByRole("textbox", { name: "章节正文" });
  await expect(restored).toContainText(FIRST);
  await expect(restored).not.toContainText(THIRD);

  /**
   * 二、**看不见的那一半：链手上那份已确认值也换了世界。**
   *
   * 下面这一段问的是它。再关一次后端，然后改作品名——作品名是立刻发出、失败回滚的
   * 那一类，所以这一笔失败会触发一次整链回滚，而回滚做的事正是「拿各槽的已确认值
   * 去对屏幕上的账」。已确认值要是还停在还原前（第一段＋第二段），对账就会对不上，
   * 链于是重新排一笔**正文**写入——作者明明只动了作品名。
   */
  await world.stopBackend();

  await renameWork(RENAMED);

  const notice = page.getByRole("alert");
  await expect(notice).toContainText(titleRolledBack(RENAMED));

  /**
   * **这是这一套里第二处固定时长的等待**（另一处在 `restore.spec.ts` ⑥，那里写了
   * 同一条理由）。
   *
   * 要等的又是「一件本不该发生的事没有发生」：那一笔本不该存在的正文写入，会先在
   * 合并器里压 `WRITE_DELAY = 300` 毫秒，再自己发出去、再失败、再把横条上这句话换
   * 成一句讲正文的话。没有任何可观察状态会为「它没被排进来」变一次——横条在两种结
   * 局里都亮着，只是**说的话不一样**。所以只能让那一轮真的过去，再回头读这句话。
   *
   * 1500 是那 300 的五倍，另外还留出一次真实往返（这一轮后端是关着的，那一次往返
   * 是反代当场回的 503）。数字松一点只会让这条用例慢一点，紧了才会让它变成一条测
   * 不出东西的绿。
   */
  await page.waitForTimeout(1500);

  // 横条上还是作者刚才动的那一样东西。**没有多出一笔正文写入**，所以也没有那句讲
  // 正文的话——它是这一整段唯一的证人。
  await expect(notice).toContainText(titleRolledBack(RENAMED));
  await expect(notice).not.toContainText("正文");
});

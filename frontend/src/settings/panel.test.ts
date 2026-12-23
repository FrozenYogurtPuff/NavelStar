import { describe, expect, it } from "vitest";
import { REASONING_EFFORTS, type ProviderProfile } from "../api/settings";
// tsconfig 没开 resolveJsonModule，照 `contextList.golden.test.ts` 用 `?raw`。
import modelSettingsRaw from "../../../contracts/model-settings.json?raw";
import {
  apiKeyForProvider,
  apiKeyForSave,
  baseUrlChanged,
  categoriesFor,
  effortChoice,
  EFFORT_LABELS,
  KEY_CONFIGURED_PLACEHOLDER,
  KEY_EMPTY_PLACEHOLDER,
  KEY_NOT_NEEDED,
  KEY_NOT_NEEDED_PLACEHOLDER,
  keyPlaceholder,
  keyStatusLabel,
  modelPool,
  newProfile,
  NEW_PROFILE_NAME,
  NO_PROFILES_YET,
  showsOtherProviderKeyNote,
  SETTINGS_CATEGORIES,
  storageNote,
  UNTOUCHED_KEY,
  WORKS_CATEGORY_LABEL,
  worksRootLocked,
} from "./panel";

describe("apiKey 的三态", () => {
  /*
    后端 `settings.py:104`：`saved = provider.get("apiKey", "") if api_key is None
    else api_key`。三条各自对应一件作者做过的事，混一条就会丢掉其中一件。
  */
  it("没碰过输入框 → null（保持不变）", () => {
    expect(apiKeyForSave(UNTOUCHED_KEY)).toBeNull();
  });

  it("碰过、清空 → 空串（显式清除），不是 null", () => {
    // 这两件事在界面上都是「输入框是空的」，发出去必须不一样：null 会让作者
    // 以为自己删掉了 key，而它还在配置文件里。
    expect(apiKeyForSave({ touched: true, value: "" })).toBe("");
  });

  it("碰过、填了 → 原样覆盖", () => {
    expect(apiKeyForSave({ touched: true, value: "sk-live-abcd" })).toBe("sk-live-abcd");
  });
});

describe("key 的状态说明只用遮蔽串", () => {
  it("没配就说没配", () => {
    expect(keyStatusLabel({ configured: false, hint: null }, false)).toBe("未配置");
  });

  it("配了但短到没有末四位时，只说配了", () => {
    expect(keyStatusLabel({ configured: true, hint: null }, false)).toBe("已配置");
  });

  it("有末四位就带上——那是服务端给的遮蔽串，不是 key", () => {
    expect(keyStatusLabel({ configured: true, hint: "…f4a2" }, false)).toBe("已配置 · …f4a2");
  });

  it("**「无需」压过「已配置」**：磁盘上还留着的那把不算数", () => {
    /*
      keyless 的档案磁盘上可能还躺着一把旧 key（作者自己写进配置文件的），后端读
      模型列表时不会发它（合同 §7）。这里要是照着 `configured` 说「已配置 · …f4a2」，
      作者就会以为那把 key 还在被用——他会拿这条去解释一次连不上，而真正的原因在
      别处。
    */
    expect(keyStatusLabel({ configured: true, hint: "…f4a2" }, true)).toBe(KEY_NOT_NEEDED);
    expect(keyStatusLabel({ configured: false, hint: null }, true)).toBe(KEY_NOT_NEEDED);
  });
});

describe("A2 已配置时输入框里那串圆点", () => {
  /*
    这一版界面上不再挂「已配置 · …cdef」那个标签了（作者：不需要在这里显示）。
    「配过一把」这件事改由输入框的 placeholder 表示。上面那个 describe 留着，
    理由和后端那个 `hint` 字段一样：它是前端这一侧唯一把「回显只能是遮蔽串」
    写成代码的地方，「这一版不显示」不等于「不要了」。
  */

  it("只看「配过没有」和「需不需要」这两个布尔", () => {
    expect(keyPlaceholder(true, false)).toBe(KEY_CONFIGURED_PLACEHOLDER);
    expect(keyPlaceholder(false, false)).toBe(KEY_EMPTY_PLACEHOLDER);
  });

  it("个数写死，和真 key 的长度无关", () => {
    /*
      长度本身也是信息。照着长度画圆点，屏幕上就多了一条关于那把 key 的事实，
      而前端连它有多长都不该知道——服务端回来的只有 `{configured, hint}`。

      入参只有布尔这件事本身就是这条约束的实现：`keyPlaceholder` 拿不到长度，所以
      它画不出长度。谁想让圆点跟着长度走，得先改签名，改签名就得先经过这里。

      **原案在这一行断的是 `toHaveLength(1)`——只收一个布尔。** 波 3 给 key 加了
      第三态「无需」，而这一格是作者唯一看得见的那一格（另一个 `keyStatusLabel`
      至今没有任何界面代码渲染），三态只能落在这里，签名于是成了两个布尔。

      **改的是那个数字，守的还是同一件事**：入参里没有任何一样东西能带进 key 的
      内容或长度。多一个布尔泄漏不了什么——布尔只有两个取值。真正要拦的是「入参里
      出现 `MaskedApiKey`、或一个字符串型的 key」，而那种改法得先从这一行踩过去。
    */
    expect(KEY_CONFIGURED_PLACEHOLDER).toMatch(/^•+$/);
    expect(KEY_CONFIGURED_PLACEHOLDER).toHaveLength(6);
    expect(keyPlaceholder).toHaveLength(2);

    /*
      光数入参个数有两个洞：签名写着两个、函数体里读 `arguments[2]`，`length` 照样
      是 2；写成 `hint: string | null = null` 也一样——**带默认值的形参不计入
      `Function.length`**。所以再问一遍同一件事，这次问的是行为——**多塞几样像 key
      的东西进去，画出来的必须一个字都不变**。这一格显示什么，只由那两个布尔决定。

      这一条不和隔壁那几条等值断言重复：它们各自钉的是「这一种入参该画什么」，
      拦不住一个从第三个位置偷偷读东西的实现（它们只用两个实参调用）。
    */
    const sneak = keyPlaceholder as unknown as (...args: unknown[]) => string;
    const KEY_SHAPED = ["sk-live-abcdef1234", { configured: true, hint: "…f4a2" }, 18];
    expect(sneak(true, false, ...KEY_SHAPED)).toBe(keyPlaceholder(true, false));
    expect(sneak(false, false, ...KEY_SHAPED)).toBe(keyPlaceholder(false, false));
    expect(sneak(true, true, ...KEY_SHAPED)).toBe(keyPlaceholder(true, true));
    expect(sneak(false, true, ...KEY_SHAPED)).toBe(keyPlaceholder(false, true));
  });

  it("圆点串里没有 hint 的任何一部分", () => {
    // 不许「圆点 + 末四位」那种折中：那只是把 `keyStatusLabel` 搬进了 placeholder，
    // 屏幕上照样挂着那把 key 的末四位。
    expect(KEY_CONFIGURED_PLACEHOLDER).not.toMatch(/[0-9a-zA-Z…]/);
  });

  it("没配过就还是那句空态提示，不是圆点", () => {
    // 一个已经画上圆点的空框会让作者以为里面有东西，他不会去填——然后每一次对话
    // 都因为没有 key 而失败。
    expect(keyPlaceholder(false, false)).not.toContain("•");
  });

  it("**勾了「无需」之后那一格里一个圆点都没有**", () => {
    /*
      这一格此刻是 `disabled` 的，作者填不进东西。再画上一串圆点，屏幕上就同时说着
      「这儿有一把 key」和「这儿不需要 key」，而他能做的只有猜。`configured` 为真
      时也一样——磁盘上那把旧的不算数。
    */
    expect(keyPlaceholder(true, true)).toBe(KEY_NOT_NEEDED_PLACEHOLDER);
    expect(keyPlaceholder(false, true)).toBe(KEY_NOT_NEEDED_PLACEHOLDER);
    expect(KEY_NOT_NEEDED_PLACEHOLDER).not.toContain("•");
  });

  it("「无需」这几个字只有一份，三处用的是同一个常量", () => {
    // 勾选框的标签、状态说明、这一格的空态提示说的是同一件事。写三遍就会有一天
    // 只改到其中两遍，而它们挨在一起，作者一眼就看见两种说法。
    expect(KEY_NOT_NEEDED_PLACEHOLDER).toContain(KEY_NOT_NEEDED);
    expect(keyStatusLabel({ configured: true, hint: "…f4a2" }, true)).toContain(KEY_NOT_NEEDED);
  });
});

describe("启用池的候选", () => {
  it("拉回来的、已勾上的、手填的三份并起来，顺序稳定且去重", () => {
    expect(modelPool(["a", "b"], ["b", "c"], ["c", "d"])).toEqual(["a", "b", "c", "d"]);
  });

  it("一次拉取失败也不会让已经勾上的从列表里消失", () => {
    // 配置文件里它还在。列表里没了，作者会以为自己的选择被吃了。
    expect(modelPool([], ["gpt-4o-mini"], [])).toEqual(["gpt-4o-mini"]);
  });

  it("空串不算一个模型名", () => {
    expect(modelPool([""], [""], [""])).toEqual([]);
  });
});

/**
 * 思考深度五档（作者 10-05：「low, mid, high, xhigh, max」）。档位、屏幕上的字、旧值怎么读，**和后端读同一份合同**
 * （`contracts/model-settings.json` 的 `reasoningEffort`；后端那一半在 `backend/tests/test_settings.py`）。
 *
 * ~~界面只出三档 + 「不指定」，认不出的一律「不指定」~~——五档滑动条之后没有「不指定」也没有 `none`。
 */
describe("思考深度的五档", () => {
  const contract = (JSON.parse(modelSettingsRaw) as {
    reasoningEffort: { levels: string[]; labels: Record<string, string>; legacy: Record<string, string> };
  }).reasoningEffort;

  it("五档、五个词，和合同是同一份；mid 只是 medium 的字", () => {
    expect([...REASONING_EFFORTS]).toEqual(contract.levels);
    expect([...REASONING_EFFORTS]).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(EFFORT_LABELS).toEqual(contract.labels);
    expect(REASONING_EFFORTS.map((level) => EFFORT_LABELS[level])).toEqual(["low", "mid", "high", "xhigh", "max"]);
  });

  it.each(["low", "medium", "high", "xhigh", "max"])("存着 %s 就停在 %s", (stored) => {
    expect(effortChoice(stored)).toBe(stored);
  });

  /**
   * 证伪：「旧 null 显示空白」（`effortChoice(null)` 回 `null` / 空串）——红在第一句。
   */
  it("旧设置照合同读：不指定（null）当 medium、none 当 low、认不出的同 null", () => {
    expect(effortChoice(null)).toBe(contract.legacy.null);
    expect(effortChoice(null)).toBe("medium");
    expect(effortChoice("none")).toBe(contract.legacy.none);
    expect(effortChoice("none")).toBe("low");
    expect(effortChoice("ultra")).toBe(contract.legacy.unknown);
    // 屏幕上的字不是存的值：存着 "mid" 的（不该有，万一有）也按认不出的读。
    expect(effortChoice("mid")).toBe("medium");
  });
});

describe("左侧分类", () => {
  /**
   * **判据 F1。** 「模型」在前，「作品文件夹」在后。
   *
   * 顺序是被人依赖的：`SettingsModal` 的 `initialCategory` 缺省是 `"model"`，停用
   * 态那句「前往设置」也落在它上面。
   */
  it("十项：「外观」「正文排版」在前，然后「模型」「在 AI 工具里连接」「作品文件夹」「写作守则」「技能」「智能体人设」「开发者」，「关于」最后", () => {
    // ~~两项~~ ⑤-3b 加了「协作」（接着哪条对话）；~~三项~~ C1 加了「写作守则」；~~四项~~
    // 10-02 加了「技能」（`docs/skills-design.md` §4）；~~五项~~ 单 32（作者 11-10）拿掉了「协作」——里面只有「超时时间」「跨章直接开新对话」两项，
    // 「跨章 + 超时另开」整条删了。
    // **「模型」在前这一条是承重的**，见上面那段：`initialCategory` 缺省是它，停用态那句
    // 「前往设置」也落在它上面。
    // ~~四项~~ 11-12 加了「AI 人设」（单子 order-fe-persona）。~~五项~~ 11-16 加了「开发者」（单子 order-debug-mode 第 1 节，排最后）。
    // ~~六项~~ 11-17 加了「外观」（主题，单子 order-themes 第 4 节：「通用 · 所有书都用这一份」那一组的第一类）。「模型」承重的那两处（设置框
    // `initialCategory` 缺省、停用态「前往设置」）都是按 id 点名落到「模型」，不靠它排第一：框打开照旧停在「模型」上（`SettingsModal.test.tsx`）。
    // ~~七项~~ 11-19 加了「正文排版」（单子 order-1119-layout-text B 第 1 条：正文工具栏「字」那一套在设置里也有一份），紧跟「外观」。
    // ~~八项~~ 11-26 加了「在 AI 工具里连接」（MCP 第一步 1b），紧跟「模型」。
    // ~~九项~~ 12-09 加了「关于」（版本和这一版的更新说明，EXP-BATCH46 第 2 条），排在「开发者」后面、最后一个。
    // ~~十项~~ 12-23 加了「快捷键」（FINDWRITE 第 6 节），排在「开发者」前面。
    // ~~十一项~~ 12-23 加了「用量」（EXPORTUSE 第 2 节），紧跟「作品文件夹」。
    expect(SETTINGS_CATEGORIES.map((category) => category.id)).toEqual([
      "appearance",
      "typography",
      "model",
      "connect",
      "works",
      "usage",
      "rules",
      "skills",
      "persona",
      "shortcuts",
      "developer",
      "about",
    ]);
    expect(SETTINGS_CATEGORIES.map((category) => category.label)).not.toContain("协作");
    // ~~`SETTINGS_CATEGORIES[2]`~~：前面多了「正文排版」，作品文件夹挪到第 4 个。
    // 又多了「在 AI 工具里连接」（MCP 第一步 1b），作品文件夹挪到第 5 个。
    expect(SETTINGS_CATEGORIES[4].label).toBe(WORKS_CATEGORY_LABEL);
  });

  it("**没有**灰掉的占位分类", () => {
    // 一个点不开的「外观 / 导出」在作者眼里不是「以后会有」，是「这里坏了」。
    // 结构上就没有能表达「禁用」的字段，所以也没法不小心加出一个来。
    //
    // `bookBound` 不是那种字段，所以这里把它摘掉再比：它说的是「这一类在主页上整个不画」
    // （画出来的每一类照样点得开），不是「画出来但点不动」。真要冒出一个 `disabled`，它留
    // 在键里，这一条照样红。`mark` 也不是（MCP 第一步 1b）：列表栏收起时竖条上那一个字。
    for (const category of SETTINGS_CATEGORIES) {
      expect(
        Object.keys(category)
          .sort()
          .filter((key) => key !== "bookBound" && key !== "mark"),
      ).toEqual(["id", "label"]);
      expect(category.label).not.toBe("");
    }
  });

  /**
   * 哪几类算数，按**从哪儿打开**分。
   *
   * 这一条是纯判断那一半；「主页上那一栏真的没画出来」由 `writingRules.test.tsx` 断在渲染
   * 出来的框上（设计稿 §6.1）。两条都要：只断数组，组件照样可能把整份 `SETTINGS_CATEGORIES`
   * 画上去；只断渲染，判断挪个地方就没人守。
   */
  it("主页上滤掉跟着书走的那几类，在书里面一类不少", () => {
    // 「技能」留着：技能跟着人走。~~只有清单里写作守则那一项跟着书走~~：作者 10-11 把那一项从技能列表里拿掉了（`skillsShown`）。
    // 「AI 人设」也留着：人设存在用户设置里，跟着人走。「开发者」也留着（跟着这台电脑，单子 order-debug-mode 第 1 节「书架上的设置弹窗里也有」）。
    // 「外观」也留着（跟着这台电脑，单子 order-themes 第 4 节「书架页那个设置弹窗里也有」）。
    // 「正文排版」也留着（跟着这台电脑，同「外观」）。
    // 「在 AI 工具里连接」也留着（连接钥匙、地址跟着这台电脑，MCP 第一步 1b）。
    // 「关于」也留着（版本跟着装的这一份程序，EXP-BATCH46 第 2 条）。
    expect(categoriesFor("home").map((category) => category.id)).toEqual([
      "appearance",
      "typography",
      "model",
      "connect",
      "works",
      "usage",
      "skills",
      "persona",
      "shortcuts",
      "developer",
      "about",
    ]);
    expect(categoriesFor("work").map((category) => category.id)).toEqual(
      SETTINGS_CATEGORIES.map((category) => category.id),
    );
  });
});

describe("谁说了算（worksRootLocked）", () => {
  it("环境变量赢的时候，这一格只能看", () => {
    expect(worksRootLocked("env")).toBe(true);
  });

  it("设置里填的和默认位置都是能改的", () => {
    expect(worksRootLocked("settings")).toBe(false);
    expect(worksRootLocked("default")).toBe(false);
  });

  /*
    收的是**裸字符串**，不是三选一的联合类型。后端哪天多一个来源（命令行参数赢过
    设置），这里只是「不是 env，所以能改」；收成联合类型，那一天整份响应会被判成
    畸形，作者的这一格整个打不开，而后端一个字都没错。
  */
  it("认不出来的来源当成能改，不当成畸形", () => {
    expect(worksRootLocked("cli")).toBe(false);
    expect(worksRootLocked("")).toBe(false);
  });
});

describe("那句常驻说明", () => {
  it("分得清哪一半跟机器走、哪一半跟书走", () => {
    const note = storageNote("/Users/an/.config/navelstar/settings.json");
    expect(note).toContain("这台机器");
    expect(note).toContain("作品包");
  });

  it("路径由后端给，原样出现在句子里", () => {
    expect(storageNote("/Users/an/.config/navelstar/settings.json")).toContain(
      "/Users/an/.config/navelstar/settings.json",
    );
  });

  it("**没有**任何硬编码的路径：字段缺席时不猜一条出来", () => {
    /*
      后端按 `NAVELSTAR_CONFIG_HOME` → `XDG_CONFIG_HOME` → `~/.config` 三级解析，
      前端读不到进程 env。猜出来的那一条迟早和真的那一条分家——而这句话的用途正是
      告诉作者「你的 key 明文在哪个文件里」，指错地方比不指更糟。
    */
    const note = storageNote(null);
    expect(note).not.toContain("/");
    expect(note).not.toContain("~");
    expect(note).not.toContain("navelstar/settings.json");
    expect(note).toContain("用户级配置文件");
  });
});

describe("换了 Base URL 之后，已存的那把 key 属于上一个服务商", () => {
  const A = "https://api.example.com/v1";
  const B = "https://api.other.com/v1";

  it("还没读到设置时，一律当没换", () => {
    // `null` ＝ 还不知道服务端存的是什么。那时候什么都不该断言。
    expect(baseUrlChanged(B, null)).toBe(false);
    expect(apiKeyForProvider(UNTOUCHED_KEY, B, null)).toBeNull();
  });

  it("地址没动 → 还是 null（用已存的那把）", () => {
    expect(baseUrlChanged(A, A)).toBe(false);
    expect(apiKeyForProvider(UNTOUCHED_KEY, A, A)).toBeNull();
  });

  it("**地址换了、key 没碰 → 空串，不是 null**", () => {
    // 两者在界面上都是「作者没动那个框」，发出去必须不一样：`null` 会让本机后端
    // 拿着 A 家的密钥去连 B 家。
    expect(baseUrlChanged(B, A)).toBe(true);
    expect(apiKeyForProvider(UNTOUCHED_KEY, B, A)).toBe("");
  });

  it("碰过输入框时，三态照旧——「换了地址」不许把作者刚敲的那把吃掉", () => {
    expect(apiKeyForProvider({ touched: true, value: "sk-live-abcd" }, B, A)).toBe("sk-live-abcd");
    expect(apiKeyForProvider({ touched: true, value: "" }, B, A)).toBe("");
    expect(apiKeyForProvider({ touched: true, value: "sk-live-abcd" }, A, A)).toBe("sk-live-abcd");
  });

  it("那句提示：只在「换了地址 + 没碰 key + 确实存过一把」时出现", () => {
    expect(showsOtherProviderKeyNote(UNTOUCHED_KEY, B, A, true)).toBe(true);
    // 没存过 key 就没什么可警告的。
    expect(showsOtherProviderKeyNote(UNTOUCHED_KEY, B, A, false)).toBe(false);
    // 已经在重填了。
    expect(showsOtherProviderKeyNote({ touched: true, value: "x" }, B, A, true)).toBe(false);
    // 地址没换。
    expect(showsOtherProviderKeyNote(UNTOUCHED_KEY, A, A, true)).toBe(false);
  });
});

function profile(id: string, name: string): ProviderProfile {
  return {
    id,
    name,
    apiKey: { configured: false, hint: null },
    baseUrl: "https://api.example.com/v1",
    enabledModels: [],
    availableModels: [],
    keyless: false,
    enabled: true,
    protocol: "openai",
    contextWindows: {},
  };
}

describe("一个档案都还没有的时候", () => {
  /*
    `_profile_list()` 在全新安装上返回 `[]`（配置文件还没写过）。这一句是那一刻
    屏幕上唯一的东西，所以它必须说**下一步做什么**，不能只说「没有」——一个空白
    面板在作者眼里是坏了，不是「等你来配」。

    整个流程的每一步都要点到：新建、地址、key、勾模型。少说一步，作者就会卡在
    那一步上，而屏幕上没有任何别的提示能接住他。
  */
  it("空态那句话把四步都说全了", () => {
    expect(NO_PROFILES_YET).toContain("新建");
    expect(NO_PROFILES_YET).toContain("Base URL");
    expect(NO_PROFILES_YET).toContain("key");
    expect(NO_PROFILES_YET).toContain("模型");
  });
});

describe("新建一档时的 id 和名字", () => {
  it("id 和位置无关，取没被占用的最小那个", () => {
    expect(newProfile([]).id).toBe("profile-1");
    expect(newProfile([profile("profile-1", "A")]).id).toBe("profile-2");
  });

  it("**空出来的号补得回去，不会撞上还在的那些**", () => {
    // 删掉中间一档之后再新建：拿现有档案数当序号会正正好撞上最后那一个，然后这次
    // 「新建」会变成一次静默的覆盖——那一档的 key 连同一切被写掉。
    const held = [profile("profile-1", "A"), profile("profile-3", "C")];
    expect(newProfile(held).id).toBe("profile-2");
    expect(held.map((item) => item.id)).not.toContain(newProfile(held).id);
  });

  it("同一份输入永远同一个输出", () => {
    // 纯函数，不掷骰子。id 一旦写进磁盘就再也不动，随机与否对作者没有任何区别，
    // 而可预测让这一条守得住。
    const held = [profile("profile-1", "A")];
    expect(newProfile(held)).toEqual(newProfile(held));
  });

  it("**名字也去重**——两行长得一样，作者就只能靠位置认了", () => {
    expect(newProfile([]).name).toBe(NEW_PROFILE_NAME);
    expect(newProfile([profile("profile-1", NEW_PROFILE_NAME)]).name).toBe(`${NEW_PROFILE_NAME} 2`);
    expect(
      newProfile([
        profile("profile-1", NEW_PROFILE_NAME),
        profile("profile-2", `${NEW_PROFILE_NAME} 2`),
      ]).name,
    ).toBe(`${NEW_PROFILE_NAME} 3`);
  });
});

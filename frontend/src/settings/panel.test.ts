import { describe, expect, it } from "vitest";
import {
  apiKeyForProvider,
  apiKeyForSave,
  baseUrlChanged,
  effortChoice,
  EFFORT_LABELS,
  EFFORT_UNSPECIFIED,
  KEY_CONFIGURED_PLACEHOLDER,
  KEY_EMPTY_PLACEHOLDER,
  keyPlaceholder,
  keyStatusLabel,
  modelPool,
  showsOtherProviderKeyNote,
  SETTINGS_CATEGORIES,
  storageNote,
  UNTOUCHED_KEY,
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
    expect(keyStatusLabel({ configured: false, hint: null })).toBe("未配置");
  });

  it("配了但短到没有末四位时，只说配了", () => {
    expect(keyStatusLabel({ configured: true, hint: null })).toBe("已配置");
  });

  it("有末四位就带上——那是服务端给的遮蔽串，不是 key", () => {
    expect(keyStatusLabel({ configured: true, hint: "…f4a2" })).toBe("已配置 · …f4a2");
  });
});

describe("A2 已配置时输入框里那串圆点", () => {
  /*
    这一版界面上不再挂「已配置 · …cdef」那个标签了（作者：不需要在这里显示）。
    「配过一把」这件事改由输入框的 placeholder 表示。上面那个 describe 留着，
    理由和后端那个 `hint` 字段一样：它是前端这一侧唯一把「回显只能是遮蔽串」
    写成代码的地方，「这一版不显示」不等于「不要了」。
  */

  it("只看「配过没有」这一个布尔", () => {
    expect(keyPlaceholder(true)).toBe(KEY_CONFIGURED_PLACEHOLDER);
    expect(keyPlaceholder(false)).toBe(KEY_EMPTY_PLACEHOLDER);
  });

  it("个数写死，和真 key 的长度无关", () => {
    /*
      长度本身也是信息。照着长度画圆点，屏幕上就多了一条关于那把 key 的事实，
      而前端连它有多长都不该知道——服务端回来的只有 `{configured, hint}`。

      入参只有一个布尔这件事本身就是这条约束的实现：`keyPlaceholder` 拿不到长度，
      所以它画不出长度。谁想让圆点跟着长度走，得先改签名，改签名就得先经过这里。
    */
    expect(KEY_CONFIGURED_PLACEHOLDER).toMatch(/^•+$/);
    expect(KEY_CONFIGURED_PLACEHOLDER).toHaveLength(6);
    expect(keyPlaceholder).toHaveLength(1);
  });

  it("圆点串里没有 hint 的任何一部分", () => {
    // 不许「圆点 + 末四位」那种折中：那只是把 `keyStatusLabel` 搬进了 placeholder，
    // 屏幕上照样挂着那把 key 的末四位。
    expect(KEY_CONFIGURED_PLACEHOLDER).not.toMatch(/[0-9a-zA-Z…]/);
  });

  it("没配过就还是那句空态提示，不是圆点", () => {
    // 一个已经画上圆点的空框会让作者以为里面有东西，他不会去填——然后每一次对话
    // 都因为没有 key 而失败。
    expect(keyPlaceholder(false)).not.toContain("•");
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

describe("thinking effort 的档位", () => {
  it("界面只出三档 + 「不指定」", () => {
    expect(Object.keys(EFFORT_LABELS)).toEqual(["low", "medium", "high"]);
  });

  it.each(["low", "medium", "high"])("落库的 %s 认得出来", (stored) => {
    expect(effortChoice(stored)).toBe(stored);
  });

  it("落库是 none 时显示成「不指定」，而不是画一个空下拉", () => {
    // 后端收 none，界面不出 none。认不出来的一律退到「不指定」。
    expect(effortChoice("none")).toBeNull();
  });

  it("没设过、或者是个界面不认得的档位，都是「不指定」", () => {
    expect(effortChoice(null)).toBeNull();
    expect(effortChoice("ultra")).toBeNull();
  });

  it("「不指定」那一项在 DOM 里是空串——发出去的才是 null", () => {
    expect(EFFORT_UNSPECIFIED).toBe("");
  });
});

describe("左侧分类", () => {
  it("第一版只有「模型」一项", () => {
    expect(SETTINGS_CATEGORIES.map((category) => category.id)).toEqual(["model"]);
  });

  it("**没有**灰掉的占位分类", () => {
    // 一个点不开的「外观 / 导出」在作者眼里不是「以后会有」，是「这里坏了」。
    // 结构上就没有能表达「禁用」的字段，所以也没法不小心加出一个来。
    for (const category of SETTINGS_CATEGORIES) {
      expect(Object.keys(category).sort()).toEqual(["id", "label"]);
      expect(category.label).not.toBe("");
    }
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

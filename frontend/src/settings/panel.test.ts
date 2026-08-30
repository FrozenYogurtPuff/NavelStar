import { describe, expect, it } from "vitest";
import {
  apiKeyForSave,
  effortChoice,
  EFFORT_LABELS,
  EFFORT_UNSPECIFIED,
  keyStatusLabel,
  modelPool,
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

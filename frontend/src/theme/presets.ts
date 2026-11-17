import type { ThemeParams } from "./mapper";

/**
 * 14 套预设（作者 11-15 看过原型截图「都可以」→ 14 套全要；参数照 `exp-batch9-evidence/ui/theme/themes-list.mjs` 抄）。名字是屏幕上那个名字；`note` 是原型
 * 截图上的一句说明，外观页上不画（卡片上是那一套自己的颜色 + 名字 + 深色的标「深色」）。
 *
 * 砚台：左边图标栏 + 列表栏用另一组参数（深色），其余浅色（单子第 2 节，原型里的 region）。
 */
export type PresetId = "default" | "moon" | "bamboo" | "xuan" | "mist" | "sakura" | "wisteria" | "eyecare" | "contrast" | "night" | "sea" | "forest" | "dusk" | "inkstone";

export type ThemePreset = {
  id: PresetId;
  name: string;
  note: string;
  params: ThemeParams;
  /** 左边图标栏 + 列表栏另用的一组参数（只有砚台有）。 */
  left?: ThemeParams;
};

export const DEFAULT_PRESET_ID: PresetId = "default";

export const PRESETS: readonly ThemePreset[] = [
  { id: "default", name: "默认 · 暖纸", note: "现在的样子", params: {} },
  { id: "moon", name: "月白", note: "冷白瓷底 · 靛蓝", params: { nh: 250, nk: 2.4, sc: 0.013, ah: 268, ak: 1.35, adL: -0.02 } },
  { id: "bamboo", name: "竹青", note: "淡青纸 · 玉绿", params: { nh: 168, nk: 1.2, sc: 0.008, ah: 162, ak: 1.0, adL: -0.04 } },
  { id: "xuan", name: "宣纸", note: "黄宣纸 · 朱砂红", params: { nh: 88, nk: 1.9, sc: 0.016, sL: -0.012, ah: 32, ak: 1.45 } },
  { id: "mist", name: "雾灰", note: "中性灰 · 石青", params: { nh: 250, nk: 0, ah: 235, ak: 0.85, adL: -0.02 } },
  { id: "sakura", name: "樱粉", note: "浅粉 · 玫红", params: { nh: 12, nk: 2.0, sc: 0.016, ah: 5, ak: 1.35 } },
  { id: "wisteria", name: "紫藤", note: "淡紫 · 紫", params: { nh: 305, nk: 2.0, sc: 0.016, ah: 302, ak: 1.4, adL: -0.02 } },
  { id: "eyecare", name: "护眼", note: "豆沙绿底 · 深绿", params: { nh: 150, nk: 2.2, sc: 0.04, sL: -0.075, ah: 152, ak: 1.0, adL: -0.08 } },
  { id: "contrast", name: "高对比", note: "纯白 · 黑字 · 深框线 · 深蓝", params: { nh: 260, nk: 0, sL: 0.01, bL: -0.16, tL: -0.2, ah: 262, ak: 1.9, adL: -0.12 } },
  { id: "night", name: "夜墨", note: "暖黑 · 琥珀", params: { dark: true, nh: 70, nk: 0.9, ah: 72, ak: 1.1 } },
  { id: "sea", name: "深海", note: "藏青 · 青", params: { dark: true, nh: 255, nk: 2.2, ah: 215, ak: 1.0 } },
  { id: "forest", name: "墨绿", note: "深绿 · 金", params: { dark: true, nh: 172, nk: 2.0, ah: 88, ak: 1.05 } },
  { id: "dusk", name: "暮紫", note: "深紫 · 薰衣草", params: { dark: true, nh: 295, nk: 2.2, ah: 305, ak: 1.2 } },
  {
    id: "inkstone",
    name: "砚台",
    note: "左边深色 · 正文纸白 · 琥珀",
    params: { nh: 75, nk: 1.0, ah: 66, ak: 1.0 },
    left: { dark: true, nh: 60, nk: 1.2, ah: 72, ak: 1.15, dL: 0.02 },
  },
];

export function presetById(id: string): ThemePreset | undefined {
  return PRESETS.find((one) => one.id === id);
}

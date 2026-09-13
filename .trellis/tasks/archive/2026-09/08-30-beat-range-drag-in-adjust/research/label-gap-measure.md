# 节拍浮标签的行间空隙 —— 真浏览器实测

作者试用反馈「节拍浮标签压着上一行」。派工单给的 `字形盒 ≈26px / 空隙 ≈17px` 是
**用 line-height 减内容盒估的**，要求实测后用实测值定数。这份就是实测记录。

驱动、页面、取字体的脚本都在 [`label-gap/`](./label-gap/)，跑法见文末。

---

## 结论先写

| 量 | 实测 | 派工单的估值 |
| --- | --- | --- |
| 正文行盒（`text-[20px] leading-[2.15]`） | **43px** | 43px ✔ |
| 字形盒 ascent+descent（Noto Serif SC） | **29px** | ≈26px ✘ |
| 字形盒（掉回 Songti SC） | 28px | — |
| 行间真空隙 = 行高 − 字形盒 | **14px**（回退字体 15px） | ≈17px ✘ |
| 标签高（改前 `text-[12px] py-0.5`） | 22px | 22px ✔ |
| 标签高（改后 `text-[11px] py-0 leading-[12px]`） | **12px** | — |

最终公式（`PlainTextManuscript.tsx` 标签的 `top`）：

```
Math.max(6, rects[0].top - MANUSCRIPT_LINE_GAP / 2 - BEAT_LABEL_HEIGHT / 2)
       = Math.max(6, rects[0].top - 7 - 6)
```

---

## 一条不量就会认错的事：`rects[0].top` 是字形盒顶，不是行盒顶

标签的 `top` 读的是 `visual.rects[0].top`，那个数来自 `Range.getClientRects()`
（`PlainTextManuscript.tsx` 的 `measureBeatVisuals`）。

**实测：Chrome 给的 rect 高是 29 —— 正好等于字形盒，不是 43 的行盒。**
四行的 rect 依次是 `top = 55 / 98 / 141 / 184`，间距 43（= 行高），高度都是 29。
独立对一遍：容器 `pt-7` = 28，编辑器 `py-5` = 20，第一行行盒顶 = 48，
half-leading = (43 − 29)/2 = 7，字形盒顶 = 55。**对上了。**

所以：

```
行 i 的空隙（它上面那条缝）= [rects[i].top − 14, rects[i].top]
中点                        = rects[i].top − 7
```

如果误以为 `rects[0].top` 是行盒顶，中点会算成 `top + 7`，整整差 14px——
一个空隙的高度。**这一条是这次实测唯一真正改变做法的发现。**

## 改前为什么挤

`top = rects[0].top - 22`，标签高 22，于是标签正好占 `[字形盒顶 − 22, 字形盒顶]`。
空隙只有 14：

```
                  上一行字形盒底 ── 84
标签盒 ┌─ 76 ←── 往上啃进上一行 8px
       └─ 98 ←── 下沿贴死自己这行的字顶，一点不留
                  这一行字形盒顶 ── 98
```

按**油墨**（`actualBoundingBox`，真正落墨的范围）算，上面只剩 **2.71px**，
下面 7px 上下——一边紧一边松，作者看到的就是这个偏。

## 改后

`text-[11px] py-0 leading-[12px]` → 标签实测高 12px，居中放进 14px 的空隙：

```
                  上一行字形盒底 ── 84
                          余 1px
标签盒 ┌─ 85
       └─ 97
                          余 1px
                  这一行字形盒顶 ── 98
```

油墨间距：**上 7.06px / 下 7.17px**——两边一样宽。
「上下两行的字都不被压到」这条判据，字形盒和油墨两种口径下都成立。

（`leading-[12px]` 而不是 `leading-[13px]`：13 也塞得下，但上下只各余 0.5px；
12 各余 1px，油墨完全一样——白拿的余量。`line-height: normal` 是 16.5px，塞不进 14。）

## 顺带记下的两个数

- 正文油墨盒（20px Noto Serif SC）**18.44px**，远小于 29 的字形盒。
  所以按油墨算的「真·字间缝」其实有 43 − 18.44 ≈ 24.6px。
  本次仍按**字形盒**这个更保守的口径定数——它是排版意义上的行占位。
- 标签油墨盒（11px/500 Noto Sans SC）10.34px。

## `:450` 的 `startHandle.top` 没跟着改

同样是 `Math.max(6, first.top - 22)`，但它是**调整态**的拖动句柄，
和标签互斥（标签是 `!beatModeActive`），是个要用手指按的东西而不是一行小字，
顶在行上方留出按压区是对的。源码就地加了一行注释说明这个 22 不是被量翻的那个。

## 已知代价（没做，只记下）

标签点击高度从 22px 掉到 12px（宽度不变，`px-1` 还在）。作者要的就是收矮，
但可点区域跟着小了一半。要补的话得另开一波（透明扩边或 `::before` 撑热区），
不在这次返修范围内。

---

## 怎么复跑

```bash
cd .trellis/tasks/archive/2026-09/08-30-beat-range-drag-in-adjust/research/label-gap
python3 fetch-fonts.py                       # 下 woff2 → fonts-local.css（字体不入库）
cd ../../../../../../../frontend && npm run build   # 产出 dist/assets/index-*.css
node drive.mjs "file://$PWD/measure.html?css=/绝对路径/dist/assets/index-XXXX.css"
node drive.mjs "file://$PWD/verify.html?css=/绝对路径/dist/assets/index-XXXX.css"
```

- `measure.html` 量全套（行盒 / 字形盒 / 各候选标签高 / 油墨），本次数据出自它。
- `verify.html` 只做一件事：**用改完源码后重新编译的产物**，按源码里那串
  className 原样渲染标签，确认它真是 12px、真落在空隙里（`fitsInsideGap: true`）。
- `drive.mjs` 用 CDP 驱动 playwright 缓存里的 headless chromium
  （`HEADLESS_SHELL` 可覆盖路径）。**别用 `--dump-dom`**：它在 webfont 落地前就
  把 DOM 倒出来了，量到的是回退字体。

### 四个踩过的坑

1. **`--dump-dom` 太早**。要么用 CDP `Runtime.evaluate` + `awaitPromise`（本方案），
   要么就等着量到假数。
2. **直连 Google Fonts 在 headless 里没落地**，`document.fonts.check` 全 false，
   编辑器悄悄掉回 Songti SC。必须自托管，且 `font-display: block`。
3. **`document.fonts.check(font)` 默认拿 "BESbswy" 试**——子集里没有拉丁字母就回
   false，看起来像没加载。得传第二个参数：`check(font, "名册")`。
4. **探针容器要给宽度**。绝对定位的按钮在 0 宽容器里会缩到 min-content，
   「名册」折成两行，量出来的高直接翻倍（第一版就量成了 40px 和 33px）。

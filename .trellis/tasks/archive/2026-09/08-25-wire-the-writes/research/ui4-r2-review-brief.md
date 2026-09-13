# UI4 复评任务书（第二轮评审 · Pi）

Active task: `.trellis/tasks/archive/2026-09/08-25-wire-the-writes`

**你评的是返修，不是整批。**第一轮评审（`ui4-review.md`）除 F1 / F2 外全部通过，
那部分**不要重评**。这一轮只回答一个问题：**F1 和 F2 是不是真的关上了。**

## 先读这三份

```
git show wtw-fe-ui4-review:.trellis/tasks/archive/2026-09/08-25-wire-the-writes/research/ui4-review.md   # 第一轮评审(你的前一份)
git show wire-the-writes:.trellis/tasks/archive/2026-09/08-25-wire-the-writes/research/ui4-rework.md     # 返修口径 + CONTROL 补订
git show wtw-fe-ui4:.trellis/tasks/archive/2026-09/08-25-wire-the-writes/research/ui4-result.md          # 实现者的交付报告(含返修节)
```

返修的两个提交，在 `wtw-fe-ui4` 上：

- `512d886` test(frontend) —— F1 / F2 的测试
- `e40abaf` docs —— 报告更新、变异表重测、后端数字自我更正

## 标准：**你自己也要跑变异，不许只读报告**

这是上一轮你自己立的标准（在临时副本里把 `manuscript.ts:45` 的 `*` 恢复成 `+` 实跑，
拿到 3 failed 和具体行号），现在它是往后前端评审的固定标准。这一轮照做。

实现者报了三处红，**逐一自己跑一遍，核行号**：

| 变异 | 它报的红 |
| --- | --- |
| M9（`manuscript.ts:33-35` 的 `paragraphs()` 退回旧规则） | `beatRangeDrag.test.tsx:274` |
| M11（`VariantAWrite.tsx:1763` 文案退回旧句） | `VariantAWrite.test.tsx:873` 和 `:882` |
| M8（`manuscript.ts:45` 的 `*` → `+`） | 行号和条数都变了：**3 条变 4 条**（新测试里那条交叉断言也被它打红） |

**变异跑在临时副本里，跑完确认 `git status` 干净。**

## F1 要核的三件事

1. **新测试真的直接调用 `paragraphs()`**，不是绕道 `manuscriptParagraphRanges` 借测。
2. **旧规则一进来它就红**，且红在它自己那条断言上，不是被别的测试连坐。
3. **那条交叉断言**（`paragraphs()` 段数 == `manuscriptParagraphRanges()` 段数）
   是否真能拦住「以后只改一个、漏掉另一个」——这是这条测试存在的理由，
   如果它拦不住，F1 就没关上。

**F1 的路线是定好的，不要再提「删掉这处改动」这条路。**
CONTROL 已裁定走「保持一致 + 补测试」，理由是撤回之后同一个文件里会留下两个切分口径，
而 `paragraphs()` 是导出的。实现者自选了同一条路并给了同样的理由。

## F2 要核的两件事

1. 两条断言（新句在 / 旧句「范围始终按整段吸附」不在）**各自**在文案变异下会不会红。
   实现者的理由是：只断言新句在，改成别的错话能蒙混；只断言旧句不在，删空也满足。
   **核这个理由是不是真的**——把文案分别改成「别的错话」和「空」各跑一次。
2. 写法是否跟着 `VariantAWrite.test.tsx` 自己的惯例（它说照的是该文件 `:123` 的
   `no longer uses the retired wording`）。

## 两件**不要**当缺陷提的

1. **`paragraphs()` 零调用点**（全仓只有它自己的定义）。这是死代码，
   **只报给作者，不在本批动手**。实现者按要求只报不改，那是对的处置，不是漏做。
2. **`/\n\s*/g` 与 `/\n\s*\n*/g` 等价**——你上一轮已经用 823,543 个输入穷举证过了，
   结案，不用再证。但**它不是免测理由**：等价性说的是「新旧行为相同」，
   不是「这段代码有测试看着」。

## 规矩

- **评审员不改代码。**发现问题写进报告，返修回原实现者。
- **不要合并 `main`。**
- 全量验证自己跑一次：`cd frontend && npm run verify`（实现者报的是 24 文件 / 775 测试全绿）。
- 后端数字实现者已自我更正：从仓库根跑 `python3 -m pytest backend/tests` 是 **129 passed 零红**；
  先前报的「两条基线红」是从 `backend/` 目录里调 pytest 的工作目录假象。
  **真正的基线既有红只有单跑 `backend/tests/test_seed.py` 那一条**，根因是导入时副作用的顺序依赖，
  已另开记录挂着（`research/baseline-red-test-seed.md`），**不属于本批引入，不要算在这批账上**。

## 报告

写到本树的 `.trellis/tasks/archive/2026-09/08-25-wire-the-writes/research/ui4-r2-review.md`，提交在
`wtw-fe-ui4-r2-review` 分支上。结论只有两种：**通过** 或 **返修**（附 finding，逐条给证据和行号）。

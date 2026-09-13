# 界面验收第 4 批复评（第二轮 · F1 / F2）

评审范围：仅复评第一轮报告中的 F1 / F2。第一轮其余项目不重评。
评审员未修改实现代码或测试，未合并 `main`。

## 结论：通过

F1 / F2 均已关上。返修测试在实现者报告所述的变异下由我在临时副本中重新实跑，并核对到具体失败断言；临时副本已删除，复评工作树最终干净。

## F1：`paragraphs()` 改动已有直接且独立的守卫

实现位置：`frontend/src/manuscript.ts:33-35`。

- `frontend/src/beatRangeDrag.test.tsx:269-285` 直接导入并调用 `paragraphs()`；不是借测 `manuscriptParagraphRanges()`。
- `:274-279` 直接断言单个 `\\n` 的四行文本被切成四个字符串，独立守住 `paragraphs()` 的新规则。
- `:282-284` 交叉断言 `paragraphs(TYPED_LINES.text).length === manuscriptParagraphRanges(TYPED_LINES.text).length`，能够拦住以后只修改其中一个切分函数、导致两者分家的变异。

### M9 复跑

在临时归档副本中，将 `frontend/src/manuscript.ts:35` 的实现从：

```ts
return text.split(/\\n\\s*/);
```

变异为旧规则：

```ts
return text.split(/\\n\\s*\\n+/);
```

运行：

```text
cd frontend && npx vitest run src/beatRangeDrag.test.tsx
```

结果：`1 failed / 5 passed`。唯一失败为：

```text
frontend/src/beatRangeDrag.test.tsx:274
两个切分函数说的是同一套话:paragraphs() 也是回车即分段
```

失败内容为旧规则把四行合成一个字符串，而测试期望四个字符串。该失败直接落在 `paragraphs()` 自己的断言上，非其他 UI 测试连坐。

## F1 交叉断言的变异证据

另在独立临时副本中，将 `frontend/src/manuscript.ts:45` 的分隔符从 `*` 退回 `+`（M8），同样运行 `beatRangeDrag.test.tsx`：

```text
4 failed / 2 passed
```

失败包括：

- `frontend/src/beatRangeDrag.test.tsx:265`：四行范围应为 4 段，实际为 1 段；
- `frontend/src/beatRangeDrag.test.tsx:282`：两个切分函数的段数不一致（交叉断言）；
- `frontend/src/beatRangeDrag.test.tsx:253`（由 `:296` 调用）：范围不应为 `null`；
- `frontend/src/beatRangeDrag.test.tsx:320`：句柄的 `aria-valuemax` 不应等于 `aria-valuemin`。

因此交叉断言确实能拦住 `manuscriptParagraphRanges()` 单独漂移，而不是只存在于测试说明中。

补充记录：`paragraphs()` 当前仍是导出但全仓无生产调用点；该清理判断不属于本轮 F1 返修范围，本复评不将其作为缺陷，也未改动它。

## F2：文案测试分别守住新句和退休旧句

实现位置：`frontend/src/variants/VariantAWrite.tsx:1763`。

- `frontend/src/variants/VariantAWrite.test.tsx:869-877` 选中节拍后，用 `screen.getByText(...)` 断言完整新文案（含“一次回车就是一段”）可见。
- `:879-883` 断言界面不再出现旧文案“范围始终按整段吸附”。
- 写法遵循该文件既有惯例：`frontend/src/variants/VariantAWrite.test.tsx:123-129` 同样使用 `document.body.textContent` 与 `not.toContain(...)` 检查退休文案。

### F2 文案变异复跑

在两个独立临时副本中，将 `VariantAWrite.tsx:1763` 的新句分别变异为：

1. 另一句错误文案：`范围按字符吸附，这是错误文案。`
2. 空文案：删除该字符串。

运行：

```text
cd frontend && npx vitest run src/variants/VariantAWrite.test.tsx
```

两次均为 `1 failed / 52 passed`，且均直接失败于：

```text
frontend/src/variants/VariantAWrite.test.tsx:873
选中节拍后,提示语点明一次回车就是一段
```

这证明只断言旧句不存在并不足够的问题已被避免：错误改文案和删空都会被新句存在断言拦住；旧句不存在断言则继续守住不可回退约束。

## 全量验证

从仓库根目录执行：

```text
cd frontend && npm run verify
```

结果：全部通过。

- `api:check`：通过，`src/api/schema.ts matches the backend's OpenAPI document.`
- `typecheck`：通过。
- `test:run`：24 个文件、775 个测试全部通过。
- `build`：Vite production build 通过。

## 工作树

变异均在临时归档副本中执行，副本已删除。最终 `git status --short --branch` 仅显示当前分支：

```text
## wtw-fe-ui4-r2-review
```

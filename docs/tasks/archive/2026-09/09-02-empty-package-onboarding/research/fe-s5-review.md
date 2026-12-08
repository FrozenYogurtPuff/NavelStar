# 波1 S5 独立评审（Pi）+ FC 复核与裁定

评审对象 `e89f427`，范围 `85e40bc..e89f427`。派工单 `dispatch/fe-s5-review.md`。
评审树 `wtw-fe-w1-s5-schema-review` 未提交任何东西（结论走收件箱回来的），
**所以报告正文由 FC 落在这里，免得只活在一条消息里。**

## 评审结论（Pi 原话，`msg_9c14b890dd45`）

> 结论：有 1 个 finding。核心改动（`c8d4dc3`/`8dbf905`/`e89f427`）通过独立验证。
> 判据：基线 `npm run verify` 通过（25 files, 797 tests, build）；
> 字段改名 `title`→`titl`：变异前 typecheck exit 0，变异后 exit 2，
> 红在 `frontend/src/api/contract.ts:95`、`:188`、`frontend/src/session.tsx:1870`；
> 类型变异 `position` int→str：exit 2，值守卫 `contract.ts:188` 红，调用点 `session.tsx:1869` 另红；
> `api:check` 改 schema 字符后 exit 1；
> 删除 `session.tsx:1868` `volumeId` 后 VariantAWrite 测试 exit 1，红在 `VariantAWrite.test.tsx:974`，测试层兜住。
> **FINDING：将后端 `ChapterCreate.position` 从必填改为可选（`position: int | None = None`）时，
> 生成 schema 显示 `position?: number | null`，但 `npm run typecheck` 仍 exit 0；
> 现有 `_ChapterCreateBodyKeys` 与 `_ChapterFitsItsCreateBody` 两条守卫均不红，
> 无法发现前后端契约已被放宽。建议补 required-key/必填性守卫。**
> 卡点：当前终端未绑定 Run，若本消息发送失败则已按要求准备 fallback。
> 工作树恢复为空；无代码修改、无合并、无 push。

四条重点全部作答，两处「构造不出来就说构造不出来」的地方他没有沉默——重点二他**真的构造出来了**。

## FC 复核：F1 我自己复现了，不是读记录

在 `wtw-fe-w1-s5-schema` @ `e89f427` 上，三个数据点：

| 形态 | 后端变异 | `npm run typecheck` |
| --- | --- | --- |
| 现有两条守卫 | `position: int = Field(ge=0)` → `int \| None = None` | **exit 0**（瞎） |
| 多加一条 `_ChapterCreateBodyRequired` | 同上 | **exit 2**，红在 `contract.ts(98,3)` 那一行，且**只有这一行红** |
| 多加一条 `_ChapterCreateBodyRequired` | 无变异 | **exit 0**（守卫本身不误报） |

生成结果确实变成 `position?: number | null`（`schema.ts:715`），变异传到了，不是没生效。
复核完后端 / `schema.ts` / `contract.ts` 全部 `git checkout HEAD --` 还原，
`git status --porcelain` 空，HEAD 仍 `e89f427`。

**为什么两条现有守卫都咬不动**（这决定了修法）：

- `Same<keyof ChapterCreateBody, …>`：`keyof` **包含可选键**，必填变可选键集合不变；
- `Chapter extends ChapterCreateBody`：body 那一格从 `number` 放宽成 `number | null | undefined`，
  领域里的 `number` 照样塞得进去，**放宽只会让 `extends` 更容易成立**。

## 裁定：**返修**，一行，用这份文件自己已有的工具

`contract.ts:54` **早就有 `RequiredKeys<T>`**，而且 `:219-223` 已经用它盯着五个 patch body
（`_MaterialPatchIsAllOptional` 那一组）。所以这不是新造机制，是这份文件的既有规矩
在建章这条上漏了一格。修法就是补上第三条键断言，形状与 `_ChapterCreateBodyKeys` 并排。

**不是因为它今天有害才修**——后端把字段放宽，前端照样在发，行为不变。
修它是因为 S5 这一步的**判据本身**就是「契约漂移必须被抓住」，
而现在有一个**已被构造出来、有原始输出的**漂移它抓不住。
把这个洞留在刚写完的守卫里，正是实现派工单里点名要避免的那句：
「盲点会从明摆着的临时措施，变成藏在一片绿里的例外。」

派工单：`dispatch/fe-s5-rework-r1.md`。回原实现者（`wtw-fe-w1-s5-schema`），评审员不改代码。

## 顺带记下、**延后不是取消**

同一个盲点对 `contract.ts` 里**其余每一个 create body** 都成立
（material / beat / story-line / plan-node / time-node / text-ref）：
它们也只有 `Same<keyof …>`，没有必填性那一格。

**本轮不扫**：不在 S5 范围内（约束 2 要求 diff 收紧），而且一条一条补要各自定出今天正确的
必填集合、各自造一次变异才算数（「守卫存在 ≠ 守卫守得住」），那是它自己的一次改动。
**延后，不是不做**：返修时要在 `contract.ts` 就地留一句，让下一个人看见这一格是空的。

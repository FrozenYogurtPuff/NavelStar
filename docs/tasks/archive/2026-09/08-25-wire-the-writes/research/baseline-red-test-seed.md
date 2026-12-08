# 挂账：test_seed 那条基线红（不属于第 4 批）

CONTROL 指示「另开一条记录挂着，别混进这批交付，也别让它在最终报告里被当成本批引入的」。这就是那条记录。

**测试**：`backend/tests/test_seed.py:31 test_seed_holds_cards_and_unowned_panels_remain_empty`

## 一、实测，不是转述

ui4 worker 报的是「整文件跑红、单独跑绿」。我在 `wire-the-writes` 上自己跑，方向**相反**：

| 跑法 | 结果 |
| --- | --- |
| `pytest backend/tests` 全套 | 128 passed（**绿**） |
| `pytest backend/tests/test_seed.py` 单文件 | 1 failed, 8 passed（**红**） |
| 单跑那一条 | **红** |

失败点 `test_seed.py:32`：`assert len(work["concepts"]) == 5` → `E assert 0 == 5`。

再拿其余 10 个测试文件逐个与它配对跑，**10 个全绿**。所以喂绿的不是某一条特定测试，是「先跑过任何别的文件」这件事本身。

## 二、根因，直接探针证明的

`backend/storage.py:668 _load_unowned_sections` 把 `concepts` / `relations` 交成空列表，注释写明由 `08-15` 后注册的 loader 覆盖；`backend/cards.py:397` 的 `aggregate_assembler.register(_load_cards)` 就是那个覆盖，**在模块导入时执行**。

`test_seed.py` 只导入 `backend.storage`，从没导入过合成根 `backend/app.py`，于是 `_load_cards` 没注册，`load_work` 返回空 concepts。别的测试文件都要起 TestClient，导入 `app` 即导入 `cards`，注册进程内长存，后面再跑 `test_seed` 就绿了。

同进程、同一个包，唯一变量是那一行 import：

```
未导入 backend.cards : 0 concepts, 0 relations
导入 backend.cards 后 : 5 concepts, 2 relations
```

## 三、定性

- **不是产品缺陷**。生产路径一律经 `app.py` 合成根，loader 必然已注册。缺陷在测试隔离：`test_seed.py` 对一个自己从没填过的注册表断言。
- **不是本批引入**。`git diff 1fbc794..HEAD -- backend/` 为空，`wtw-fe-ui4` 没碰过 backend 生产码。
- **对「128 passed」这个数字的影响**：这 128 里至少有一条，绿来自导入顺序而不是被测行为。我此前把 128 passed 当健康证据报上去过，这里更正的就是这一句——其余 127 条不受此结论牵连。
- 讽刺的是这条测试的文件头注释写着「空种子会让本套件里其他每条测试都变成空转」。它自己正是被空转喂绿的那条。

## 四、修法（**故意没做**）

一行：在 `test_seed.py` 或 `conftest.py` 里显式导入合成根（`import backend.app`），让注册在本文件自己的前提里发生，而不是白蹭别人的导入。

按 CONTROL 指示挂账不动，不进第 4 批交付。真要修时按证伪规矩走：先确认去掉那行 import 能把这条打红。

## 五、与 worker 报告的出入

worker 的处置（只报不动）是对的，方向说反了不影响处置。留此存照，是因为最终报告若照抄「整文件红、单独绿」，会指向完全相反的排查方向。

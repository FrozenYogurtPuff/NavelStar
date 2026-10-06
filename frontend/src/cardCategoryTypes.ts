import type { Work } from "./types";

/**
 * 设定卡分类那一单（作者 10-06，`spec-card-categories.md`）的**夹具阶段**类型，单放一个文件（order-fe-card-categories：「夹具阶段手写类型在
 * 你自己文件里，be 合了换成生成的」）。
 *
 * **不放进 `types.ts` 的 `Work`**：后端 `backend/tests/test_contract.py` 拿 `types.ts` 里 `Work` 的键去比 `GET /work` 的回包——那是
 * 一道有意的跨层闸（前端改了聚合的形状、后端没跟上就红），be 合进来之前后端还不发 `cardCategories`，放进去那一条当场红。
 * be 合进来之后：`cardCategories: CardCategory[]` 并进 `Work`，`CardCategory` 搬回 `types.ts`（或换成生成的那一份），这个文件删掉。
 */

/**
 * 设定卡的一个分类：概念、关系各一份清单，有先后、可以带一段正文模板。卡上存的是分类的**名字**（`Concept.type` / `Relation.type`），
 * 这一份是清单本身——后端保证卡上用到的名字都在里面（建卡、换分类带新名字自动加；某个分类最后一张卡没了且模板为空，自动删）。前端不自己
 * 维护这一份：写完读回来的就是对的。
 */
export type CardCategory = {
  id: string;
  kind: "concept" | "relation";
  name: string;
  template: string;
  position: number;
};

/** 一本书连同它的分类清单（`GET /work` 的 `cardCategories`，概念、关系两类混在一起，各自按 `position` 排）。 */
export type WorkWithCategories = Work & { cardCategories: CardCategory[] };

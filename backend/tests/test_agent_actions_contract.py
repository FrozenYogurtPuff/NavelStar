"""``contracts/agent-propose-actions.json`` 和后端那张 ``PROPOSE_ACTIONS`` 是同一份（10-15，fe-skill-basis）。

前端「过程」里不印编号的守卫（``frontend/src/agent/no-ids-in-steps.test.ts``）要把每个提议工具的每个 action 都跑一遍，action 的唯一出处是
``agent.py`` 的 ``PROPOSE_ACTIONS``（工具说明和「action 无效」的报错都从它出），前端读不到后端源码，所以照 ``agent-tools.json`` 的路子另记一份
合同：这里断它和 ``PROPOSE_ACTIONS`` 一字不差。后端加 / 删 / 改名一个 action 不改合同，这一条红；改了合同，前端那一份就多跑那一个。
"""
from __future__ import annotations

import json
from pathlib import Path

from backend.agent import PROPOSE_ACTIONS


def test_propose_actions_contract_matches_the_backend_table() -> None:
    contract = json.loads((Path(__file__).parents[2] / "contracts" / "agent-propose-actions.json").read_text(encoding="utf-8"))
    observed = {name: list(actions) for name, (_word, actions) in PROPOSE_ACTIONS.items()}
    assert observed == contract, f"PROPOSE_ACTIONS 是 {observed}，合同文件是 {contract}"

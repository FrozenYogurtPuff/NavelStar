"""每次重启，协作框的模型下拉就掉到一个不带档案名的孤儿项（作者 10-02）。

界面按 `model === models[].qualified` 认选中哪一项（`frontend/src/settings/AgentPicker.tsx`）。09-20 模型搬到全局之后，
`GET /settings/model` 的 `model` 回的是裸名，永远对不上；作者手动选一次当下是对的（那是界面自己记着的限定名），
重启 / 刷新后从后端读回裸名，又多出那个孤儿项。

判据落在 `contracts/model-settings-golden.json`：两种存法写进全局设置，**新起一个进程**（重新读 `settings.json`）问一次，
回包整份等于金样里那份；前端那一侧拿同一份当回包。
"""
from __future__ import annotations

import json
import os
import site
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.storage import seed_package

REPO_ROOT = Path(__file__).resolve().parents[2]
GOLDEN = json.loads((REPO_ROOT / "contracts" / "model-settings-golden.json").read_text(encoding="utf-8"))

# 新起的解释器里只做一件事：开这本书、问一次 `/settings/model`。全局设置是它自己从磁盘读的，不经过这个 pytest 进程里的任何东西。
# 打出来的 JSON 只用 ASCII（`ensure_ascii` 照默认，中文转义）：子进程的 stdout 按控制台编码写，Windows 上是 cp1252，
# 中文原样打出来就 UnicodeEncodeError。同 `test_e2e_fixture.py`、`test_skills.py` 里另起进程的那两条。
CHILD = """
import json, sys
from pathlib import Path
from fastapi.testclient import TestClient
from backend.app import create_app
print(json.dumps(TestClient(create_app(Path(sys.argv[1]))).get("/settings/model").json()))
"""


def _config() -> Path:
    # conftest 的 `isolate_user_environment` 已经把它指到这一条测试的临时目录。
    return Path(os.environ["NAVELSTAR_CONFIG_HOME"])


def _write_settings(agent: dict[str, Any] | None) -> None:
    config = _config()
    config.mkdir(parents=True, exist_ok=True)
    value = dict(GOLDEN["settings"])
    if agent is not None:
        value["agent"] = agent
    (config / "settings.json").write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")


def _stored_agent() -> Any:
    return json.loads((_config() / "settings.json").read_text(encoding="utf-8")).get("agent")


def _fresh_process_view(package: Path) -> dict[str, Any]:
    """另起一个进程问 `GET /settings/model`——那就是作者重启之后界面读到的那一份。"""
    # 同 `test_e2e_fixture.py`：HOME 被隔离了，用户 site 里装的依赖要显式带过去。
    inherited = os.environ.get("PYTHONPATH")
    paths = [str(REPO_ROOT), site.getusersitepackages(), *([inherited] if inherited else [])]
    finished = subprocess.run(
        [sys.executable, "-c", CHILD, str(package)],
        cwd=REPO_ROOT, env={**os.environ, "PYTHONPATH": os.pathsep.join(paths)},
        capture_output=True, text=True, check=False, encoding="utf-8",
    )
    assert finished.returncode == 0, finished.stderr
    body: dict[str, Any] = json.loads(finished.stdout.strip().splitlines()[-1])
    return body


def _normalized(body: dict[str, Any]) -> dict[str, Any]:
    assert body["configPath"] == str(_config() / "settings.json")
    return {**body, "configPath": GOLDEN["configPathPlaceholder"]}


@pytest.fixture
def package(tmp_path: Path) -> Path:
    path = tmp_path / "book.navelstar"
    seed_package(path)
    return path


@pytest.mark.parametrize("form", sorted(GOLDEN["storedAgents"]))
def test_stored_choice_reads_back_as_the_golden_response_in_a_fresh_process(package: Path, form: str) -> None:
    # 全局设置里两种记法：现在的 `{profileId, model: 裸名}`，和旧的 `model: "<id>:<名>"`。重启后读回来的是同一份。
    _write_settings(GOLDEN["storedAgents"][form])

    body = _fresh_process_view(package)

    assert body["model"] in [one["qualified"] for one in body["models"]]
    assert _normalized(body) == GOLDEN["response"]


def test_the_pickers_own_put_survives_a_restart(package: Path) -> None:
    # 走界面那条路：`saveAgent` 只发 `{model: 限定名, reasoningEffort}`，不带 profileId。存下的是按 id 的那种记法，
    # 新进程读回来的 `model` 仍是界面发出去的那个值。
    _write_settings(None)
    chosen = GOLDEN["response"]["model"]
    client = TestClient(create_app(package))
    # 思考深度发 golden 里那一档（10-05 起是五档里的 xhigh），不在这里另写一个——golden 换了档，这一条跟着换。
    effort = GOLDEN["response"]["reasoningEffort"]
    assert client.put("/settings/agent", json={"model": chosen, "reasoningEffort": effort}).status_code == 200
    assert _stored_agent() == GOLDEN["storedAgents"]["byProfileId"]

    body = _fresh_process_view(package)

    assert body["model"] == chosen
    assert _normalized(body) == GOLDEN["response"]


def test_embedding_choice_reads_back_as_the_same_qualified_value_after_a_restart(package: Path) -> None:
    # 嵌入模型那一格：写的时候就存限定名（`write_embedding` → `_qualified`），读的时候回 `_view_model`。没有同样的毛病，钉住它。
    _write_settings(GOLDEN["storedAgents"]["byProfileId"])
    chosen = GOLDEN["response"]["models"][0]["qualified"]
    client = TestClient(create_app(package))
    assert client.put("/settings/embedding", json={"model": chosen}).status_code == 200

    body = _fresh_process_view(package)

    assert body["embeddingModel"] == chosen
    assert body["embeddingModel"] in [one["qualified"] for one in body["models"]]
    assert body["embeddingModelStatus"] == {"usable": True, "reason": None}


def test_a_deleted_profile_keeps_its_id_and_a_resend_never_rebinds_to_a_same_named_model(package: Path) -> None:
    # 档案删掉了，另一档里正好有同名模型。`model` 照存着的 id 回（孤儿项 + 后端那句话不变）；界面换思考深度时会把它原样
    # 发回来——回裸名的话 `write_agent` 拿裸名去各档里认，悄悄换到了另一档。
    gone = {"profileId": "gone-profile", "profileName": "旧档案", "model": "gemini-3.8-flash-high", "reasoningEffort": "high"}
    _write_settings(gone)
    client = TestClient(create_app(package))

    body = client.get("/settings/model").json()
    assert body["model"] == "gone-profile:gemini-3.8-flash-high"
    assert body["model"] not in [one["qualified"] for one in body["models"]]
    assert body["modelStatus"] == {"usable": False, "reason": "模型所在的档案已删除"}
    assert body["profileName"] == "旧档案"
    assert body["modelName"] == "gemini-3.8-flash-high"

    resent = client.put("/settings/agent", json={"model": body["model"], "reasoningEffort": "low"})
    assert resent.status_code == 422
    assert resent.json() == {"error": "model_unavailable", "detail": "模型所在的档案已删除"}
    assert _stored_agent() == gone


def test_a_legacy_bare_name_without_profile_id_reads_back_qualified_when_one_profile_has_it(package: Path) -> None:
    # 没存 profileId 的旧裸名：只有一档启用了它，就认那一档；`model` 回那一档的限定名，不是裸名。
    _write_settings({"model": "gemini-3.8-flash-high", "reasoningEffort": "high"})

    body = TestClient(create_app(package)).get("/settings/model").json()

    assert body["model"] == "profile-1:gemini-3.8-flash-high"
    assert body["modelStatus"] == {"usable": True, "reason": None}

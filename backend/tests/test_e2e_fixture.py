"""`e2e_fixture.py` is a second entry point, and it owes the same registrations.

`cards.py` registers its aggregate loader at import time (`aggregate_assembler.
register(_load_cards)`), so `backend.app` — the composition root — carries an
explicit `from . import cards as _cards`. `backend.e2e_fixture` reaches the
same product code without ever going through `app.py`, and it was missing that
import: `load_work` then kept `storage.py`'s placeholder loader and reported
zero concepts and zero relations, so a card proposal built through the fixture
was built against an empty world.

Why a subprocess. `sys.modules` is shared by the whole pytest process, and this
suite imports `backend.app` in a dozen other modules. Whichever module gets
imported first puts `backend.cards` in `sys.modules` for everybody, so an
in-process assertion here would be green no matter what `e2e_fixture.py`
contains. The check is only meaningful in an interpreter that imports
`backend.e2e_fixture` and nothing else — hence the child below, which also
installs a meta-path finder that refuses `backend.app` outright rather than
merely hoping nobody imports it.
"""
from __future__ import annotations

import json
import os
import site
import subprocess
import sys
from pathlib import Path

from backend.storage import sample_seed

REPO_ROOT = Path(__file__).resolve().parents[2]

# Runs in a fresh interpreter. It must not import `backend.app`, directly or by
# any transitive route, or the registration it is testing for would arrive from
# the wrong place and the guard would pass while `e2e_fixture.py` stays broken.
CHILD = """
import json, sys


class RefuseApp:
    \"\"\"Make importing the composition root impossible, not merely unlikely.\"\"\"

    def find_spec(self, fullname, path=None, target=None):
        if fullname == "backend.app" or fullname.startswith("backend.app."):
            raise AssertionError(
                "backend.app was imported; this guard would then prove nothing"
            )
        return None


sys.meta_path.insert(0, RefuseApp())

import backend.e2e_fixture  # noqa: F401  (the only entry point under test)

from backend.storage import load_work

work = load_work(sys.argv[1])
assert "backend.app" not in sys.modules, sorted(sys.modules)
print(json.dumps({
    "concepts": len(work["concepts"]),
    "relations": len(work["relations"]),
    "cards_imported": "backend.cards" in sys.modules,
    "app_imported": "backend.app" in sys.modules,
}))
"""


def test_e2e_fixture_registers_cards_without_the_composition_root(seeded: Path) -> None:
    inherited_pythonpath = os.environ.get("PYTHONPATH")
    # The fixture deliberately runs with the test's isolated HOME.  Preserve
    # the interpreter's already-installed user packages explicitly; otherwise
    # openai is found in the interpreter site while its typing_extensions
    # dependency disappears when Python recomputes the user-site path.
    user_site = site.getusersitepackages()
    paths = [str(REPO_ROOT), user_site]
    if inherited_pythonpath:
        paths.append(inherited_pythonpath)
    environment = {**os.environ, "PYTHONPATH": os.pathsep.join(paths)}
    finished = subprocess.run(
        [sys.executable, "-c", CHILD, str(seeded)],
        cwd=REPO_ROOT, env=environment, capture_output=True, text=True, check=False,
    )
    assert finished.returncode == 0, finished.stderr
    loaded = json.loads(finished.stdout)

    assert loaded["app_imported"] is False
    assert loaded["cards_imported"] is True, (
        "backend.e2e_fixture must import backend.cards for its registrations"
    )
    # The expected counts are read out of the seed rather than written down, so
    # a richer sample cannot quietly turn this into an assertion about nothing.
    seed = sample_seed()
    assert loaded["concepts"] == len(seed["concepts"]) > 0
    assert loaded["relations"] == len(seed["relations"]) > 0

## M4 — remove chapter id validation

变异：删除 `create_chapter` 中 `_validate_id` 调用。

### Diff

```diff
diff --git a/backend/manuscript.py b/backend/manuscript.py
index 65330ad..2b44a02 100644
--- a/backend/manuscript.py
+++ b/backend/manuscript.py
@@ -5,6 +5,7 @@ import re
 import sqlite3
 from typing import Any
 
+from .plan import _bump, _insert_at, _validate_id, _write_package
 from .storage import NotFoundError, PackageError, open_package
 
 _ULID = re.compile(r"^[0-9A-HJKMNP-TV-Z]{26}$")
@@ -65,6 +66,33 @@ def _validate_no_overlap(
             raise PackageError("beat ranges must not overlap")
 
 
+def create_chapter(package_path: str, data: dict[str, Any]) -> dict[str, int]:
+    """Create a chapter in a volume or in the volume-less chapter group."""
+    chapter_id = str(data["id"])
+    volume_id = data.get("volumeId")
+    volume_id = None if volume_id is None else str(volume_id)
+    position = int(data["position"])
+    with _write_package(package_path) as conn:
+        if conn.execute("SELECT 1 FROM chapter WHERE id = ?", (chapter_id,)).fetchone() is not None:
+            raise DuplicateIdError("id already exists")
+        if volume_id is not None and conn.execute(
+            "SELECT id FROM volume WHERE id = ?", (volume_id,)
+        ).fetchone() is None:
+            raise NotFoundError("no such volume")
+        _insert_at(
+            conn,
+            "chapter",
+            "volume_id IS ?",
+            (volume_id,),
+            chapter_id,
+            position,
+            "INSERT INTO chapter(id, volume_id, position, title) VALUES(?,?,?,?)",
+            (chapter_id, volume_id, position, str(data["title"])),
+        )
+        revision = _bump(conn)
+    return {"revision": revision}
+
+
 def save_chapter_text(package_path: str, chapter_id: str, text: str) -> dict[str, Any]:
     """Single write point for chapter text, reserved for future revisions."""
     with open_package(package_path) as conn:
```

### Command

```text
python3 -m pytest backend/tests/test_manuscript.py -q
```

### Raw output

```text
.F.......................                                                [100%]
=================================== FAILURES ===================================
_______________ test_create_chapter_rejects_empty_or_invalid_id ________________

seeded = PosixPath('/private/var/folders/g5/gdk7_cpn6fjb5zv_xshrffwh0000gn/T/pytest-of-froyo/pytest-210/test_create_chapter_rejects_em0/巡夜录.navelstar')

    def test_create_chapter_rejects_empty_or_invalid_id(seeded: Path) -> None:
        response = _client(seeded).post(
            "/chapters", json={"id": "", "volumeId": None, "position": 0, "title": "坏章"}
        )
>       assert response.status_code == 422
E       assert 200 == 422
E        +  where 200 = <Response [200 OK]>.status_code

backend/tests/test_manuscript.py:55: AssertionError
=========================== short test summary info ============================
FAILED backend/tests/test_manuscript.py::test_create_chapter_rejects_empty_or_invalid_id
1 failed, 24 passed in 2.19s
```

Exit status: 1

## M5 — clamp out-of-range chapter position

变异：将 `_insert_at` 的越界拒绝改为夹取。

### Diff

```diff
 diff --git a/backend/plan.py b/backend/plan.py
index 7260745..e04bb1e 100644
--- a/backend/plan.py
+++ b/backend/plan.py
@@ -117,8 +117,7 @@ def _insert_at(
     insert_values: tuple[Any, ...],
 ) -> None:
     siblings = _ordered_ids(conn, table, where, args)
-    if not 0 <= position <= len(siblings):
-        raise PlanConstraintError("position is outside the sibling insertion range")
+    position = max(0, min(position, len(siblings)))
     conn.executemany(
         f"UPDATE {table} SET position=? WHERE id=?",
         [(-index - 1, sibling_id) for index, sibling_id in enumerate(siblings)],


### Command

```text
python3 -m pytest backend/tests/test_manuscript.py -q
```

### Raw output

```text
..F......................                                                [100%]
=================================== FAILURES ===================================
______________ test_create_chapter_rejects_out_of_range_position _______________

seeded = PosixPath('/private/var/folders/g5/gdk7_cpn6fjb5zv_xshrffwh0000gn/T/pytest-of-froyo/pytest-211/test_create_chapter_rejects_ou0/巡夜录.navelstar')

    def test_create_chapter_rejects_out_of_range_position(seeded: Path) -> None:
        response = _client(seeded).post(
            "/chapters", json={"id": ULID_E, "volumeId": "v1", "position": 99, "title": "坏位置"}
        )
>       assert response.status_code == 422
E       assert 200 == 422
E        +  where 200 = <Response [200 OK]>.status_code

backend/tests/test_manuscript.py:63: AssertionError
=========================== short test summary info ============================
FAILED backend/tests/test_manuscript.py::test_create_chapter_rejects_out_of_range_position
1 failed, 24 passed in 2.31s
```

Exit status: 1
## M6 — use equality instead of IS for volume scope

变异：将建章 sibling 查询从 `volume_id IS ?` 改为 `volume_id = ?`。

### Diff

```diff
 diff --git a/backend/manuscript.py b/backend/manuscript.py
index 65330ad..85386dc 100644
--- a/backend/manuscript.py
+++ b/backend/manuscript.py
@@ -5,6 +5,7 @@ import re
 import sqlite3
 from typing import Any
 
+from .plan import _bump, _insert_at, _validate_id, _write_package
 from .storage import NotFoundError, PackageError, open_package
 
 _ULID = re.compile(r"^[0-9A-HJKMNP-TV-Z]{26}$")
@@ -65,6 +66,33 @@ def _validate_no_overlap(
             raise PackageError("beat ranges must not overlap")
 
 
+def create_chapter(package_path: str, data: dict[str, Any]) -> dict[str, int]:
+    """Create a chapter in a volume or in the volume-less chapter group."""
+    chapter_id = _validate_id(str(data["id"]))
+    volume_id = data.get("volumeId")
+    volume_id = None if volume_id is None else str(volume_id)
+    position = int(data["position"])
+    with _write_package(package_path) as conn:
+        if conn.execute("SELECT 1 FROM chapter WHERE id = ?", (chapter_id,)).fetchone() is not None:
+            raise DuplicateIdError("id already exists")
+        if volume_id is not None and conn.execute(
+            "SELECT id FROM volume WHERE id = ?", (volume_id,)
+        ).fetchone() is None:
+            raise NotFoundError("no such volume")
+        _insert_at(
+            conn,
+            "chapter",
+            "volume_id = ?",
+            (volume_id,),
+            chapter_id,
+            position,
+            "INSERT INTO chapter(id, volume_id, position, title) VALUES(?,?,?,?)",
+            (chapter_id, volume_id, position, str(data["title"])),
+        )
+        revision = _bump(conn)
+    return {"revision": revision}
+
+
 def save_chapter_text(package_path: str, chapter_id: str, text: str) -> dict[str, Any]:
     """Single write point for chapter text, reserved for future revisions."""
     with open_package(package_path) as conn:


### Command

```text
python3 -m pytest backend/tests/test_manuscript.py -q
```

### Raw output

```text
...F.....................                                                [100%]
=================================== FAILURES ===================================
_____ test_create_chapter_separates_volume_and_volume_less_sibling_orders ______

seeded = PosixPath('/private/var/folders/g5/gdk7_cpn6fjb5zv_xshrffwh0000gn/T/pytest-of-froyo/pytest-212/test_create_chapter_separates_0/巡夜录.navelstar')

    def test_create_chapter_separates_volume_and_volume_less_sibling_orders(seeded: Path) -> None:
        client = _client(seeded)
        volume_less = client.post(
            "/chapters", json={"id": ULID_E, "volumeId": None, "position": 0, "title": "卷外章"}
        )
        second_volume_less = client.post(
            "/chapters", json={"id": ULID_B, "volumeId": None, "position": 0, "title": "卷外新章"}
        )
        in_volume = client.post(
            "/chapters", json={"id": ULID_D, "volumeId": "v1", "position": 0, "title": "卷内新章"}
        )
        assert volume_less.status_code == 200
>       assert second_volume_less.status_code == 200
E       assert 409 == 200
E        +  where 409 = <Response [409 Conflict]>.status_code

backend/tests/test_manuscript.py:80: AssertionError
=========================== short test summary info ============================
FAILED backend/tests/test_manuscript.py::test_create_chapter_separates_volume_and_volume_less_sibling_orders
1 failed, 24 passed in 2.10s
```

Exit status: 1
"""核一份出包：python3 verify-release.py <发布目录> <sha7>。只读。全部对得上以 0 退出，有一处不对（或者一个包都没有）以 1 退出。"""
import os
import re
import sys
import unicodedata
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

# 12-08 进库：路径都在 ctl_env.py（Python 这一侧）/ env.zsh
sys.path.insert(0, str(Path(__file__).resolve().parent))
from ctl_env import REPO_MAIN  # noqa: E402

rel, sha = Path(sys.argv[1]), sys.argv[2]
repo = Path(os.environ.get("VERIFY_REPO", str(REPO_MAIN)))  # 试新布局时可指到 worker 的树
repo_skills = sorted(p.name for p in (repo / "backend/builtin_skills").iterdir() if p.is_dir())
# 10-27 起新布局（docs/调研-本地更新包自动升级-20261027.md）：NavelStar/versions/<版本>/{runtime,app,VERSION,MANIFEST.json,MANIFEST.sig,update-signing.pub}、
# NavelStar/versions/current、空的 NavelStar/update/。正式包要用正式公钥签：照升级时核包那一套（backend.release_manifest.inspect_zip）整包核一遍，
# 包里认的公钥清单也得是正式那一把（不是 --test-signing 拼的）。老布局（local-33 及以前）照旧认 NavelStar/VERSION。
PROD_KEY = "09f3f02670186ed6c3b5f1c1fc373a79acd07af2ca9f2fc8c90ab838fe39f76e"
sys.path.insert(0, str(repo))
try:
    from backend import release_manifest  # noqa: E402
except ImportError:
    release_manifest = None
TARGETS = ("windows-x64", "macos-arm64", "macos-x64")
# 12-09 起（EXP-BATCH46 第 2 条）新布局的包里带这一版的更新说明 versions/<版本>/CHANGELOG.md（build.py --changelog，签名之前进包），
# 要和出包目录里那份逐字节相同（publish 贴到 GitHub 上的就是目录里那份）。12-09 以前拼的包没有它，拿这个脚本再核会报不对。
notes_here = rel / "CHANGELOG.md"
notes_bytes = notes_here.read_bytes() if notes_here.is_file() else None
packages = sorted(rel.glob("NavelStar-*.zip"))
bad = 0 if packages else 1
if not packages:
    print(f"{rel} 里一个 NavelStar-*.zip 都没有 -> !! 不对")
for z in packages:
    signed = "老布局"
    with zipfile.ZipFile(z) as a:
        crc = a.testzip()
        names = [unicodedata.normalize("NFC", n) for n in a.namelist()]
        ver_name = next((n for n in a.namelist() if re.fullmatch(r"[^/]+/versions/[^/]+/VERSION", n)), None) \
            or next((n for n in a.namelist() if n.endswith("/VERSION") and n.count("/") == 1), None)
        version = a.read(ver_name).decode().strip() if ver_name else None
        if ver_name and "/versions/" in ver_name:
            current = a.read("NavelStar/versions/current").decode().strip() if "NavelStar/versions/current" in a.namelist() else None
            keys_name = ver_name.rsplit("/", 1)[0] + "/update-signing.pub"
            keys = [line.strip() for line in a.read(keys_name).decode().splitlines()
                    if line.strip() and not line.strip().startswith("#")] if keys_name in a.namelist() else []
            notes_name = ver_name.rsplit("/", 1)[0] + "/CHANGELOG.md"
            notes_in_zip = a.read(notes_name) if notes_name in a.namelist() else None
            notes_ok = notes_in_zip is not None and notes_in_zip == notes_bytes
            layout_ok = current == version and "NavelStar/update/" in a.namelist() and keys == [PROD_KEY] and notes_ok
            notes_said = ("包里没有" if notes_in_zip is None else "目录里没有" if notes_bytes is None
                          else "和目录里那份相同" if notes_ok else "和目录里那份不一样")
            signed = (f"新布局 current={current} update/={'NavelStar/update/' in a.namelist()} 认的公钥={'正式' if keys == [PROD_KEY] else keys}"
                      f" CHANGELOG.md={notes_said}")
            if not layout_ok:
                crc = crc or "新布局不对"
    if ver_name and "/versions/" in ver_name:
        target = next((t for t in TARGETS if z.name.startswith(f"NavelStar-{t}-")), None)
        if release_manifest is None:
            signed += " 核签名=仓库里没有 release_manifest"
            crc = crc or "核不了签名"
        else:
            try:
                release_manifest.inspect_zip(z, keys=[bytes.fromhex(PROD_KEY)], target=target)
                signed += " 正式签名、逐文件核过=ok"
            except release_manifest.PackageRejected as exc:
                signed += f" 核包没过：{exc}"
                crc = crc or "核包没过"
    with zipfile.ZipFile(z) as a:
        skills = sorted({m.group(1) for n in names if (m := re.search(r"backend/builtin_skills/([^/]+)/SKILL\.md$", n))})
        has_mod = any(n.endswith("backend/data_migration.py") for n in names)
        js = [n for n in a.namelist() if re.search(r"/assets/[^/]+\.js$", n)]
        def in_js(word):
            esc = "".join(f"\\u{ord(c):04x}" for c in word).encode()
            return any(word.encode() in a.read(n) or esc in a.read(n) for n in js)
        ui = in_js("数据迁移")
        reroll = in_js("继续抽卡")  # 10-30：界面上 10-11 起叫「继续抽卡」（~~重新抽卡~~）
        agent_py = next((n for n in a.namelist() if n.endswith("backend/agent.py")), None)
        decide = bool(agent_py) and b"decide_proposals" in a.read(agent_py)
        has_data = [n for n in names if re.match(r"^[^/]+/data/.+", n)]
        # 11-27 MCP 第一步 1c：外面的 AI 工具连 /mcp 要官方 SDK 的服务端那一半和它的类型包（Windows 是 Lib/site-packages）。
        mcp_sdk = any(re.search(r"/site-packages/mcp/server/__init__\.py$", n) for n in names) \
            and any(re.search(r"/site-packages/mcp_types/__init__\.py$", n) for n in names)
    ok = crc is None and version and sha in version and skills == repo_skills and has_mod and ui and reroll and decide and mcp_sdk and not has_data
    bad += not ok
    print(f"{z.name}: crc={'ok' if crc is None else crc} VERSION={version} skills={len(skills)}/{len(repo_skills)} same={skills == repo_skills} "
          f"data_migration.py={has_mod} 界面有「数据迁移」={ui} 「继续抽卡」={reroll} decide_proposals={decide} mcp/server+mcp_types={mcp_sdk} "
          f"包里带 data={len(has_data)} {signed} -> {'OK' if ok else '!! 不对'}")
logs = rel / "_ci-logs"
for x in logs.rglob("*.xml"):
    r = ET.parse(x).getroot()
    s = r if r.tag == "testsuite" else r.find("testsuite")
    t, f, e, sk = (int(s.get(k, 0)) for k in ("tests", "failures", "errors", "skipped"))
    bad += bool(f or e)
    print(f"{x.relative_to(rel)}: tests={t} failures={f} errors={e} skipped={sk}")
for d in sorted(p for p in logs.iterdir() if p.is_dir() and p.name.startswith("smoke")):  # 10-13 起 Release 上是 smoke-logs-*.zip，解开成同名目录
    opened = (d / "browser-opened.txt").exists() or any(d.rglob("browser-opened.txt"))
    tb = [p.name for p in d.rglob("*") if p.is_file() and b"Traceback" in p.read_bytes()]
    bad += (not opened) or bool(tb)
    print(f"{d.name}: browser-opened={opened} Traceback={tb or '无'}")
# 12-22 起不对就以 1 退出：原来只打一行「不对」、照样以 0 退出，出包脚本接着往下走。
print("全部 OK" if not bad else f"!! {bad} 处不对")
sys.exit(1 if bad else 0)

"""故事计划那一页：大纲和节点详情之间那条线（StorySplit，@min-[700px]:block 才显出来）在不在、拖不拖得动。"""
import json, os, sys, time
from pathlib import Path
from selenium import webdriver
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.by import By
from selenium.webdriver.firefox.service import Service
# 12-08 进库：Firefox109.app、geckodriver、out/ 不进库，放运行时目录（ctl_env.py 的 CTL_RUN）里同名的这一层
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from ctl_env import CTL_RUN  # noqa: E402
F = CTL_RUN / "browser-audit" / "ff109-probes"; URL = sys.argv[1]; OUT = F / os.environ.get("OUT_DIR", "out"); OUT.mkdir(exist_ok=True)
opts = webdriver.FirefoxOptions(); opts.binary_location = os.environ.get("FF_BIN", str(F / "Firefox109.app/Contents/MacOS/firefox")); opts.add_argument("-headless")
d = webdriver.Firefox(options=opts, service=Service(os.environ.get("GD_BIN", str(F / "geckodriver")), log_output=str(OUT / "gd4.log")))
rep = {}
try:
    d.set_window_size(1440, 900); d.get(URL)
    for _ in range(60):
        if d.find_elements(By.CSS_SELECTOR, '[data-resize-handle="right"]'): break
        time.sleep(0.5)
    time.sleep(1)
    tab = [b for b in d.find_elements(By.TAG_NAME, "button") if "故事计划" in b.text]
    tab[0].click(); time.sleep(1.5)
    q = lambda: d.execute_script("""return [...document.querySelectorAll('[role=separator]')].map(h=>{const r=h.getBoundingClientRect(); const cs=getComputedStyle(h);
       return {label:h.getAttribute('aria-label'), display:cs.display, rect:[Math.round(r.left),Math.round(r.top),Math.round(r.width),Math.round(r.height)], valuenow:h.getAttribute('aria-valuenow')}})""")
    rep["separators"] = q()
    d.save_screenshot(str(OUT / "07-plan.png"))
    els = [e for e in d.find_elements(By.CSS_SELECTOR, '[aria-label="调整节点详情宽度"]')]
    if els and els[0].is_displayed():
        ActionChains(d).move_to_element_with_offset(els[0], 0, -100).pause(0.2).click_and_hold().move_by_offset(-30, 0).move_by_offset(-30, 0).pause(0.2).release().perform()
        time.sleep(0.5)
        rep["afterDrag"] = [s for s in q() if s["label"] == "调整节点详情宽度"]
    else:
        rep["afterDrag"] = "handle not displayed"
finally:
    d.quit()
print(json.dumps(rep, ensure_ascii=False))

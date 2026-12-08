"""换几种窗口 / 滚动条 / 缩放，量右边那条线 9px 宽、整条高上哪些点按得到它（elementFromPoint），再真拖一次。"""
import json, sys, time
from pathlib import Path
from selenium import webdriver
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.by import By
from selenium.webdriver.firefox.service import Service
# 12-08 进库：Firefox109.app、geckodriver、out/ 不进库，放运行时目录（ctl_env.py 的 CTL_RUN）里同名的这一层
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from ctl_env import CTL_RUN  # noqa: E402
F = CTL_RUN / "browser-audit" / "ff109-probes"; OUT = F / "out"; URL = sys.argv[1]
CASES = [
    ("1440x900-overlay", 1440, 900, {}),
    ("1440x900-classic", 1440, 900, {"ui.useOverlayScrollbars": 0}),
    ("1366x768-classic", 1366, 768, {"ui.useOverlayScrollbars": 0}),
    ("1366x768-classic-125", 1366, 768, {"ui.useOverlayScrollbars": 0, "layout.css.devPixelsPerPx": "1.25"}),
    ("1280x720-classic", 1280, 720, {"ui.useOverlayScrollbars": 0}),
]
GRID = """const h=document.querySelector('[data-resize-handle="right"]'); if(!h) return null; const r=h.getBoundingClientRect();
  const rows=[]; for (const fy of [0.05,0.2,0.35,0.65,0.8,0.95]) { const y=r.top+r.height*fy; let s='';
    for (let x=Math.floor(r.left); x<r.right; x++) { const t=document.elementFromPoint(x+0.5,y); s += t===h ? 'H' : (t && t.closest('[data-pane-swap]') ? 'B' : '.'); }
    const t=document.elementFromPoint(r.left+1.5,y); rows.push(fy+': '+s+'  left-edge-hit='+(t?t.tagName+'.'+String(t.className).slice(0,50):null)); }
  return {rect:[r.left,r.top,r.width,r.height], valuenow:h.getAttribute('aria-valuenow'), rows, squeezed: !!document.querySelector('[data-squeezed]'), vw: innerWidth, vh: innerHeight, dpr: devicePixelRatio};"""
out = {}
for name, w, hgt, prefs in CASES:
    opts = webdriver.FirefoxOptions(); opts.binary_location = str(F / "Firefox109.app/Contents/MacOS/firefox"); opts.add_argument("-headless")
    for k, v in prefs.items(): opts.set_preference(k, v)
    d = webdriver.Firefox(options=opts, service=Service(str(F / "geckodriver"), log_output=str(OUT / "geckodriver3.log")))
    try:
        d.set_window_size(w, hgt); d.get(URL)
        for _ in range(60):
            if d.find_elements(By.CSS_SELECTOR, '[data-resize-handle="right"]'): break
            time.sleep(0.5)
        time.sleep(1.5)
        res = {"before": d.execute_script(GRID)}
        el = d.find_element(By.CSS_SELECTOR, '[data-resize-handle="right"]')
        hh = res["before"]["rect"][3]
        # 按在线偏上那一截、偏左 3px（骑出去的那 4px 里），往右拖 60 = 变窄
        ActionChains(d).move_to_element_with_offset(el, -3, int(-hh * 0.3)).pause(0.3).click_and_hold().pause(0.2).move_by_offset(30, 0).pause(0.1).move_by_offset(30, 0).pause(0.3).release().perform()
        time.sleep(0.5)
        v1 = d.execute_script("return document.querySelector('[data-resize-handle=\"right\"]').getAttribute('aria-valuenow')")
        ActionChains(d).move_to_element_with_offset(el, 2, int(-hh * 0.3)).pause(0.3).click_and_hold().pause(0.2).move_by_offset(-30, 0).pause(0.1).move_by_offset(-30, 0).pause(0.3).release().perform()
        time.sleep(0.5)
        v2 = d.execute_script("return document.querySelector('[data-resize-handle=\"right\"]').getAttribute('aria-valuenow')")
        res["drag"] = {"start": res["before"]["valuenow"], "afterOutsideHalfNarrow": v1, "afterInsideHalfWiden": v2}
        d.save_screenshot(str(OUT / f"06-{name}.png"))
        out[name] = res
    finally:
        d.quit()
print(json.dumps(out, ensure_ascii=False, indent=1))

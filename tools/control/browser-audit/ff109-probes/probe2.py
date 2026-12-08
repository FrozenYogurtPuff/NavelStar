"""右边那条线：避开正中间那颗交换钮，在线的上 1/4、下 3/4 处按住拖；顺带量指上去时交换钮多大、在哪。"""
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
opts = webdriver.FirefoxOptions(); opts.binary_location = str(F / "Firefox109.app/Contents/MacOS/firefox")
opts.add_argument("-headless")
d = webdriver.Firefox(options=opts, service=Service(str(F / "geckodriver"), log_output=str(OUT / "geckodriver2.log")))
rep = {}
try:
    d.set_window_size(1440, 900); d.get(URL)
    for _ in range(60):
        if d.find_elements(By.CSS_SELECTOR, '[data-resize-handle="right"]'): break
        time.sleep(0.5)
    time.sleep(1.5)
    el = d.find_element(By.CSS_SELECTOR, '[data-resize-handle="right"]')
    q = lambda: d.execute_script("""const h=document.querySelector('[data-resize-handle="right"]'); const b=document.querySelector('[data-pane-swap]');
      const r=h.getBoundingClientRect(), br=b.getBoundingClientRect();
      return {valuenow:h.getAttribute('aria-valuenow'), handle:[r.left,r.top,r.width,r.height], button:[br.left,br.top,br.width,br.height],
        btnOpacity:getComputedStyle(b).opacity, btnPE:getComputedStyle(b).pointerEvents, bodyCursor:document.body.style.cursor}""")
    rep["start"] = q()
    d.execute_script("""window.__ev=[]; const h=arguments[0];
      for (const t of ['pointerdown','pointerup','gotpointercapture','lostpointercapture','pointercancel']) h.addEventListener(t, e=>window.__ev.push(t+':'+e.buttons));
      let n=0; h.addEventListener('pointermove', e=>{ if(e.buttons) n++; window.__moves=n; });
      document.addEventListener('pointerdown', e=>window.__ev.push('doc-down '+e.target.tagName+' '+(e.target.getAttribute&&(e.target.getAttribute('data-resize-handle')||e.target.getAttribute('data-pane-swap')))), true);""", el)
    h = rep["start"]["handle"]
    for name, frac in (("quarter", -0.25), ("threeQuarter", 0.25)):
        # move_to_element 以元素中心为原点
        ActionChains(d).move_to_element_with_offset(el, 0, int(h[3] * frac)).pause(0.3).click_and_hold().pause(0.2) \
            .move_by_offset(-40, 0).pause(0.1).move_by_offset(-40, 0).pause(0.1).move_by_offset(-40, 0).pause(0.3).release().perform()
        time.sleep(0.6)
        rep[name] = {"after": q(), "events": d.execute_script("const e=window.__ev; window.__ev=[]; return e"), "moves": d.execute_script("return window.__moves")}
        d.save_screenshot(str(OUT / f"05-right-{name}.png"))
    ActionChains(d).move_to_element(el).pause(0.4).perform()
    rep["hoverCenter"] = q()
finally:
    d.quit()
print(json.dumps(rep, ensure_ascii=False, indent=1))

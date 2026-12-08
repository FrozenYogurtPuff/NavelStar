"""在真 Firefox 109.0.1 里核作者转来的两条：首行缩进设不上、协作栏和正文之间那条线拖不动。只读界面、拖线会改这份隔离副本的界面设置。"""
import json
import os
import sys
import time
from pathlib import Path

from selenium import webdriver
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.by import By
from selenium.webdriver.firefox.service import Service

# 12-08 进库：Firefox109.app、geckodriver、out/ 不进库，放运行时目录（ctl_env.py 的 CTL_RUN）里同名的这一层
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from ctl_env import CTL_RUN  # noqa: E402

F = CTL_RUN / "browser-audit" / "ff109-probes"
URL = sys.argv[1]
OUT = F / os.environ.get("OUT_DIR", "out")
OUT.mkdir(exist_ok=True)

opts = webdriver.FirefoxOptions()
opts.binary_location = os.environ.get("FF_BIN", str(F / "Firefox109.app/Contents/MacOS/firefox"))
opts.add_argument("-headless")
opts.add_argument("--width=1440")
opts.add_argument("--height=900")
driver = webdriver.Firefox(options=opts, service=Service(os.environ.get("GD_BIN", str(F / "geckodriver")), log_output=str(OUT / "geckodriver.log")))
report: dict = {"ua": None}
try:
    driver.set_window_size(1440, 900)
    driver.get(URL)
    for _ in range(60):
        if driver.find_elements(By.CSS_SELECTOR, "[contenteditable]"):
            break
        time.sleep(0.5)
    time.sleep(1.5)
    report["ua"] = driver.execute_script("return navigator.userAgent")
    driver.save_screenshot(str(OUT / "01-loaded.png"))
    report["editable"] = driver.execute_script(
        """const els=[...document.querySelectorAll('[contenteditable]')];
        return els.map(e=>({ce:e.getAttribute('contenteditable'), isCE:e.isContentEditable, ti:getComputedStyle(e).textIndent, styleTi:e.style.textIndent, len:e.textContent.length}))"""
    )
    report["supports"] = driver.execute_script(
        """return {eachLine: CSS.supports('text-indent','2em each-line'), plainIndent: CSS.supports('text-indent','2em'),
        inert: 'inert' in HTMLElement.prototype, has: CSS.supports('selector(:has(a))'), container: CSS.supports('container-type','inline-size'),
        colorMix: CSS.supports('color','color-mix(in srgb, red 50%, blue)'), oklch: CSS.supports('color','oklch(50% 0.1 30)'),
        property: typeof CSS.registerProperty === 'function', highlights: typeof CSS.highlights !== 'undefined', segmenter: typeof Intl.Segmenter,
        toSorted: typeof [].toSorted, plaintextOnly: (()=>{try{const d=document.createElement('div'); d.contentEditable='plaintext-only'; return d.contentEditable;}catch(e){return 'throws';}})()}"""
    )

    # 1. 首行缩进：打开「字」面板，点「2 字」，再量正文那一格
    panel = driver.find_elements(By.CSS_SELECTOR, "button[title^='排版设置']")
    report["typographyButton"] = len(panel)
    if panel:
        panel[0].click()
        time.sleep(0.5)
        driver.save_screenshot(str(OUT / "02-panel.png"))
        two = [b for b in driver.find_elements(By.TAG_NAME, "button") if b.text.strip() == "2 字"]
        report["twoCharButton"] = len(two)
        if two:
            two[0].click()
            time.sleep(0.8)
            report["afterIndent2"] = driver.execute_script(
                """return [...document.querySelectorAll('[contenteditable]')].map(e=>{
                  const r=document.createRange(); r.setStart(e,0); r.collapse(true);
                  const box=e.getBoundingClientRect(); const first=e.firstChild && e.firstChild.nodeType===3 ? (()=>{const rr=document.createRange(); rr.setStart(e.firstChild,0); rr.setEnd(e.firstChild,1); return rr.getBoundingClientRect().left;})() : null;
                  return {ti:getComputedStyle(e).textIndent, styleTi:e.style.textIndent, styleAttr:e.getAttribute('style'), boxLeft:box.left, firstCharLeft:first, padLeft:getComputedStyle(e).paddingLeft};})"""
            )
            driver.save_screenshot(str(OUT / "03-indent2.png"))
        driver.find_element(By.TAG_NAME, "body").send_keys("")  # Esc 收面板
        time.sleep(0.3)

    # 2. 协作栏和正文之间那条线
    def handle(side: str):
        return driver.execute_script(
            f"""const h=document.querySelector('[data-resize-handle="{side}"]'); if(!h) return null;
            const r=h.getBoundingClientRect(); const cx=r.left+r.width/2, cy=r.top+r.height/2;
            const top=document.elementFromPoint(cx, cy);
            return {{left:r.left, width:r.width, top:r.top, height:r.height, valuenow:h.getAttribute('aria-valuenow'),
              topAtCenter: top ? (top.tagName+' '+(top.getAttribute('data-resize-handle')||'')+' '+(top.className&&top.className.baseVal===undefined?top.className.slice(0,120):'')) : null,
              isHandle: top===h, inertAncestor: !!h.closest('[inert]')}}"""
        )

    for side in ("right", "left"):
        before = handle(side)
        report[f"{side}Before"] = before
        if before is None:
            continue
        el = driver.find_element(By.CSS_SELECTOR, f'[data-resize-handle="{side}"]')
        driver.execute_script(
            """window.__ev=[]; const h=arguments[0];
            for (const t of ['pointerdown','pointermove','pointerup','gotpointercapture','lostpointercapture','mousedown'])
              h.addEventListener(t, e=>{ if(window.__ev.length<40) window.__ev.push(t+':'+e.buttons); });
            document.addEventListener('pointerdown', e=>window.__ev.push('doc-pointerdown target='+e.target.tagName+'.'+String(e.target.className).slice(0,60)), true);""",
            el,
        )
        dx = -120 if side == "right" else 80
        ActionChains(driver).move_to_element(el).pause(0.2).click_and_hold().pause(0.2).move_by_offset(dx // 3, 0).pause(0.1).move_by_offset(dx // 3, 0).pause(0.1).move_by_offset(dx - 2 * (dx // 3), 0).pause(0.2).release().perform()
        time.sleep(0.6)
        report[f"{side}After"] = handle(side)
        report[f"{side}Events"] = driver.execute_script("return window.__ev")
        driver.save_screenshot(str(OUT / f"04-drag-{side}.png"))

    report["errors"] = driver.execute_script("return window.__navelstarErrors || null")
finally:
    (OUT / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    driver.quit()
print(json.dumps(report, ensure_ascii=False, indent=2))

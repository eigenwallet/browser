#!/usr/bin/env python3
"""Exercise the packaged Firefox extension and website through real WebDriver.

Requires geckodriver on PATH, a Firefox binary, and a completed moksha-firefox
build. Uses a disposable browser profile; never imports or funds a real wallet.
"""
import argparse
import base64
import functools
import http.server
import json
import os
import pathlib
import socket
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.request


def wait_for(check, timeout=30):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = check()
        if value:
            return value
        time.sleep(0.1)
    raise AssertionError("Timed out waiting for browser state")


class Website(http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/":
            page = (pathlib.Path(self.directory) / "index.html").read_text()
            observe = "<script>window.bridgeMessages=[];addEventListener('message',e=>{if(e.source===window)bridgeMessages.push(e.data)});</script>"
            body = page.replace("<head>", "<head>" + observe).encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()

    def log_message(self, *args):
        pass


class Browser:
    def __init__(self, port, request_timeout=60):
        self.base = f"http://127.0.0.1:{port}"
        self.session = ""
        self.request_timeout = request_timeout

    def request(self, method, path, data=None, session=True):
        prefix = f"/session/{self.session}" if session else ""
        request = urllib.request.Request(
            self.base + prefix + path, method=method,
            data=None if data is None else json.dumps(data).encode(),
            headers={"Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(request, timeout=self.request_timeout) as response:
                return json.load(response)["value"]
        except urllib.error.HTTPError as error:
            raise RuntimeError(error.read().decode()) from error

    def script(self, script, *args):
        return self.request("POST", "/execute/sync", {"script": script, "args": list(args)})

    def async_script(self, script, *args):
        return self.request("POST", "/execute/async", {"script": script, "args": list(args)})

    def select(self, handle):
        self.request("POST", "/window", {"handle": handle})

    def find_tab(self, marker):
        for handle in self.request("GET", "/window/handles"):
            try:
                self.select(handle)
                if marker in self.request("GET", "/url"):
                    return handle
            except RuntimeError as error:
                if '"error":"no such window"' not in str(error):
                    raise
        return None

    def click(self, selector):
        element = self.request("POST", "/element", {"using": "css selector", "value": selector})
        element_id = element["element-6066-11e4-a52e-4f735466cecf"]
        self.request("POST", f"/element/{element_id}/click", {})

    def chrome_script(self, script, *args):
        self.request("POST", "/moz/context", {"context": "chrome"})
        try:
            return self.script(script, *args)
        finally:
            self.request("POST", "/moz/context", {"context": "content"})

    def accept_host_permission(self, check_done):
        def step():
            if check_done():
                return True
            self.chrome_script(
                "const win=Services.wm.getMostRecentBrowserWindow();"
                "const panel=win?.PopupNotifications?.panel;"
                "if(win?.PopupNotifications?.getNotification('addon-webext-permissions')&&panel?.state==='open'){"
                "panel.firstElementChild?.button?.click();"
                "}"
            )
            return check_done()
        wait_for(step)

    def screenshot(self, path):
        path.write_bytes(base64.b64decode(self.request("GET", "/screenshot")))


def no_engine_loaded(browser):
    return browser.script("return performance.getEntriesByType('resource').every(e=>!e.name.includes('worker.js')&&!e.name.includes('.wasm'))")


def run(browser, site, extension, screenshots, network, permissions_only=False, captcha=False, private=False):
    browser.request("POST", "/url", {"url": site})
    wait_for(lambda: browser.script("return document.body.innerText.includes('Install Eigenwallet extension')"))
    download = browser.script("return document.querySelector('a[download]').href")
    with urllib.request.urlopen(download) as response:
        assert response.read() == extension.read_bytes(), "Website download differs from tested extension"
    assert browser.script("return !!document.querySelector('[data-testid=extension-install-wizard]')")
    browser.screenshot(screenshots / "website-install.png")
    browser.script("const link=document.querySelector('a[download]');link.addEventListener('click',e=>e.preventDefault());link.click()")
    wait_for(lambda: browser.script("return document.body.innerText.includes('Install permanently')"))
    browser.screenshot(screenshots / "website-install-permanent.png")
    browser.script("Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Continue').click()")
    wait_for(lambda: browser.script("return document.body.innerText.includes('Connect to this site')"))
    browser.screenshot(screenshots / "website-install-connect.png")
    install = {"path": str(extension), "temporary": True}
    if private:
        install["allowPrivateBrowsing"] = True
    addon_id = browser.request("POST", "/moz/addon/install", install)
    browser.request("POST", "/url", {"url": site})
    website_tab = browser.request("GET", "/window")
    time.sleep(2)
    assert browser.find_tab("/index.html") is None, "An ungranted website opened a wallet tab"
    assert no_engine_loaded(browser), "Ungranted website loaded a wallet engine"

    wallet_url = browser.chrome_script(
        'return WebExtensionPolicy.getByID(arguments[0]).getURL("index.html");',
        addon_id,
    )
    wallet_tab = browser.request("POST", "/window/new", {"type": "tab"})["handle"]
    browser.select(wallet_tab)
    browser.request("POST", "/url", {"url": wallet_url + "#settings"})
    wait_for(lambda: browser.script("return !!document.querySelector('[data-testid=add-swap-site]')"))
    browser.click("[data-testid=add-swap-site]")
    site_origin = site.rstrip("/")
    wait_for(lambda: browser.script(
        "return Array.from(document.querySelectorAll('[data-testid=open-tab-site]')).some(el=>el.textContent.includes(arguments[0]))",
        site_origin,
    ))
    browser.screenshot(screenshots / "add-website-picker.png")
    browser.script(
        "Array.from(document.querySelectorAll('[data-testid=open-tab-site]')).find(el=>el.textContent.includes(arguments[0])).click()",
        site_origin,
    )
    wait_for(lambda: browser.script("return document.querySelector('[data-testid=add-website-origin]')?.textContent") == site_origin)
    browser.screenshot(screenshots / "add-website-confirm.png")
    browser.click("[data-testid=add-website-enable]")
    browser.accept_host_permission(
        lambda: browser.script("return !document.querySelector('[data-testid=add-website-dialog]')")
    )
    browser.script("location.hash=''")
    print("PASS: site granted from Settings picker with Firefox host permission", flush=True)
    browser.select(website_tab)
    wait_for(lambda: browser.script("return !!document.querySelector('[data-testid=browser-app]')"), 60)
    assert no_engine_loaded(browser), "Website loaded a wallet engine"
    browser.screenshot(screenshots / "website-connected.png")
    browser.select(wallet_tab)
    wait_for(lambda: browser.script("return !!document.querySelector('[data-testid=browser-app]')"))
    browser.request("DELETE", "/window")
    assert browser.find_tab("/index.html") is None
    browser.select(website_tab)
    time.sleep(5)
    assert browser.script("return !bridgeMessages.some(m=>m.type==='disconnected') && !!document.querySelector('[data-testid=browser-app]') && !document.body.innerText.includes('The engine stopped')"), "Closing every wallet tab disconnected the website"
    wallet_tab = browser.request("POST", "/window/new", {"type": "tab"})["handle"]
    browser.select(wallet_tab)
    browser.request("POST", "/url", {"url": wallet_url})
    wait_for(lambda: browser.script("return !!document.querySelector('[data-testid=browser-app]')"))
    assert no_engine_loaded(browser), "A wallet tab started its own engine"
    if private:
        assert browser.script("return browser.extension.inIncognitoContext"), "The wallet tab is not in a private window"
        print("PASS: a private-window wallet tab uses the shared background page", flush=True)
    print("PASS: closing and reopening every wallet tab keeps the background engine and website", flush=True)
    probe = browser.request("POST", "/window/new", {"type": "tab"})["handle"]
    browser.select(probe)
    browser.request("POST", "/url", {"url": wallet_url.replace("index.html", "background.html")})
    wait_for(lambda: browser.script("return document.body.innerText.includes('cannot be opened in a tab')"))
    assert no_engine_loaded(browser), "background.html in a tab started an engine"
    browser.request("DELETE", "/window")
    print("PASS: background.html opened in a tab starts no second engine", flush=True)
    browser.select(wallet_tab)
    wait_for(lambda: browser.script("return !!document.querySelector('[data-testid=extension-home]')"))
    assert browser.script("return !document.querySelector('[data-testid=extension-dashboard]')"), "Wallet setup entry must hide the diagram"
    assert browser.script("return !document.querySelector('[data-testid=swap-start]')"), "Extension homepage allows starting a swap"
    browser.screenshot(screenshots / "extension-home.png")

    browser.select(website_tab)
    for command in ["get_seed_phrase", "get_setup_seed", "export_wallet_backup", "resolve_approval", "resolve_swap_start", "setup_wallet"]:
        session = browser.script("return bridgeMessages.find(m=>m.channel==='moksha-page'&&m.type==='connect').session")
        browser.script("const s=document.createElement('script');s.textContent='window.postMessage('+JSON.stringify(arguments[0])+',location.origin)';document.head.append(s);s.remove()", {
            "channel": "moksha-page", "network": network, "session": session, "buildCommit": browser.script("return bridgeMessages.find(m=>m.channel==='moksha-page'&&m.type==='connect').buildCommit"), "type": "command", "id": command, "command": {"cmd": command, "args": {"accept": True}},
        })
        try:
            wait_for(lambda: browser.script("return bridgeMessages.some(m=>m.type==='rejected'&&m.id===arguments[0])", command))
        except AssertionError:
            print(browser.script("return bridgeMessages.map(m=>({channel:m.channel,type:m.type,id:m.id,session:m.session,error:m.error}))"), flush=True)
            raise
        browser.request("POST", "/refresh", {})
        try:
            wait_for(lambda: browser.script("return !!document.querySelector('[data-testid=browser-app]')"))
        except AssertionError:
            print("Reconnect failed after", command, browser.script("return {text:document.body.innerText,messages:bridgeMessages.map(m=>({type:m.type,error:m.error}))}"), flush=True)
            raise
    assert browser.script(r"""return bridgeMessages.filter(m=>m.type==='event').every(m=>!JSON.stringify(JSON.parse(m.data)).includes('"mnemonic"')&&!JSON.stringify(JSON.parse(m.data)).includes('"seed":'))"""), "Secret data crossed into the website"

    browser.request("DELETE", "/window")
    browser.select(wallet_tab)
    assert browser.script("return !!document.querySelector('[data-testid=browser-app]')"), "Closing the website stopped the wallet"
    new_tab = browser.request("POST", "/window/new", {"type": "tab"})["handle"]
    browser.select(new_tab)
    browser.request("POST", "/url", {"url": site})
    wait_for(lambda: browser.script("return !!document.querySelector('[data-testid=browser-app]')"))
    handles = browser.request("GET", "/window/handles")
    assert len(handles) == 2, "Connecting created a second wallet tab"

    browser.select(wallet_tab)
    print("PASS: connection, reconnect and privileged-command rejection", flush=True)

    wait_for(lambda: browser.script("return !!document.querySelector('[data-testid=browser-app]')"))
    bootstrap = browser.async_script("const done=arguments[arguments.length-1];const ask=type=>browser.runtime.sendMessage({type}).then(value=>({value}),error=>({error:String(error)}));Promise.all([ask('moksha-bootstrap-status'),ask('moksha-bootstrap-retry')]).then(done)")
    assert bootstrap[0] == {"value": {"state": "ready"}}, f"Unexpected background startup status: {bootstrap}"
    assert "did not fail" in bootstrap[1].get("error", ""), f"A healthy background page accepted a startup retry: {bootstrap}"
    browser.select(new_tab)
    time.sleep(2)
    assert browser.script("return !bridgeMessages.some(m=>m.type==='disconnected') && !!document.querySelector('[data-testid=browser-app]')"), "Asking for the startup status disconnected the website"
    browser.select(wallet_tab)
    assert browser.script("return !!document.querySelector('[data-testid=browser-app]') && !document.body.innerText.includes('The engine stopped')")
    print("PASS: a healthy background page reports ready startup and refuses a startup retry", flush=True)

    second_wallet = browser.request("POST", "/window/new", {"type": "tab"})["handle"]
    browser.select(second_wallet)
    browser.request("POST", "/url", {"url": wallet_url})
    for handle in (wallet_tab, second_wallet):
        browser.select(handle)
        wait_for(lambda: browser.script("return !!document.querySelector('[data-testid=browser-app]')"))
        browser.script("window.beforeRestart=true")
    browser.select(wallet_tab)
    browser.script("location.hash='settings'")
    wait_for(lambda: browser.script("return Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Restart wallet engine')"))
    browser.script("Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Restart wallet engine').click()")

    def reloaded():
        try:
            return browser.script("return !window.beforeRestart && !!document.querySelector('[data-testid=browser-app]') && !document.body.innerText.includes('The engine stopped')")
        except RuntimeError:
            return False
    for handle in (wallet_tab, second_wallet):
        browser.select(handle)
        wait_for(reloaded, 60)
    time.sleep(2)
    for handle in (wallet_tab, second_wallet):
        browser.select(handle)
        assert not browser.script("return document.body.innerText.includes('The engine stopped')"), "A wallet tab showed a stopped engine after the restart"
    browser.request("DELETE", "/window")
    browser.select(new_tab)
    browser.request("POST", "/refresh", {})
    wait_for(lambda: browser.script("return !!document.querySelector('[data-testid=browser-app]')"), 60)
    browser.select(wallet_tab)
    browser.script("location.hash=''")
    print("PASS: an intentional restart reloads every wallet tab and keeps the site's session grant", flush=True)
    if permissions_only:
        return
    wait_for(lambda: browser.script("return !!document.querySelector('[data-testid=wallet-setup-widget] [data-testid=setup-screen-choices]')"))
    assert browser.script("return !document.querySelector('[role=dialog]')"), "Wallet setup escaped the homepage widget"
    assert browser.script("return !document.querySelector('[data-testid=extension-dashboard]')"), "Setup prompt did not hide the introduction"
    assert browser.script("return !document.body.innerText.includes('Your wallet runs here')")
    browser.script("document.querySelector('[data-testid=wallet-setup-widget]').scrollIntoView({block:'center'})")
    browser.screenshot(screenshots / "wallet-setup-choices.png")
    browser.script("document.querySelector('[data-testid=setup-existing-seed]').click();document.querySelector('[data-testid=setup-route-continue]').click()")
    wait_for(lambda: browser.script("return !!document.querySelector('[data-testid=setup-seed-input]')"))
    assert browser.script("return !!document.querySelector('[data-testid=wallet-setup-widget] [data-testid=setup-seed-input]')")
    browser.screenshot(screenshots / "wallet-setup-restore.png")
    browser.script("document.querySelector('[data-testid=setup-route-back]').click()")
    wait_for(lambda: browser.script("return !!document.querySelector('[data-testid=setup-screen-choices]')"))
    browser.script("document.querySelector('[data-testid=setup-new-seed]').click();document.querySelector('[data-testid=setup-route-continue]').click()")
    wait_for(lambda: browser.script("return !!document.querySelector('[data-testid=setup-backup-continue]')"))
    browser.script("document.querySelector('[data-testid=setup-screen-backup] input[type=checkbox]').click();document.querySelector('[data-testid=setup-backup-continue]').click()")
    wait_for(lambda: browser.script("return !!document.querySelector('[data-testid=extension-dashboard]')"), 180)
    assert browser.script("return !document.body.innerText.includes('Your wallet is ready')"), "Setup completion must go straight to the dashboard"
    assert browser.script("return !!document.querySelector('[data-testid=extension-start-new-swap]')")
    previous_size = browser.request("GET", "/window/rect")
    for width in [1440, 480]:
        browser.request("POST", "/window/rect", {"width": width, "height": 980})
        def header_fits():
            return browser.script("const details=document.querySelector('[data-testid=extension-connection-details]').getBoundingClientRect();const action=document.querySelector('[data-testid=extension-start-new-swap]').getBoundingClientRect();const notch=document.querySelector('[data-testid=extension-connection-notch]').getBoundingClientRect();const sameRow=action.left>=details.right;const below=action.top>=details.bottom&&Math.abs(action.left+action.width/2-notch.left-notch.width/2)<1;return document.documentElement.scrollWidth<=innerWidth && action.right<=notch.right && (sameRow || (arguments[0]&&below))", width == 480)
        try:
            wait_for(header_fits)
        except AssertionError:
            print("Header layout:", browser.script("return {width:innerWidth,scroll:document.documentElement.scrollWidth,details:document.querySelector('[data-testid=extension-connection-details]').getBoundingClientRect().toJSON(),action:document.querySelector('[data-testid=extension-start-new-swap]').getBoundingClientRect().toJSON()}"), flush=True)
            browser.screenshot(screenshots / f"header-failed-{width}.png")
            raise
        time.sleep(0.3)
        browser.screenshot(screenshots / f"header-{width}.png")
        if width == 480:
            browser.script("const host=document.querySelector('[data-testid=extension-connection-notch]').parentElement;host.style.width='420px';host.style.marginInline='auto'")
            wait_for(lambda: browser.script("const details=document.querySelector('[data-testid=extension-connection-details]').getBoundingClientRect();const action=document.querySelector('[data-testid=extension-start-new-swap]').getBoundingClientRect();const notch=document.querySelector('[data-testid=extension-connection-notch]').getBoundingClientRect();return action.top>=details.bottom&&Math.abs(action.left+action.width/2-notch.left-notch.width/2)<1&&Math.abs(details.left+details.width/2-notch.left-notch.width/2)<1"))
            browser.screenshot(screenshots / "header-wrapped.png")
            browser.script("const host=document.querySelector('[data-testid=extension-connection-notch]').parentElement;host.style.removeProperty('width');host.style.removeProperty('margin-inline')")
    browser.request("POST", "/window/rect", {"width": previous_size["width"], "height": previous_size["height"]})
    assert browser.script("return !!document.querySelector('[data-testid=extension-connection-notch] [data-testid=extension-start-new-swap]') && !document.querySelector('[data-testid=extension-dashboard]').textContent.includes('Ready to swap')")
    assert browser.script("return !document.querySelector('[data-testid=extension-dashboard] input[type=checkbox]') && !!document.querySelector('[data-testid=extension-dashboard] a[href=\"#settings\"]')")
    try:
        wait_for(lambda: browser.script("return getComputedStyle(document.querySelector('[data-testid=extension-dashboard]')).display!=='none'"))
    except AssertionError:
        print("Remaining modal diagnostics:", browser.script("return Array.from(document.querySelectorAll('[role=dialog][aria-modal=true]')).map(e=>({label:e.getAttribute('aria-label'),labelledby:e.getAttribute('aria-labelledby'),visible:!!e.getClientRects().length,heading:e.querySelector('h1,h2,h3')?.textContent}))"), flush=True)
        raise
    browser.screenshot(screenshots / "extension-ready-home.png")
    for page in ["wallet", "settings", "diagnostics"]:
        browser.script("location.hash=arguments[0]", page)
        wait_for(lambda: browser.script("return !!document.querySelector('[data-testid='+JSON.stringify(arguments[0])+']')", 'app-page-' + page))
        time.sleep(0.3)
        browser.screenshot(screenshots / f"extension-{page}.png")
    browser.script("location.hash=''")
    wait_for(lambda: browser.script("return !!document.querySelector('[data-testid=extension-dashboard]')"))
    browser.select(wallet_tab)
    browser.script("location.hash='settings'")
    sites_tab = wallet_tab
    label = 'Enable ' + site.rstrip('/') + (' in private windows' if private else '')
    wait_for(lambda: browser.script("return !!document.querySelector('input[aria-label='+JSON.stringify(arguments[0])+']')", label))
    assert browser.script("return document.querySelector('input[aria-label='+JSON.stringify(arguments[0])+']').checked", label)
    browser.script("document.querySelector('input[aria-label='+JSON.stringify(arguments[0])+']').click()", label)
    browser.select(new_tab)
    wait_for(lambda: browser.script("return bridgeMessages.some(m=>m.type==='disconnected')"))
    browser.request("POST", "/refresh", {})
    wait_for(lambda: browser.script("return !document.querySelector('[data-testid=browser-app]') && (document.body.innerText.includes('Open your extension') || document.body.innerText.includes('Install Eigenwallet extension'))"))
    browser.select(sites_tab)
    wait_for(lambda: browser.script("return !document.querySelector('input[aria-label='+JSON.stringify(arguments[0])+']').checked", label))
    browser.screenshot(screenshots / "connected-sites.png")
    browser.click("input[aria-label=" + json.dumps(label) + "]")
    browser.accept_host_permission(
        lambda: browser.script("return document.querySelector('input[aria-label='+JSON.stringify(arguments[0])+']').checked", label)
    )
    browser.select(new_tab)
    browser.request("POST", "/refresh", {})
    wait_for(lambda: browser.script("return !!document.querySelector('[data-testid=browser-app]')"))
    browser.select(wallet_tab)
    browser.script("location.hash=''")
    print("PASS: settings site permission revocation and re-enabling", flush=True)
    print("PASS: wallet setup, direct dashboard entry, integrated site controls and prompt hiding", flush=True)
    wait_for(lambda: browser.script("return !!document.querySelector('[data-testid=request-activity]')"))
    browser.script("window.requestPulseCount=0;const wire=document.querySelector('[data-testid=request-activity]');new MutationObserver(()=>{if(wire.childElementCount>0)window.requestPulseCount++}).observe(wire,{childList:true,subtree:true,attributes:true})")
    browser.select(new_tab)
    wait_for(lambda: browser.script("return !!document.querySelector('[data-testid=swap-sats]')"), 120)
    browser.script("const skip=[...document.querySelectorAll('button')].find(b=>b.textContent==='Skip');if(skip)skip.click()")
    browser.script("const input=document.querySelector('[data-testid=swap-sats]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'0.0012');input.dispatchEvent(new Event('input',{bubbles:true}))")
    def estimated():
        return browser.script("return bridgeMessages.some(m=>m.type==='event'&&typeof m.data==='string'&&JSON.parse(m.data).channelName==='BitcoinLockAmountEstimate'&&JSON.parse(m.data).event.entered_sats===120000)")
    try:
        wait_for(estimated, 90)
    except AssertionError:
        print("Estimate bridge diagnostics:", browser.script("return bridgeMessages.filter(m=>m.type==='command'||m.type==='rejected'||m.type==='done').map(({type,id,command,error})=>({type,id,command,error}))"), flush=True)
        raise
    estimate = browser.script("return bridgeMessages.filter(m=>m.type==='event'&&typeof m.data==='string').map(m=>JSON.parse(m.data)).filter(m=>m.channelName==='BitcoinLockAmountEstimate'&&m.event.entered_sats===120000).at(-1).event")
    assert estimate["lock_sats"] > 0 and estimate["fee_sats"] > 0
    assert estimate["lock_sats"] + estimate["fee_sats"] == 120000
    browser.screenshot(screenshots / "website-fee-estimate.png")
    for sats in range(130000, 130040):
        browser.script("const input=document.querySelector('[data-testid=swap-sats]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,arguments[0]);input.dispatchEvent(new Event('input',{bubbles:true}))", f"{sats / 100000000:.8f}")
    wait_for(lambda: browser.script("return bridgeMessages.some(m=>m.type==='event'&&typeof m.data==='string'&&JSON.parse(m.data).channelName==='BitcoinLockAmountEstimate'&&JSON.parse(m.data).event.entered_sats===130039)"), 90)
    assert browser.script("return document.querySelector('[data-testid=swap-sats]').value==='0.00130039' && !bridgeMessages.some(m=>m.type==='disconnected')"), "Rapid amount edits disconnected the website or changed the input"
    print("PASS: 40 rapid amount edits settle on the newest estimate without disconnecting", flush=True)
    browser.select(wallet_tab)
    wait_for(lambda: browser.script("return window.requestPulseCount>0"))
    browser.script("document.querySelector('[aria-label=\"How the extension works\"]').click()")
    wait_for(lambda: browser.script("return document.body.innerText.includes('Your wallet, connected to swap sites')"))
    browser.select(new_tab)
    browser.request("POST", "/actions", {"actions": [{"type": "pointer", "id": "mouse", "actions": [
        {"type": "pointerMove", "x": 5, "y": 5, "origin": "viewport"},
        {"type": "pointerDown", "button": 0},
        {"type": "pointerUp", "button": 0},
    ]}]})
    session = browser.script("return bridgeMessages.find(m=>m.channel==='moksha-page'&&m.type==='connect').session")
    browser.script("const s=document.createElement('script');s.textContent='window.postMessage('+JSON.stringify(arguments[0])+',location.origin)';document.head.append(s);s.remove()", {
        "channel": "moksha-page", "network": network, "session": session, "buildCommit": browser.script("return bridgeMessages.find(m=>m.channel==='moksha-page'&&m.type==='connect').buildCommit"),
        "type": "command", "id": "help-popover-review",
        "command": {"cmd": "resume_swap", "args": {"swap_id": "00000000-0000-4000-8000-000000000000"}},
    })
    browser.select(wallet_tab)
    wait_for(lambda: browser.script("return document.body.innerText.includes('Resume this swap?')"))
    assert browser.script("return !document.querySelector('[data-testid=extension-dashboard]') && !document.body.innerText.includes('Your wallet, connected to swap sites')")
    time.sleep(0.4)
    assert browser.script("const dialog=document.querySelector('[role=dialog]').getBoundingClientRect();const content=document.querySelector('[data-testid=website-control-swap-id]').getBoundingClientRect();const action=document.querySelector('[data-testid=website-control-accept]').getBoundingClientRect();return dialog.width<=520 && action.top>=content.bottom"), "Request review must be narrow with actions below its details"
    browser.screenshot(screenshots / "website-request-review.png")
    browser.script("Array.from(document.querySelectorAll('[role=dialog] button')).find(b=>b.textContent==='Decline').click()")
    wait_for(lambda: browser.script("return !!document.querySelector('[data-testid=extension-dashboard]')"))
    assert browser.script("return !document.body.innerText.includes('Your wallet, connected to swap sites')"), "Help popover reopened with a detached anchor"
    browser.select(new_tab)
    wait_for(lambda: browser.script("return bridgeMessages.some(m=>m.type==='rejected'&&m.id==='help-popover-review'&&m.error===arguments[0])", "The operation failed. Open the extension's logs for details."))
    if captcha:
        browser.select(new_tab)
        browser.request("POST", "/refresh", {})
        wait_for(lambda: browser.script("return !!document.querySelector('[data-testid=browser-app]')"))
        browser.select(wallet_tab)
        wait_for(lambda: browser.script("return !!document.querySelector('[data-testid=captcha-dialog]')"), 60)
        assert browser.script("return !document.querySelector('[data-testid=extension-dashboard]')"), "CAPTCHA did not hide the diagram"
        browser.screenshot(screenshots / "captcha-prompt.png")
        browser.select(new_tab)
        wait_for(lambda: browser.script("return !!document.querySelector('[data-testid=hcaptcha-widget] iframe')"), 60)
        browser.screenshot(screenshots / "captcha-website.png")
        browser.select(wallet_tab)
        time.sleep(60)
        assert browser.script("return !!document.querySelector('[data-testid=captcha-dialog]') && !document.querySelector('[data-testid=extension-dashboard]')"), "Price refresh dismissed an active CAPTCHA"
        browser.screenshot(screenshots / "captcha-after-price-refresh.png")
        browser.script("Array.from(document.querySelectorAll('[data-testid=captcha-dialog] button')).find(b=>b.textContent==='Cancel connection').click()")
        wait_for(lambda: browser.script("return !document.querySelector('[data-testid=captcha-dialog]') && !!document.querySelector('[data-testid=extension-dashboard]')"), 60)
        assert browser.script("return !document.body.innerText.includes('The engine stopped')")
        print("PASS: real optional CAPTCHA survives a price refresh, hides the diagram and cancels cleanly; no token submitted", flush=True)
    print("PASS: bundled download, unsigned installation instructions, Settings website picker and host permission, session grant, wallet homepage, site links, wallet tab close and reopen, no second engine, no website worker, privileged-command rejection, reconnect, intentional restart, site disable and re-enable, website review hides diagram and resets help")



def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--firefox", required=True)
    parser.add_argument("--mobile", action="store_true")
    parser.add_argument("--non-firefox", action="store_true")
    parser.add_argument("--tor", action="store_true", help="Use Tor Browser with an already running SOCKS proxy on 9150")
    parser.add_argument("--network", choices=["testnet", "mainnet"], default="testnet")
    parser.add_argument("--geckodriver", default="geckodriver")
    parser.add_argument("--permissions-only", action="store_true", help="Test extension access without depending on a live maker quote")
    parser.add_argument("--captcha", action="store_true", help="Also hold the configured maker's optional CAPTCHA open across a price refresh, then cancel")
    parser.add_argument("--private", action="store_true", help="Run every window in private browsing, with the add-on allowed there")
    parser.add_argument("--extension", type=pathlib.Path, default=pathlib.Path("target/moksha-firefox"))
    parser.add_argument("--website", type=pathlib.Path, default=pathlib.Path("target/moksha-site"))
    parser.add_argument("--screenshots", type=pathlib.Path, default=pathlib.Path("/tmp/moksha-extension-screenshots"))
    args = parser.parse_args()
    args.screenshots.mkdir(parents=True, exist_ok=True)
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Website, directory=str(args.website.resolve())))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    browser = Browser(port)
    prefs = {"general.useragent.override": "Mozilla/5.0 (Android 14; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0"} if args.mobile else {}
    if args.private:
        prefs["browser.privatebrowsing.autostart"] = True
    if args.non_firefox:
        prefs["general.useragent.override"] = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36"
    driver_env = os.environ.copy()
    if args.tor:
        driver_env["TOR_SKIP_LAUNCH"] = "1"
        prefs.update({"intl.locale.requested": "en-US", "privacy.spoof_english": 2})
    with tempfile.TemporaryFile() as log:
        driver = subprocess.Popen([args.geckodriver, "--port", str(port)], stdout=log, stderr=log, env=driver_env)
        try:
            def ready():
                try:
                    return browser.request("GET", "/status", session=False)["ready"]
                except urllib.error.URLError:
                    return False
            wait_for(ready)
            result = browser.request("POST", "/session", {"capabilities": {"alwaysMatch": {
                "browserName": "firefox", "moz:firefoxOptions": {"binary": args.firefox,
                "args": ["-headless", "--remote-allow-system-access"],
                "prefs": prefs},
            }}}, session=False)
            browser.session = result["sessionId"]
            browser.request("POST", "/window/rect", {"width": 1440, "height": 1050})
            if args.mobile or args.non_firefox:
                browser.request("POST", "/window/rect", {"width": 390 if args.mobile else 1440, "height": 844})
                browser.request("POST", "/url", {"url": f"http://127.0.0.1:{server.server_port}/"})
                notice = "desktop-only" if args.mobile else "firefox-only"
                wait_for(lambda: browser.script("return !!document.querySelector('[data-testid='+JSON.stringify(arguments[0])+']')", notice))
                assert browser.script("return document.body.innerText.includes(arguments[0])", "Use Firefox on a desktop computer" if args.mobile else "Open this page in Firefox")
                assert browser.script("return !bridgeMessages.some(m=>m.type==='connect')"), "Mobile page connected to a wallet"
                assert browser.script("return performance.getEntriesByType('resource').every(e=>!e.name.includes('worker.js')&&!e.name.includes('.wasm')&&!e.name.includes('BrowserTakerPage'))"), "Mobile page loaded wallet code"
                browser.screenshot(args.screenshots / ("mobile-desktop-only.png" if args.mobile else "firefox-required.png"))
                print("PASS: browser requirement notice; no wallet code, WASM or connection")
            else:
                run(browser, f"http://127.0.0.1:{server.server_port}/", args.extension.resolve(), args.screenshots, args.network, args.permissions_only, args.captcha, args.private)
        finally:
            if browser.session:
                browser.request("DELETE", "")
            driver.terminate()
            driver.wait(timeout=10)
            server.shutdown()


if __name__ == "__main__":
    main()

"""Test de la synchronisation d'équipe via l'API GitHub (simulée).

    APP_PASSWORD='…' python tests/test_sync.py

Construit une version avec un faux dépôt et un faux jeton dans un dossier
temporaire, intercepte api.github.com dans Playwright, puis vérifie :
- un ajout fait sur le « téléphone A » est écrit (chiffré) dans le dépôt ;
- le « téléphone B » le voit ;
- l'ajout relance le téléchargement des cours (workflow_dispatch) ;
- un conflit d'écriture (sha périmé) est rejoué sans perte.
"""
import base64
import hashlib
import http.server
import json
import os
import shutil
import socketserver
import subprocess
import sys
import tempfile
import threading

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
import tpcrypto  # noqa: E402

PW = os.environ["APP_PASSWORD"]
PORT = 8766
REPO = "equipe/top-picks"


def check(cond, msg):
    print(("ok   " if cond else "FAIL ") + msg)
    check.failed += 0 if cond else 1


check.failed = 0


def main():
    tmp = tempfile.mkdtemp()
    shutil.copytree(ROOT, os.path.join(tmp, "app"), ignore=shutil.ignore_patterns(".git", "out"))
    app = os.path.join(tmp, "app")
    env = dict(os.environ, GH_REPO=REPO, GH_WRITE_TOKEN="jeton-de-test")
    subprocess.check_call([sys.executable, os.path.join(app, "build.py")], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    docs = os.path.join(app, "docs")

    # « Dépôt » en mémoire.
    files = {}
    for name in ("picks.enc.json", "prices.enc.json"):
        with open(os.path.join(docs, "data", name), "rb") as f:
            b = f.read()
        files[name] = {"bytes": b, "sha": hashlib.sha1(b).hexdigest()}
    calls = {"put": 0, "dispatch": 0, "conflicts_left": 0}

    def handle(route):
        req = route.request
        url = req.url
        if req.headers.get("authorization") != "Bearer jeton-de-test":
            return route.fulfill(status=401, body="{}")
        if "/actions/workflows/prices.yml/dispatches" in url:
            calls["dispatch"] += 1
            return route.fulfill(status=204, body="")
        name = url.split("/docs/data/")[1].split("?")[0]
        if req.method == "GET":
            f = files[name]
            if "raw" in (req.headers.get("accept") or ""):
                return route.fulfill(status=200, body=f["bytes"], content_type="application/json")
            body = {"sha": f["sha"], "content": base64.encodebytes(f["bytes"]).decode()}
            return route.fulfill(status=200, body=json.dumps(body), content_type="application/json")
        if req.method == "PUT":
            data = json.loads(req.post_data)
            if calls["conflicts_left"] > 0:
                calls["conflicts_left"] -= 1
                # Quelqu'un d'autre a écrit entre-temps : le sha change.
                files[name]["sha"] = "autre" + files[name]["sha"][5:]
                return route.fulfill(status=409, body="{}")
            if data["sha"] != files[name]["sha"]:
                return route.fulfill(status=409, body="{}")
            b = base64.b64decode(data["content"])
            files[name] = {"bytes": b, "sha": hashlib.sha1(b).hexdigest()}
            calls["put"] += 1
            return route.fulfill(status=200, body=json.dumps({"content": {"sha": files[name]["sha"]}}), content_type="application/json")
        return route.fulfill(status=404, body="{}")

    class H(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *a, **k):
            super().__init__(*a, directory=docs, **k)

        def log_message(self, *a):
            pass

    socketserver.TCPServer.allow_reuse_address = True
    httpd = socketserver.ThreadingTCPServer(("127.0.0.1", PORT), H)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()

    with sync_playwright() as p:
        exe = "/usr/bin/google-chrome"
        browser = p.chromium.launch(executable_path=exe if os.path.exists(exe) else None)

        def phone():
            ctx = browser.new_context(**p.devices["iPhone 15"], locale="fr-FR", timezone_id="Europe/Paris", service_workers="block")
            ctx.route("https://api.github.com/**", handle)
            pg = ctx.new_page()
            pg.goto(f"http://localhost:{PORT}/")
            pg.fill("#pw", PW)
            pg.click("#go")
            pg.wait_for_selector("#rank tbody tr[data-id]", timeout=20000)
            return ctx, pg

        ctx_a, a = phone()
        check(a.is_hidden("#notice"), "pas de bandeau « mode local » quand GitHub est configuré")
        a.locator("#rank tbody tr[data-id]").first.click()
        a.wait_for_selector("#analyst:not([hidden])")
        who = a.text_content("#a-headline").split(" : ")[0]
        calls["conflicts_left"] = 1
        a.fill("#add-q", "Schneider Electric")
        a.click("#form-add button[type=submit]")
        a.wait_for_function("document.getElementById('status').textContent.indexOf('toute l') >= 0", timeout=15000)
        check(calls["put"] == 1, "ajout écrit dans le dépôt après un conflit rejoué")
        check(calls["dispatch"] >= 1, "téléchargement des cours relancé")
        picks = tpcrypto.decrypt_json(json.loads(files["picks.enc.json"]["bytes"]), PW)
        an = next(x for x in picks["analysts"] if x["name"] == who)
        check(any(k["ticker"] == "SU.PA" and not k["removed"] for k in an["picks"]), f"SU.PA dans le portefeuille de {who} (fichier déchiffré)")
        check(b"SU.PA" not in files["picks.enc.json"]["bytes"], "le fichier du dépôt reste chiffré")
        a.wait_for_timeout(300)
        a.screenshot(path=os.path.join(ROOT, "tests", "out", "10-sync-ajout.png"))

        ctx_b, b = phone()
        b.locator("#rank tbody tr[data-id]", has_text=who).click()
        b.wait_for_selector("#analyst:not([hidden])")
        check("Schneider" in b.text_content("#a-picks"), "le deuxième téléphone voit l'ajout")

        # Retrait depuis B, visible par A après actualisation.
        b.locator("#a-picks tr", has_text="Schneider").locator("button[data-do=ask]").click()
        b.wait_for_selector("#dlg[open]")
        b.click("#dlg-ok")
        b.wait_for_function("document.getElementById('status').textContent.indexOf('toute l') >= 0", timeout=15000)
        a.click("#refresh")
        a.wait_for_timeout(1500)
        check("Schneider" not in a.text_content("#a-picks"), "le retrait fait sur B apparaît sur A")
        browser.close()
    httpd.shutdown()
    shutil.rmtree(tmp, ignore_errors=True)
    print("ÉCHECS :", check.failed)
    return 1 if check.failed else 0


if __name__ == "__main__":
    sys.exit(main())

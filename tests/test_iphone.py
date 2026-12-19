"""Test de bout en bout à la taille d'un iPhone (Playwright).

    APP_PASSWORD='…' python tests/test_iphone.py

Sert docs/ en local, ouvre l'app comme un iPhone 15, déverrouille, vérifie le
classement, ajoute et retire un titre, recharge (les modifications restent),
puis coupe le réseau (l'app s'ouvre hors ligne). Captures dans tests/out/.
"""
import http.server
import os
import socketserver
import sys
import threading

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOCS = os.path.join(ROOT, "docs")
OUT = os.path.join(ROOT, "tests", "out")
PORT = 8765
PW = os.environ["APP_PASSWORD"]


class Quiet(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=DOCS, **k)

    def log_message(self, *a):
        pass


def serve():
    socketserver.TCPServer.allow_reuse_address = True
    httpd = socketserver.ThreadingTCPServer(("127.0.0.1", PORT), Quiet)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def check(cond, msg):
    print(("ok   " if cond else "FAIL ") + msg)
    if not cond:
        check.failed += 1


check.failed = 0


def main():
    os.makedirs(OUT, exist_ok=True)
    httpd = serve()
    url = f"http://localhost:{PORT}/"
    with sync_playwright() as p:
        exe = os.environ.get("CHROME", "/usr/bin/google-chrome")
        browser = p.chromium.launch(executable_path=exe if os.path.exists(exe) else None)
        ctx = browser.new_context(**p.devices["iPhone 15"], locale="fr-FR", timezone_id="Europe/Paris")
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)

        page.goto(url)
        page.screenshot(path=f"{OUT}/01-verrou.png")
        page.fill("#pw", "mauvais mot de passe")
        page.click("#go")
        page.wait_for_selector("#err:has-text('incorrect')")
        check(True, "mauvais mot de passe refusé")

        page.fill("#pw", PW)
        page.click("#go")
        page.wait_for_selector("#rank tbody tr[data-id]", timeout=20000)
        page.wait_for_timeout(400)
        rows = page.locator("#rank tbody tr[data-id]").count()
        check(rows == 10, f"10 analystes au classement ({rows})")
        check(page.locator("#rank tbody tr.bench").count() == 2, "CAC 40 et CAC Mid & Small dans le classement")
        head = page.text_content("#headline")
        check(" mène avec " in head, f"titre-message : {head}")
        print("     sous-titre :", page.text_content("#subline"))
        sw = page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
        check(sw, "aucun débordement horizontal")
        page.screenshot(path=f"{OUT}/02-accueil.png")
        page.screenshot(path=f"{OUT}/03-accueil-complet.png", full_page=True)

        # Réticule sur le graphique
        box = page.locator("#chart-home canvas").bounding_box()
        page.mouse.click(box["x"] + box["width"] * 0.4, box["y"] + box["height"] * 0.5)
        page.wait_for_timeout(200)
        check(page.is_visible("#tip"), "info-bulle au toucher du graphique")
        page.screenshot(path=f"{OUT}/04-reticule.png")
        page.mouse.move(5, 5)

        # Période 1 mois
        page.click("#home .tabs button[data-range='1m']")
        page.wait_for_timeout(200)
        check("depuis le" in page.text_content("#headline"), "titre adapté à la période 1 mois")
        page.screenshot(path=f"{OUT}/05-un-mois.png")
        page.click("#home .tabs button[data-range='ytd']")

        # Fiche analyste
        page.locator("#rank tbody tr[data-id]").nth(3).click()
        page.wait_for_selector("#analyst:not([hidden])")
        name = page.text_content("#a-headline")
        check(":" in name, f"fiche analyste : {name}")
        page.screenshot(path=f"{OUT}/06-fiche.png", full_page=True)
        n0 = page.locator("#a-picks tbody tr").count()

        # Ajout d'un titre par son nom
        page.fill("#add-q", "Rexel")
        page.click("#form-add button[type=submit]")
        page.wait_for_timeout(500)
        n1 = page.locator("#a-picks tbody tr").count()
        check(n1 == n0 + 1, f"titre ajouté ({n0} → {n1})")
        check("Rexel" in page.text_content("#a-picks"), "Rexel visible dans le portefeuille")

        # Retrait avec confirmation en ligne
        page.locator("#a-picks button[data-do=ask]").first.click()
        page.wait_for_selector("#dlg[open]")
        check("Êtes-vous sûr" in page.text_content("#dlg-title"), "« Êtes-vous sûr ? » avant de retirer")
        page.screenshot(path=f"{OUT}/07-confirmation-retrait.png")
        page.click("#dlg-ok")
        page.wait_for_timeout(500)
        check(page.locator("#a-picks tbody tr").count() == n0, "titre retiré du portefeuille actif")
        check(page.is_visible("#a-removed-wrap"), "titre retiré listé dans « Titres retirés »")
        page.screenshot(path=f"{OUT}/08-fiche-apres.png", full_page=True)

        # Rechargement : déverrouillage mémorisé, modifications conservées
        page.reload()
        page.wait_for_selector("#a-picks tbody tr", timeout=20000)
        page.wait_for_timeout(400)
        check("Rexel" in page.text_content("#a-picks"), "modification conservée après rechargement")
        check(page.is_visible("#a-removed-wrap"), "retrait conservé après rechargement")

        # Hors ligne
        page.goto(url)
        page.wait_for_selector("#rank tbody tr[data-id]", timeout=20000)
        page.wait_for_timeout(1500)  # laisse le service worker s'installer
        ctx.set_offline(True)
        page.reload()
        page.wait_for_selector("#rank tbody tr[data-id]", timeout=20000)
        check(page.locator("#rank tbody tr[data-id]").count() == 10, "l'app s'ouvre hors ligne")
        page.screenshot(path=f"{OUT}/09-hors-ligne.png")
        ctx.set_offline(False)

        real = [e for e in errors if "Failed to load resource" not in e and "ERR_INTERNET_DISCONNECTED" not in e]
        check(not real, "aucune erreur JavaScript" + ("" if not real else f" : {real[:3]}"))
        browser.close()
    httpd.shutdown()
    print("ÉCHECS :", check.failed)
    return 1 if check.failed else 0


if __name__ == "__main__":
    sys.exit(main())

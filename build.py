"""Génère le site dans docs/ (servi par GitHub Pages).

    APP_PASSWORD='…' GH_WRITE_TOKEN='github_pat_…' python build.py

Variables d'environnement :
  APP_PASSWORD     mot de passe de l'équipe (obligatoire)
  GH_WRITE_TOKEN   jeton GitHub à accès fin (Contents + Actions en écriture sur ce dépôt seul).
                   Il est rangé DANS la partie chiffrée : sans mot de passe, il est illisible.
                   Sans lui, l'app fonctionne en mode local (modifications gardées sur l'appareil).
  GH_REPO          « propriétaire/dépôt » ; déduit de « git remote » si absent.
  GH_BRANCH        branche (défaut : main).

L'app (HTML, CSS, JS, config) est chiffrée en AES-GCM 256 bits, clé dérivée du mot de
passe par PBKDF2-SHA256 (600 000 itérations). Seule la page de déverrouillage est en clair.
"""
import datetime as dt
import hashlib
import json
import os
import re
import subprocess
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
import tpcrypto  # noqa: E402

SRC = os.path.join(ROOT, "src")
OUT = os.path.join(ROOT, "docs")
DATA = os.path.join(OUT, "data")


def read(name):
    with open(os.path.join(SRC, name), encoding="utf-8") as f:
        return f.read()


def git_repo():
    try:
        url = subprocess.check_output(["git", "-C", ROOT, "remote", "get-url", "origin"], text=True, stderr=subprocess.DEVNULL).strip()
    except Exception:
        return ""
    m = re.search(r"github\.com[:/]([^/]+/[^/.]+)", url)
    return m.group(1) if m else ""


def make_icons():
    """Icône d'app : carré bleu TP ICAP, « TP » en blanc. Générée une fois."""
    from PIL import Image, ImageDraw, ImageFont
    os.makedirs(os.path.join(OUT, "icons"), exist_ok=True)
    font_path = os.path.join(OUT, "fonts", "plex-sans.woff2")
    for size in (180, 192, 512):
        path = os.path.join(OUT, "icons", f"icon-{size}.png")
        if os.path.exists(path):
            continue
        img = Image.new("RGB", (size, size), "#006a91")
        d = ImageDraw.Draw(img)
        try:
            from fontTools.ttLib import TTFont
            ttf = os.path.join(ROOT, ".cache-plex.ttf")
            if not os.path.exists(ttf):
                f = TTFont(font_path); f.flavor = None; f.save(ttf)
            font = ImageFont.truetype(ttf, int(size * 0.34))
            try:
                font.set_variation_by_axes([700])
            except Exception:
                pass
        except Exception:
            font = ImageFont.load_default()
        text = "TP"
        box = d.textbbox((0, 0), text, font=font)
        w, h = box[2] - box[0], box[3] - box[1]
        x = int(size * 0.16) - box[0]
        y = size - int(size * 0.18) - h - box[1]
        d.text((x, y), text, font=font, fill="#ffffff")
        img.save(path, optimize=True)


def main():
    password = os.environ.get("APP_PASSWORD")
    if not password:
        sys.exit("APP_PASSWORD manquant")
    if len(password) < 12:
        print("Attention : mot de passe court. Préférez 4 ou 5 mots au hasard.", file=sys.stderr)

    salt = tpcrypto.site_salt(DATA)
    if not os.path.exists(os.path.join(DATA, "picks.enc.json")):
        sys.exit("Lancez d'abord : python scripts/seed.py")

    # Vérifie que le mot de passe ouvre bien les données existantes.
    try:
        tpcrypto.decrypt_json(tpcrypto.read_env(os.path.join(DATA, "picks.enc.json")), password)
    except Exception:
        sys.exit("Ce mot de passe n'ouvre pas docs/data/picks.enc.json")

    stocks = read("stocks.json")  # régénérer avec scripts/make_stocks.py
    js = read("app.js").replace("__STOCKS__", json.dumps(json.loads(stocks), ensure_ascii=False, separators=(",", ":")))
    build_id = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%d%H%M%S")
    bundle = {
        "html": read("app.html"),
        "css": read("app.css"),
        "js": js,
        "build": build_id,
        "config": {
            "repo": os.environ.get("GH_REPO") or git_repo(),
            "branch": os.environ.get("GH_BRANCH", "main"),
            "token": os.environ.get("GH_WRITE_TOKEN", ""),
            "dataPath": "docs/data",
            "workflow": "prices.yml",
        },
    }
    if not bundle["config"]["token"]:
        print("GH_WRITE_TOKEN absent : mode local (modifications gardées sur chaque appareil).", file=sys.stderr)
    env = tpcrypto.encrypt_json(bundle, password, salt)
    shell = read("shell.html").replace("__PAYLOAD__", json.dumps(env, separators=(",", ":")))
    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(OUT, "index.html"), "w", encoding="utf-8") as f:
        f.write(shell)

    make_icons()
    version = hashlib.sha256(shell.encode()).hexdigest()[:12]
    with open(os.path.join(OUT, "sw.js"), "w", encoding="utf-8") as f:
        f.write(read("sw.js").replace("__VERSION__", version))
    with open(os.path.join(OUT, "manifest.webmanifest"), "w", encoding="utf-8") as f:
        f.write(read("manifest.webmanifest"))
    open(os.path.join(OUT, ".nojekyll"), "w").close()
    print(f"docs/index.html écrit ({len(shell) // 1024} Ko, version {version})")


if __name__ == "__main__":
    main()

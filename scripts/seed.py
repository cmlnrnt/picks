"""Crée docs/data/picks.enc.json avec les 10 analystes de démonstration.

Noms et sélections tirés au hasard pour la démo. À lancer une seule fois :
    APP_PASSWORD='…' python scripts/seed.py [--force]
Ensuite, les analystes modifient leurs sélections depuis l'app.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tpcrypto  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "docs", "data")
BASE = "2025-12-31"  # clôture de référence : performance depuis le 1er janvier

ANALYSTS = [
    ("Claire Martin", "Technologie", [("SOI.PA", "Soitec"), ("WAVE.PA", "Wavestone")]),
    ("Julien Lefèvre", "Industrie", [("NEX.PA", "Nexans"), ("SPIE.PA", "Spie")]),
    ("Sophie Moreau", "Santé", [("VIRP.PA", "Virbac")]),
    ("Thomas Girard", "Énergie", [("TE.PA", "Technip Energies"), ("GTT.PA", "GTT")]),
    ("Camille Roux", "Consommation", [("TRI.PA", "Trigano"), ("ITP.PA", "Interparfums")]),
    ("Nicolas Fournier", "Financières", [("COFA.PA", "Coface")]),
    ("Élodie Bonnet", "Médias et loisirs", [("IPS.PA", "Ipsos"), ("AC.PA", "Accor")]),
    ("Antoine Mercier", "Matériaux", [("VRLA.PA", "Verallia"), ("NK.PA", "Imerys")]),
    ("Laura Chevalier", "Logiciels", [("LSS.PA", "Lectra")]),
    ("Hugo Lambert", "Aéronautique et défense", [("EXA.PA", "Exail Technologies"), ("HO.PA", "Thales")]),
]


def build():
    analysts = []
    for i, (name, sector, picks) in enumerate(ANALYSTS, start=1):
        analysts.append({
            "id": f"a{i:02d}",
            "name": name,
            "sector": sector,
            "picks": [{"ticker": t, "name": n, "added": BASE, "removed": None} for t, n in picks],
        })
    return {
        "version": 1,
        "season": {"label": "2026", "base": BASE},
        "benchmarks": [
            {"id": "cac40", "name": "CAC 40", "ticker": "^FCHI"},
            {"id": "cacms", "name": "CAC Mid & Small", "ticker": "^MS190", "history": "euronext:QS0010989133-XPAR"},
        ],
        "analysts": analysts,
        "rev": 1,
    }


def main():
    password = os.environ.get("APP_PASSWORD")
    if not password:
        sys.exit("APP_PASSWORD manquant")
    path = os.path.join(DATA, "picks.enc.json")
    if os.path.exists(path) and "--force" not in sys.argv:
        sys.exit("picks.enc.json existe déjà (ajouter --force pour l'écraser)")
    salt = tpcrypto.new_salt() if not os.path.exists(path) else tpcrypto.site_salt(DATA)
    tpcrypto.write_env(path, tpcrypto.encrypt_json(build(), password, salt))
    print("écrit", path)


if __name__ == "__main__":
    main()

"""Régénère src/stocks.json : la liste des actions proposées quand on tape un nom.

    python scripts/make_stocks.py

Sources gratuites :
- Euronext : toutes les actions cotées (Paris, Amsterdam, Bruxelles, Milan, Lisbonne, Oslo, Dublin) ;
- S&P 500 : jeu de données public « datasets/s-and-p-500-companies » sur GitHub ;
- src/stocks_paris.json : noms soignés des principales valeurs de Paris (prioritaires).
Chaque entrée : [ticker Yahoo Finance, nom, place].
"""
import csv
import io
import json
import os
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
UA = {"User-Agent": "Mozilla/5.0"}
SUFFIX = [("Paris", ".PA", "Paris"), ("Amsterdam", ".AS", "Amsterdam"), ("Brussels", ".BR", "Bruxelles"),
          ("Milan", ".MI", "Milan"), ("Lisbon", ".LS", "Lisbonne"), ("Oslo", ".OL", "Oslo"), ("Dublin", ".IR", "Dublin")]
SKIP = ("Access", "Expert", "Global Equity", "After Hours", "EuroTLX")


def get(url, data=None):
    req = urllib.request.Request(url, data=data, headers=UA)
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read().decode("utf-8-sig")


def nice(name):
    """« AIR LIQUIDE » → « Air Liquide » ; garde les sigles courts (LVMH, SEB, ING)."""
    if name != name.upper():
        return name
    out = []
    for w in name.split():
        core = w.strip(".,&()-")
        if len(core) <= 4 and core.isalpha() and core not in ("DE", "DU", "LA", "LE", "ET", "AND", "THE", "SA", "SE", "NV", "AG", "SPA", "ASA"):
            out.append(w)
        elif core in ("SA", "SE", "NV", "AG", "SPA", "ASA"):
            out.append(w)
        else:
            out.append(w.capitalize())
    return " ".join(out)


def main():
    seen, rows = set(), []
    for t, n in json.load(open(os.path.join(ROOT, "src", "stocks_paris.json"), encoding="utf-8")):
        rows.append([t, n, "Paris"]); seen.add(t)

    text = get("https://live.euronext.com/en/pd_es/data/stocks/download?mics=dm_all_stock",
               b"args%5Bfe_type%5D=csv&args%5Bfe_decimal_separator%5D=.&args%5Bfe_date_format%5D=d%2Fm%2FY&iDisplayLength=100&iDisplayStart=0")
    for r in csv.reader(io.StringIO(text), delimiter=";"):
        if len(r) < 5 or not r[2] or any(s in r[3] for s in SKIP):
            continue
        first = r[3].split(",")[0]
        for key, suf, place in SUFFIX:
            if key in first:
                t = r[2].strip().upper() + suf
                if t not in seen:
                    rows.append([t, nice(r[0].strip()), place]); seen.add(t)
                break

    for r in csv.DictReader(io.StringIO(get("https://raw.githubusercontent.com/datasets/s-and-p-500-companies/main/data/constituents.csv"))):
        t = r["Symbol"].replace(".", "-")
        if t not in seen:
            rows.append([t, r["Security"], "New York"]); seen.add(t)

    rows.sort(key=lambda x: x[1].lower())
    with open(os.path.join(ROOT, "src", "stocks.json"), "w", encoding="utf-8") as f:
        json.dump(rows, f, ensure_ascii=False, separators=(",", ":"))
    print(len(rows), "actions")


if __name__ == "__main__":
    main()

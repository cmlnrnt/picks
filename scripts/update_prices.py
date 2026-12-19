"""Télécharge les cours de clôture de tous les titres suivis et des indices.

Lancé par GitHub Actions (toutes les 15 min en séance, ou par le bouton
« Actualiser » de l'app). Lit docs/data/picks.enc.json, écrit
docs/data/prices.enc.json. Les deux fichiers sont chiffrés avec APP_PASSWORD.

Sources gratuites, sans clé :
- Yahoo Finance (API de graphiques) pour les actions, le CAC 40 et le cours du jour ;
- Euronext (téléchargement CSV) pour l'historique des indices que Yahoo ne fournit
  pas, comme le CAC Mid & Small (champ « history » de l'indice).
Cours de clôture non ajustés des dividendes, comme les indices « prix ».
"""
import datetime as dt
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tpcrypto  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "docs", "data")
UA = "Mozilla/5.0"  # un UA de navigateur complet déclenche des 429 chez Yahoo
HOSTS = ["query2.finance.yahoo.com", "query1.finance.yahoo.com"]


def fetch_chart(ticker: str, start: dt.date) -> dict:
    p1 = int(dt.datetime.combine(start, dt.time(0, 0), dt.timezone.utc).timestamp())
    p2 = int(time.time()) + 86400
    q = urllib.parse.urlencode({"period1": p1, "period2": p2, "interval": "1d", "includePrePost": "false"})
    last_err = None
    for attempt in range(4):
        host = HOSTS[attempt % len(HOSTS)]
        url = f"https://{host}/v8/finance/chart/{urllib.parse.quote(ticker)}?{q}"
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=20) as r:
                payload = json.load(r)
            res = (payload.get("chart") or {}).get("result")
            if not res:
                err = (payload.get("chart") or {}).get("error") or {}
                raise LookupError(err.get("description") or "ticker introuvable")
            return res[0]
        except LookupError:
            raise
        except urllib.error.HTTPError as e:
            if e.code == 404:
                raise LookupError("ticker introuvable")
            last_err = e
        except Exception as e:  # réseau, JSON, 429…
            last_err = e
        time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"échec réseau : {last_err}")


def parse_chart(res: dict) -> dict:
    meta = res.get("meta", {})
    off = dt.timedelta(seconds=int(meta.get("gmtoffset") or 0))
    ts = res.get("timestamp") or []
    closes = ((res.get("indicators") or {}).get("quote") or [{}])[0].get("close") or []
    days = {}
    for t, c in zip(ts, closes):
        if c is None:
            continue
        d = (dt.datetime.fromtimestamp(t, dt.timezone.utc) + off).date().isoformat()
        days[d] = float(c)
    # Dernier cours connu (en séance, c'est le cours courant du jour).
    rmp, rmt = meta.get("regularMarketPrice"), meta.get("regularMarketTime")
    last_time = None
    if rmp is not None and rmt:
        last_dt = dt.datetime.fromtimestamp(int(rmt), dt.timezone.utc)
        days[(last_dt + off).date().isoformat()] = float(rmp)
        last_time = last_dt.isoformat().replace("+00:00", "Z")
    d = sorted(days)
    return {
        "name": meta.get("longName") or meta.get("shortName") or meta.get("symbol"),
        "currency": meta.get("currency"),
        "d": d,
        "c": [round(days[k], 4) for k in d],
        "t": last_time,
    }


def fetch_euronext(code: str, start: dt.date) -> dict:
    """Historique de clôture depuis Euronext. code = « ISIN-MIC », ex. QS0010989133-XPAR."""
    q = urllib.parse.urlencode({"format": "csv", "decimal_separator": ".", "date_form": "d/m/Y",
                                "startdate": start.isoformat(), "enddate": dt.date.today().isoformat()})
    url = f"https://live.euronext.com/en/ajax/AwlHistoricalPrice/getFullDownloadAjax/{code}?{q}"
    last_err = None
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=30) as r:
                text = r.read().decode("utf-8-sig")
            days = {}
            for line in text.splitlines():
                parts = line.strip().split(";")
                if len(parts) < 6 or not re_date(parts[0]):
                    continue
                d, m, y = parts[0].split("/")
                try:
                    days[f"{y}-{m}-{d}"] = float(parts[5])
                except ValueError:
                    continue
            if not days:
                raise LookupError("historique Euronext vide")
            return days
        except LookupError:
            raise
        except Exception as e:
            last_err = e
            time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"échec Euronext : {last_err}")


def re_date(s: str) -> bool:
    return len(s) == 10 and s[2] == "/" and s[5] == "/" and s.replace("/", "").isdigit()


def main() -> int:
    password = os.environ.get("APP_PASSWORD")
    if not password:
        print("APP_PASSWORD manquant", file=sys.stderr)
        return 2
    picks_env = tpcrypto.read_env(os.path.join(DATA, "picks.enc.json"))
    if not picks_env:
        print("docs/data/picks.enc.json introuvable", file=sys.stderr)
        return 2
    picks = tpcrypto.decrypt_json(picks_env, password)
    salt = tpcrypto.b64d(picks_env["salt"])

    old = {}
    old_env = tpcrypto.read_env(os.path.join(DATA, "prices.enc.json"))
    if old_env:
        try:
            old = tpcrypto.decrypt_json(old_env, password).get("series", {})
        except Exception:
            old = {}

    base = dt.date.fromisoformat(picks["season"]["base"])
    start = base - dt.timedelta(days=10)
    history = {b["ticker"]: b["history"] for b in picks.get("benchmarks", []) if b.get("history")}
    tickers = [b["ticker"] for b in picks.get("benchmarks", [])]
    for a in picks.get("analysts", []):
        for p in a.get("picks", []):
            tickers.append(p["ticker"])
    tickers = list(dict.fromkeys(tickers))

    series, errors = {}, {}
    for t in tickers:
        try:
            series[t] = parse_chart(fetch_chart(t, start))
            if t in history and history[t].startswith("euronext:"):
                # Yahoo n'a que le cours du jour : on complète avec l'historique Euronext.
                hist = fetch_euronext(history[t].split(":", 1)[1], start)
                for d, c in zip(series[t]["d"], series[t]["c"]):
                    hist[d] = c   # le cours Yahoo du jour est plus récent
                ds = sorted(hist)
                series[t]["d"], series[t]["c"] = ds, [round(hist[d], 4) for d in ds]
            print(f"ok   {t:12s} {len(series[t]['d'])} jours, dernier {series[t]['c'][-1] if series[t]['c'] else '-'}")
        except LookupError as e:
            errors[t] = "Ticker introuvable chez Yahoo Finance"
            print(f"err  {t:12s} {e}")
        except Exception as e:
            if t in old:
                series[t] = dict(old[t], stale=True)
                errors[t] = "Cours non mis à jour (source indisponible)"
            else:
                errors[t] = "Source indisponible"
            print(f"err  {t:12s} {e}")
        time.sleep(0.35)

    if not series:
        print("Aucun cours récupéré : fichier inchangé", file=sys.stderr)
        return 1
    out = {
        "generatedAt": dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "source": "Yahoo Finance et Euronext",
        "series": series,
        "errors": errors,
    }
    tpcrypto.write_env(os.path.join(DATA, "prices.enc.json"), tpcrypto.encrypt_json(out, password, salt))
    print(f"{len(series)} séries écrites, {len(errors)} erreurs")
    return 0


if __name__ == "__main__":
    sys.exit(main())

(function () {
  "use strict";

  /* ───────── Constantes ───────── */
  var TP = window.TP, CFG = TP.config || {};
  var REMOTE = !!(CFG.repo && CFG.token);
  var DATA_PATH = CFG.dataPath || "docs/data";
  // Palette catégorielle validée (contraste ≥ 3:1 sur blanc, séparation daltonisme ≥ 10 ΔE entre voisins).
  // Ordre fixe ; la couleur suit l'analyste (sa position dans la liste), jamais son rang.
  var PALETTE = ["#0093c7", "#e8590c", "#00a888", "#c98500", "#d6457f", "#008a17", "#6a4ce2", "#d93a3b", "#2f5fc4", "#8f6a00"];
  var BENCH_INK = "#5b6270", MUTED = "#d3d8de", GRID = "#eceef1", ZERO = "#b8bec6", INK = "#1a1a1a", INK2 = "#5b6270";
  var STOCKS = __STOCKS__;
  var LS = {
    picks: "tp.picks.env", sha: "tp.picks.sha", prices: "tp.prices.env", pending: "tp.pending",
    local: "tp.picks.local", range: "tp.range", me: "tp.me"
  };

  /* ───────── État ───────── */
  var S = {
    base: null,          // picks déchiffrés depuis le serveur
    picks: null,         // base + opérations en attente
    prices: null,
    range: localStorage.getItem(LS.range) || "ytd",
    view: "home", aid: null,
    me: localStorage.getItem(LS.me),
    focus: null,
    model: null,
    pendingRemove: null,
    busy: false
  };

  /* ───────── Outils ───────── */
  var $ = function (id) { return document.getElementById(id); };
  var te = new TextEncoder(), td = new TextDecoder();
  function b64d(s) { return Uint8Array.from(atob(s.replace(/\s+/g, "")), function (c) { return c.charCodeAt(0); }); }
  function b64e(u8) { var s = ""; for (var i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  var nf1 = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  var nf2 = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  var NNBSP = "\u202f";
  function signed(x, digits) {
    var f = digits === 0 ? Math.round(Math.abs(x)).toString() : nf1.format(Math.abs(x));
    if (f === "0,0" || f === "0") return f;
    return (x > 0 ? "+" : "\u2212") + f;
  }
  function pct(r) { return r == null || isNaN(r) ? "–" : signed(r * 100) + NNBSP + "%"; }
  function pts(r) { return r == null || isNaN(r) ? "–" : signed(r * 100) + NNBSP + "pt"; }
  function cls(r) { return r == null || Math.abs(r) < 0.0005 ? "" : r > 0 ? "up" : "down"; }
  function price(x, cur) { return x == null ? "–" : nf2.format(x) + NNBSP + (cur === "EUR" || !cur ? "€" : cur); }
  var dfShort = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", timeZone: "UTC" });
  var dfLong = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  var dfMonth = new Intl.DateTimeFormat("fr-FR", { month: "short", timeZone: "UTC" });
  var dfTime = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" });
  function D(iso) { return new Date(iso + "T00:00:00Z"); }
  function dShort(iso) { return dfShort.format(D(iso)); }
  function dLong(iso) { return dfLong.format(D(iso)); }
  function today() { return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()); }
  function shortName(full) { var p = full.trim().split(/\s+/); return p.length > 1 ? p.slice(1).join(" ") : full; }

  /* ───────── Chiffrement (même format que scripts/tpcrypto.py) ───────── */
  function decryptEnv(env) {
    if (env.salt !== TP.salt) return Promise.reject(new Error("Données chiffrées avec un autre mot de passe"));
    return crypto.subtle.decrypt({ name: "AES-GCM", iv: b64d(env.iv) }, TP.key, b64d(env.ct))
      .then(function (pt) { return JSON.parse(td.decode(pt)); });
  }
  function encryptObj(obj) {
    var iv = crypto.getRandomValues(new Uint8Array(12));
    return crypto.subtle.encrypt({ name: "AES-GCM", iv: iv }, TP.key, te.encode(JSON.stringify(obj))).then(function (ct) {
      return { v: 1, kdf: "PBKDF2-SHA256", iter: TP.iter, salt: TP.salt, iv: b64e(iv), ct: b64e(new Uint8Array(ct)) };
    });
  }

  /* ───────── Stockage : GitHub (partagé) ou fichiers du site ───────── */
  function gh(path, opts) {
    opts = opts || {};
    var h = { "Authorization": "Bearer " + CFG.token, "X-GitHub-Api-Version": "2022-11-28", "Accept": opts.accept || "application/vnd.github+json" };
    if (opts.body) h["Content-Type"] = "application/json";
    return fetch("https://api.github.com/repos/" + CFG.repo + path, { method: opts.method || "GET", headers: h, body: opts.body ? JSON.stringify(opts.body) : undefined, cache: "no-store" });
  }
  function getFile(name) {
    if (REMOTE) {
      return gh("/contents/" + DATA_PATH + "/" + name + "?ref=" + encodeURIComponent(CFG.branch || "main")).then(function (r) {
        if (!r.ok) throw new Error("GitHub " + r.status);
        return r.json();
      }).then(function (j) {
        if (j.content) return { env: JSON.parse(td.decode(b64d(j.content))), sha: j.sha };
        // Fichier > 1 Mo : relire en brut.
        return gh("/contents/" + DATA_PATH + "/" + name + "?ref=" + encodeURIComponent(CFG.branch || "main"), { accept: "application/vnd.github.raw+json" })
          .then(function (r) { return r.json(); }).then(function (env) { return { env: env, sha: j.sha }; });
      });
    }
    return fetch("data/" + name + "?t=" + Date.now(), { cache: "no-store" }).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    }).then(function (env) { return { env: env, sha: null }; });
  }
  function putPicks(env, sha, message) {
    var content = b64e(te.encode(JSON.stringify(env)));
    return gh("/contents/" + DATA_PATH + "/picks.enc.json", {
      method: "PUT", body: { message: message, content: content, sha: sha, branch: CFG.branch || "main" }
    });
  }
  function dispatchPrices() {
    if (!REMOTE) return Promise.resolve(false);
    return gh("/actions/workflows/" + (CFG.workflow || "prices.yml") + "/dispatches", { method: "POST", body: { ref: CFG.branch || "main" } })
      .then(function (r) { return r.status === 204; }).catch(function () { return false; });
  }

  /* ───────── Opérations (ajout, retrait, renommage) ───────── */
  function pending() { try { return JSON.parse(localStorage.getItem(LS.pending) || "[]"); } catch (e) { return []; } }
  function setPending(list) { localStorage.setItem(LS.pending, JSON.stringify(list)); }

  function applyOp(p, op) {
    // Journal des mouvements (gardé dans le fichier partagé, 1 000 dernières lignes).
    var who = op.a && p.analysts.find(function (x) { return x.id === op.a; });
    p.log = p.log || [];
    p.log.push({ at: op.at || null, type: op.type, an: who ? who.name : op.name || "", t: op.ticker || "", n: op.tname || op.name || "", d: op.date || op.base || "" });
    if (p.log.length > 1000) p.log = p.log.slice(-1000);
    if (op.type === "addAnalyst") {
      if (!p.analysts.some(function (a) { return a.id === op.id; })) {
        var used = p.analysts.map(function (x, i) { return x.slot == null ? i : x.slot; }), slot = 0;
        while (used.indexOf(slot) >= 0) slot++;
        p.analysts.push({ id: op.id, name: op.name, sector: op.sector || "", picks: [], slot: slot });
      }
      return;
    }
    if (op.type === "reset") {
      p.season = { label: op.label, base: op.base };
      p.analysts.forEach(function (x) {
        x.picks = op.keep ? x.picks.filter(function (k) { return !k.removed; }).map(function (k) {
          return { ticker: k.ticker, name: k.name, added: op.base, removed: null };
        }) : [];
      });
      return;
    }
    if (op.type === "removeAnalyst") {
      // Fige la couleur de chacun avant de retirer quelqu'un : la couleur suit la personne.
      p.analysts.forEach(function (x, i) { if (x.slot == null) x.slot = i; });
      p.analysts = p.analysts.filter(function (x) { return x.id !== op.a; });
      return;
    }
    var a = p.analysts.find(function (x) { return x.id === op.a; });
    if (!a) return;
    if (op.type === "rename") { a.name = op.name; a.sector = op.sector; }
    if (op.type === "add") {
      if (a.picks.some(function (k) { return k.ticker === op.ticker && !k.removed; })) return;
      a.picks.push({ ticker: op.ticker, name: op.name, added: op.date, removed: null });
    }
    if (op.type === "restore") {
      if (a.picks.some(function (k) { return k.ticker === op.ticker && !k.removed; })) return;
      for (var j = a.picks.length - 1; j >= 0; j--) if (a.picks[j].ticker === op.ticker && a.picks[j].removed) { a.picks[j].removed = null; break; }
      return;
    }
    if (op.type === "remove") {
      var i = a.picks.findIndex(function (k) { return k.ticker === op.ticker && !k.removed; });
      if (i < 0) return;
      if (a.picks[i].added >= op.date) a.picks.splice(i, 1);   // ajouté et retiré le même jour : effacé
      else a.picks[i].removed = op.date;
    }
  }
  function opLabel(op) {
    if (op.type === "add") return "ajout " + op.ticker;
    if (op.type === "remove") return "retrait " + op.ticker;
    if (op.type === "rename") return "renommage " + op.name;
    if (op.type === "removeAnalyst") return "suppression d'un analyste";
    if (op.type === "restore") return "remise " + op.ticker;
    if (op.type === "reset") return "nouvelle période au " + op.base;
    return "nouvel analyste " + op.name;
  }
  function rebuildPicks() {
    var p = clone(S.base);
    pending().forEach(function (op) { applyOp(p, op); });
    S.picks = p;
  }

  function commit(op, msg) {
    op.at = new Date().toISOString();
    S.msg = msg || "";
    var list = pending(); list.push(op); setPending(list);
    rebuildPicks(); compute(); render();
    return flush();
  }

  function flush() {
    var list = pending();
    if (!list.length) return Promise.resolve(true);
    if (!REMOTE) {
      // Mode local : on garde le résultat chiffré sur l'appareil.
      return encryptObj(S.picks).then(function (env) {
        localStorage.setItem(LS.local, JSON.stringify(env));
        S.base = clone(S.picks); setPending([]);
        status((S.msg ? S.msg + " " : "") + "Enregistré sur ce téléphone."); S.msg = "";
        return true;
      });
    }
    if (!navigator.onLine) { status("Hors ligne : la modification sera envoyée au retour du réseau."); return Promise.resolve(false); }
    status("Enregistrement…");
    var attempt = function (n) {
      return getFile("picks.enc.json").then(function (f) {
        return decryptEnv(f.env).then(function (remote) {
          list = pending();
          list.forEach(function (op) { applyOp(remote, op); });
          remote.rev = (remote.rev || 0) + 1;
          return encryptObj(remote).then(function (env) {
            return putPicks(env, f.sha, "Top picks : " + list.map(opLabel).join(", ")).then(function (r) {
              if (r.status === 409 || r.status === 422) { if (n < 3) return attempt(n + 1); throw new Error("conflit"); }
              if (!r.ok) throw new Error("GitHub " + r.status);
              return r.json().then(function (j) {
                S.base = remote; setPending([]);
                localStorage.setItem(LS.picks, JSON.stringify(env));
                localStorage.setItem(LS.sha, j.content.sha);
                rebuildPicks();
                return true;
              });
            });
          });
        });
      });
    };
    return attempt(0).then(function () {
      var needPrices = list.some(function (op) { return op.type === "add" || op.type === "reset" || op.type === "restore"; });
      if (needPrices) {
        dispatchPrices();
        status((S.msg ? S.msg + " " : "") + "Enregistré pour toute l'équipe. Cours mis à jour dans une à deux minutes.");
        pollPrices(S.prices && S.prices.generatedAt);
      } else status((S.msg ? S.msg + " " : "") + "Enregistré pour toute l'équipe.");
      S.msg = "";
      compute(); render();
      return true;
    }).catch(function (e) {
      status("Échec de l'enregistrement (" + e.message + "). Nouvel essai automatique.");
      return false;
    });
  }

  /* ───────── Chargement ───────── */
  function loadCached() {
    try {
      var pe = JSON.parse(localStorage.getItem(REMOTE ? LS.picks : LS.local) || "null");
      var pr = JSON.parse(localStorage.getItem(LS.prices) || "null");
      return Promise.all([pe ? decryptEnv(pe) : null, pr ? decryptEnv(pr) : null]).catch(function () { return [null, null]; });
    } catch (e) { return Promise.resolve([null, null]); }
  }

  function load(silent) {
    if (!silent) status("Mise à jour…");
    var picksP = getFile("picks.enc.json").then(function (f) {
      localStorage.setItem(LS.picks, JSON.stringify(f.env));
      if (f.sha) localStorage.setItem(LS.sha, f.sha);
      return decryptEnv(f.env);
    });
    if (!REMOTE) {
      // Sans GitHub : priorité aux modifications enregistrées sur l'appareil.
      var local = JSON.parse(localStorage.getItem(LS.local) || "null");
      if (local) picksP = decryptEnv(local);
    }
    var pricesP = getFile("prices.enc.json").then(function (f) {
      localStorage.setItem(LS.prices, JSON.stringify(f.env));
      return decryptEnv(f.env);
    });
    return Promise.all([picksP, pricesP]).then(function (res) {
      S.base = res[0]; S.prices = res[1];
      rebuildPicks(); compute(); render();
      status(freshness());
      if (pending().length) flush();
    }).catch(function (e) {
      if (S.base) { status("Hors ligne. " + freshness()); return; }
      status("Impossible de charger les données (" + e.message + ").");
    });
  }

  function freshness() {
    if (!S.prices) return "";
    var last = "";
    Object.keys(S.prices.series).forEach(function (k) { var t = S.prices.series[k].t; if (t && t > last) last = t; });
    var t = dfTime.format(new Date(last || S.prices.generatedAt));
    return "Derniers cours : " + t + ". Mise à jour automatique en séance.";
  }

  var pollTimer = null;
  function pollPrices(prevStamp) {
    clearTimeout(pollTimer);
    var tries = 0;
    var tick = function () {
      tries++;
      getFile("prices.enc.json").then(function (f) { return decryptEnv(f.env).then(function (p) { return [f, p]; }); }).then(function (x) {
        if (x[1].generatedAt !== prevStamp) {
          localStorage.setItem(LS.prices, JSON.stringify(x[0].env));
          S.prices = x[1]; compute(); render(); status(freshness()); refreshBtn(false);
        } else if (tries < 16) pollTimer = setTimeout(tick, 12000);
        else { status("Les cours n'ont pas encore été republiés. " + freshness()); refreshBtn(false); }
      }).catch(function () { if (tries < 16) pollTimer = setTimeout(tick, 12000); else refreshBtn(false); });
    };
    pollTimer = setTimeout(tick, 15000);
  }

  function refreshBtn(on) { S.busy = on; $("refresh").disabled = on; $("refresh").textContent = on ? "Actualisation…" : "Actualiser"; }

  function onRefresh() {
    if (S.busy) return;
    refreshBtn(true);
    var prev = S.prices && S.prices.generatedAt;
    load(false).then(function () {
      if (!REMOTE) { refreshBtn(false); return; }
      return dispatchPrices().then(function (ok) {
        if (ok) { status("Téléchargement des derniers cours… (environ une minute)"); pollPrices(prev); }
        else { status("Relance impossible pour l'instant. " + freshness()); refreshBtn(false); }
      });
    });
  }

  /* ───────── Calcul des performances ───────── */
  function seriesOf(t) {
    var s = S.prices && S.prices.series[t];
    return s && s.d && s.d.length ? s : null;
  }
  // Dernier cours connu à la date d (ou avant).
  function px(s, d) {
    var a = s.d, lo = 0, hi = a.length - 1, ans = -1;
    while (lo <= hi) { var m = (lo + hi) >> 1; if (a[m] <= d) { ans = m; lo = m + 1; } else hi = m - 1; }
    return ans < 0 ? null : s.c[ans];
  }
  function firstOnOrAfter(cal, d) { for (var i = 0; i < cal.length; i++) if (cal[i] >= d) return i; return -1; }

  function compute() {
    if (!S.picks || !S.prices) { S.model = null; return; }
    var p = S.picks, base = p.season.base;
    var ref = seriesOf(p.benchmarks[0] && p.benchmarks[0].ticker);
    var cal;
    if (ref) cal = ref.d.filter(function (d) { return d >= base; });
    else {
      var u = {};
      Object.keys(S.prices.series).forEach(function (t) { S.prices.series[t].d.forEach(function (d) { if (d >= base) u[d] = 1; }); });
      cal = Object.keys(u).sort();
    }
    if (cal[0] !== base) cal.unshift(base);
    var last = cal[cal.length - 1];

    var benches = p.benchmarks.map(function (b) {
      var s = seriesOf(b.ticker), v = null;
      if (s) { var b0 = px(s, base); v = cal.map(function (d) { var x = px(s, d); return x == null || b0 == null ? null : 100 * x / b0; }); }
      return { id: b.id, name: b.name, ticker: b.ticker, bench: true, values: v };
    }).filter(function (b) { return b.id !== "cac40"; });  // seul le CAC Mid & Small sert de référence

    var analysts = p.analysts.map(function (a, idx) {
      var units = {}, cash = 100, prevKey = null, values = [];
      for (var i = 0; i < cal.length; i++) {
        var d = cal[i], V = cash;
        Object.keys(units).forEach(function (t) { V += units[t] * px(seriesOf(t), d); });
        var active = a.picks.filter(function (k) {
          var add = k.added < base ? base : k.added;
          return add <= d && (!k.removed || k.removed > d) && seriesOf(k.ticker) && px(seriesOf(k.ticker), d) != null;
        }).map(function (k) { return k.ticker; });
        var key = active.slice().sort().join("|");
        if (key !== prevKey) {
          units = {}; cash = active.length ? 0 : V;
          active.forEach(function (t) { units[t] = (V / active.length) / px(seriesOf(t), d); });
          prevKey = key;
        }
        values.push(V);
      }
      var picks = a.picks.map(function (k) {
        var s = seriesOf(k.ticker), add = k.added < base ? base : k.added;
        var ie = firstOnOrAfter(cal, add), out = { ticker: k.ticker, name: k.name, added: k.added, removed: k.removed, cur: s && s.currency };
        if (!s) {
          var err = S.prices.errors && S.prices.errors[k.ticker];
          if (err) out.error = err; else out.waiting = "Entrée à la prochaine clôture";
          return out;
        }
        if (ie < 0) { out.waiting = "Entrée à la clôture du " + dShort(add) + " ou de la séance suivante"; return out; }
        out.entryDate = cal[ie]; out.entry = px(s, cal[ie]);
        if (k.removed) { var ix = firstOnOrAfter(cal, k.removed); out.exitDate = ix < 0 ? last : cal[ix]; out.exit = px(s, out.exitDate); }
        else { out.exitDate = last; out.exit = px(s, last); }
        out.ret = out.entry ? out.exit / out.entry - 1 : null;
        out.stale = !!s.stale;
        return out;
      });
      var slot = a.slot == null ? idx : a.slot;
      return { id: a.id, name: a.name, sector: a.sector, color: PALETTE[slot % PALETTE.length], dashed: slot >= PALETTE.length, values: values, picks: picks };
    });
    S.model = { cal: cal, last: last, base: base, benches: benches, analysts: analysts };
  }

  function midYear(cal) {
    var y = parseInt(S.picks && S.picks.season.label, 10);
    if (!y) y = D(cal[cal.length - 1]).getUTCFullYear();
    return y + "-06-30";
  }
  function lastOnOrBefore(cal, d) { var i = -1; for (var k = 0; k < cal.length; k++) if (cal[k] <= d) i = k; return i; }
  function rangeOk(cal, range) {
    var mid = midYear(cal);
    if (range === "s1") return cal.length > 1 && cal[0] < mid;
    if (range === "s2") return cal[cal.length - 1] > mid;
    return true;
  }
  function rangeEnd(cal, range) {
    if (range === "s1") return Math.max(0, lastOnOrBefore(cal, midYear(cal)));
    return cal.length - 1;
  }
  function rangeStart(cal, range) {
    if (range === "ytd" || range === "s1") return 0;
    if (range === "s2") return Math.max(0, lastOnOrBefore(cal, midYear(cal)));
    var lastD = D(cal[cal.length - 1]);
    var m = range === "1m" ? 1 : 3;
    var t = new Date(Date.UTC(lastD.getUTCFullYear(), lastD.getUTCMonth() - m, lastD.getUTCDate())).toISOString().slice(0, 10);
    var i = 0; for (var k = 0; k < cal.length; k++) if (cal[k] <= t) i = k;
    return i;
  }
  function rebased(values, i0, i1) {
    if (!values) return null;
    var b = values[i0];
    return values.slice(i0, i1 == null ? undefined : i1 + 1).map(function (v) { return v == null || b == null ? null : v / b - 1; });
  }
  function lastVal(arr) { if (!arr) return null; for (var i = arr.length - 1; i >= 0; i--) if (arr[i] != null) return arr[i]; return null; }

  function sinceLabel() {
    var b = S.picks && S.picks.season.base;
    if (!b) return "1er janvier";
    return b.slice(5) === "12-31" ? "1er janvier" : dShort(b);
  }
  function rangeText(m) {
    if (S.range === "ytd") return sinceLabel() === "1er janvier" ? "YTD" : "depuis le " + sinceLabel();
    if (S.range === "s1") return "au 1er semestre" + (m.cal[m.cal.length - 1] <= midYear(m.cal) ? " (en cours)" : "");
    if (S.range === "s2") return "au 2e semestre" + (m.cal[m.cal.length - 1] < midYear(m.cal).slice(0, 4) + "-12-31" ? " (en cours)" : "");
    var i0 = rangeStart(m.cal, S.range);
    return "depuis le " + dShort(m.cal[i0]);
  }

  /* ───────── Graphique (canvas, dessiné à la main) ───────── */
  function niceStep(span, n) {
    var raw = span / n, mag = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / mag;
    return (f < 1.5 ? 1 : f < 2.25 ? 2 : f < 3.5 ? 2.5 : f < 7.5 ? 5 : 10) * mag;
  }

  function Chart(host) {
    this.host = host;
    this.canvas = document.createElement("canvas");
    this.canvas.setAttribute("role", "img");
    host.appendChild(this.canvas);
    this.tip = $("tip");
    var me = this;
    var move = function (e) { me.hover(e); };
    this.canvas.addEventListener("pointermove", move);
    this.canvas.addEventListener("pointerdown", function (e) { if (!me.tapLabel(e)) move(e); });
    this.canvas.addEventListener("pointerleave", function () { me.hideTip(); });
    this.canvas.addEventListener("pointerup", function (e) { if (e.pointerType !== "mouse") setTimeout(function () { me.hideTip(); }, 1800); });
  }
  Chart.prototype.set = function (data) { this.data = data; this.draw(); };
  Chart.prototype.draw = function () {
    var d = this.data; if (!d) return;
    var cssW = this.host.clientWidth || 360;
    var cssH = Math.round(Math.max(300, Math.min(440, cssW * 0.95)));
    var dpr = window.devicePixelRatio || 1;
    var c = this.canvas;
    c.width = Math.round(cssW * dpr); c.height = Math.round(cssH * dpr); c.style.height = cssH + "px";
    var g = c.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, cssW, cssH);
    var font = '"Plex", system-ui, -apple-system, sans-serif';

    // Libellés directs au bout des courbes : mesure de la marge droite.
    g.font = "600 12px " + font;
    var series = d.series;
    var labels = series.map(function (s) {
      var v = lastVal(s.r);
      var txt = s.label + (d.focus === s.id || s.showValue ? "  " + pct(v) : "");
      return { s: s, v: v, txt: txt, w: g.measureText(txt).width };
    }).filter(function (l) { return l.v != null; });
    var labW = Math.min(cssW * 0.42, Math.max.apply(null, labels.map(function (l) { return l.w; }).concat([40])) + 26);
    var L = 0, R = cssW - labW, T = 14, B = cssH - 26;

    var all = [];
    series.forEach(function (s) { (s.r || []).forEach(function (v) { if (v != null) all.push(v); }); });
    var lo = Math.min.apply(null, all.concat([0])), hi = Math.max.apply(null, all.concat([0]));
    var span = hi - lo || 0.02; lo -= span * 0.06; hi += span * 0.06;
    var step = niceStep(hi - lo, cssH < 340 ? 4 : 5);
    var n = d.dates.length;
    var X = function (i) { return L + (n <= 1 ? 0 : (R - L) * i / (n - 1)); };
    var Y = function (v) { return T + (B - T) * (hi - v) / (hi - lo); };
    this.geom = { X: X, Y: Y, L: L, R: R, T: T, B: B, n: n, cssW: cssW, cssH: cssH };

    // Grille horizontale très claire, zéro plus marqué.
    g.lineWidth = 1;
    g.font = "400 11px " + font; g.textBaseline = "bottom"; g.textAlign = "left";
    for (var v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) {
      var y = Math.round(Y(v)) + 0.5, zero = Math.abs(v) < step / 1000;
      g.strokeStyle = zero ? ZERO : GRID;
      g.beginPath(); g.moveTo(L, y); g.lineTo(R, y); g.stroke();
      g.fillStyle = INK2;
      g.fillText(zero ? "0" + NNBSP + "%" : signed(v * 100, Math.abs(step) >= 0.01 ? 0 : 1) + NNBSP + "%", L + 2, y - 3);
    }
    // Axe du temps : mois (ou dates sur 1 mois).
    g.textBaseline = "top"; g.fillStyle = INK2;
    var ticks = [], lastX = -1e9;
    for (var i = 0; i < n; i++) {
      var iso = d.dates[i], prev = d.dates[i - 1];
      var isTick = d.range === "1m" ? (i === 0 || D(iso).getUTCDay() < D(prev).getUTCDay()) : (i > 0 && iso.slice(5, 7) !== prev.slice(5, 7));
      if (isTick) ticks.push([i, d.range === "1m" ? dShort(iso) : dfMonth.format(D(iso))]);
    }
    ticks.forEach(function (t) {
      var x = X(t[0]), w = g.measureText(t[1]).width;
      if (x - lastX < w + 10 || x + w > R) return;
      g.textAlign = "left"; g.fillText(t[1], x, B + 7);
      g.strokeStyle = ZERO; g.beginPath(); g.moveTo(Math.round(x) + 0.5, B); g.lineTo(Math.round(x) + 0.5, B + 4); g.stroke();
      lastX = x;
    });

    // Courbes : indices d'abord (gris, tirets), puis analystes ; la courbe en focus en dernier.
    var order = series.slice().sort(function (a, b) {
      var ra = a.id === d.focus ? 2 : a.bench ? 0 : 1, rb = b.id === d.focus ? 2 : b.bench ? 0 : 1;
      return ra - rb;
    });
    order.forEach(function (s) {
      if (!s.r) return;
      var focused = d.focus === s.id, dim = d.focus && !focused && !s.bench;
      g.strokeStyle = s.bench ? BENCH_INK : dim ? MUTED : s.color;
      g.lineWidth = focused ? 2.75 : s.bench ? 1.5 : dim ? 1.25 : 2;
      g.setLineDash(s.bench ? [5, 4] : s.dashed ? [2, 3] : []);
      g.lineJoin = "round"; g.lineCap = "round";
      g.beginPath();
      var started = false;
      s.r.forEach(function (v, i) { if (v == null) { started = false; return; } var x = X(i), y = Y(v); if (!started) { g.moveTo(x, y); started = true; } else g.lineTo(x, y); });
      g.stroke();
    });
    g.setLineDash([]);

    // Placement des étiquettes sans chevauchement (écart mini 15 px).
    var gap = 15;
    labels.forEach(function (l) { l.y0 = Y(l.v); l.y = l.y0; });
    labels.sort(function (a, b) { return a.y0 - b.y0; });
    for (var it = 0; it < 60; it++) {
      var moved = false;
      for (var k = 1; k < labels.length; k++) {
        var o = labels[k].y - labels[k - 1].y;
        if (o < gap) { var dlt = (gap - o) / 2; labels[k].y += dlt; labels[k - 1].y -= dlt; moved = true; }
      }
      labels.forEach(function (l) { l.y = Math.max(T + 6, Math.min(B - 2, l.y)); });
      if (!moved) break;
    }
    this.labelBoxes = [];
    var me = this;
    labels.forEach(function (l) {
      var s = l.s, focused = d.focus === s.id, dim = d.focus && !focused && !s.bench;
      var x0 = R + 2, xt = R + 22, col = s.bench ? BENCH_INK : dim ? MUTED : s.color;
      // Trait de rappel fin et gris si l'étiquette a dû être décalée, puis repère coloré court.
      if (Math.abs(l.y - l.y0) > 1.5) {
        g.strokeStyle = ZERO; g.lineWidth = 1;
        g.beginPath(); g.moveTo(x0, l.y0); g.lineTo(xt - 9, l.y); g.stroke();
      }
      g.strokeStyle = col; g.lineWidth = s.bench ? 1.5 : 2.5;
      g.setLineDash(s.bench ? [3, 2] : []);
      g.beginPath(); g.moveTo(xt - 9, l.y); g.lineTo(xt - 3, l.y); g.stroke();
      g.setLineDash([]);
      g.font = (focused ? "700 " : s.bench ? "400 " : "600 ") + "12px " + font;
      g.fillStyle = s.bench || dim ? INK2 : INK;
      g.textAlign = "left"; g.textBaseline = "middle";
      g.fillText(l.txt, xt, l.y);
      me.labelBoxes.push({ id: s.id, bench: s.bench, x: xt - 6, y: l.y - 9, w: l.w + 12, h: 18 });
    });

    // Réticule.
    if (this.hi != null && this.hi < n) {
      var hx = Math.round(X(this.hi)) + 0.5;
      g.strokeStyle = INK; g.lineWidth = 1;
      g.beginPath(); g.moveTo(hx, T); g.lineTo(hx, B); g.stroke();
      series.forEach(function (s) {
        if (!s.r || s.r[me.hi] == null) return;
        if (d.focus && s.id !== d.focus && !s.bench) return;
        g.fillStyle = "#fff"; g.strokeStyle = s.bench ? BENCH_INK : s.color; g.lineWidth = 2;
        g.beginPath(); g.arc(X(me.hi), Y(s.r[me.hi]), 3.5, 0, Math.PI * 2); g.fill(); g.stroke();
      });
    }
    c.setAttribute("aria-label", d.alt || "");
  };
  Chart.prototype.pos = function (e) { var r = this.canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  Chart.prototype.tapLabel = function (e) {
    var p = this.pos(e);
    var hit = (this.labelBoxes || []).find(function (b) { return p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h; });
    if (!hit || hit.bench || !this.data.onFocus) return false;
    this.data.onFocus(hit.id);
    return true;
  };
  Chart.prototype.hover = function (e) {
    var gm = this.geom; if (!gm) return;
    var p = this.pos(e);
    if (p.x > gm.R + 4) { this.hideTip(); return; }
    var i = Math.max(0, Math.min(gm.n - 1, Math.round((p.x - gm.L) / (gm.R - gm.L) * (gm.n - 1))));
    if (i === this.hi) return;
    this.hi = i; this.draw(); this.showTip(i, p);
  };
  Chart.prototype.showTip = function (i, p) {
    var d = this.data, tip = this.tip;
    var rows = d.series.filter(function (s) { return s.r && s.r[i] != null && (!d.focus || s.bench || s.id === d.focus); })
      .map(function (s) { return { s: s, v: s.r[i] }; }).sort(function (a, b) { return b.v - a.v; });
    tip.innerHTML = '<div class="d">' + esc(dLong(d.dates[i])) + "</div>" + rows.map(function (x) {
      var s = x.s;
      return '<div class="r"><span><i class="' + (s.bench ? "dash" : "") + '" style="color:' + (s.bench ? BENCH_INK : s.color) + '"></i>' + (s.bench ? "" : "<b>") + esc(s.label) + (s.bench ? "" : "</b>") + "</span><span>" + pct(x.v) + "</span></div>";
    }).join("");
    tip.hidden = false;
    var r = this.canvas.getBoundingClientRect(), gm = this.geom;
    var w = tip.offsetWidth, h = tip.offsetHeight;
    var left = p.x > (gm.R - gm.L) / 2 ? p.x - w - 18 : p.x + 18;
    left = Math.max(4, Math.min(gm.cssW - w - 4, left));
    tip.style.left = (r.left + window.scrollX + left) + "px";
    tip.style.top = (r.top + window.scrollY + Math.max(4, gm.T)) + "px";
    if (h > gm.cssH - 8) tip.style.top = (r.top + window.scrollY - h - 8) + "px";
  };
  Chart.prototype.hideTip = function () { this.tip.hidden = true; if (this.hi != null) { this.hi = null; this.draw(); } };

  /* ───────── Rendu ───────── */
  var chartHome, chartAnalyst;

  function chartData(m, focus) {
    var i0 = rangeStart(m.cal, S.range), i1 = rangeEnd(m.cal, S.range);
    var series = m.benches.filter(function (b) { return b.values; }).map(function (b) {
      return { id: b.id, label: b.name, bench: true, r: rebased(b.values, i0, i1), color: BENCH_INK };
    }).concat(m.analysts.map(function (a) {
      return { id: a.id, label: shortName(a.name), color: a.color, dashed: a.dashed, r: rebased(a.values, i0, i1) };
    }));
    return { dates: m.cal.slice(i0, i1 + 1), series: series, focus: focus, range: S.range };
  }

  function ranked(m) {
    var i0 = rangeStart(m.cal, S.range), i1 = rangeEnd(m.cal, S.range);
    var rows = m.analysts.map(function (a) { return { a: a, r: lastVal(rebased(a.values, i0, i1)) }; });
    rows.sort(function (x, y) { return y.r - x.r; });
    return rows;
  }
  function benchRet(m, id) {
    var b = m.benches.find(function (x) { return x.id === id; });
    return b && b.values ? lastVal(rebased(b.values, rangeStart(m.cal, S.range), rangeEnd(m.cal, S.range))) : null;
  }
  function mainBench(m) {  // l'indice de comparaison des petites et moyennes valeurs, sinon le premier
    var b = m.benches.find(function (x) { return x.id === "cacms" && x.values; }) || m.benches.find(function (x) { return x.values; });
    return b ? { id: b.id, name: b.name, r: benchRet(m, b.id) } : null;
  }

  function sourceLine(m) {
    var i0 = rangeStart(m.cal, S.range), i1 = rangeEnd(m.cal, S.range);
    return "Performance cumulée en %, base 0 au " + dLong(m.cal[i0]) + (i1 < m.cal.length - 1 ? ", jusqu'au " + dLong(m.cal[i1]) : "") + ". Indices en tirets gris. Source : " + (S.prices.source || "Yahoo Finance") + ", clôtures hors dividendes.";
  }

  function render() {
    var m = S.model;
    document.querySelectorAll(".tabs button").forEach(function (b) { b.setAttribute("aria-selected", String(b.dataset.range === S.range)); });
    if (!m) return;
    $("season").textContent = S.picks.season.label;
    if (!rangeOk(m.cal, S.range)) S.range = "ytd";
    document.querySelectorAll(".tabs button").forEach(function (b) {
      b.disabled = !rangeOk(m.cal, b.dataset.range);
      b.setAttribute("aria-selected", String(b.dataset.range === S.range));
      if (b.dataset.range === "ytd") b.textContent = sinceLabel() === "1er janvier" ? "YTD" : "Depuis le " + sinceLabel();
    });
    if (S.view === "home") renderHome(m); else renderAnalyst(m);
  }

  function renderHome(m) {
    $("history").querySelector("tbody").innerHTML = historyHtml(movements(null), true);
    var rows = ranked(m), lead = rows[0], mb = mainBench(m);
    var rt = rangeText(m);
    $("headline").textContent = lead ? lead.a.name + " mène avec " + pct(lead.r) + " " + rt : "Aucun portefeuille";
    if (mb) {
      var beat = rows.filter(function (x) { return x.r > mb.r; }).length;
      var parts = [beat + " analyste" + (beat > 1 ? "s" : "") + " sur " + rows.length + " font mieux que le " + mb.name + " (" + pct(mb.r) + ")."];
      $("subline").textContent = parts.join(" ");
    }
    $("rank-perf-h").textContent = { "1m": "1 mois", "3m": "3 mois", s1: "S1", s2: "S2" }[S.range] || (sinceLabel() === "1er janvier" ? "YTD" : "Depuis le " + sinceLabel());
    if (!chartHome) chartHome = new Chart($("chart-home"));
    var cd = chartData(m, S.focus);
    cd.alt = $("headline").textContent + ". " + $("subline").textContent;
    cd.onFocus = function (id) { S.focus = S.focus === id ? null : id; renderHome(S.model); };
    chartHome.set(cd);
    var fa = S.focus && m.analysts.find(function (a) { return a.id === S.focus; });
    $("show-all").hidden = !fa;
    $("source-home").textContent = sourceLine(m) + (fa ? " Seule la courbe de " + fa.name + " est en couleur. Touchez « Voir tous les analystes » ou de nouveau son nom pour revenir." : " Touchez un nom sur le graphique pour isoler sa courbe.");

    // Tableau : analystes et indices, triés ensemble.
    var all = rows.map(function (x) { return { kind: "a", a: x.a, r: x.r }; });
    m.benches.forEach(function (b) { var r = benchRet(m, b.id); if (r != null) all.push({ kind: "b", b: b, r: r }); });
    all.sort(function (x, y) { return y.r - x.r; });
    var rank = 0;
    $("rank").querySelector("tbody").innerHTML = all.map(function (x) {
      if (x.kind === "b") {
        return '<tr class="bench"><td class="n"></td><td><span class="who"><span class="sw dash" style="color:' + BENCH_INK + '"></span><span class="nm">' + esc(x.b.name) + '</span></span></td><td class="num">' + pct(x.r) + '</td><td class="num"></td><td class="go"></td></tr>';
      }
      rank++;
      var a = x.a, n = a.picks.filter(function (k) { return !k.removed; }).length;
      return '<tr data-id="' + esc(a.id) + '" tabindex="0" class="' + (a.id === S.me ? "me" : "") + '"><td class="n">' + rank + '</td><td><span class="who"><span class="sw' + (a.dashed ? " dash" : "") + '" style="color:' + a.color + '"></span><span><span class="nm">' + esc(a.name) + '</span><span class="meta">' + esc(a.sector || "") + (a.sector ? " · " : "") + n + " titre" + (n > 1 ? "s" : "") + '</span></span></span></td><td class="num ' + cls(x.r) + '">' + pct(x.r) + '</td><td class="num ' + cls(mb ? x.r - mb.r : null) + '">' + (mb ? pts(x.r - mb.r) : "–") + '</td><td class="go" aria-hidden="true">›</td></tr>';
    }).join("");
  }

  function renderAnalyst(m) {
    var a = m.analysts.find(function (x) { return x.id === S.aid; });
    if (!a) { go("home"); return; }
    var rows = ranked(m), pos = rows.findIndex(function (x) { return x.a.id === a.id; }) + 1;
    var r = rows[pos - 1].r, mb = mainBench(m);
    var verdict = mb ? (r >= mb.r ? ", " + pts(r - mb.r).replace(/^\+/, "") + " de mieux que le " + mb.name : ", " + pts(mb.r - r).replace(/^\+/, "") + " de moins que le " + mb.name) : "";
    $("a-headline").textContent = a.name + " : " + pct(r) + " " + rangeText(m);
    var active = a.picks.filter(function (k) { return !k.removed; });
    $("a-subline").textContent = (verdict ? verdict.slice(2).replace(/^./, function (c) { return c.toUpperCase(); }) + ". " : "") + pos + (pos === 1 ? "er" : "e") + " sur " + rows.length + (a.sector ? " · " + a.sector : "") + " · " + active.length + " titre" + (active.length > 1 ? "s" : "") + " en portefeuille.";
    if (!chartAnalyst) chartAnalyst = new Chart($("chart-analyst"));
    var cd = chartData(m, a.id);
    cd.series.forEach(function (s) { if (s.id === a.id) s.showValue = true; });
    cd.alt = $("a-headline").textContent;
    cd.onFocus = function (id) { go("analyst", id); };
    chartAnalyst.set(cd);
    $("source-analyst").textContent = sourceLine(m);

    var pickRow = function (k, removed) {
      var right;
      if (k.error) right = '<td class="num" colspan="2"><span class="warn">' + esc(k.error) + "</span></td>";
      else if (k.waiting) right = '<td class="num" colspan="2"><span class="meta">' + esc(k.waiting) + "</span></td>";
      else right = '<td class="num">' + (removed ? dShort(k.entryDate) + " → " + dShort(k.exitDate) : dShort(k.entryDate) + '<span class="meta">' + price(k.entry, k.cur) + "</span>") + '</td><td class="num ' + cls(k.ret) + '">' + pct(k.ret) + (removed ? "" : '<span class="meta">' + price(k.exit, k.cur) + "</span>") + "</td>";
      var act = "", nm = esc(k.name || k.ticker), t = esc(k.ticker);
      if (!removed) {
        act = '<button class="act" data-do="ask" data-t="' + t + '" type="button">Retirer ' + nm + '</button>';
      } else {
        act = '<button class="act" data-do="restore" data-t="' + t + '" type="button">Remettre ' + nm + '</button>';
      }
      return '<tr><td><span class="nm">' + esc(k.name || k.ticker) + '</span><span class="meta">' + esc(k.ticker) + (k.stale ? " · cours non à jour" : "") + "</span>" + act + "</td>" + right + "</tr>";
    };
    $("a-picks").querySelector("tbody").innerHTML = active.length ? active.map(function (k) { return pickRow(k, false); }).join("")
      : '<tr><td colspan="3" class="meta">Aucun titre. Ajoutez une première sélection ci-dessous.</td></tr>';
    var gone = a.picks.filter(function (k) { return k.removed; });
    $("a-removed-wrap").hidden = !gone.length;
    $("a-removed").querySelector("tbody").innerHTML = gone.map(function (k) { return pickRow(k, true); }).join("");
    if (document.activeElement !== $("add-q") && !$("add-q").value) renderSugg();
    $("add-date").min = S.picks.season.base; $("add-date").max = today();
    if (!$("add-date").value) $("add-date").value = today();
    $("a-history").querySelector("tbody").innerHTML = historyHtml(movements(a.id), false);
    if (document.activeElement !== $("rn-name")) $("rn-name").value = a.name;
    if (document.activeElement !== $("rn-sector")) $("rn-sector").value = a.sector || "";
    $("a-me").checked = S.me === a.id;
    $("del-btn").textContent = "Oui, supprimer " + a.name;
  }

  /* Historique : ajouts et retraits (d'après les dates des titres) + évènements du journal. */
  function movements(onlyId) {
    var p = S.picks, base = p.season.base, rows = [], log = p.log || [];
    var recorded = function (type, an, t, d) {
      for (var i = log.length - 1; i >= 0; i--) { var e = log[i]; if (e.type === type && e.t === t && e.d === d && e.an === an && e.at) return e.at; }
      return null;
    };
    p.analysts.forEach(function (a) {
      if (onlyId && a.id !== onlyId) return;
      a.picks.forEach(function (k) {
        var nm = k.name || k.ticker;
        if (k.added > base) rows.push({ d: k.added, at: recorded("add", a.name, k.ticker, k.added), txt: "Ajout de " + nm, an: a.name });
        if (k.removed) rows.push({ d: k.removed, at: recorded("remove", a.name, k.ticker, k.removed), txt: "Retrait de " + nm, an: a.name });
      });
    });
    if (!onlyId) log.forEach(function (e) {
      if (e.type === "removeAnalyst") rows.push({ d: (e.at || "").slice(0, 10), at: e.at, txt: "Suppression de l'analyste", an: e.an });
      if (e.type === "addAnalyst") rows.push({ d: (e.at || "").slice(0, 10), at: e.at, txt: "Nouvel analyste", an: e.an });
      if (e.type === "reset") rows.push({ d: e.d, at: e.at, txt: "Remise à zéro au " + dLong(e.d), an: "Toute l'équipe" });
    });
    rows.sort(function (x, y) { return (y.d + (y.at || "")).localeCompare(x.d + (x.at || "")); });
    return rows;
  }
  function historyHtml(rows, withName) {
    if (!rows.length) return '<tr><td colspan="2" class="meta">Aucun mouvement depuis le ' + dLong(S.picks.season.base) + ".</td></tr>";
    return rows.slice(0, 200).map(function (r) {
      var saisi = r.at && r.at.slice(0, 10) !== r.d ? '<span class="meta">saisi le ' + dShort(r.at.slice(0, 10)) + "</span>" : "";
      return "<tr><td>" + (r.d ? dShort(r.d) : "") + saisi + "</td><td>" + (withName ? '<span class="nm">' + esc(r.an) + "</span><span class=\"meta\">" + esc(r.txt) + "</span>" : esc(r.txt)) + "</td></tr>";
    }).join("");
  }

  function go(view, id) {
    S.view = view; S.aid = id || null; S.pendingRemove = null;
    addSel = null; $("add-q").value = "";
    $("home").hidden = view !== "home"; $("analyst").hidden = view !== "analyst";
    $("tip").hidden = true;
    if (view === "home") { if (location.hash) history.replaceState(null, "", location.pathname); }
    else if (location.hash !== "#" + id) history.pushState(null, "", "#" + id);
    render();
    window.scrollTo(0, 0);
  }

  var statusTimer = null;
  function status(t) { $("status").textContent = t; }

  /* ───────── Confirmation « Êtes-vous sûr ? » ───────── */
  function fold2(x) { return x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toUpperCase(); }
  function ask(o) {
    return new Promise(function (resolve) {
      var dlg = $("dlg"), inp = $("dlg-input"), ok = $("dlg-ok"), no = $("dlg-no");
      $("dlg-title").textContent = o.title;
      $("dlg-text").textContent = o.text;
      ok.textContent = o.confirm;
      $("dlg-type").hidden = !o.word;
      $("dlg-date-wrap").hidden = !o.date;
      if (o.date) { $("dlg-date-label").textContent = o.date.label; var di = $("dlg-date"); di.min = o.date.min; di.max = o.date.max; di.value = o.date.value; }
      if (o.word) { $("dlg-label").textContent = "Pour confirmer, tapez " + o.word; inp.value = ""; }
      var check = function () { ok.disabled = !!o.word && fold2(inp.value) !== fold2(o.word); };
      check();
      var done = function (v) {
        ok.removeEventListener("click", yes); no.removeEventListener("click", nop); inp.removeEventListener("input", check);
        dlg.removeEventListener("cancel", nop);
        if (dlg.open) dlg.close();
        resolve(v);
      };
      var yes = function () {
        if (ok.disabled) return;
        var r = { ok: true };
        if (o.date) {
          r.date = $("dlg-date").value || o.date.value;
          if (r.date < o.date.min || r.date > o.date.max) { $("dlg-date").focus(); return; }
        }
        done(r);
      };
      var nop = function (e) { if (e) e.preventDefault(); done(false); };
      ok.addEventListener("click", yes); no.addEventListener("click", nop); inp.addEventListener("input", check);
      dlg.addEventListener("cancel", nop);
      dlg.showModal();
      if (o.word) inp.focus(); else no.focus();
    });
  }

  /* ───────── Évènements ───────── */
  document.querySelectorAll(".tabs button").forEach(function (b) {
    b.addEventListener("click", function () { S.range = b.dataset.range; localStorage.setItem(LS.range, S.range); render(); });
  });
  $("refresh").addEventListener("click", onRefresh);
  $("back").addEventListener("click", function () { go("home"); });
  $("show-all").addEventListener("click", function () { S.focus = null; renderHome(S.model); });
  $("lock-btn").addEventListener("click", function () { TP.lock(); });
  $("rank").addEventListener("click", function (e) { var tr = e.target.closest("tr[data-id]"); if (tr) go("analyst", tr.dataset.id); });
  $("rank").addEventListener("keydown", function (e) { var tr = e.target.closest("tr[data-id]"); if (tr && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); go("analyst", tr.dataset.id); } });
  window.addEventListener("popstate", function () { var id = location.hash.slice(1); if (id && S.model && S.model.analysts.some(function (a) { return a.id === id; })) { S.view = "analyst"; S.aid = id; $("home").hidden = true; $("analyst").hidden = false; render(); } else { S.view = "home"; $("home").hidden = false; $("analyst").hidden = true; render(); } });

  $("a-picks").addEventListener("click", function (e) {
    var b = e.target.closest("button[data-do]"); if (!b) return;
    if (b.dataset.do !== "ask") return;
    var a = S.picks.analysts.find(function (x) { return x.id === S.aid; });
    var k = a && a.picks.find(function (x) { return x.ticker === b.dataset.t && !x.removed; });
    if (!k) return;
    var label = k.name || k.ticker;
    ask({
      title: "Êtes-vous sûr de retirer " + label + " ?",
      text: label + " (" + k.ticker + ") sort du portefeuille de " + a.name + " au cours de clôture de la date choisie. Sa performance jusqu'à cette date reste comptée. Vous pourrez le remettre depuis « Titres retirés ».",
      confirm: "Oui, retirer " + label,
      date: { label: "Date de retrait", value: today(), min: k.added > S.picks.season.base ? k.added : S.picks.season.base, max: today() }
    }).then(function (yes) {
      if (!yes) return;
      commit({ type: "remove", a: S.aid, ticker: k.ticker, tname: label, date: yes.date },
        label + " retiré au " + dLong(yes.date) + ". Pour annuler : « Remettre » dans Titres retirés.");
    });
  });
  $("a-removed").addEventListener("click", function (e) {
    var b = e.target.closest("button[data-do=restore]"); if (!b) return;
    commit({ type: "restore", a: S.aid, ticker: b.dataset.t, tname: b.textContent.replace(/^Remettre /, "") }, b.textContent.replace(/^Remettre /, "") + " remis dans le portefeuille.");
  });

  // Suggestions : toutes les actions d'Euronext et du S&P 500 (src/stocks.json).
  function fold(x) { return x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase(); }
  var INDEX = STOCKS.map(function (s) { return { s: s, n: fold(s[1]), t: s[0].toLowerCase() }; });
  function suggest(q) {
    var f = fold(q.trim()); if (f.length < 2) return [];
    var tq = f.replace(/\s+/g, "");
    var scored = [];
    INDEX.forEach(function (x) {
      var sc = -1;
      if (x.t === tq || x.t.split(".")[0] === tq) sc = 0;
      else if (x.n.indexOf(f) === 0) sc = 1;
      else if ((" " + x.n).indexOf(" " + f) >= 0) sc = 2;
      else if (x.t.indexOf(tq) === 0) sc = 3;
      else if (x.n.indexOf(f) > 0) sc = 4;
      if (sc >= 0) scored.push([sc, x.s]);
    });
    scored.sort(function (a, b) { return a[0] - b[0] || (a[1][2] === "Paris" ? -1 : 0) - (b[1][2] === "Paris" ? -1 : 0) || a[1][1].length - b[1][1].length; });
    return scored.slice(0, 8).map(function (x) { return x[1]; });
  }
  var addSel = null;
  function renderSugg() {
    var q = $("add-q").value, list = $("sugg"), hint = $("add-hint");
    var res = addSel ? [] : suggest(q);
    list.innerHTML = res.map(function (s, i) {
      return '<li><button type="button" data-i="' + i + '"><span class="nm">' + esc(s[1]) + '</span><span class="meta">' + esc(s[0]) + " · " + esc(s[2]) + "</span></button></li>";
    }).join("");
    list._res = res;
    list.hidden = !res.length;
    var btn = $("add-btn");
    btn.textContent = addSel ? "Ajouter " + addSel[1] : "Ajouter au portefeuille";
    btn.disabled = !addSel && !resolveStock(q);
    if (!addSel && q.trim().length >= 2 && !res.length && !resolveStock(q)) {
      hint.innerHTML = 'Aucune action trouvée. Tapez son ticker Yahoo Finance (ex. SAP.DE) ou <a href="https://finance.yahoo.com/lookup?s=' + encodeURIComponent(q.trim()) + '" target="_blank" rel="noopener">cherchez-le sur Yahoo Finance</a>.';
      hint.className = "hint";
    } else if (!addSel) { hint.textContent = "Entrée au cours de clôture de la date d'ajout (ou de la séance suivante)."; hint.className = "hint"; }
    else { hint.textContent = addSel[0] + " · " + addSel[2] + ". Entrée au cours de clôture du " + dShort(today()) + " (ou de la séance suivante)."; hint.className = "hint"; }
  }
  $("add-q").addEventListener("input", function () { addSel = null; renderSugg(); });
  $("sugg").addEventListener("click", function (e) {
    var b = e.target.closest("button[data-i]"); if (!b) return;
    addSel = this._res[+b.dataset.i];
    $("add-q").value = addSel[1];
    renderSugg();
    $("add-btn").focus();
  });
  function resolveStock(q) {
    q = q.trim(); if (!q) return null;
    var m = q.match(/·\s*([A-Z0-9.^\-]+)$/i);
    if (m) { var t = m[1].toUpperCase(); var f = STOCKS.find(function (s) { return s[0] === t; }); return { ticker: t, name: f ? f[1] : t }; }
    var up = q.toUpperCase();
    var byT = STOCKS.find(function (s) { return s[0] === up || s[0] === up + ".PA"; });
    if (byT) return { ticker: byT[0], name: byT[1] };
    var low = q.toLowerCase();
    var byN = STOCKS.filter(function (s) { return s[1].toLowerCase() === low; });
    if (byN.length === 1) return { ticker: byN[0][0], name: byN[0][1] };
    var part = STOCKS.filter(function (s) { return s[1].toLowerCase().indexOf(low) === 0; });
    if (part.length === 1) return { ticker: part[0][0], name: part[0][1] };
    if (/^[A-Z0-9^][A-Z0-9.\-]{0,14}$/.test(up) && /\.|\^/.test(up)) return { ticker: up, name: up };
    return null;
  }
  $("form-add").addEventListener("submit", function (e) {
    e.preventDefault();
    var st = addSel ? { ticker: addSel[0], name: addSel[1] } : resolveStock($("add-q").value), hint = $("add-hint");
    if (!st) { hint.textContent = "Société introuvable dans la liste. Saisissez le ticker Yahoo Finance, ex. SOI.PA."; hint.className = "hint bad"; return; }
    var a = S.picks.analysts.find(function (x) { return x.id === S.aid; });
    if (a.picks.some(function (k) { return k.ticker === st.ticker && !k.removed; })) { hint.textContent = st.name + " est déjà dans ce portefeuille."; hint.className = "hint bad"; return; }
    $("add-q").value = ""; addSel = null; renderSugg(); $("add-q").blur();
    var d = $("add-date").value || today();
    if (d > today() || d < S.picks.season.base) { hint.textContent = "Choisissez une date entre le " + dLong(S.picks.season.base) + " et aujourd'hui."; hint.className = "hint bad"; return; }
    commit({ type: "add", a: S.aid, ticker: st.ticker, name: st.name, tname: st.name, date: d }, st.name + " ajouté au " + dLong(d) + ".");
    $("add-date").value = today();
  });
  $("form-rename").addEventListener("submit", function (e) {
    e.preventDefault();
    var name = $("rn-name").value.trim(); if (!name) return;
    commit({ type: "rename", a: S.aid, name: name, sector: $("rn-sector").value.trim() });
    $("rn-name").blur(); this.closest("details").open = false;
  });
  $("form-analyst").addEventListener("submit", function (e) {
    e.preventDefault();
    var name = $("na-name").value.trim(); if (!name) return;
    var id = "a" + Date.now().toString(36);
    commit({ type: "addAnalyst", id: id, name: name, sector: $("na-sector").value.trim() });
    $("na-name").value = ""; $("na-sector").value = ""; this.closest("details").open = false;
    go("analyst", id);
  });
  $("form-delete").addEventListener("submit", function (e) {
    e.preventDefault();
    var id = S.aid, det = this.closest("details");
    var a = S.picks.analysts.find(function (x) { return x.id === id; });
    ask({
      title: "Êtes-vous sûr de supprimer " + a.name + " ?",
      text: a.name + " et ses titres disparaissent du classement et du graphique pour toute l'équipe.",
      confirm: "Supprimer " + a.name,
      word: "SUPPRIMER"
    }).then(function (yes) {
      if (!yes) return;
      det.open = false;
      go("home");
      if (S.me === id) { S.me = null; localStorage.removeItem(LS.me); }
      commit({ type: "removeAnalyst", a: id }, a.name + " ne fait plus partie du suivi.");
    });
  });
  $("reset-date").max = today();
  $("reset-date").value = today();
  function resetLabel() {
    var d = $("reset-date").value;
    $("reset-btn").textContent = d ? "Repartir de zéro au " + dLong(d) : "Choisissez une date";
    $("reset-btn").disabled = !d;
  }
  $("reset-date").addEventListener("input", resetLabel); resetLabel();
  $("form-reset").addEventListener("submit", function (e) {
    e.preventDefault();
    var d = $("reset-date").value; if (!d) return;
    var next = new Date(D(d).getTime() + 86400000), det = this.closest("details"), keep = $("reset-keep").checked;
    ask({
      title: "Êtes-vous sûr de tout remettre à zéro ?",
      text: "Toutes les performances repartent de 0 % au " + dLong(d) + ", pour les " + S.picks.analysts.length + " analystes. " + (keep ? "Les titres actuels sont conservés ; les titres retirés disparaissent." : "Tous les portefeuilles sont vidés.") + " Le classement actuel ne sera plus visible dans l'app.",
      confirm: "Remettre à zéro",
      word: "ZÉRO"
    }).then(function (yes) {
      if (!yes) return;
      det.open = false;
      doReset(d, next, keep);
    });
  });
  function doReset(d, next, keep) {
    commit({ type: "reset", base: d, label: String(next.getUTCFullYear()), keep: keep }, "Nouvelle période depuis le " + dLong(d) + ".");
  }
  $("a-me").addEventListener("change", function () {
    S.me = this.checked ? S.aid : null;
    if (S.me) localStorage.setItem(LS.me, S.me); else localStorage.removeItem(LS.me);
  });

  var rt = null;
  window.addEventListener("resize", function () { clearTimeout(rt); rt = setTimeout(function () { if (chartHome) chartHome.draw(); if (chartAnalyst) chartAnalyst.draw(); }, 120); });
  window.addEventListener("online", function () { flush().then(function () { load(true); }); });
  document.addEventListener("visibilitychange", function () { if (document.visibilityState === "visible") load(true); });
  setInterval(function () { if (document.visibilityState === "visible" && !S.busy) load(true); }, 5 * 60 * 1000);

  if (TP.remember) TP.remember.then(function (ok) {
    if (ok) return;
    $("notice").hidden = false;
    $("notice").textContent = "Ce navigateur n'a pas pu garder la connexion : le mot de passe sera redemandé. Évitez la navigation privée et les navigateurs intégrés (Teams, WhatsApp, Outlook) ; ouvrez le lien dans Safari ou Chrome.";
  });
  if (!REMOTE) {
    $("notice").hidden = false;
    $("notice").textContent = "Mode local : les modifications restent sur cet appareil tant que la synchronisation GitHub n'est pas configurée.";
  }

  /* ───────── Démarrage : cache d'abord (hors ligne), puis réseau ───────── */
  loadCached().then(function (c) {
    if (c[0] && c[1]) {
      S.base = c[0]; S.prices = c[1]; rebuildPicks(); compute();
      var h = location.hash.slice(1);
      if (h && S.model.analysts.some(function (a) { return a.id === h; })) { S.view = "analyst"; S.aid = h; $("home").hidden = true; $("analyst").hidden = false; }
      render(); status(freshness());
    }
    return load(!!(c[0] && c[1]));
  }).then(function () {
    var h = location.hash.slice(1);
    if (S.view === "home" && h && S.model && S.model.analysts.some(function (a) { return a.id === h; })) go("analyst", h);
  });
})();

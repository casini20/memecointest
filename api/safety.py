"""Token safety from RugCheck (free, no key). /api/safety?mint=<address>
Optional: set SOLANA_RPC_URL (for example a free Helius endpoint) in Vercel to turn on dev-wallet age."""
import json, os, re, time, urllib.request, urllib.parse
from http.server import BaseHTTPRequestHandler

def f(x, d=0.0):
    try: return float(x)
    except (TypeError, ValueError): return d

def reply(h, code, obj, cache):
    b = json.dumps(obj).encode()
    h.send_response(code); h.send_header("Content-Type", "application/json")
    h.send_header("Cache-Control", cache if code == 200 else "no-store")
    h.send_header("Content-Length", str(len(b))); h.end_headers(); h.wfile.write(b)

def dev_age(creator):
    """Age in days of the creator wallet's oldest transaction in its last 1000 (a lower bound). None if no RPC set."""
    url = os.environ.get("SOLANA_RPC_URL")
    if not url or not creator: return None
    try:
        body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "getSignaturesForAddress", "params": [creator, {"limit": 1000}]}).encode()
        r = json.load(urllib.request.urlopen(urllib.request.Request(url, body, {"content-type": "application/json"}), timeout=5))
        t = [s["blockTime"] for s in r.get("result") or [] if s.get("blockTime")]
        return round((time.time() - min(t)) / 86400, 1) if t else None
    except Exception:
        return None

def is_num(x):
    if isinstance(x, bool): return False
    try: return abs(float(x)) < float("inf")
    except (TypeError, ValueError): return False

def missing(rep):
    """What a RugCheck report lacks. A coin with gaps is refused, never assumed safe. Mirrored in feeds.js."""
    m, hold = [], rep.get("topHolders")
    if not f((rep.get("token") or {}).get("supply")) > 0: m.append("token supply")
    if "mintAuthority" not in rep or "freezeAuthority" not in rep: m.append("authorities")
    if not isinstance(rep.get("rugged"), bool): m.append("rug flag")
    if "risks" not in rep: m.append("risk list")
    if not isinstance(hold, list) or not hold or not all(is_num(h.get("pct")) for h in hold): m.append("holders")
    if not is_num(rep.get("creatorBalance")): m.append("creator balance")
    if not any(is_num((x.get("lp") or {}).get("lpLockedPct")) for x in rep.get("markets") or []): m.append("liquidity lock")
    return m

def main_lock(markets):
    """The lock of the biggest pool counts: a locked side pool does not protect the main one. Mirrored in feeds.js."""
    m = [(f(x["lp"].get("baseUSD")) + f(x["lp"].get("quoteUSD")), f(x["lp"]["lpLockedPct"]))
         for x in markets if is_num((x.get("lp") or {}).get("lpLockedPct"))]
    if not m: return None
    top = max(v for v, _ in m)
    return min(p for v, p in m if v == top) if top > 0 else max(p for _, p in m)

class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        mint = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query).get("mint", [""])[0]
        if not re.fullmatch(r"[1-9A-HJ-NP-Za-km-z]{32,44}", mint):
            return reply(self, 400, {"error": "bad mint"}, "")
        try:
            req = urllib.request.Request("https://api.rugcheck.xyz/v1/tokens/%s/report" % mint,
                                         headers={"accept": "application/json", "user-agent": "agent-desk"})
            rep = json.load(urllib.request.urlopen(req, timeout=8))
            gaps = missing(rep)
            if gaps: raise ValueError("RugCheck data incomplete: " + ", ".join(gaps))
            vaults = set()                                # pool vaults are not real holders
            for m in rep.get("markets") or []:
                vaults |= {m.get("pubkey"), m.get("liquidityA"), m.get("liquidityB")}
            vaults |= {a for a, k in (rep.get("knownAccounts") or {}).items() if str((k or {}).get("type")).upper() == "AMM"}
            vaults.discard(None)
            hold = [h for h in rep.get("topHolders") or [] if h.get("address") not in vaults and h.get("owner") not in vaults]
            sup, risks = f((rep.get("token") or {}).get("supply")), rep.get("risks") or []
            reply(self, 200, {"mint": rep.get("mintAuthority") is None and rep.get("freezeAuthority") is None,
                "honey": bool(rep.get("rugged")),
                "devPct": round(f(rep.get("creatorBalance")) / sup * 100, 2) if sup else 0.0,
                "top10": round(sum(f(h.get("pct")) for h in hold[:10]), 1),
                "insPct": round(sum(f(h.get("pct")) for h in hold if h.get("insider")), 1),   # supply held by wallets RugCheck marks as insiders
                "ins": int(f(rep.get("graphInsidersDetected"))),
                "lp": main_lock(rep.get("markets") or []),                                     # % of LP locked or burned (biggest pool)
                "top1": round(max([f(h.get("pct")) for h in hold] or [0]), 1),
                "holders": int(f(rep.get("totalHolders"))) or None,
                "warns": len([r for r in risks if str(r.get("level")).lower() == "warn"]),
                "creator": rep.get("creator"),
                "dng": [str(r.get("name"))[:50] for r in risks if str(r.get("level")).lower() == "danger"][:3],
                "devAge": dev_age(rep.get("creator")),
                "risks": [{"n": str(r.get("name"))[:60], "l": str(r.get("level"))[:12]} for r in risks[:6]]}, "s-maxage=300")
        except Exception as e:
            reply(self, 502, {"error": str(e)}, "")

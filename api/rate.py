"""What one SOL is worth in euros and dollars (Coinbase). /api/rate. Mirrored in feeds.js."""
import json, urllib.request
from http.server import BaseHTTPRequestHandler

class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        try:
            req = urllib.request.Request("https://api.coinbase.com/v2/exchange-rates?currency=SOL", headers={"user-agent": "agent-desk"})
            r = json.load(urllib.request.urlopen(req, timeout=7))["data"]["rates"]
            code, obj = 200, {"eur": float(r["EUR"]), "usd": float(r["USD"])}
        except Exception:
            code, obj = 502, {"error": "rate unavailable"}
        b = json.dumps(obj).encode()
        self.send_response(code); self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "s-maxage=60" if code == 200 else "no-store")
        self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)

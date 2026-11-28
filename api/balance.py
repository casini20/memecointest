"""SOL balance of a public wallet address (read only). /api/balance?a=<address>
Optional: set SOLANA_RPC_URL to use your own RPC instead of the public one. Mirrored in feeds.js."""
import json, os, re, urllib.request, urllib.parse
from http.server import BaseHTTPRequestHandler

def reply(h, code, obj, cache):
    b = json.dumps(obj).encode()
    h.send_response(code); h.send_header("Content-Type", "application/json")
    h.send_header("Cache-Control", cache if code == 200 else "no-store")
    h.send_header("Content-Length", str(len(b))); h.end_headers(); h.wfile.write(b)

class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        a = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query).get("a", [""])[0]
        if not re.fullmatch(r"[1-9A-HJ-NP-Za-km-z]{32,44}", a): return reply(self, 400, {"error": "bad address"}, "")
        url = os.environ.get("SOLANA_RPC_URL") or "https://api.mainnet-beta.solana.com"
        try:
            body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "getBalance", "params": [a]}).encode()
            req = urllib.request.Request(url, body, {"content-type": "application/json", "user-agent": "agent-desk"})
            v = json.load(urllib.request.urlopen(req, timeout=7))["result"]["value"]
            reply(self, 200, {"sol": v / 1e9}, "s-maxage=10")
        except Exception:
            reply(self, 502, {"error": "balance unavailable"}, "")

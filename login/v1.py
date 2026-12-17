"""One-shot iPhone loopback listener for a-Shell. Contains no credentials."""
import base64
from html import escape
import json
import re
import secrets
from http.server import BaseHTTPRequestHandler, HTTPServer
from time import monotonic
from urllib.parse import parse_qs, urlencode, urlsplit

HOST = "127.0.0.1:18453"
ORIGIN = "http://" + HOST
ISSUER = "https://auth.openai.com"
REDIRECT = ORIGIN + "/auth/callback"

def first(data, field):
    values = data.get(field, [])
    return values[0] if len(values) == 1 else ""

class Callback(BaseHTTPRequestHandler):
    # Never log the callback URL, including on errors.
    def log_message(self, *args):
        pass

    def send_page(self, message, value=""):
        nonce = secrets.token_hex(16)
        html = f"""<!doctype html><html lang="zh"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Siri · ChatGPT</title><style nonce="{nonce}">
:root{{color-scheme:light dark}}body{{font:17px -apple-system,system-ui;line-height:1.55;max-width:32em;margin:10vh auto;padding:20px}}
button,textarea{{font:inherit;box-sizing:border-box;border:0;border-radius:14px;width:100%;padding:14px}}
textarea{{font-size:13px;background:#8882}}button{{margin-top:14px;background:#0665ce;color:white}}
</style><body><small>Siri · ChatGPT</small><h2>{escape(message)}</h2>"""
        if value:
            html += f"""<p>仅粘贴到刚才的 Siri 模型页，请勿分享。它只能与本机未完成的登录配合使用。</p>
<textarea rows="4" readonly>{escape(value)}</textarea><button>复制配对结果</button>
<script nonce="{nonce}">history.replaceState(null,"","/");const b=document.querySelector('button'), t=document.querySelector('textarea');
b.onclick=async()=>{{try{{await navigator.clipboard.writeText(t.value);b.textContent="已复制，返回模型页完成授权"}}
catch{{t.select();b.textContent="请长按复制"}}}};</script>"""
        elif message == "继续登录 ChatGPT":
            html += f"""<p>请确认登录请求由你在本机的 Surge 模型页发起。浏览器将打开 OpenAI 的授权页面。</p>
<p>核对模型页的识别码 <b></b>，一致后再继续。</p><form action="/start" method="post"><input type="hidden" name="request"><button disabled>Continue with ChatGPT</button></form>
<script nonce="{nonce}">const r=location.hash.slice(1);history.replaceState(null,"","/");
if(r){{document.querySelector("b").textContent=JSON.parse(atob(r.replaceAll("-","+").replaceAll("_","/"))).state.slice(0,8);document.querySelector("input").value=r;document.querySelector("button").disabled=false}}</script>"""
        payload = (html + "</body></html>").encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html;charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "same-origin")
        self.send_header("Content-Security-Policy", f"default-src 'none'; script-src 'nonce-{nonce}'; style-src 'nonce-{nonce}'; frame-ancestors 'none'; base-uri 'none'")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_POST(self):
        if self.path != "/start" or self.headers.get("Host") != HOST or self.headers.get("Origin") != ORIGIN:
            return self.send_error(403)
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 4096:
                raise ValueError()
            data = first(parse_qs(self.rfile.read(length).decode()), "request")
            obj = json.loads(base64.urlsafe_b64decode(data + "==="))
            for name in ("state", "nonce", "challenge", "client", "host"):
                if not re.fullmatch(r"[A-Za-z0-9_:.\-]{8,200}", obj[name]):
                    raise ValueError()
            if not obj["host"].startswith("urn:uuid:"):
                raise ValueError()
        except (ValueError, TypeError, KeyError):
            return self.send_error(400)
        self.server.state = obj["state"]
        self.server.client = obj["client"]
        params = dict(client_id=obj["client"], ext_agent_host_id=obj["host"], response_type="code",
                      resource="https://api.openai.com/v1", redirect_uri=REDIRECT, state=obj["state"],
                      nonce=obj["nonce"], code_challenge_method="S256", code_challenge=obj["challenge"],
                      scope="openid profile email offline_access resource.invoke chatgpt.tokens.use.direct")
        if obj["client"] == "dynamic_agent_client":
            params["agent_name_hint"] = "Siri LLM iPhone"
        self.send_response(303)
        self.send_header("Location", ISSUER + "/api/accounts/authorize?" + urlencode(params))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.end_headers()

    def do_GET(self):
        if self.headers.get("Host") != HOST:
            return self.send_error(403)
        url = urlsplit(self.path)
        if url.path == "/":
            return self.send_page("继续登录 ChatGPT")
        if url.path != "/auth/callback":
            return self.send_error(404)
        query = parse_qs(url.query)
        state = first(query, "state")
        if not state or state != self.server.state or ("iss" in query and first(query, "iss") != ISSUER):
            return self.send_error(403)
        self.server.finished = True
        client = first(query, "client_id") or self.server.client
        if "error" in query or not first(query, "code") or client == "dynamic_agent_client":
            return self.send_page("授权未完成，请回模型页重试")
        result = dict(client=client, state=state, code=first(query, "code"))
        self.send_page("返回模型页完成授权", base64.urlsafe_b64encode(json.dumps(result).encode()).decode())

class LocalServer(HTTPServer):
    def get_request(self):
        conn, addr = super().get_request()
        conn.settimeout(5)
        return conn, addr

if __name__ == "__main__":
    with LocalServer(("127.0.0.1", 18453), Callback) as server:
        server.state = None
        server.finished = False
        server.timeout = 1
        print("请在本机 Siri 模型页点「打开本机授权页」。若浏览器等待本机响应，切回 a-Shell 再返回。", flush=True)
        end = monotonic() + 600
        while not server.finished and monotonic() < end:
            server.handle_request()

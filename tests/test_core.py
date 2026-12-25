import asyncio
import json
import shlex
import socket
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import pytest

from txpai import chatgpt, config
from txpai.phone import ADB_IME, Phone, parse_screen
from txpai.risk import ToolError, risky_word

XML = """<hierarchy>
<node class="android.widget.EditText" text="hunter2" password="true" focused="{pw}" clickable="true" bounds="[0,0][100,50]"/>
<node class="android.widget.FrameLayout" clickable="true" text="" bounds="[0,100][100,200]">
  <node class="android.widget.TextView" text="전송" clickable="false" bounds="[10,110][90,190]"/></node>
<node class="android.widget.Button" text="설정" clickable="true" bounds="[0,200][100,300]"/>
</hierarchy>"""


class FakePhone(Phone):
    def __init__(self, xml=XML.format(pw="false"), imes=""):
        super().__init__()
        self.xml, self.imes, self.sent = xml, imes, []

    def _run(self, *args, timeout=30):
        if args == ("devices",):
            return b"List of devices attached\nABC\tdevice\n"
        cmd = shlex.split(args[3])
        self.sent.append(cmd)
        if cmd[0] == "cat":
            return self.xml.encode()
        if cmd[:2] == ["ime", "list"]:
            return self.imes.encode()
        if cmd[:2] == ["settings", "get"]:
            return b"com.samsung/.Keyboard\n"
        if cmd[0] == "screencap":
            return b"[Warning] Multiple displays\n\x89PNG\r\n\x1a\nDATA"
        return b""

    def did(self, *prefix):
        return [c for c in self.sent if c[:len(prefix)] == list(prefix)]


@pytest.mark.parametrize("label,risky", [
    ("전송", True), ("Send message", True), ("btnSend", True), ("send_button", True), ("결제하기", True),
    ("설정", False), ("Sender list", False), ("Postal code", False), ("", False)])
def test_risky(label, risky):
    assert bool(risky_word(label)) is risky


def test_password_text_is_hidden():
    assert "hunter2" not in str(parse_screen(XML.format(pw="false")))


def test_phone_blocks_send_until_confirmed():
    p = FakePhone()
    p.read()
    ref = next(i for i, n in enumerate(p._seen) if n.clickable and n.label == "전송")
    with pytest.raises(ToolError, match="phone_tap_confirmed"):
        p.tap_ref(ref)
    with pytest.raises(ToolError):
        p.tap_xy(50, 150)
    assert not p.did("input")
    p.tap_ref(ref, confirmed=True)
    assert p.did("input") == [["input", "tap", "50", "150"]]


def test_phone_refuses_when_screen_changed():
    p = FakePhone()
    p.read()
    p.xml = "<hierarchy/>"
    with pytest.raises(ToolError, match="바뀌어"):
        p.tap_ref(len(p._seen) - 1)
    assert not p.did("input")


def test_xy_fails_closed_when_screen_unreadable():
    p = FakePhone(xml="")
    with pytest.raises(ToolError):
        p.tap_xy(1, 1)
    assert not p.did("input")


def test_phone_typing():
    p = FakePhone()
    p.type_text("a; reboot 'x'")
    assert p.did("input") == [["input", "text", "a;%sreboot%s'x'"]]
    with pytest.raises(ToolError, match="ADBKeyBoard"):
        p.type_text("안녕")
    p = FakePhone(imes=ADB_IME)
    p.type_text("안녕")
    assert p.did("am") and p.did("ime", "set")[-1][2] == "com.samsung/.Keyboard"
    with pytest.raises(ToolError, match="비밀번호"):
        FakePhone(xml=XML.format(pw="true")).type_text("x")


def test_foldable_screenshot_warning_is_stripped():
    assert FakePhone().screenshot() == b"\x89PNG\r\n\x1a\nDATA"


@pytest.fixture
def http():
    class Handler(BaseHTTPRequestHandler):
        seen = []
        html = """<meta charset=utf-8><title>T</title><input type=search name=q><input type=password value=hunter2>
<textarea aria-label=내용></textarea><button onclick="document.title='SENT'">보내기</button>
<button onclick="document.title='OK'">열기</button><input type=submit value=Delete>
<iframe srcdoc="<button>안쪽</button>"></iframe>"""

        def _send(self, body, kind):
            self.send_response(200)
            self.send_header("Content-Type", kind)
            self.end_headers()
            self.wfile.write(body.encode())

        def do_GET(self):
            self._send(self.html, "text/html")

        def do_POST(self):
            self.seen.append((self.headers["Authorization"], json.loads(self.rfile.read(int(self.headers["Content-Length"])))))
            self._send(json.dumps({"id": "r1", "output": [{"type": "reasoning"}, {
                "type": "message", "content": [{"type": "output_text", "text": "답"}]}]}), "application/json")

        def log_message(self, *a):
            pass
    server = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_port}", Handler
    server.shutdown()


def test_chatgpt(http, monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "k")
    out = chatgpt.ask("질문", "r0", url=http[0])
    assert out.startswith("답") and "r1" in out
    auth, body = http[1].seen[-1]
    assert auth == "Bearer k" and body["previous_response_id"] == "r0" and body["input"] == "질문"


def test_install_keeps_existing_settings(tmp_path):
    from txpai.install import install
    from txpai.server import CONFIRM, SAFE
    (tmp_path / ".claude").mkdir()
    (tmp_path / ".claude.json").write_text('{"mcpServers": {"other": {}}, "x": 1}')
    (tmp_path / ".claude/settings.json").write_text('{"permissions": {"allow": ["Read"]}}')
    install(tmp_path)
    install(tmp_path)
    main = json.loads((tmp_path / ".claude.json").read_text())
    rules = json.loads((tmp_path / ".claude/settings.json").read_text())["permissions"]
    assert main["x"] == 1 and set(main["mcpServers"]) == {"other", "txpai"}
    assert len(rules["allow"]) == 1 + len(SAFE) and len(rules["ask"]) == len(CONFIRM)
    assert all(n.endswith("_confirmed") for n in CONFIRM) and not any("confirmed" in n for n in SAFE)


def test_browser(http, tmp_path, monkeypatch):
    from txpai import browser as b
    chrome = Path("/opt/pw-browsers/chromium")
    if not chrome.exists():
        pytest.skip("테스트용 크로미움 없음")
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        url = f"http://127.0.0.1:{s.getsockname()[1]}"
    monkeypatch.setitem(config.DEFAULTS, "cdp_url", url)
    monkeypatch.setattr(config, "HOME", tmp_path)
    monkeypatch.setenv("TXPAI_CHROME_PATH", str(chrome))
    monkeypatch.setenv("TXPAI_CHROME_ARGS", "--headless=new --no-sandbox --no-proxy-server")

    async def go():
        br = b.Browser()
        page = await br.open(http[0])
        try:
            assert "hunter2" not in page and "안쪽" in page

            def ref(word):
                return next(l for l in page.splitlines() if word in l and l.startswith("[")).split("]")[0][1:]
            for word in ("보내기", "Delete"):
                with pytest.raises(ToolError, match="browser_click_confirmed"):
                    await br.click(ref(word))
            assert await br._page.title() == "T"
            await br.click(ref("열기"))
            assert await br._page.title() == "OK"
            await br.click(ref("안쪽"))
            await br.type(ref("내용"), "안녕하세요")
            with pytest.raises(ToolError, match="전송될"):
                await br.press("Enter")
            with pytest.raises(ToolError, match="비밀번호"):
                await br.type(ref(":password"), "x")
            await br.type(ref(":search"), "검색")
            await br.press("Enter")
            assert (await br.screenshot()).startswith(b"\x89PNG")
            await br.click(ref("보내기"), confirmed=True)
            assert await br._page.title() == "SENT"
            # 새 서버가 떠도 같은 브라우저에 다시 붙는다.
            again = b.Browser()
            assert "안쪽" in await again.read()
            await again._pw.stop()
        finally:
            session = await br._browser.new_browser_cdp_session()
            try:
                await session.send("Browser.close")
            except Exception:
                pass
            await br._pw.stop()
    asyncio.run(go())

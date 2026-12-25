"""디버깅 포트(CDP)로 크롬 계열 브라우저를 제어한다."""
import asyncio
import os
import shutil
import subprocess
import urllib.request
from pathlib import Path
from urllib.parse import urlparse

from playwright.async_api import Error, Page, async_playwright

from . import config
from .risk import ToolError, require_safe

LOCAL = {"127.0.0.1", "localhost", "::1"}

SNAPSHOT = """(prefix) => {
  document.querySelectorAll('[data-txpai-ref]').forEach(e => e.removeAttribute('data-txpai-ref'));
  const out = [];
  const q = 'a[href],button,input:not([type=hidden]),textarea,select,summary,[contenteditable=""],' +
    '[contenteditable=true],[role=button],[role=link],[role=textbox],[role=menuitem],[role=tab],' +
    '[role=option],[role=checkbox],[role=radio],[role=switch],[role=combobox]';
  for (const e of document.querySelectorAll(q)) {
    const r = e.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || getComputedStyle(e).visibility === 'hidden') continue;
    if (out.length >= 300) break;
    const ref = prefix + out.length;
    e.setAttribute('data-txpai-ref', ref);
    const name = (LABEL)(e);
    const secret = e.type === 'password';
    const value = secret ? '' : (e.type === 'submit' || e.type === 'button' ? '' : (e.value || ''));
    out.push(`[${ref}] ${e.getAttribute('role') || e.tagName.toLowerCase()}${e.type ? ':' + e.type : ''} "${name.slice(0, 120)}"`
      + (value ? ` 값="${String(value).slice(0, 120)}"` : ''));
  }
  return out;
}"""
LABEL = """(e) => {
  const by = (e.getAttribute('aria-labelledby') || '').split(/\\s+/).filter(Boolean)
    .map(i => document.getElementById(i)?.innerText || '').join(' ');
  const button = ['submit', 'button', 'reset'].includes(e.type) ? e.value : '';
  const img = e.querySelector?.('img[alt]')?.alt || e.querySelector?.('svg title')?.textContent;
  const form = e.tagName === 'INPUT' || e.tagName === 'TEXTAREA' || e.tagName === 'SELECT';
  return (e.getAttribute('aria-label') || by || (form ? '' : e.innerText) || button || e.labels?.[0]?.innerText ||
    e.placeholder || e.title || img || e.getAttribute('data-testid') || e.name || e.id || '').replace(/\\s+/g, ' ').trim();
}"""
SNAPSHOT = SNAPSHOT.replace("LABEL", LABEL)
# Enter가 검색 이외의 것을 보낼 수 있는지 본다.
FOCUS = """() => { const e = document.activeElement; if (!e || e === document.body) return 'none';
  if (e.tagName === 'IFRAME') return 'other';
  const s = [e.type, e.getAttribute('role'), e.name, e.getAttribute('aria-label'), e.placeholder].join(' ').toLowerCase();
  return /search|검색/.test(s) || e.name === 'q' ? 'search' : 'other'; }"""


def find_chrome() -> str:
    if path := config.get("chrome_path"):
        return path
    for name in ("chrome", "google-chrome", "chromium"):
        if path := shutil.which(name):
            return path
    roots = [os.environ.get(k) for k in ("PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA")]
    candidates = [Path(r) / "Google/Chrome/Application/chrome.exe" for r in roots if r]
    candidates.append(Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"))
    for path in candidates:
        if path.exists():
            return str(path)
    raise ToolError("크롬을 찾지 못했습니다. 'txpai set chrome_path <경로>'로 지정하세요.")


def _alive(url: str) -> bool:
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(url.rstrip("/") + "/json/version", timeout=1):
            return True
    except OSError:
        return False


def start_chrome(url: str) -> None:
    """로그인이 남는 전용 프로필로 크롬을 띄운다. 서버가 꺼져도 크롬은 남는다."""
    args = [find_chrome(), f"--remote-debugging-port={urlparse(url).port}", "--remote-debugging-address=127.0.0.1",
            f"--user-data-dir={config.HOME / 'chrome'}", "--no-first-run", "--no-default-browser-check"]
    args += os.environ.get("TXPAI_CHROME_ARGS", "").split()
    detach = {"creationflags": 0x00000008 | 0x00000200} if os.name == "nt" else {"start_new_session": True}
    subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **detach)


class Browser:
    def __init__(self) -> None:
        self._pw = None
        self._browser = None
        self._page: Page | None = None

    async def _connect(self) -> None:
        if self._browser and self._browser.is_connected():
            return
        url = config.get("cdp_url")
        if urlparse(url).hostname not in LOCAL:
            raise ToolError("cdp_url은 이 PC(127.0.0.1)만 가능합니다.")
        if not await asyncio.to_thread(_alive, url):
            if url != config.DEFAULTS["cdp_url"]:
                raise ToolError(f"{url}에 연결할 수 없습니다. 지정한 브라우저가 디버깅 포트를 연 채 켜져 있는지 확인하세요.")
            start_chrome(url)
            for _ in range(40):
                await asyncio.sleep(0.5)
                if await asyncio.to_thread(_alive, url):
                    break
            else:
                raise ToolError("크롬을 켰지만 연결되지 않습니다. 전용 크롬 창을 모두 닫고 다시 시도하세요.")
        self._pw = self._pw or await async_playwright().start()
        self._browser = await self._pw.chromium.connect_over_cdp(url)
        self._page = None

    def _pages(self) -> list[Page]:
        return [p for c in self._browser.contexts for p in c.pages if not p.url.startswith("devtools://")]

    async def page(self) -> Page:
        await self._connect()
        if self._page is None or self._page.is_closed():
            pages = self._pages()
            self._page = pages[-1] if pages else await self._browser.contexts[0].new_page()
        return self._page

    async def open(self, url: str, new_tab: bool = False) -> str:
        if "://" not in url:
            url = "https://" + url
        if urlparse(url).scheme not in ("http", "https"):
            raise ToolError("http 또는 https 주소만 열 수 있습니다.")
        page = await self.page()
        if new_tab:
            self._page = page = await page.context.new_page()
        await page.goto(url, wait_until="domcontentloaded", timeout=45000)
        return await self.read()

    async def read(self) -> str:
        page = await self.page()
        await page.wait_for_timeout(500)
        text, items = "", []
        for i, frame in enumerate(page.frames):
            try:
                items += await frame.evaluate(SNAPSHOT, f"f{i}e")
                text += await frame.evaluate("() => document.body?.innerText || ''") + "\n"
            except Error:
                continue
        return (f"제목: {await page.title()}\n주소: {page.url}\n\n--- 조작할 수 있는 요소 ---\n"
                + "\n".join(items) + f"\n\n--- 페이지 글 ---\n{text.strip()[:15000]}")

    async def _find(self, ref: str):
        page = await self.page()
        if ref.replace("e", "").replace("f", "").isdigit():
            for frame in page.frames:
                found = frame.locator(f'[data-txpai-ref="{ref}"]')
                if await found.count() == 1:
                    return found
        raise ToolError("없는 요소입니다. browser_read로 페이지를 다시 읽으세요.")

    async def click(self, ref: str, confirmed: bool = False) -> str:
        target = await self._find(ref)
        label = await target.evaluate(LABEL)
        if not confirmed:
            submit = await target.evaluate("e => !!e.form && e.type === 'submit' && e.form.method === 'post'")
            require_safe(label, "browser_click_confirmed")
            if submit and not any(w in label.lower() for w in ("로그인", "log in", "login", "sign in", "검색", "search", "다음", "next")):
                require_safe(f"{label} (submit)", "browser_click_confirmed")
        before = set(self._pages())
        await target.click(timeout=10000)
        await (await self.page()).wait_for_timeout(700)
        if opened := [p for p in self._pages() if p not in before]:
            self._page = opened[-1]
        return f"눌렀습니다: {label or ref}\n현재 주소: {(await self.page()).url}"

    async def type(self, ref: str, text: str) -> str:
        target = await self._find(ref)
        if await target.evaluate("e => e.type === 'password' || e.autocomplete === 'one-time-code'"):
            raise ToolError("비밀번호와 인증번호는 입력하지 않습니다. 사용자가 직접 입력하거나 자동 채움을 써야 합니다.")
        await target.fill(text, timeout=10000)
        return "입력했습니다."

    async def select(self, ref: str, option: str) -> str:
        await (await self._find(ref)).select_option(label=option, timeout=10000)
        return f"선택했습니다: {option}"

    async def press(self, key: str, confirmed: bool = False) -> str:
        page = await self.page()
        if not confirmed:
            if "+" in key:
                raise ToolError("단축키 조합은 사용자에게 알린 뒤 browser_press_confirmed로 실행하세요.")
            if key in ("Enter", "NumpadEnter", "Space", " ") and await page.evaluate(FOCUS) == "other":
                raise ToolError("내용이 전송될 수 있습니다. 사용자에게 알린 뒤 browser_press_confirmed를 호출하세요.")
        await page.keyboard.press(key)
        await page.wait_for_timeout(700)
        return f"{key} 키를 눌렀습니다. 현재 주소: {page.url}"

    async def scroll(self, down: bool = True) -> str:
        page = await self.page()
        await page.evaluate("d => window.scrollBy(0, d * innerHeight * 0.8)", 1 if down else -1)
        return "스크롤했습니다."

    async def back(self) -> str:
        await (await self.page()).go_back(wait_until="domcontentloaded")
        return await self.read()

    async def screenshot(self) -> bytes:
        return await (await self.page()).screenshot(scale="css")

    async def tabs(self) -> str:
        current = await self.page()
        return "\n".join([f"[{i}]{' (현재)' if p is current else ''} {await p.title()} {p.url}"
                          for i, p in enumerate(self._pages())])

    async def use_tab(self, index: int) -> str:
        await self.page()
        pages = self._pages()
        if not 0 <= index < len(pages):
            raise ToolError("없는 탭 번호입니다.")
        self._page = pages[index]
        await self._page.bring_to_front()
        return await self.read()

"""adb로 안드로이드 폰을 읽고 조작한다."""
import base64
import os
import re
import shlex
import shutil
import subprocess
import time
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from pathlib import Path

from . import config
from .risk import ToolError, require_safe

ADB_IME = "com.android.adbkeyboard/.AdbIME"
KEYS = {"back": 4, "home": 3, "recents": 187, "enter": 66, "delete": 67, "tab": 61, "wake": 224,
        "volume_up": 24, "volume_down": 25}
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


@dataclass(frozen=True)
class Node:
    label: str
    cls: str
    bounds: tuple[int, int, int, int]
    clickable: bool
    focused: bool
    password: bool

    @property
    def center(self) -> tuple[int, int]:
        x1, y1, x2, y2 = self.bounds
        return (x1 + x2) // 2, (y1 + y2) // 2

    @property
    def area(self) -> int:
        x1, y1, x2, y2 = self.bounds
        return (x2 - x1) * (y2 - y1)

    def contains(self, x: int, y: int) -> bool:
        x1, y1, x2, y2 = self.bounds
        return x1 <= x < x2 and y1 <= y < y2


def _own_label(el: ET.Element) -> str:
    if el.get("password") == "true":
        return "(비밀번호 칸)"
    resource = el.get("resource-id", "").rsplit("/", 1)[-1]
    return el.get("text") or el.get("content-desc") or (resource if el.get("clickable") == "true" else "")


def parse_screen(xml: str) -> list[Node]:
    nodes = []
    for el in ET.fromstring(xml).iter("node"):
        numbers = [int(n) for n in re.findall(r"-?\d+", el.get("bounds", ""))]
        if len(numbers) != 4 or numbers[2] <= numbers[0] or numbers[3] <= numbers[1]:
            continue
        clickable = el.get("clickable") == "true"
        has_text = bool(el.get("text") or el.get("content-desc"))
        label = _own_label(el)
        if clickable and not has_text and el.get("password") != "true":
            inner = [_own_label(child) for child in el.iter("node") if child is not el]
            label = " / ".join(filter(None, inner)) or label
        focused = el.get("focused") == "true"
        if clickable or has_text or focused:
            nodes.append(Node(label[:200], el.get("class", "").rsplit(".", 1)[-1], tuple(numbers),
                              clickable, focused, el.get("password") == "true"))
    return nodes


def find_adb() -> str:
    if path := config.get("adb_path") or shutil.which("adb"):
        return path
    packages = Path(os.environ.get("LOCALAPPDATA", "")) / "Microsoft/WinGet/Packages"
    if os.environ.get("LOCALAPPDATA") and packages.is_dir():
        for pattern in ("Genymobile.scrcpy*/**/adb.exe", "Google.PlatformTools*/**/adb.exe"):
            if found := next(packages.glob(pattern), None):
                return str(found)
    raise ToolError("adb가 없습니다. PC에서 'winget install Genymobile.scrcpy'를 실행하세요.")


class Phone:
    def __init__(self) -> None:
        self._seen: list[Node] = []
        self._started = False

    def _run(self, *args: str, timeout: int = 30) -> bytes:
        adb = find_adb()
        # stdin을 막지 않으면 adb가 MCP 통신을 가로챈다.
        if not self._started:
            subprocess.run([adb, "start-server"], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL, timeout=30, creationflags=NO_WINDOW)
            self._started = True
        try:
            done = subprocess.run([adb, *args], stdin=subprocess.DEVNULL, capture_output=True,
                                  timeout=timeout, creationflags=NO_WINDOW)
        except subprocess.TimeoutExpired:
            raise ToolError("폰이 응답하지 않습니다. 케이블과 잠금 상태를 확인하세요.") from None
        if done.returncode:
            raise ToolError(f"adb 오류: {(done.stderr or done.stdout).decode('utf-8', 'replace').strip()}")
        return done.stdout

    def devices(self) -> list[tuple[str, str]]:
        lines = self._run("devices").decode("utf-8", "replace").splitlines()
        return [tuple(line.split("\t", 1)) for line in lines if "\t" in line]

    def serial(self) -> str:
        devices = self.devices()
        if wanted := config.get("phone_serial"):
            devices = [d for d in devices if d[0] == wanted]
        if not devices:
            raise ToolError("연결된 폰이 없습니다. USB 케이블과 USB 디버깅을 확인하세요.")
        ready = [serial for serial, state in devices if state == "device"]
        if not ready:
            raise ToolError(f"폰 상태가 '{devices[0][1]}'입니다. 폰 잠금을 풀고 'USB 디버깅 허용'을 누르세요.")
        if len(ready) > 1:
            raise ToolError(f"폰이 여러 대입니다: {', '.join(ready)}. 'txpai set phone_serial <번호>'로 고르세요.")
        return ready[0]

    def _device(self, mode: str, *args: str, timeout: int = 30) -> bytes:
        # adb는 인자를 이어 붙여 폰의 셸에 넘기므로 직접 인용해야 한다.
        return self._run("-s", self.serial(), mode, shlex.join(args), timeout=timeout)

    def shell(self, *args: str) -> str:
        return self._device("shell", *args).decode("utf-8", "replace").strip()

    def _dump(self) -> list[Node]:
        path = "/sdcard/txpai-window.xml"
        self.shell("rm", "-f", path)
        output = self.shell("uiautomator", "dump", path)
        try:
            xml = self._device("exec-out", "cat", path).decode("utf-8", "replace")
            return parse_screen(xml)
        except (ET.ParseError, ToolError):
            raise ToolError(f"화면 요소를 읽지 못했습니다({output[:120]}). phone_screenshot으로 확인하세요.") from None

    def read(self) -> str:
        self._seen = self._dump()
        lines = [f"[{i}] {'버튼' if n.clickable else '글자'} {n.cls} \"{n.label}\" {n.center}"
                 for i, n in enumerate(self._seen)]
        return "\n".join(lines) or "읽을 수 있는 요소가 없습니다. phone_screenshot을 사용하세요."

    def screenshot(self) -> bytes:
        display = config.get("display_id")
        args = ["screencap", *(["-d", display] if display else []), "-p"]
        raw = self._device("exec-out", *args)
        # 폴더블은 PNG 앞에 '화면이 여러 개'라는 경고가 섞일 수 있다.
        start = raw.find(b"\x89PNG\r\n\x1a\n")
        if start < 0:
            raise ToolError("화면 캡처에 실패했습니다. 캡처를 막는 앱이거나 화면이 꺼져 있을 수 있습니다.")
        return raw[start:]

    def tap_ref(self, ref: int, confirmed: bool = False) -> str:
        if not 0 <= ref < len(self._seen):
            raise ToolError("없는 번호입니다. phone_read로 화면을 다시 읽으세요.")
        node = self._seen[ref]
        if not any((n.label, n.cls, n.bounds) == (node.label, node.cls, node.bounds) for n in self._dump()):
            raise ToolError("그 사이 화면이 바뀌어 누르지 않았습니다. phone_read로 다시 읽으세요.")
        if not confirmed:
            require_safe(node.label, "phone_tap_confirmed")
        x, y = node.center
        self.shell("input", "tap", str(x), str(y))
        return f"눌렀습니다: {node.label}"

    def tap_xy(self, x: int, y: int, confirmed: bool = False) -> str:
        if not confirmed:
            try:
                hits = [n for n in self._dump() if n.contains(x, y)]
            except ToolError:
                raise ToolError("누를 위치에 무엇이 있는지 확인할 수 없어 누르지 않았습니다. "
                                "사용자에게 알린 뒤 phone_tap_xy_confirmed를 호출하세요.") from None
            buttons = [n for n in hits if n.clickable] or hits
            if buttons:
                require_safe(min(buttons, key=lambda n: n.area).label, "phone_tap_xy_confirmed")
        self.shell("input", "tap", str(x), str(y))
        return f"({x}, {y})을 눌렀습니다."

    def swipe(self, direction: str) -> str:
        size = re.findall(r"(\d+)x(\d+)", self.shell("wm", "size"))
        if not size:
            raise ToolError("화면 크기를 알 수 없습니다.")
        w, h = map(int, size[-1])
        far, near = 0.75, 0.25
        moves = {"up": (.5, near, .5, far), "down": (.5, far, .5, near),
                 "left": (near, .5, far, .5), "right": (far, .5, near, .5)}
        if direction not in moves:
            raise ToolError("방향은 up, down, left, right 중 하나입니다.")
        a, b, c, d = moves[direction]
        self.shell("input", "swipe", *(str(int(v)) for v in (a * w, b * h, c * w, d * h)), "300")
        return f"{direction} 방향의 내용을 보도록 넘겼습니다."

    def type_text(self, text: str) -> str:
        if any(n.password and n.focused for n in self._dump()):
            raise ToolError("비밀번호 칸에는 입력하지 않습니다. 사용자가 폰에서 직접 입력해야 합니다.")
        if text.isascii() and text.isprintable() and "%" not in text:
            self.shell("input", "text", text.replace(" ", "%s"))
            return "입력했습니다."
        if ADB_IME not in self.shell("ime", "list", "-a", "-s").split():
            raise ToolError("한글 입력에는 폰에 ADBKeyBoard 앱이 필요합니다. README의 '한글 입력'을 참고하세요.")
        previous = self.shell("settings", "get", "secure", "default_input_method")
        self.shell("ime", "enable", ADB_IME)
        self.shell("ime", "set", ADB_IME)
        try:
            time.sleep(0.7)
            encoded = base64.b64encode(text.encode()).decode()
            self.shell("am", "broadcast", "-a", "ADB_INPUT_B64", "--es", "msg", encoded)
            time.sleep(0.3)
        finally:
            if previous and previous not in ("null", ADB_IME):
                self.shell("ime", "set", previous)
        return "입력했습니다. phone_read로 들어간 내용을 확인하세요."

    def key(self, name: str, confirmed: bool = False) -> str:
        if name not in KEYS:
            raise ToolError(f"가능한 키: {', '.join(KEYS)}")
        if name == "enter" and not confirmed:
            raise ToolError("enter는 메시지를 보낼 수 있습니다. 사용자에게 알린 뒤 phone_enter_confirmed를 호출하세요.")
        self.shell("input", "keyevent", str(KEYS[name]))
        return f"{name} 키를 눌렀습니다."

    def apps(self, search: str) -> str:
        packages = [line.removeprefix("package:") for line in self.shell("pm", "list", "packages").splitlines()]
        return "\n".join(sorted(p for p in packages if search.lower() in p.lower())) or "일치하는 앱이 없습니다."

    def launch(self, package: str) -> str:
        if not re.fullmatch(r"[A-Za-z0-9_.]+", package):
            raise ToolError("앱은 com.kakao.talk 같은 패키지 이름으로 지정하세요.")
        out = self.shell("monkey", "-p", package, "-c", "android.intent.category.LAUNCHER", "1")
        if "No activities found" in out:
            raise ToolError(f"{package} 앱을 찾지 못했습니다. phone_apps로 검색하세요.")
        return f"{package}을(를) 열었습니다."

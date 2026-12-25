"""Claude Code 사용자 설정에 서버와 권한을 등록한다."""
import json
import shutil
import sys
import time
from pathlib import Path


def _edit(path: Path, change) -> None:
    data = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    if path.exists():
        shutil.copy2(path, path.with_name(f"{path.name}.txpai-{int(time.time())}.bak"))
    change(data)
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(path.name + ".txpai-tmp")
    temp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    temp.replace(path)


def install(home: Path) -> None:
    from .server import CONFIRM, SAFE

    def server(data: dict) -> None:
        data.setdefault("mcpServers", {})["txpai"] = {
            "type": "stdio", "command": sys.executable, "args": ["-m", "txpai", "serve"], "env": {}}

    def permissions(data: dict) -> None:
        rules = data.setdefault("permissions", {})
        for kind, names in (("allow", SAFE), ("ask", CONFIRM)):
            current = rules.setdefault(kind, [])
            current += [r for n in names if (r := f"mcp__txpai__{n}") not in current]

    _edit(home / ".claude.json", server)
    _edit(home / ".claude" / "settings.json", permissions)

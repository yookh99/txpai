"""설정: 환경 변수가 ~/.txpai/config.json보다 우선한다."""
import json
import os
from pathlib import Path

HOME = Path(os.environ.get("TXPAI_HOME") or Path.home() / ".txpai")
DEFAULTS = {
    "cdp_url": "http://127.0.0.1:9333",
    "chrome_path": "",
    "adb_path": "",
    "phone_serial": "",
    "display_id": "",
    "openai_api_key": "",
    "openai_model": "gpt-5",
}


def _load() -> dict:
    try:
        return json.loads((HOME / "config.json").read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}


def get(key: str) -> str:
    env = "OPENAI_API_KEY" if key == "openai_api_key" else f"TXPAI_{key.upper()}"
    return os.environ.get(env) or _load().get(key) or DEFAULTS[key]


def set_value(key: str, value: str) -> None:
    if key not in DEFAULTS:
        raise KeyError(f"알 수 없는 설정: {key}. 가능한 값: {', '.join(DEFAULTS)}")
    data = _load() | {key: value}
    HOME.mkdir(parents=True, exist_ok=True)
    path = HOME / "config.json"
    path.touch(mode=0o600)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")

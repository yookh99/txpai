import getpass
import sys
from pathlib import Path

from . import config
from .risk import ToolError


def _check(name: str, fn) -> bool:
    try:
        print(f"[정상] {name}: {fn()}")
        return True
    except ToolError as error:
        print(f"[필요] {name}: {error}")
        return False


def _key() -> str:
    if not config.get("openai_api_key"):
        raise ToolError("'uv run txpai key'로 저장하세요. ChatGPT 기능을 안 쓰면 건너뛰어도 됩니다.")
    return "저장됨"


def main() -> None:
    command, *args = sys.argv[1:] or ["help"]
    if command == "serve":
        from .server import mcp
        mcp.run()
    elif command == "install":
        from .install import install
        install(Path.home())
        print("Claude에 등록했습니다. Claude를 완전히 종료했다가 다시 여세요.")
    elif command == "doctor":
        from .browser import find_chrome
        from .phone import Phone
        results = [_check("폰", Phone().serial), _check("크롬", find_chrome), _check("OpenAI 키", _key)]
        sys.exit(0 if all(results) else 1)
    elif command == "key":
        config.set_value("openai_api_key", getpass.getpass("OpenAI API 키(화면에 보이지 않음): ").strip())
        print("저장했습니다.")
    elif command == "set" and len(args) == 2:
        try:
            config.set_value(*args)
        except KeyError as error:
            sys.exit(error.args[0])
        print("저장했습니다.")
    else:
        print("사용법: txpai install | doctor | key | set <이름> <값> | serve")


if __name__ == "__main__":
    main()

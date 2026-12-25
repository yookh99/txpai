# txpai

Claude가 **브라우저, 안드로이드 폰, ChatGPT**를 직접 제어하게 해 주는 도구(MCP 서버)입니다.

| 대상 | 방식 |
|---|---|
| 브라우저 | 로그인이 유지되는 전용 크롬, 또는 직접 지정한 크롬 계열 브라우저 |
| 폰 | USB 디버깅(adb) |
| ChatGPT | OpenAI API (웹 로그인 불필요, 사용료 별도) |

## 설치 (Windows)

폰을 연결할 PC에서 실행합니다.

```powershell
winget install astral-sh.uv Git.Git Genymobile.scrcpy
```

PowerShell을 새로 연 뒤:

```powershell
git clone -b claude/determined-lovelace-3mtbmf https://github.com/yookh99/txpai.git
cd txpai
uv sync
uv run txpai key
```

`key`는 OpenAI API 키를 이 PC의 `~/.txpai/config.json`에 저장합니다(암호화되지 않음). ChatGPT 기능을 안 쓰면 건너뜁니다.

Claude를 완전히 종료하고 등록합니다. 기존 설정은 `.bak`로 백업됩니다.

```powershell
uv run txpai install
uv run txpai doctor
```

Claude를 다시 열고 Code 탭에서 **로컬** 세션을 만듭니다. 클라우드 세션에서는 동작하지 않습니다.

브라우저를 처음 쓰면 전용 크롬 창이 열립니다. 여기서 자주 쓰는 사이트에 한 번씩 로그인하세요.

## 다른 브라우저 연결

크로미움 기반이면 디버깅 포트를 열어 연결할 수 있습니다. 브라우저를 `--remote-debugging-port=9444`로 실행한 뒤:

```powershell
uv run txpai set cdp_url http://127.0.0.1:9444
```

포트가 열려 있는 동안 같은 PC의 다른 프로그램도 그 브라우저를 제어할 수 있습니다.

## 한글 입력

adb는 한글을 입력하지 못해 폰에 [ADBKeyBoard](https://github.com/senzhk/ADBKeyBoard) 앱이 필요합니다. APK를 받아 `adb install ADBKeyboard.apk`로 설치하세요. 입력할 때만 키보드를 바꿨다가 되돌립니다.

## 확인을 받는 동작

이름에 발송, 결제, 삭제, 제출 등이 들어간 버튼은 막히고, Claude Code 승인 창이 뜨는 `*_confirmed` 도구로만 실행됩니다. 버튼 이름으로 판단하므로 이름 없는 아이콘은 걸러지지 않을 수 있습니다.

## 할 수 없는 것

- 비밀번호와 인증번호 입력, 캡차, 지문·얼굴 인증 (직접 해야 합니다)
- 캡처를 막는 앱의 화면 보기 (은행 앱 등)
- PC가 꺼져 있거나 폰이 연결되지 않은 상태의 제어

## 설정

`uv run txpai set <이름> <값>`: `cdp_url`, `chrome_path`, `adb_path`, `phone_serial`, `display_id`(폴더블에서 다른 화면이 캡처될 때), `openai_model`

## 테스트

```bash
uv run pytest
```

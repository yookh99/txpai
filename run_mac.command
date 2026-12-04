#!/bin/bash
# Double-click to start the dispersant design app on macOS (also works on Linux: ./run_mac.command).
# First run creates a private Python environment (.venv) and installs packages.
cd "$(dirname "$0")" || exit 1

if [ ! -f requirements.txt ] || [ ! -f app.py ] || [ ! -f dispersant_design/__init__.py ]; then
  echo "이 폴더에서 프로젝트 파일을 찾을 수 없습니다: $(pwd)"
  echo "run_mac.command는 app.py, requirements.txt와 같은 프로젝트 폴더 안에 있어야 합니다."
  echo "ZIP으로 받았다면 압축을 모두 푼 뒤, 풀린 폴더에서 실행하세요."
  read -r -p "Enter 키를 누르면 닫힙니다..."
  exit 1
fi

PY=""
for c in python3 python; do
  if command -v "$c" >/dev/null 2>&1 && "$c" -c 'import sys; sys.exit(sys.version_info < (3, 10))' 2>/dev/null; then
    PY="$c"; break
  fi
done
if [ -z "$PY" ]; then
  echo "Python 3.10 이상을 찾을 수 없습니다. https://www.python.org/downloads/ 에서 설치하세요."
  read -r -p "Enter 키를 누르면 닫힙니다..."
  exit 1
fi

fail() {
  echo
  echo "설치에 실패했습니다. 위 메시지를 확인하세요 (네트워크/프록시 문제인 경우가 많습니다)."
  read -r -p "Enter 키를 누르면 닫힙니다..."
  exit 1
}

if [ ! -x .venv/bin/python ]; then
  echo "[1/3] Python 환경 생성 중..."
  "$PY" -m venv .venv || fail
fi

if ! cmp -s requirements.txt .venv/requirements.installed; then
  echo "[2/3] 패키지 설치 중 (처음 한 번, 몇 분 걸립니다)..."
  .venv/bin/python -m pip install --upgrade pip || fail
  .venv/bin/python -m pip install -r requirements.txt || fail
  cp requirements.txt .venv/requirements.installed
fi

echo "[3/3] 앱을 시작합니다. 브라우저에서 http://localhost:8501 이 열립니다."
echo "      처음 실행 시 기본 모델 학습에 약 30초 걸립니다. 종료: 이 창에서 Ctrl+C"
exec .venv/bin/python -m streamlit run app.py

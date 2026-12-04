@echo off
rem Double-click to start the dispersant design app on Windows.
rem First run creates a private Python environment (.venv) and installs packages.
setlocal
cd /d "%~dp0"

set "PY="
py -3 -c "import sys; sys.exit(sys.version_info < (3, 10))" >nul 2>nul
if not errorlevel 1 set "PY=py -3"
if not defined PY (
    python -c "import sys; sys.exit(sys.version_info < (3, 10))" >nul 2>nul
    if not errorlevel 1 set "PY=python"
)
if not defined PY (
    echo Python 3.10 or newer was not found.
    echo Install it from https://www.python.org/downloads/ and tick "Add Python to PATH".
    pause
    exit /b 1
)

if not exist ".venv\Scripts\python.exe" (
    echo [1/3] Creating Python environment...
    %PY% -m venv .venv
    if errorlevel 1 goto fail
)

fc /b requirements.txt .venv\requirements.installed >nul 2>nul
if errorlevel 1 (
    echo [2/3] Installing packages - first run takes a few minutes...
    ".venv\Scripts\python.exe" -m pip install --upgrade pip
    ".venv\Scripts\python.exe" -m pip install -r requirements.txt
    if errorlevel 1 goto fail
    copy /y requirements.txt .venv\requirements.installed >nul
)

echo [3/3] Starting the app. Your browser will open http://localhost:8501
echo       The first start trains the default model - about 30 seconds.
echo       Close this window to stop the app.
".venv\Scripts\python.exe" -m streamlit run app.py
if errorlevel 1 (
    echo.
    echo The app stopped with an error. Check the messages above.
    pause
)
goto :eof

:fail
echo.
echo Setup failed. Check the messages above - often a network or proxy problem.
pause
exit /b 1

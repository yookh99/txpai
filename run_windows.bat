@echo off
rem Double-click to start the dispersant design app on Windows.
rem First run creates a private Python environment (.venv) and installs packages.
setlocal
cd /d "%~dp0"

rem The launcher must sit in the project folder next to app.py and requirements.txt.
if not exist "requirements.txt" goto missing
if not exist "app.py" goto missing
if not exist "dispersant_design\__init__.py" goto missing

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

:missing
echo.
echo Project files were not found in this folder:
echo     %CD%
echo.
echo run_windows.bat must be inside the full project folder, next to app.py and requirements.txt.
echo  - Downloaded a ZIP?  Right-click the ZIP, choose "Extract All", then run the .bat
echo    from the extracted folder. Do not run it from inside the ZIP window.
echo  - Downloaded only the .bat file?  Download the whole project instead:
echo    https://github.com/yookh99/txpai/archive/refs/heads/claude/dispersant-design-model-m0edl7.zip
echo.
pause
exit /b 1

@echo off
rem Startet Laufcoach unter Windows. Beim ersten Mal wird alles Noetige eingerichtet.
cd /d "%~dp0"
if not exist .venv\Scripts\python.exe (
  py -3 -c "import sys; sys.exit(sys.version_info < (3, 12))" || (
    echo Bitte zuerst Python 3.12 oder neuer installieren: https://www.python.org/downloads/
    pause
    exit /b 1
  )
  echo Einrichtung beim ersten Start ...
  py -3 -m venv .venv
)
fc /b requirements.txt .venv\requirements.installed >nul 2>&1
if errorlevel 1 (
  .venv\Scripts\python -m pip install --quiet --disable-pip-version-check -r requirements.txt || (pause & exit /b 1)
  copy /y requirements.txt .venv\requirements.installed >nul
)
.venv\Scripts\python -m laufcoach
pause

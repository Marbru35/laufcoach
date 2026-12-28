#!/bin/sh
# Startet Laufcoach unter macOS und Linux. Beim ersten Mal wird alles Nötige eingerichtet.
set -e
cd "$(dirname "$0")"
if [ ! -x .venv/bin/python ]; then
  PY=""
  for p in python3.14 python3.13 python3.12 python3; do
    if command -v "$p" >/dev/null 2>&1 && "$p" -c 'import sys; sys.exit(sys.version_info < (3, 12))'; then PY=$p; break; fi
  done
  if [ -z "$PY" ]; then echo "Bitte zuerst Python 3.12 oder neuer installieren: https://www.python.org/downloads/"; exit 1; fi
  echo "Einrichtung beim ersten Start …"
  "$PY" -m venv .venv
fi
if ! cmp -s requirements.txt .venv/requirements.installed; then
  .venv/bin/python -m pip install --quiet --disable-pip-version-check -r requirements.txt
  cp requirements.txt .venv/requirements.installed
fi
exec .venv/bin/python -m laufcoach

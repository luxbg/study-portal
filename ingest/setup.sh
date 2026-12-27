#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
command -v uv >/dev/null || { echo "uv not found (brew install uv)" >&2; exit 1; }
[ -x .venv/bin/python ] || uv venv -p 3.12 .venv
uv pip install -p .venv/bin/python -r requirements.txt
echo "ingest ready"

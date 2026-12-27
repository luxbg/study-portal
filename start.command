#!/bin/bash
# Double-click to open the study portal.
cd "$(dirname "$0")" || exit 1
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
command -v node >/dev/null || for d in "$HOME"/.nvm/versions/node/v22*/bin; do PATH="$d:$PATH"; done
command -v node >/dev/null || { echo "Node 22 is not installed. Get it from https://nodejs.org"; read -r; exit 1; }

url=http://localhost:4600
if curl -fs -m 20 "$url/api/health" >/dev/null 2>&1; then open "$url"; exit 0; fi

[ -x ingest/.venv/bin/python ] || bash ingest/setup.sh || { echo "File reader setup failed (see above)."; read -r; exit 1; }
[ -x tts/.venv/bin/python ] && [ -f tts/models/voices-v1.0.bin ] || bash tts/setup.sh || echo "Voice setup failed: lessons will pause at the voice step."

( for _ in $(seq 60); do sleep 0.5; curl -fs -m 20 "$url/api/health" >/dev/null 2>&1 && { open "$url"; break; }; done ) &
exec node server.mjs

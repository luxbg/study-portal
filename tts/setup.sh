#!/bin/bash
# Idempotent: venv, pinned deps, checksum-verified model download.
set -euo pipefail
cd "$(dirname "$0")"

command -v uv >/dev/null || { echo "uv not found (brew install uv)" >&2; exit 1; }

command -v ffmpeg >/dev/null || { echo "ffmpeg not found (brew install ffmpeg)" >&2; exit 1; }
[ -x .venv/bin/python ] || uv venv -p 3.12 .venv
uv pip sync -p .venv/bin/python requirements.txt

base=https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1
mkdir -p models
# digests as published on that GitHub release
while read -r sum name; do
  f=models/$name
  echo "$sum  $f" | shasum -a 256 -c - >/dev/null 2>&1 && continue
  curl -fL --retry 3 -o "$f.part" "$base/$name"
  echo "$sum  $f.part" | shasum -a 256 -c -
  mv "$f.part" "$f"
done <<'SUMS'
beb0d1848dee9a49da392cc3df26958d46cfa35d321edf434f52949153f0df3a  kokoro-v1.0.onnx
bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d  voices-v1.0.bin
SUMS
echo "tts ready"

"""TTS worker: one JSON request per stdin line, one JSON reply per stdout line."""

import json
import os
import subprocess
import sys
from pathlib import Path

from kokoro_onnx import SAMPLE_RATE, Kokoro

MODELS = Path(__file__).resolve().parent / "models"


def synthesize(kokoro, req):
    text = " ".join(req["text"].split())
    voice, out = req["voice"], req["out"]
    if not text:
        raise ValueError("empty text")
    if not os.path.isabs(out):
        raise ValueError("out must be an absolute path")
    lang = "en-gb" if voice.startswith("b") else "en-us"
    # create() splits long text at sentence boundaries to fit the phoneme limit
    audio, _ = kokoro.create(text, voice=voice, speed=float(req["speed"]), lang=lang)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    part = out + ".part"  # never leave a half-written mp3 at `out`
    try:
        subprocess.run(
            ["ffmpeg", "-v", "error", "-nostdin", "-y",
             "-f", "f32le", "-ar", str(SAMPLE_RATE), "-ac", "1", "-i", "pipe:0",
             "-b:a", "80k", "-f", "mp3", part],
            input=audio.astype("<f4").tobytes(), check=True, stdout=sys.stderr,
        )
        os.replace(part, out)
    finally:
        if os.path.exists(part):
            os.remove(part)
    return len(audio) / SAMPLE_RATE


def main():
    # keep the real stdout for the protocol; anything else printed goes to stderr
    proto = os.fdopen(os.dup(1), "w")
    os.dup2(2, 1)

    def send(obj):
        print(json.dumps(obj), file=proto, flush=True)

    kokoro = Kokoro(str(MODELS / "kokoro-v1.0.onnx"), str(MODELS / "voices-v1.0.bin"))
    send({"ready": True})
    for line in sys.stdin.buffer:
        if not line.strip():
            continue
        rid = None
        try:
            req = json.loads(line)
            rid = req.get("id")
            send({"id": rid, "ok": True, "duration": round(synthesize(kokoro, req), 3), "error": None})
        except Exception as e:
            print(f"request {rid!r} failed: {e!r}", file=sys.stderr)
            send({"id": rid, "ok": False, "duration": 0, "error": f"{type(e).__name__}: {e}"})


if __name__ == "__main__":
    main()

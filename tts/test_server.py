"""Run: .venv/bin/python test_server.py"""

import json
import subprocess
import sys
import tempfile
from pathlib import Path

here = Path(__file__).resolve().parent
with tempfile.TemporaryDirectory() as d:
    long_text = " ".join(f"This is sentence number {i} of a long lesson." for i in range(40))
    base = {"voice": "af_heart", "speed": 1.0}
    reqs = [
        {**base, "id": 1, "text": "Pick the most negative number.", "out": f"{d}/a.mp3"},
        {**base, "id": 2, "text": "x", "voice": "nope", "out": f"{d}/bad.mp3"},
        {**base, "id": 3, "text": long_text, "out": f"{d}/b.mp3"},
    ]
    stdin = "not json\n" + "".join(json.dumps(r) + "\n" for r in reqs)
    p = subprocess.run([sys.executable, here / "server.py"], input=stdin,
                       capture_output=True, text=True, timeout=300, check=True)
    ready, junk, a, bad, b = map(json.loads, p.stdout.splitlines())
    assert ready == {"ready": True}
    assert not junk["ok"] and junk["id"] is None
    assert not bad["ok"] and bad["id"] == 2 and bad["error"] and not Path(f"{d}/bad.mp3").exists()
    assert a["ok"] and 1 < a["duration"] < 5, a
    # 40 sentences, about 2-4 s each: far less means text was dropped
    assert b["ok"] and 80 < b["duration"] < 180, b
    assert Path(f"{d}/a.mp3").stat().st_size and Path(f"{d}/b.mp3").stat().st_size
print("ok")

"""Python 版の申告書PDFの読み取り結果（デモの見本 tax-effect/samples）を書き出す（単一HTML版の読み取りとの照合用）

  python scripts/python_extract_samples.py tests/fixtures/py_extract_samples.json
"""
import json
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "tax-effect"))
sys.path.insert(0, str(REPO / "note-common"))
from taxnote.pdf_extract import extract  # noqa: E402

out = {}
for f in sorted((REPO / "tax-effect" / "samples").glob("*.pdf")):
    en = f.name[4:10]
    fy_end = f"{en[:4]}-{en[4:6]}-31"
    out[f.name] = {"fy_end": fy_end, "extraction": extract(f.read_bytes(), fy_end)}
Path(sys.argv[1]).write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
print("書き出しました", sys.argv[1])

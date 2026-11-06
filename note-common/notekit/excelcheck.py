"""Excel出力の数式を LibreOffice で再計算する（注記アプリ共通）

    wb = recalc(Path("注記.xlsx"))   # 数式の結果が入ったブック（openpyxl, data_only=True）
"""
from __future__ import annotations

import shutil
import subprocess
import tempfile
from pathlib import Path

from openpyxl import load_workbook


def soffice() -> str | None:
    for name in ("soffice", "libreoffice", r"C:\Program Files\LibreOffice\program\soffice.exe"):
        p = shutil.which(name) or (name if Path(name).exists() else None)
        if p:
            return p
    return None


def recalc(path: Path):
    exe = soffice()
    if not exe:
        raise RuntimeError("LibreOffice が見つかりません（https://ja.libreoffice.org/ からインストールしてください）")
    out = Path(tempfile.mkdtemp())
    try:
        subprocess.run([exe, "--headless", "--calc", "--convert-to", "xlsx", "--outdir", str(out), str(path)],
                       check=True, capture_output=True, timeout=300)
        return load_workbook(out / Path(path).name, data_only=True)   # 読み込んだら一時フォルダは不要
    finally:
        shutil.rmtree(out, ignore_errors=True)

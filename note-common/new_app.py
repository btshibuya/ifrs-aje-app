"""新しい注記アプリを作る（ひな形から）

使い方（リポジトリのルートで）：
    python note-common/new_app.py <作る場所> <Pythonパッケージ名> "<アプリの名前>" <ツール名（英数字）>
例：
    python note-common/new_app.py financial-instruments finnote "金融商品注記ツール" FinNoteTool

できるもの：
  - <パッケージ>/：計算（notekit の計算ノード）・Web API・画面（左のツリー・計算の確認欄は共通部品）
  - ひな形の注記：有利子負債の返済予定額（会社 → 契約 → 返済予定の各回までドリルダウン、試算表との照合）
  - tests/：式の再計算・参照・合計の試験
  - 起動する（Windows）.bat・起動する（Mac）.command・.vscode・README.md
作ったら：cd <作る場所> && python -m pytest -q でテストが通ることを確かめる
"""
from __future__ import annotations

import os
import shutil
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from notekit.launcher import mac_command, windows_bat  # noqa: E402


def main() -> int:
    if len(sys.argv) < 5:
        print(__doc__)
        return 1
    dest, pkg, title, tool = Path(sys.argv[1]), sys.argv[2], sys.argv[3], sys.argv[4]
    if not pkg.isidentifier() or not tool.isascii():
        print("パッケージ名は英小文字と _、ツール名は英数字で入れてください")
        return 1
    if dest.exists() and any(dest.iterdir()):
        print(f"{dest} はすでにあり、空ではありません")
        return 1
    data_env = pkg.upper() + "_DATA"
    rep = {"{{PKG}}": pkg, "{{TITLE}}": title, "{{TOOL}}": tool, "{{DATA_ENV}}": data_env}
    src = HERE / "template"
    for root, _dirs, files in os.walk(src):
        rel = Path(root).relative_to(src)
        if "__pycache__" in rel.parts:
            continue
        out_dir = dest / Path(str(rel).replace("__pkg__", pkg))
        out_dir.mkdir(parents=True, exist_ok=True)
        for f in files:
            if f.endswith(".pyc"):
                continue
            data = (Path(root) / f).read_bytes()
            try:
                text = data.decode("utf-8")
                for k, v in rep.items():
                    text = text.replace(k, v)
                # 改行は LF のまま書く（Windows で作っても CRLF にしない。Mac の .command・Python で困らないように）
                (out_dir / f).write_bytes(text.encode("utf-8"))
            except UnicodeDecodeError:
                (out_dir / f).write_bytes(data)
    (dest / "起動する（Windows）.bat").write_bytes(windows_bat(tool, pkg, data_env))
    mac = dest / "起動する（Mac）.command"
    mac.write_bytes(mac_command(tool, pkg, data_env))
    mac.chmod(0o755)
    # 共通部品の場所を requirements.txt に書く（起動ファイルの pip install で入る）
    rel = Path(os.path.relpath(HERE, dest.resolve())).as_posix()
    req = dest / "requirements.txt"
    req.write_bytes((f"# 注記アプリの共通部品（note-common）。-e で入れるので、共通部品を直すとすぐ反映される\n-e {rel}\n"
                     + req.read_text(encoding="utf-8")).encode("utf-8"))
    inside = any((p / "note-common" / "notekit").exists() for p in dest.resolve().parents)
    print(f"作成しました：{dest}（パッケージ {pkg}、データの保存先の環境変数 {data_env}）")
    if not inside:
        print(f"注意：{dest} は note-common と同じリポジトリの中にありません。共通部品は requirements.txt の -e {rel} で入れます。")
        print("      note-common の場所が変わると動かなくなるので、できればリポジトリの中に作ってください。")
        print(f"次に：cd {dest} && python -m pip install -r requirements.txt && python -m pytest -q")
    else:
        print(f"次に：cd {dest} && python -m pytest -q")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

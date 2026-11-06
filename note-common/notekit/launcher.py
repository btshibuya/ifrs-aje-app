"""Windows の起動ファイル（.bat）を Shift_JIS＋CRLF で作る。危ない文字（2バイト目が \\ の文字）がないかも確かめる

使い方： python -m notekit.launcher <出力先.bat> <ツール名（英数字）> <Pythonパッケージ名> <データの環境変数名>
例：     python -m notekit.launcher "起動する（Windows）.bat" FinNoteTool finnote FINNOTE_DATA
"""
from __future__ import annotations

import sys

TEMPLATE = r'''@echo off
rem ============================================================
rem  {tool} を起動します（Windows 用）。このファイルをダブルクリックしてください。
rem  終了するときは、この黒い画面を閉じてください。
rem ============================================================
cd /d "%~dp0"

set PY=
where py >nul 2>nul && set PY=py
if "%PY%"=="" (
  where python >nul 2>nul && set PY=python
)
if "%PY%"=="" (
  echo.
  echo [エラー] Python が見つかりません。
  echo   1. https://www.python.org/downloads/ から Python をインストールしてください。
  echo   2. インストールの最初の画面で「Add python.exe to PATH」にチェックを入れてください。
  echo   3. インストール後、もう一度このファイルをダブルクリックしてください。
  echo.
  pause
  exit /b 1
)

rem 部品の置き場所は短いパスにする（Windows のパスの長さの上限 260 文字を超えないように）
set VENV=%LOCALAPPDATA%\{tool}\venv
set {data_env}=%LOCALAPPDATA%\{tool}\data
if not exist "%VENV%\Scripts\python.exe" (
  echo 初回の準備をしています（数分かかります）...
  %PY% -m venv "%VENV%"
  if errorlevel 1 (
    echo [エラー] 準備に失敗しました。画面の内容を担当者に伝えてください。
    pause
    exit /b 1
  )
)

echo 必要な部品を確認しています...
"%VENV%\Scripts\python.exe" -m pip install -q --no-cache-dir --disable-pip-version-check -r requirements.txt
if errorlevel 1 (
  echo.
  echo [エラー] 部品の準備に失敗しました。上に出ている英語のメッセージを担当者に伝えてください。
  echo   ・"ProxyError" "SSL" "Could not fetch" などが出ている：社内ネットワークの制限が原因です。
  echo   ・それ以外：もう一度ダブルクリックしてください。直らないときは %LOCALAPPDATA%\{tool} を削除してから試してください。
  echo.
  pause
  exit /b 1
)

echo.
echo ============================================================
echo  起動しました。ブラウザで http://127.0.0.1:8000 が開きます。
echo  使い終わったら、この黒い画面を閉じてください。
echo  データの保存先：%{data_env}%
echo ============================================================
echo.
start "" cmd /c "timeout /t 4 >nul & start http://127.0.0.1:8000"
"%VENV%\Scripts\python.exe" -m uvicorn {pkg}.app:app --host 127.0.0.1 --port 8000
pause
'''


def windows_bat(tool: str, pkg: str, data_env: str) -> bytes:
    text = TEMPLATE.format(tool=tool, pkg=pkg, data_env=data_env)
    bad = sorted({ch for ch in text if len(ch.encode("cp932")) == 2 and ch.encode("cp932")[1] == 0x5C})
    if bad:
        raise ValueError("使えない文字があります（.bat で誤作動します）：" + "".join(bad))
    return text.replace("\n", "\r\n").encode("cp932")


MAC = """#!/bin/sh
# {tool} を起動します（Mac 用）。このファイルをダブルクリックしてください。終了するときは、この画面を閉じてください。
cd "$(dirname "$0")"
# 入力したデータの保存先（ツールのフォルダを新しい版に入れ替えてもデータが残る。Windows の %LOCALAPPDATA% に相当）
export {data_env}="$HOME/Library/Application Support/{tool}/data"
mkdir -p "${data_env}"
if ! command -v python3 >/dev/null 2>&1; then
  echo "[エラー] Python が見つかりません。https://www.python.org/downloads/ からインストールしてください。"; read -r _; exit 1
fi
[ -x .venv/bin/python ] || {{ echo "初回の準備をしています（数分かかります）..."; python3 -m venv .venv || {{ read -r _; exit 1; }}; }}
echo "必要な部品を確認しています..."
.venv/bin/python -m pip install -q --disable-pip-version-check -r requirements.txt || {{ echo "[エラー] 部品の準備に失敗しました。"; read -r _; exit 1; }}
echo "起動しました。ブラウザで http://127.0.0.1:8000 が開きます。使い終わったら、この画面を閉じてください。"
echo "データの保存先：${data_env}"
( sleep 4; open http://127.0.0.1:8000 2>/dev/null || xdg-open http://127.0.0.1:8000 2>/dev/null ) &
.venv/bin/python -m uvicorn {pkg}.app:app --host 127.0.0.1 --port 8000
"""


def mac_command(tool: str, pkg: str, data_env: str) -> bytes:
    """Mac の .command（改行は LF。Windows で作っても CRLF にしない）"""
    return MAC.format(tool=tool, pkg=pkg, data_env=data_env).encode("utf-8")


def main() -> int:
    if len(sys.argv) < 5:
        print(__doc__)
        return 1
    out, tool, pkg, data_env = sys.argv[1:5]
    try:
        data = windows_bat(tool, pkg, data_env)
    except ValueError as e:
        print(e)
        return 1
    with open(out, "wb") as f:
        f.write(data)
    print("作成しました：", out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

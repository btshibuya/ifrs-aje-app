#!/bin/sh
# TaxEffectTool を起動します（Mac 用）。このファイルをダブルクリックしてください。終了するときは、この画面を閉じてください。
cd "$(dirname "$0")"
# 入力したデータの保存先（ツールのフォルダを新しい版に入れ替えてもデータが残る。Windows の %LOCALAPPDATA% に相当）
export TAXNOTE_DATA="$HOME/Library/Application Support/TaxEffectTool/data"
mkdir -p "$TAXNOTE_DATA"
if ! command -v python3 >/dev/null 2>&1; then
  echo "[エラー] Python が見つかりません。https://www.python.org/downloads/ からインストールしてください。"; read -r _; exit 1
fi
[ -x .venv/bin/python ] || { echo "初回の準備をしています（数分かかります）..."; python3 -m venv .venv || { read -r _; exit 1; }; }
echo "必要な部品を確認しています..."
.venv/bin/python -m pip install -q --disable-pip-version-check -r requirements.txt || { echo "[エラー] 部品の準備に失敗しました。"; read -r _; exit 1; }
echo "起動しました。ブラウザで http://127.0.0.1:8000 が開きます。使い終わったら、この画面を閉じてください。"
echo "データの保存先：$TAXNOTE_DATA"
( sleep 4; open http://127.0.0.1:8000 2>/dev/null || xdg-open http://127.0.0.1:8000 2>/dev/null ) &
.venv/bin/python -m uvicorn taxnote.app:app --host 127.0.0.1 --port 8000

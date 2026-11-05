#!/bin/sh
# 連結金融商品注記ツールを起動します（Mac 用）。このファイルをダブルクリックしてください。
# 終了するときは、このターミナルの画面を閉じてください。
cd "$(dirname "$0")"
if ! command -v python3 >/dev/null 2>&1; then
  echo "[エラー] Python が見つかりません。https://www.python.org/downloads/ からインストールしてください。"
  read -r _
  exit 1
fi
if [ ! -x .venv/bin/python ]; then
  echo "初回の準備をしています（数分かかります）..."
  python3 -m venv .venv || { echo "[エラー] 準備に失敗しました。"; read -r _; exit 1; }
fi
echo "必要な部品を確認しています..."
.venv/bin/python -m pip install -q --disable-pip-version-check -r requirements.txt || {
  echo "[エラー] 部品のダウンロードに失敗しました（社内ネットワークの制限の可能性があります）。"; read -r _; exit 1; }
echo ""
echo "起動しました。ブラウザで http://127.0.0.1:8001 が開きます。使い終わったら、この画面を閉じてください。"
( sleep 4; open http://127.0.0.1:8001 2>/dev/null || xdg-open http://127.0.0.1:8001 2>/dev/null ) &
.venv/bin/python -m uvicorn finnote.app:app --host 127.0.0.1 --port 8001

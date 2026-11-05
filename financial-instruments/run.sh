#!/usr/bin/env sh
# 連結金融商品注記ツールを起動する（http://localhost:8001）
cd "$(dirname "$0")"
python3 -m uvicorn finnote.app:app --host 127.0.0.1 --port "${PORT:-8001}" "$@"

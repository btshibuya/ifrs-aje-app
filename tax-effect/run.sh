#!/usr/bin/env sh
# 連結税効果注記ツールを起動する（http://localhost:8000）
cd "$(dirname "$0")"
python3 -m uvicorn taxnote.app:app --host 127.0.0.1 --port "${PORT:-8000}" "$@"

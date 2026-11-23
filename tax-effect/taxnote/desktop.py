"""パソコンのアプリとして起動する（Windows のインストール版から呼ばれる）。

  pythonw -m taxnote.desktop

1. データの置き場所を決める（Windows：%LOCALAPPDATA%\\TaxEffectTool\\data）
2. すでに起動していれば、その画面を開くだけ（2つ目は起動しない）
3. 空いている番号（ポート）でツールを動かし、専用の画面（Edge のアプリ表示。なければ普段のブラウザ）で開く
4. 画面を閉じたら、ツールも終わる（画面からの知らせ /api/ping が3分来なければ終了）
"""
from __future__ import annotations

import json
import os
import shutil
import socket
import subprocess
import sys
import threading
import time
import traceback
import urllib.request
import webbrowser
from pathlib import Path

APP_NAME = "TaxEffectTool"
TITLE = "連結税効果注記ツール"
IDLE_LIMIT = 180   # 秒：画面からの知らせがこれだけ来なければ終わる


def home_dir() -> Path:
    if os.name == "nt":
        base = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local")
    elif sys.platform == "darwin":
        base = Path.home() / "Library" / "Application Support"
    else:
        base = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share")
    d = base / APP_NAME
    d.mkdir(parents=True, exist_ok=True)
    return d


def message(text: str) -> None:
    """画面にメッセージを出す（pythonw では print が見えないため）"""
    if os.name == "nt":
        try:
            import ctypes
            ctypes.windll.user32.MessageBoxW(0, text, TITLE, 0x40)
            return
        except Exception:
            pass
    print(text)


def _alive(port: int) -> bool:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/meta", timeout=1.5) as r:
            return r.status == 200
    except Exception:
        return False


def _free_port(prefer: int = 8765) -> int:
    for p in [prefer, *range(prefer + 1, prefer + 30)]:
        with socket.socket() as s:
            try:
                s.bind(("127.0.0.1", p))
                return p
            except OSError:
                continue
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _edge() -> str | None:
    cands = [shutil.which("msedge")]
    for env in ("PROGRAMFILES(X86)", "PROGRAMFILES", "LOCALAPPDATA"):
        if os.environ.get(env):
            cands.append(str(Path(os.environ[env]) / "Microsoft" / "Edge" / "Application" / "msedge.exe"))
    return next((c for c in cands if c and Path(c).exists()), None)


def open_window(url: str, home: Path) -> subprocess.Popen | None:
    """専用の画面で開く。Edge があれば、アドレスバーのないアプリ表示（ほかのタブと混ざらない）"""
    edge = _edge()
    if edge:
        try:
            return subprocess.Popen([edge, f"--app={url}", f"--user-data-dir={home / 'window'}",
                                     "--no-first-run", "--window-size=1400,900"])
        except OSError:
            pass
    webbrowser.open(url)
    return None


def main() -> None:
    home = home_dir()
    data = home / "data"
    data.mkdir(exist_ok=True)
    os.environ.setdefault("TAXNOTE_DATA", str(data))
    lock = home / "running.json"
    log = home / "log.txt"

    # すでに起動していれば、その画面を開くだけ
    try:
        info = json.loads(lock.read_text(encoding="utf-8"))
        if _alive(info["port"]):
            open_window(f"http://127.0.0.1:{info['port']}/", home)
            return
    except Exception:
        pass

    port = _free_port()
    sys.stdout = sys.stdout or open(log, "a", encoding="utf-8")   # pythonw は出力先がない
    sys.stderr = sys.stderr or sys.stdout
    try:
        import uvicorn

        from taxnote.app import LAST_SEEN, app
    except Exception:
        log.write_text(traceback.format_exc(), encoding="utf-8")
        message(f"起動できませんでした。\n詳しい内容：{log}")
        return

    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning"))
    th = threading.Thread(target=server.run, daemon=True)
    th.start()
    for _ in range(100):
        if _alive(port):
            break
        time.sleep(0.2)
    else:
        message(f"起動できませんでした（番号 {port} が使えません）。\nパソコンを再起動してから、もう一度お試しください。")
        return
    lock.write_text(json.dumps({"port": port, "pid": os.getpid()}), encoding="utf-8")
    LAST_SEEN["t"] = time.time()
    win = open_window(f"http://127.0.0.1:{port}/", home)

    # 画面を閉じたら終わる：専用の画面が閉じたとき、または画面からの知らせが途絶えたとき
    try:
        while th.is_alive():
            time.sleep(3)
            closed = win is not None and win.poll() is not None
            idle = time.time() - LAST_SEEN["t"]
            if (closed and idle > 30) or idle > IDLE_LIMIT:
                break
    finally:
        server.should_exit = True
        th.join(timeout=10)
        try:
            lock.unlink()
        except OSError:
            pass


if __name__ == "__main__":
    main()

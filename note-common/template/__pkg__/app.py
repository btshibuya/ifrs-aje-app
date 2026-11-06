"""{{TITLE}}（Web API）。起動：uvicorn {{PKG}}.app:app --reload"""
from __future__ import annotations

import os
from pathlib import Path

from fastapi import Body, FastAPI, HTTPException
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from notekit.store import Store
from notekit.webkit import register_common

from . import demo
from .calc import compute_all
from .models import new_group

BASE = Path(__file__).resolve().parent
DATA = Path(os.environ.get("{{DATA_ENV}}") or BASE.parent / "data")
store = Store(DATA, new_group, db_name="{{PKG}}.db")
app = FastAPI(title="{{TITLE}}")
register_common(app, store)   # 原資料の表示・ハッシュ値の確認・変更履歴、画面の共通部品（/kit）


@app.get("/api/state")
def state():
    return {"group": store.group(), "companies": store.companies(), "docs": store.docs()}


@app.get("/api/cy/{code}/{year}")
def get_cy(code: str, year: str):
    cy = store.get_cy(code, year)
    if not cy:
        raise HTTPException(404, "データがありません")
    return cy


@app.put("/api/cy/{code}/{year}")
def put_cy(code: str, year: str, body: dict = Body(...)):
    who = body.pop("_who", "")
    store.set_cy(code, year, body, who)
    return {"ok": True}


@app.get("/api/calc")
def calc():
    return JSONResponse(compute_all(store.state()))


@app.post("/api/demo")
def load_demo():
    demo.load(store)
    return {"ok": True}


@app.post("/api/reset")
def reset():
    store.reset()
    return {"ok": True}


@app.get("/")
def index():
    return FileResponse(BASE / "static" / "index.html")


app.mount("/static", StaticFiles(directory=BASE / "static"), name="static")

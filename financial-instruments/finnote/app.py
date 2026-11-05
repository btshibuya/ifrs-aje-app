"""Webアプリ（FastAPI）。画面は static/ の HTML・JavaScript（ビルド不要）

起動： uvicorn finnote.app:app --reload   （financial-instruments フォルダで）
データの保存先は環境変数 FINNOTE_DATA（既定は financial-instruments/data）
"""
from __future__ import annotations

import io
import os
import zipfile
from pathlib import Path
from urllib.parse import quote

from fastapi import Body, FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from openpyxl import load_workbook

from . import demo
from .calc import compute_all
from .excel_export import export_xlsx
from .masters import (ACCOUNTS, BUCKETS, FV_METHODS, GROUPS, HOLDINGS, MEASURES, QUAL_QUESTIONS, ROW_LABELS, SEC_TYPES, TB_KEYS)
from .models import YEAR_LABELS, YEARS, new_company, new_cy, new_id
from .package import apply_package, export_package, parse_package
from .rollover import roll_forward
from .store import Store

BASE = Path(__file__).resolve().parent
DATA = Path(os.environ.get("FINNOTE_DATA") or BASE.parent / "data")
store = Store(DATA)
app = FastAPI(title="連結金融商品注記ツール")
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _who(body: dict | None) -> str:
    return (body or {}).get("_who") or ""


def _cd(name: str) -> str:
    return f"attachment; filename*=UTF-8''{quote(name)}"


@app.get("/api/meta")
def meta():
    return {"accounts": ACCOUNTS, "groups": GROUPS, "holdings": HOLDINGS, "sec_types": SEC_TYPES, "fv_methods": FV_METHODS,
            "measures": MEASURES, "buckets": BUCKETS, "tb_keys": TB_KEYS, "qual": QUAL_QUESTIONS, "years": YEAR_LABELS,
            "row_labels": ROW_LABELS}


@app.get("/api/state")
def state():
    cys = store.all_cy()
    return {
        "group": store.group(), "companies": store.companies(), "docs": store.docs(),
        "cy_status": {code: {y: {"items": len(cy.get("items") or []), "package": (cy.get("status") or {}).get("package"),
                                 "reviewed": (cy.get("status") or {}).get("reviewed"), "currency": cy.get("currency"),
                                 "fy_end": cy.get("fy_end")}
                             for y, cy in v.items() if y in YEARS} for code, v in cys.items()},
    }


@app.put("/api/group")
def put_group(body: dict = Body(...)):
    g = {k: v for k, v in body.items() if not k.startswith("_")}
    store.set_kv("group", {**store.group(), **g}, _who(body))
    return store.group()


@app.post("/api/companies")
def add_company(body: dict = Body(...)):
    cos = store.companies()
    code = (body.get("code") or "").strip()
    if not code or any(c["code"] == code for c in cos) or not code.replace("_", "").isalnum():
        raise HTTPException(400, "会社コードが空か、すでに使われているか、英数字以外の文字を含んでいます")
    cur = (body.get("currency") or "JPY").strip().upper()
    co = new_company(code, body.get("name") or code, order=len(cos), currency=cur, is_parent=not cos)
    cos.append(co)
    store.set_kv("companies", cos, _who(body))
    fe = store.group().get("fy_end") or {}
    for y in YEARS:
        if not store.get_cy(code, y):
            store.set_cy(code, y, new_cy(fe.get(y), cur), _who(body), "create")
    return co


@app.put("/api/companies/{code}")
def put_company(code: str, body: dict = Body(...)):
    cos = store.companies()
    for c in cos:
        if c["code"] == code:
            c.update({k: v for k, v in body.items() if k in ("name", "is_parent", "order", "currency")})
        elif body.get("is_parent"):
            c["is_parent"] = False
    store.set_kv("companies", cos, _who(body))
    return cos


@app.delete("/api/companies/{code}")
def delete_company(code: str):
    store.set_kv("companies", [c for c in store.companies() if c["code"] != code])
    store.delete_cy(code)
    return {"ok": True}


@app.get("/api/cy/{code}/{year}")
def get_cy(code: str, year: str):
    cy = store.get_cy(code, year)
    if not cy:
        raise HTTPException(404, "データがありません")
    return cy


@app.put("/api/cy/{code}/{year}")
def put_cy(code: str, year: str, body: dict = Body(...)):
    who = _who(body)
    body.pop("_who", None)
    old = store.get_cy(code, year) or {}
    # 画面で値を変えた欄は、出典を「手入力」に置き換える（取込み時の出典が残って誤解されないように）
    src = dict(body.get("src") or old.get("src") or {})
    changed = body.pop("_changed", None) or []
    for p in changed:
        src[p] = {"type": "manual", "path": p, "who": who}
    body["src"] = src
    seen = set()
    for it in body.get("items") or []:
        if not it.get("id") or it["id"] in seen:   # IDが空欄・重複なら新しいIDにする（二重計上を防ぐ）
            it["id"] = new_id()
        seen.add(it["id"])
    store.set_cy(code, year, body, who)
    return {"ok": True}


# ---- 収集パッケージ ------------------------------------------------------------------------
def _codes():
    return [c["code"] for c in store.companies()]


@app.get("/api/package/{code}/{year}.xlsx")
def package(code: str, year: str, blank: bool = False):
    co = next((c for c in store.companies() if c["code"] == code), None)
    cy = store.get_cy(code, year)
    if not co or not cy:
        raise HTTPException(404, "会社・年度がありません")
    if blank:
        cy = {**new_cy(cy.get("fy_end"), cy.get("currency") or co.get("currency", "JPY")), "items": [
            {**it, "book": None, "fv": None, "redemption": None, "cf": []} for it in cy.get("items") or []], "dr": cy.get("dr") or {}}
    data = export_package(co, year, cy, store.group(), _codes())
    return Response(data, media_type=XLSX, headers={"Content-Disposition": _cd(f"収集パッケージ_{code}_{YEAR_LABELS.get(year, year)}.xlsx")})


@app.get("/api/packages.zip")
def packages_zip(year: str = "cur", blank: bool = True):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for c in store.companies():
            if c.get("is_parent"):
                continue
            r = package(c["code"], year, blank)
            z.writestr(f"収集パッケージ_{c['code']}_{c['name']}_{YEAR_LABELS.get(year, year)}.xlsx", r.body)
    return Response(buf.getvalue(), media_type="application/zip", headers={"Content-Disposition": _cd(f"収集パッケージ_{YEAR_LABELS.get(year, year)}.zip")})


@app.post("/api/package/upload")
async def package_upload(file: UploadFile = File(...), code: str | None = None, year: str | None = None):
    """取り込む前の確認：読み取り結果（エラー・件数・今の入力との差）を返す。反映は /api/docs/{id}/apply"""
    data = await file.read()
    p = parse_package(data, file.filename or "収集パッケージ.xlsx")
    if p.get("errors") and "items" not in p:
        raise HTTPException(400, "／".join(p["errors"]))
    if code and p["code"] != code:
        p["errors"].insert(0, f"このファイルは会社 {p['code']} の収集パッケージです（選択中の会社は {code}）")
    if year and p["year"] != year:
        p["errors"].insert(0, f"このファイルは {YEAR_LABELS.get(p['year'], p['year'])} の収集パッケージです（選択中は {YEAR_LABELS.get(year, year)}）")
    if p["code"] not in _codes():
        p["errors"].insert(0, f"会社コード「{p['code']}」が会社の一覧にありません")
    p["target"] = {"code": code, "year": year}
    doc = store.add_doc(p["code"], p["year"], file.filename or "収集パッケージ.xlsx", data, "package", p)
    old = store.get_cy(p["code"], p["year"]) or {}
    old_ids = {it["id"]: it for it in old.get("items") or []}
    new_ids = {it["id"] for it in p["items"]}
    diff = {"added": [it["name"] for it in p["items"] if it["id"] not in old_ids],
            "removed": [it.get("name") for i, it in old_ids.items() if i not in new_ids],
            "changed": [it["name"] for it in p["items"] if it["id"] in old_ids and any(
                (old_ids[it["id"]].get(k) or None) != (it.get(k) or None) for k in ("book", "fv", "cost", "level", "dr", "maturity"))]}
    return {"doc": doc, "code": p["code"], "year": p["year"], "errors": p["errors"], "warnings": p["warnings"],
            "count": len(p["items"]), "cf": sum(len(it["cf"]) for it in p["items"]), "currency": p["currency"],
            "fx": p["fx"], "diff": diff}


@app.post("/api/docs/{doc_id}/apply")
def apply_doc(doc_id: int, body: dict = Body(default={})):
    d = store.doc(doc_id)
    if not d or d["kind"] != "package" or not d["extraction"]:
        raise HTTPException(404, "取込み結果がありません")
    p = d["extraction"]
    t = p.get("target") or {}
    if p["code"] not in _codes() or p["year"] not in YEARS or (t.get("code") and t["code"] != p["code"]) or (t.get("year") and t["year"] != p["year"]):
        raise HTTPException(400, "会社または年度が一致しないため反映できません")
    cy = store.get_cy(p["code"], p["year"]) or new_cy(p["fy_end"], p["currency"])
    store.set_cy(p["code"], p["year"], apply_package(cy, p, doc_id), _who(body), f"package:{doc_id}")
    return {"ok": True, "code": p["code"], "year": p["year"]}


# ---- 原資料 -----------------------------------------------------------------------------
@app.get("/api/docs")
def docs(code: str | None = None):
    return store.docs(code)


@app.get("/api/docs/{doc_id}/file")
def doc_file(doc_id: int):
    d = store.doc(doc_id)
    if not d:
        raise HTTPException(404)
    return Response(store.doc_bytes(doc_id), media_type=XLSX, headers={"Content-Disposition": _cd(d["filename"])})


@app.get("/api/docs/{doc_id}/verify")
def doc_verify(doc_id: int):
    return store.verify_doc(doc_id)


@app.get("/api/docs/{doc_id}/row")
def doc_row(doc_id: int, sheet: str, row: int):
    """原本（保存したファイルそのもの）から該当の行を読み、見出しと並べて返す（出典の確認用）"""
    d = store.doc(doc_id)
    if not d:
        raise HTTPException(404)
    wb = load_workbook(io.BytesIO(store.doc_bytes(doc_id)), data_only=True)
    if sheet not in wb.sheetnames:
        raise HTTPException(404, "シートがありません")
    ws = wb[sheet]
    head = [c.value for c in ws[1]] if sheet not in ("基本情報",) else ["項目", "値"]
    vals = [c.value for c in ws[row]]
    letters = [c.column_letter for c in ws[row]]
    return {"filename": d["filename"], "sha256": d["sha256"], "sheet": sheet, "row": row,
            "cells": [{"col": letters[i], "head": head[i] if i < len(head) else "", "value": None if v is None else str(v)}
                      for i, v in enumerate(vals) if v is not None or (i < len(head) and head[i])]}


# ---- 計算・出力 ---------------------------------------------------------------------------
@app.get("/api/calc")
def calc():
    return JSONResponse(compute_all(store.state()))


@app.get("/api/export.xlsx")
def export():
    st = store.state()
    return Response(export_xlsx(st, compute_all(st)), media_type=XLSX, headers={"Content-Disposition": _cd("連結金融商品注記.xlsx")})


@app.get("/api/audit")
def audit(target: str | None = None, limit: int = 200):
    return store.audit(target, limit)


@app.post("/api/demo")
def load_demo():
    return {"messages": demo.load(store)}


@app.post("/api/rollforward")
def rollforward(body: dict = Body(default={})):
    return {"messages": roll_forward(store, _who(body))}


@app.post("/api/reset")
def reset():
    store.reset()
    return {"ok": True}


@app.get("/")
def index():
    return FileResponse(BASE / "static" / "index.html")


app.mount("/static", StaticFiles(directory=BASE / "static"), name="static")

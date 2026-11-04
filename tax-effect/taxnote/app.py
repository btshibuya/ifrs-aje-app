"""Webアプリ（FastAPI）。画面は static/ の HTML・JavaScript（ビルド不要）

起動： uvicorn taxnote.app:app --reload   （tax-effect ディレクトリで）
データの保存先は環境変数 TAXNOTE_DATA（既定は tax-effect/data）
"""
from __future__ import annotations

import io
import os
from pathlib import Path
from urllib.parse import quote

import pypdfium2 as pdfium
from fastapi import Body, FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from . import classify, demo, pdf_extract, recover, taxlaw
from .rollover import roll_forward
from .consol import compute_all
from .excel_export import export_xlsx
from .ingest import apply_extraction
from .journal import ACCT_TYPES, DEFAULT_COLUMNS
from .journal import parse as parse_journal
from .masters import DEFAULT_MAPPING, DTA_NOTE_ITEMS, DTL_NOTE_ITEMS, PERM_CATEGORY_LABELS, classify_row
from .models import YEAR_LABELS, new_company, new_cy
from .rates import PRESETS, RATE_FIELDS, RATE_SETS
from .store import Store

BASE = Path(__file__).resolve().parent
DATA = Path(os.environ.get("TAXNOTE_DATA") or BASE.parent / "data")
store = Store(DATA)
app = FastAPI(title="連結税効果注記ツール")


def _who(body: dict | None) -> str:
    return (body or {}).get("_who") or ""


def _content_disposition(name: str) -> str:
    return f"attachment; filename*=UTF-8''{quote(name)}"


@app.get("/api/meta")
def meta():
    return {
        "rate_fields": RATE_FIELDS, "rate_sets": RATE_SETS, "presets": PRESETS,
        "dta_items": DTA_NOTE_ITEMS, "dtl_items": DTL_NOTE_ITEMS, "reversals": recover.REVERSALS,
        "perm_categories": PERM_CATEGORY_LABELS, "class_periods": classify.PERIOD_LABELS,
        "journal_columns": DEFAULT_COLUMNS, "acct_types": ACCT_TYPES, "years": YEAR_LABELS,
        "mapping": DEFAULT_MAPPING, "national_law": taxlaw.NATIONAL_LAW, "local_law": taxlaw.LOCAL_LAW,
    }


@app.get("/api/state")
def state():
    j = store.get_kv("journals") or {}
    cys = store.all_cy()
    return {
        "group": store.group(), "companies": store.companies(), "docs": store.docs(),
        "journal": {"filename": j.get("filename"), "doc": j.get("doc"), "count": len(j.get("lines") or []), "errors": j.get("errors") or []},
        "cy_status": {code: {y: {"exists": True, "pdf": (cy.get("status") or {}).get("pdf"),
                                 "reviewed": (cy.get("status") or {}).get("reviewed"),
                                 "temp": len(cy.get("temp") or []), "nol": len(cy.get("nol") or [])}
                             for y, cy in v.items()} for code, v in cys.items()},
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
    if not code or any(c["code"] == code for c in cos):
        raise HTTPException(400, "会社コードが空か、すでに使われています")
    co = new_company(code, body.get("name") or code, order=len(cos))
    for k in ("is_parent", "tsg", "large", "foreign"):
        if k in body:
            co[k] = bool(body[k])
    cos.append(co)
    store.set_kv("companies", cos, _who(body))
    g = store.group()
    pn = {"prior": ("2025-04-01", "2026-03-31"), "cur": ("2026-04-01", "2027-03-31")}
    for y in ("prior", "cur"):
        if not store.get_cy(code, y):
            st, en = (body.get("periods") or {}).get(y) or pn[y]
            cy = new_cy(st, en, body.get("preset") or "tokyo_large")
            if co["foreign"]:
                cy["rates"] = {k: {"flat": 0.25} for k in ("current", "near", "far")} | {"old": {}}
            store.set_cy(code, y, cy, _who(body), "create")
    return co


@app.put("/api/companies/{code}")
def put_company(code: str, body: dict = Body(...)):
    cos = store.companies()
    for c in cos:
        if c["code"] == code:
            c.update({k: v for k, v in body.items() if k in ("name", "is_parent", "tsg", "large", "foreign", "order")})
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
    # 一時差異の行に、自動判定の候補を付けて返す
    for r in cy.get("temp") or []:
        r["_guess"] = classify_row(r.get("label", ""), float(r.get("closing") or 0))
    return cy


@app.put("/api/cy/{code}/{year}")
def put_cy(code: str, year: str, body: dict = Body(...)):
    who = _who(body)
    body.pop("_who", None)
    for r in body.get("temp") or []:
        r.pop("_guess", None)
    store.set_cy(code, year, body, who)
    return {"ok": True}


@app.post("/api/cy/{code}/{year}/upload")
async def upload_return(code: str, year: str, file: UploadFile = File(...)):
    data = await file.read()
    cy = store.get_cy(code, year)
    if not cy:
        raise HTTPException(404, "データがありません")
    try:
        ext = pdf_extract.extract(data, cy.get("fy_end"))
    except Exception as e:  # noqa: BLE001
        raise HTTPException(400, f"PDFを読み取れませんでした：{e}") from e
    doc_id = store.add_doc(code, year, file.filename or "申告書.pdf", data, "return", ext)
    return {"doc": doc_id, "extraction": ext}


@app.post("/api/docs/{doc_id}/apply")
def apply_doc(doc_id: int, body: dict = Body(default={})):
    d = store.doc(doc_id)
    if not d or not d["extraction"]:
        raise HTTPException(404, "取込み結果がありません")
    cy = store.get_cy(d["code"], d["year"])
    msgs = apply_extraction(cy, doc_id, d["extraction"])
    store.set_cy(d["code"], d["year"], cy, _who(body), f"apply_pdf:{doc_id}")
    return {"messages": msgs}


@app.post("/api/cy/{code}/{year}/assign")
def assign_value(code: str, year: str, body: dict = Body(...)):
    """PDF上の数字を押して、入力欄に割り当てる（出典の座標も保存する）"""
    cy = store.get_cy(code, year)
    path: str = body["path"]
    value = float(body["value"])
    parts = path.split(".")
    if parts[0] in ("temp", "nol", "perm"):
        rows = cy.get(parts[0]) or []
        row = next((r for r in rows if r["id"] == parts[1]), None)
        if not row:
            raise HTTPException(404, "行が見つかりません")
        row[parts[2]] = value
    elif parts[0] == "pl":
        cy["pl"][parts[1]] = value
    elif parts[0] == "classification":  # classification.history.2.income
        cy["classification"]["history"][int(parts[2])][parts[3]] = value
    else:
        cy[parts[0]] = value
    cy.setdefault("src", {})[path] = {"type": "pdf", "doc": body["doc"], "page": body["page"], "bbox": body["bbox"],
                                      "text": body.get("text"), "form": body.get("form") or "手で割当て",
                                      "row_label": body.get("row_label") or ""}
    store.set_cy(code, year, cy, _who(body), f"assign:{path}")
    return {"ok": True}


@app.get("/api/docs")
def docs(code: str | None = None):
    return store.docs(code)


@app.get("/api/docs/{doc_id}")
def doc(doc_id: int):
    d = store.doc(doc_id)
    if not d:
        raise HTTPException(404)
    return d


@app.get("/api/docs/{doc_id}/file")
def doc_file(doc_id: int):
    d = store.doc(doc_id)
    media = "application/pdf" if d["filename"].lower().endswith(".pdf") else "application/octet-stream"
    return Response(store.doc_bytes(doc_id), media_type=media, headers={"Content-Disposition": _content_disposition(d["filename"])})


@app.get("/api/docs/{doc_id}/verify")
def doc_verify(doc_id: int):
    return store.verify_doc(doc_id)


@app.get("/api/docs/{doc_id}/page/{page}.png")
def doc_page_png(doc_id: int, page: int, scale: float = 2.0):
    pdf = pdfium.PdfDocument(store.doc_bytes(doc_id))
    if page < 1 or page > len(pdf):
        raise HTTPException(404)
    img = pdf[page - 1].render(scale=scale).to_pil()
    buf = io.BytesIO()
    img.save(buf, "PNG")
    return Response(buf.getvalue(), media_type="image/png", headers={"Cache-Control": "max-age=3600"})


@app.get("/api/docs/{doc_id}/page/{page}/words")
def doc_page_words(doc_id: int, page: int):
    d = store.doc(doc_id)
    w = pdf_extract.page_words(store.doc_bytes(doc_id), page)
    w["pages"] = (d.get("extraction") or {}).get("pages")
    return w


@app.post("/api/journals")
async def upload_journals(file: UploadFile = File(...)):
    data = await file.read()
    g = store.group()
    parsed = parse_journal(data, file.filename or "連結仕訳.xlsx", g.get("journal_columns"))
    doc_id = store.add_doc("", "", file.filename or "連結仕訳.xlsx", data, "journal", None)
    for ln in parsed["lines"]:
        ln["file"], ln["doc"], ln["sheet"] = file.filename, doc_id, parsed["sheet"]
    store.set_kv("journals", {"doc": doc_id, "filename": file.filename, "lines": parsed["lines"], "errors": parsed["errors"]})
    return {"count": len(parsed["lines"]), "errors": parsed["errors"]}


@app.get("/api/journals")
def get_journals():
    return store.get_kv("journals") or {"lines": [], "errors": []}


@app.get("/api/journals/template.xlsx")
def journal_template():
    return Response(demo.journal_xlsx(), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": _content_disposition("連結仕訳_暫定レイアウト.xlsx")})


@app.get("/api/calc")
def calc():
    return JSONResponse(compute_all(store.state()))


@app.get("/api/export.xlsx")
def export():
    st = store.state()
    data = export_xlsx(st, compute_all(st))
    return Response(data, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": _content_disposition("連結税効果注記.xlsx")})


@app.get("/api/audit")
def audit(target: str | None = None, limit: int = 200):
    return store.audit(target, limit)


@app.post("/api/demo")
def load_demo():
    msgs = demo.load(store)
    return {"messages": msgs}


@app.post("/api/rollforward")
def rollforward(body: dict = Body(default={})):
    """年度を繰り越す（当期 → 前期 → 前々期 → 保管）"""
    return {"messages": roll_forward(store, _who(body))}


@app.post("/api/reset")
def reset():
    store.reset()
    return {"ok": True}


@app.get("/")
def index():
    return FileResponse(BASE / "static" / "index.html")


app.mount("/static", StaticFiles(directory=BASE / "static"), name="static")

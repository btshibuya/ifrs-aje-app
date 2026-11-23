"""Web API の共通部分（注記アプリ共通）

register_common(app, store) で次を登録する
  GET /api/docs                     取り込んだ原資料の一覧
  GET /api/docs/{id}                原資料の情報と読み取り結果
  GET /api/docs/{id}/file           原本
  GET /api/docs/{id}/verify         原本のハッシュ値（SHA-256）が取込み時と一致するか
  GET /api/docs/{id}/page/{n}.png   PDFのページ画像（ハイライト表示に使う）
  GET /api/docs/{id}/page/{n}/words PDFのページの文字と座標（数字を押して割り当てるときに使う）
  GET /api/audit                    変更履歴
  /kit/...                          画面の共通部品（util.js・panel.js・sidebar.js・style.css・ロゴ）
"""
from __future__ import annotations

import io
from pathlib import Path
from urllib.parse import quote

import pypdfium2 as pdfium
from fastapi import FastAPI, HTTPException
from fastapi.responses import Response
from fastapi.staticfiles import StaticFiles

from .pdfkit import page_words

KIT_STATIC = Path(__file__).resolve().parent / "static"


def content_disposition(name: str) -> str:
    """日本語のファイル名で保存させる。filename* を読まないブラウザ向けに、英数字だけの名前も添える"""
    ext = name.rsplit(".", 1)[-1] if "." in name else "bin"
    return f'attachment; filename="download.{ext}"; filename*=UTF-8\'\'' + quote(name)


def register_common(app: FastAPI, store) -> None:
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
        if not d:
            raise HTTPException(404)
        media = "application/pdf" if d["filename"].lower().endswith(".pdf") else "application/octet-stream"
        return Response(store.doc_bytes(doc_id), media_type=media, headers={"Content-Disposition": content_disposition(d["filename"])})

    def _need(doc_id: int) -> dict:
        d = store.doc(doc_id)
        if not d:
            raise HTTPException(404, "原資料が見つかりません（データを入れ直した後なら、画面を更新してください）")
        return d

    @app.get("/api/docs/{doc_id}/verify")
    def doc_verify(doc_id: int):
        _need(doc_id)
        return store.verify_doc(doc_id)

    @app.get("/api/docs/{doc_id}/page/{page}.png")
    def doc_page_png(doc_id: int, page: int, scale: float = 2.0):
        _need(doc_id)
        pdf = pdfium.PdfDocument(store.doc_bytes(doc_id))
        if page < 1 or page > len(pdf):
            raise HTTPException(404)
        img = pdf[page - 1].render(scale=scale).to_pil()
        buf = io.BytesIO()
        img.save(buf, "PNG")
        return Response(buf.getvalue(), media_type="image/png", headers={"Cache-Control": "max-age=3600"})

    @app.get("/api/docs/{doc_id}/page/{page}/words")
    def doc_page_words(doc_id: int, page: int):
        _need(doc_id)
        try:
            return page_words(store.doc_bytes(doc_id), page)   # ページ数（pages）も入っている
        except ValueError as e:
            raise HTTPException(404, str(e)) from e

    @app.get("/api/audit")
    def audit(target: str | None = None, limit: int = 200):
        return store.audit(target, limit)

    app.mount("/kit", StaticFiles(directory=KIT_STATIC), name="kit")

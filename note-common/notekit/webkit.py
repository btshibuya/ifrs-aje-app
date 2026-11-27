"""Web API の共通部分（注記アプリ共通）

register_common(app, store) で次を登録する
  GET /api/docs                     取り込んだ原資料の一覧
  GET /api/docs/{id}                原資料の情報と読み取り結果
  GET /api/docs/{id}/file           原本
  GET /api/docs/{id}/verify         原本のハッシュ値（SHA-256）が取込み時と一致するか
  GET /api/docs/{id}/page/{n}.png   PDFのページ画像（ハイライト表示に使う）
  GET /api/docs/{id}/page/{n}/words PDFのページの文字と座標（数字を押して割り当てるときに使う）
  GET /api/audit                    変更履歴
  GET /api/reviews                  確認（レビュー）の記録と質疑
  POST /api/reviews                 確認済みにする・コメントする など（reviews.apply）
  POST /api/reviews/import          閲覧用HTMLで書いた確認・コメントを取り込む
  /kit/...                          画面の共通部品（util.js・panel.js・sidebar.js・style.css・ロゴ）
"""
from __future__ import annotations

import io
from pathlib import Path
from urllib.parse import quote

import pypdfium2 as pdfium
from fastapi import Body, FastAPI, HTTPException
from fastapi.responses import Response
from fastapi.staticfiles import StaticFiles

from . import reviews as rv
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

    @app.get("/api/reviews")
    def get_reviews():
        return store.get_kv(rv.KEY) or {}

    @app.post("/api/reviews")
    def post_review(body: dict = Body(...)):
        node = body.get("node")
        if not node:
            raise HTTPException(400, "対象の数値（node）がありません")
        data = store.get_kv(rv.KEY) or {}
        try:
            rv.apply(data, node, body.get("action", ""), body.get("_who", ""), body.get("text", ""), body.get("comment_id"),
                     body.get("label", ""), body.get("value"))
        except ValueError as e:
            raise HTTPException(400, str(e)) from e
        store.set_kv(rv.KEY, data, body.get("_who", ""))
        return data

    @app.post("/api/reviews/import")
    def import_reviews(body: dict = Body(...)):
        items = body.get("items")
        if body.get("kind") not in (None, "notekit-reviews"):
            raise HTTPException(400, "閲覧用HTMLの「確認・コメントを書き出す」で作ったデータではありません")
        data = store.get_kv(rv.KEY) or {}
        try:
            data, n = rv.import_items(data, items, body.get("by", ""))
        except ValueError as e:
            raise HTTPException(400, str(e)) from e
        store.set_kv(rv.KEY, data, body.get("_who", "") or body.get("by", ""))
        return {"reviews": data, "count": n}

    app.mount("/kit", StaticFiles(directory=KIT_STATIC), name="kit")

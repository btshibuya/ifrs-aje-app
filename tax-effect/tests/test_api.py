"""Web API の試験（申告書のアップロード → 反映 → PDF上の数字の割当て → 注記・Excel）"""
from __future__ import annotations

import importlib
import os

import pytest
from fastapi.testclient import TestClient

from taxnote import demo
from taxnote.sample_pdf import make_return_pdf


@pytest.fixture()
def client(tmp_path):
    os.environ["TAXNOTE_DATA"] = str(tmp_path)
    import taxnote.app as appmod
    importlib.reload(appmod)
    return TestClient(appmod.app)


def test_flow(client):
    assert client.post("/api/companies", json={"code": "A01", "name": "テスト", "is_parent": True}).status_code == 200
    pdf, _ = make_return_pdf({"name": "テスト"}, {**demo.RETURNS[("S01", "cur")], "start": "2026-04-01", "end": "2027-03-31"})
    r = client.post("/api/cy/A01/cur/upload", files={"file": ("申告書.pdf", pdf, "application/pdf")})
    assert r.status_code == 200
    doc = r.json()["doc"]
    assert client.post(f"/api/docs/{doc}/apply", json={}).status_code == 200
    cy = client.get("/api/cy/A01/cur").json()
    assert cy["taxable_income"] == 53_800_000
    row = next(t for t in cy["temp"] if t["label"] == "賞与引当金")
    assert cy["src"][f"temp.{row['id']}.closing"]["page"] == 2

    # PDF上の数字を押して割り当てる（出典の座標も残る）
    words = client.get(f"/api/docs/{doc}/page/1/words").json()["words"]
    w = next(x for x in words if x["text"] == "2,800,000")
    r = client.post("/api/cy/A01/cur/assign", json={"path": "pl.pbt", "value": w["amount"], "doc": doc, "page": 1, "bbox": w["bbox"], "text": w["text"]})
    assert r.status_code == 200
    cy = client.get("/api/cy/A01/cur").json()
    assert cy["pl"]["pbt"] == 2_800_000 and cy["src"]["pl.pbt"]["bbox"] == w["bbox"]

    assert client.get(f"/api/docs/{doc}/verify").json()["ok"]
    assert client.get(f"/api/docs/{doc}/page/2.png").headers["content-type"] == "image/png"
    c = client.get("/api/calc").json()
    assert c["notes"]["cur"]["breakdown"]["dta_rows"]
    assert client.get("/api/export.xlsx").status_code == 200
    assert any(a["action"].startswith("assign") for a in client.get("/api/audit").json())


def test_demo_and_journal(client):
    assert client.post("/api/demo").status_code == 200
    r = client.post("/api/journals", files={"file": ("j.xlsx", demo.journal_xlsx(), "application/octet-stream")})
    assert r.json()["count"] == 44 and not r.json()["errors"]
    assert client.get("/").status_code == 200


def test_doc_routes_404(client):
    """存在しない原資料・範囲外のページは 404（500 や別のページを返さない）"""
    for url in ("/api/docs/999/verify", "/api/docs/999/page/1.png", "/api/docs/999/page/1/words", "/api/docs/999/file"):
        assert client.get(url).status_code == 404, url
    assert client.post("/api/demo").status_code == 200
    doc = client.get("/api/docs").json()[0]["id"]
    assert client.get(f"/api/docs/{doc}/page/0/words").status_code == 404
    assert client.get(f"/api/docs/{doc}/page/99/words").status_code == 404
    w = client.get(f"/api/docs/{doc}/page/1/words").json()
    assert w["pages"] >= 1 and w["words"]

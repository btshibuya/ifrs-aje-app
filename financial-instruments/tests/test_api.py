"""API のテスト：会社の追加 → 収集パッケージの出力 → 記入 → 取込み → 反映 → 計算 → Excel、変更履歴"""
from __future__ import annotations

import importlib
import io

import pytest
from fastapi.testclient import TestClient
from openpyxl import load_workbook


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("FINNOTE_DATA", str(tmp_path / "data"))
    import finnote.app as appmod
    importlib.reload(appmod)
    return TestClient(appmod.app)


def test_package_flow(client):
    assert client.post("/api/companies", json={"code": "P", "name": "親"}).status_code == 200
    assert client.post("/api/companies", json={"code": "U", "name": "米国", "currency": "usd"}).status_code == 200
    assert client.post("/api/companies", json={"code": "U", "name": "重複"}).status_code == 400
    r = client.get("/api/package/U/cur.xlsx")
    assert r.status_code == 200
    wb = load_workbook(io.BytesIO(r.content))
    b = wb["基本情報"]
    b["B7"] = 150.0
    m = wb["明細"]
    m.append([None, "長期借入金（1年内返済予定を含む）", "Bank loan", None, None, 1000, None, None, None, "割引計算", None, None, None, 5, "テスト",
              "2029-03-31", "元金均等", 4, 6, "P", None])
    t = wb["試算表"]
    for row in t.iter_rows(min_row=2):
        if row[0].value == "lt_debt":
            row[2].value = 1000
    buf = io.BytesIO()
    wb.save(buf)
    # 会社違いのファイルは反映できない
    up = client.post("/api/package/upload?code=P&year=cur", files={"file": ("u.xlsx", buf.getvalue())}).json()
    assert any("会社 U" in e for e in up["errors"])
    up = client.post("/api/package/upload?code=U&year=cur", files={"file": ("u.xlsx", buf.getvalue())}).json()
    assert up["errors"] == [] and up["count"] == 1 and up["diff"]["added"] == ["Bank loan"]
    assert client.post(f"/api/docs/{up['doc']}/apply", json={"_who": "テスト"}).status_code == 200
    cy = client.get("/api/cy/U/cur").json()
    it = cy["items"][0]
    assert it["ic"] == "P" and it["terms"]["rate"] == pytest.approx(0.04)
    assert cy["src"][f"items.{it['id']}.book"]["type"] == "excel" and cy["src"][f"items.{it['id']}.book"]["doc"] == up["doc"]
    # 原本の行が読める・ハッシュ値が一致
    s = cy["src"][f"items.{it['id']}.book"]
    row = client.get(f"/api/docs/{up['doc']}/row", params={"sheet": s["sheet"], "row": s["row"]}).json()
    assert any(c["col"] == s["col"] and c["value"] == "1000" for c in row["cells"])
    assert client.get(f"/api/docs/{up['doc']}/verify").json()["ok"]
    c = client.get("/api/calc").json()
    T = c["trace"]
    assert T[f"U:cur:it:{it['id']}:book_j"]["value"] == pytest.approx(150_000)
    assert any(w["tab"] == "elim" for w in c["notes"]["cur"]["warnings"])   # 親会社側に債権がない
    # 画面で直接入力すると出典が手入力になる
    cy["items"][0]["book"] = 1200
    assert client.put("/api/cy/U/cur", json={**cy, "_changed": [f"items.{it['id']}.book"], "_who": "山田"}).status_code == 200
    cy2 = client.get("/api/cy/U/cur").json()
    assert cy2["src"][f"items.{it['id']}.book"]["type"] == "manual"
    assert cy2["src"][f"items.{it['id']}.terms.rate"]["type"] == "excel"
    assert any(a["who"] == "山田" for a in client.get("/api/audit").json())
    x = client.get("/api/export.xlsx")
    assert x.status_code == 200 and load_workbook(io.BytesIO(x.content)).sheetnames[:3] == ["明細", "予定額", "割引計算"]
    z = client.get("/api/packages.zip?year=cur")
    assert z.status_code == 200 and z.content[:2] == b"PK"


def test_demo_and_rollforward(client):
    assert len(client.post("/api/demo").json()["messages"]) == 6
    st = client.get("/api/state").json()
    assert {d["kind"] for d in st["docs"]} == {"package"}
    assert client.post("/api/rollforward", json={}).status_code == 200
    st = client.get("/api/state").json()
    assert st["group"]["fy_end"]["cur"] == "2028-03-31"
    assert client.get("/api/calc").status_code == 200


def test_put_with_empty_src_keeps_it_empty(client):
    """画面が src を空で送ったら空のまま（以前は古い出典に戻っていた）"""
    client.post("/api/companies", json={"code": "P", "name": "親"})
    cy = client.get("/api/cy/P/cur").json()
    cy["src"] = {"items.x.cf.0.principal": {"type": "excel", "row": 2}}
    client.put("/api/cy/P/cur", json=cy)
    cy["src"] = {}
    client.put("/api/cy/P/cur", json=cy)
    assert client.get("/api/cy/P/cur").json()["src"] == {}

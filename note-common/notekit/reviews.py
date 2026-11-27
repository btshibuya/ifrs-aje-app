"""確認（レビュー）の記録と質疑（注記アプリ共通）

数値（計算過程のノード）ごとに、次を残す。保存先は store の kv「reviews」。
  { ノードID: {
      "checked": {"by": 名前, "at": 日時, "label": 項目名, "value": 確認したときの値, "source": "app"|"html"} | null,
      "comments": [{"id", "by", "at", "text", "resolved": bool, "source": "app"|"html", "resolved_by", "resolved_at"}]
  } }

閲覧用HTMLでは、ブラウザの中に同じ形で記録し、「書き出し」たもの（JSON）をツールで取り込む（import_items）。
確認したときの値を残すので、そのあと値が変わったら「確認後に値が変わりました」と分かる。
"""
from __future__ import annotations

import uuid
from datetime import datetime

KEY = "reviews"


def _now() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M")


def entry(reviews: dict, node: str) -> dict:
    return reviews.setdefault(node, {"checked": None, "comments": []})


def apply(reviews: dict, node: str, action: str, who: str = "", text: str = "", comment_id: str | None = None,
          label: str = "", value=None, source: str = "app") -> dict:
    """1件の操作。action：check（確認済みにする）／uncheck／comment／resolve／reopen"""
    e = entry(reviews, node)
    who = who or "（名前なし）"
    if action == "check":
        e["checked"] = {"by": who, "at": _now(), "label": label, "value": value, "source": source}
    elif action == "uncheck":
        e["checked"] = None
    elif action == "comment":
        if not (text or "").strip():
            raise ValueError("コメントが空です")
        e["comments"].append({"id": comment_id or uuid.uuid4().hex[:12], "by": who, "at": _now(), "text": text.strip(),
                              "resolved": False, "source": source, "label": label})
    elif action in ("resolve", "reopen"):
        c = next((c for c in e["comments"] if c["id"] == comment_id), None)
        if not c:
            raise ValueError("コメントが見つかりません")
        c["resolved"] = action == "resolve"
        c["resolved_by"], c["resolved_at"] = (who, _now()) if action == "resolve" else (None, None)
    else:
        raise ValueError(f"操作「{action}」は使えません")
    if not e["checked"] and not e["comments"]:
        reviews.pop(node, None)
    return reviews


def import_items(reviews: dict, items: dict, default_by: str = "") -> tuple[dict, dict]:
    """閲覧用HTMLから書き出した記録を取り込む。同じIDのコメントは重ねない。(reviews, 件数)"""
    n = {"comments": 0, "checks": 0, "skipped": 0}
    if not isinstance(items, dict):
        raise ValueError("取り込むデータの形が違います（閲覧用HTMLの「書き出す」で作ったものを使ってください）")
    for node, it in items.items():
        if not isinstance(it, dict):
            continue
        e = entry(reviews, node)
        have = {c["id"] for c in e["comments"]}
        for c in it.get("comments") or []:
            if not isinstance(c, dict) or not str(c.get("text") or "").strip():
                continue
            if c.get("id") in have:
                n["skipped"] += 1
                continue
            e["comments"].append({"id": c.get("id") or uuid.uuid4().hex[:12], "by": c.get("by") or default_by or "（名前なし）",
                                  "at": c.get("at") or _now(), "text": str(c["text"]).strip(), "resolved": bool(c.get("resolved")),
                                  "source": "html", "label": c.get("label") or ""})
            n["comments"] += 1
        ck = it.get("checked")
        if isinstance(ck, dict) and (not e["checked"] or (ck.get("at") or "") > (e["checked"].get("at") or "")):
            e["checked"] = {**{k: ck.get(k) for k in ("by", "at", "label", "value")}, "source": "html"}
            n["checks"] += 1
        if not e["checked"] and not e["comments"]:
            reviews.pop(node, None)
    return reviews, n

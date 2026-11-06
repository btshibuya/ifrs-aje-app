"""PDFの読み取りの共通部品（文字と座標）

様式ごとの読み取り（どの行のどの列を何として取り込むか）はアプリ側に書き、ここには共通の処理を置く。
  - 行にまとめる（_lines）→ 丸数字（①②…）の見出しから列を決める（_columns）→ 行ごとに見出しと列の金額に分ける（_rows）
  - 取り込んだ値には、ページ・座標・元の文字を必ず付ける（_val）
  - 和暦・△付きの金額の読み取り
"""
from __future__ import annotations

import io
import re
import unicodedata

import pdfplumber

CIRCLED = "①②③④⑤⑥⑦⑧"


NUM_RE = re.compile(r"^[△▲\-－]?(\d{1,3}(,\d{3})+|\d+)$")


TOTAL_WORDS = ("小計", "仮計", "合計", "差引計", "総計", "差引合計額", "計")


ERA = {"令和": 2018, "R": 2018, "平成": 1988, "H": 1988}


def _nfkc(s: str) -> str:
    return unicodedata.normalize("NFKC", s or "")


def parse_amount(s: str) -> float | None:
    t = (s or "").strip().replace("，", ",")
    if not NUM_RE.match(t):
        return None
    neg = t[0] in "△▲-－"
    v = float(re.sub(r"[^\d]", "", t))
    return -v if neg else v


def parse_era_date(s: str) -> str | None:
    """「令和2・4・1」「R2.4.1」「2020/4/1」「令和元年4月1日」→ 2020-04-01"""
    t = _nfkc(s).replace("元", "1")
    m = re.search(r"(\d{4})[./\-年・](\d{1,2})[./\-月・](\d{1,2})", t)
    if m:
        return f"{int(m[1]):04d}-{int(m[2]):02d}-{int(m[3]):02d}"
    m = re.search(r"(令和|平成|R|H)\s*(\d{1,2})[./\-年・](\d{1,2})[./\-月・](\d{1,2})", t)
    if m:
        return f"{ERA[m[1]] + int(m[2]):04d}-{int(m[3]):02d}-{int(m[4]):02d}"
    return None


def _lines(words: list[dict], tol: float = 3.0) -> list[list[dict]]:
    ws = sorted(words, key=lambda w: (round(w["top"]), w["x0"]))
    lines: list[list[dict]] = []
    for w in ws:
        if lines and abs(lines[-1][0]["top"] - w["top"]) <= tol:
            lines[-1].append(w)
        else:
            lines.append([w])
    return [sorted(l, key=lambda w: w["x0"]) for l in lines]


def _bbox(ws: list[dict]) -> list[float]:
    return [min(w["x0"] for w in ws), min(w["top"] for w in ws), max(w["x1"] for w in ws), max(w["bottom"] for w in ws)]


def page_words(pdf_bytes: bytes, page_no: int) -> dict:
    """ページの文字と座標。page_no は1から。範囲外は ValueError（0 で最後のページを返したりしない）"""
    with pdfplumber.open(io.BytesIO(pdf_bytes)) as pdf:
        if page_no < 1 or page_no > len(pdf.pages):
            raise ValueError(f"ページ {page_no} はありません（全 {len(pdf.pages)} ページ）")
        pg = pdf.pages[page_no - 1]
        ws = pg.extract_words(keep_blank_chars=False, use_text_flow=False)
        return {"width": float(pg.width), "height": float(pg.height), "pages": len(pdf.pages),
                "words": [{"text": w["text"], "bbox": [w["x0"], w["top"], w["x1"], w["bottom"]],
                           "amount": parse_amount(w["text"])} for w in ws]}


def _columns(lines: list[list[dict]]) -> list[dict]:
    """見出しの丸数字（①②…）の位置から列を決める。最初に現れた並びを使う"""
    for ln in lines:
        marks = [w for w in ln if w["text"].strip() in CIRCLED]
        if len(marks) == 1 and marks[0]["text"].strip() == "①":
            m = marks[0]
            x = (m["x0"] + m["x1"]) / 2
            return [{"no": 1, "x": x, "top": m["top"], "left": x - 70, "right": x + 70}]
        if len(marks) >= 2:
            cols = [{"no": CIRCLED.index(w["text"].strip()) + 1, "x": (w["x0"] + w["x1"]) / 2, "top": w["top"]} for w in marks]
            for k, c in enumerate(cols):
                c["left"] = (cols[k - 1]["x"] + c["x"]) / 2 if k else c["x"] - (cols[1]["x"] - cols[0]["x"]) / 2
                c["right"] = (c["x"] + cols[k + 1]["x"]) / 2 if k + 1 < len(cols) else c["x"] + (c["x"] - cols[k - 1]["x"]) / 2
            return cols
    return []


def _rows(lines, cols, start_top: float) -> list[dict]:
    """各行を（見出し, 列ごとの金額）に分ける"""
    if not cols:
        return []
    left_edge = cols[0]["left"]
    out = []
    for ln in lines:
        if ln[0]["top"] <= start_top + 2:
            continue
        label_ws = [w for w in ln if w["x1"] <= left_edge + 1]
        amounts = {}
        for w in ln:
            if w in label_ws:
                continue
            v = parse_amount(w["text"])
            if v is None:
                continue
            cx = (w["x0"] + w["x1"]) / 2
            for c in cols:
                if c["left"] <= cx < c["right"]:
                    amounts[c["no"]] = {"value": v, "text": w["text"], "bbox": [w["x0"], w["top"], w["x1"], w["bottom"]]}
        # 見出し側の「行番号」（カンマなしの小さい数）は見出しから外す
        lbl_words = [w for w in label_ws if not (re.fullmatch(r"\d{1,2}", w["text"]) and w is label_ws[-1])]
        label = "".join(w["text"] for w in lbl_words)
        if not label and not amounts:
            continue
        out.append({"label": label, "label_n": _nfkc(label), "amounts": amounts, "bbox": _bbox(ln),
                    "label_bbox": _bbox(lbl_words) if lbl_words else None, "top": ln[0]["top"]})
    return out


def _val(row: dict, page: int, form: str, col: int, field: str, label: str | None = None) -> dict | None:
    a = row["amounts"].get(col)
    if not a:
        return None
    return {"field": field, "label": label or row["label"], "value": a["value"], "text": a["text"],
            "src": {"type": "pdf", "form": form, "page": page, "bbox": a["bbox"], "row_bbox": row["bbox"],
                    "row_label": row["label"], "column": CIRCLED[col - 1], "text": a["text"]}}


def _is_total(label: str) -> bool:
    s = re.sub(r"\s", "", label)
    return any(s.startswith(t) or s == t for t in TOTAL_WORDS)



AUTH_RE = re.compile(r"([^\s　殿]{1,12}?(?:都|道|府|県)知事|[^\s　殿]{1,12}?(?:市|町|村|区)長)")


def detect_form(text: str, forms: list[tuple]) -> tuple[str, str] | None:
    """forms：[(キー, 名前, [表題の文字列 または （すべて含むべき文字列のタプル）]), ...]。最初に合ったもの"""
    t = re.sub(r"\s", "", text)
    for key, name, titles in forms:
        if any((all(x in t for x in tt) if isinstance(tt, tuple) else tt in t) for tt in titles):
            return key, name
    return None


def read_pages(pdf_bytes: bytes):
    """ページごとに（ページ番号, 全文, 行のリスト）を返す"""
    with pdfplumber.open(io.BytesIO(pdf_bytes)) as pdf:
        for pno, pg in enumerate(pdf.pages, start=1):
            text = pg.extract_text() or ""
            words = pg.extract_words(keep_blank_chars=False, use_text_flow=False)
            yield pno, text, _lines(words)

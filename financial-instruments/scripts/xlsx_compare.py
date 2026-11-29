"""2つの Excel（.xlsx）をセルごとに比べる（PC版と単一HTML版の出力の照合に使う）

比べること：シートの並び、全セルの値（数式は式の文字）と種類（数式・文字・数値・日付）・表示形式・太字・文字の大きさ・文字の色・塗り・折り返し・配置、
列幅、行の高さ、見出しの固定、フィルター、入力規則（▼の選択肢）。違いを文の一覧で返す（空なら同じ）。
"""
from __future__ import annotations

import io
import math

from openpyxl import load_workbook


def _color(c):
    return None if c is None or c.rgb is None or not isinstance(c.rgb, str) else c.rgb


def _cell_info(c) -> tuple:
    v = c.value
    f, fl, al = c.font, c.fill, c.alignment
    # data_type（f：数式、s：文字、n：数値、d：日付、e：エラー値）も比べる。数式が文字になっても見逃さないように
    return (v, c.data_type if v is not None else None, c.number_format, bool(f.b), f.sz, _color(f.color), fl.fill_type,
            _color(fl.fgColor) if fl.fill_type else None, bool(al.wrap_text), al.horizontal, al.vertical)


def _same_value(a, b) -> bool:
    if isinstance(a, (int, float)) and isinstance(b, (int, float)) and not isinstance(a, bool) and not isinstance(b, bool):
        return math.isclose(a, b, rel_tol=1e-12, abs_tol=1e-9)
    return a == b


def compare_books(py: bytes, js: bytes) -> list[str]:
    a, b = load_workbook(io.BytesIO(py)), load_workbook(io.BytesIO(js))
    errs = []
    if a.sheetnames != b.sheetnames:
        return [f"シートの並びが違う：PC版 {a.sheetnames} ／ 単一HTML版 {b.sheetnames}"]
    for name in a.sheetnames:
        wa, wb = a[name], b[name]
        coords = sorted(set(wa._cells) | set(wb._cells))
        for rc in coords:   # 片方にしかないセルは、既定の書式の空のセルと比べる
            ia = _cell_info(wa._cells[rc] if rc in wa._cells else wa.cell(*rc))
            ib = _cell_info(wb._cells[rc] if rc in wb._cells else wb.cell(*rc))
            if not _same_value(ia[0], ib[0]) or ia[1:] != ib[1:]:
                errs.append(f"{name}!R{rc[0]}C{rc[1]}：PC版 {ia} ／ 単一HTML版 {ib}")
        for k in set(wa.column_dimensions) | set(wb.column_dimensions):
            if wa.column_dimensions[k].width != wb.column_dimensions[k].width:
                errs.append(f"{name} 列{k} の幅：{wa.column_dimensions[k].width} ／ {wb.column_dimensions[k].width}")
        for k in set(wa.row_dimensions) | set(wb.row_dimensions):
            if wa.row_dimensions[k].height != wb.row_dimensions[k].height:
                errs.append(f"{name} 行{k} の高さ：{wa.row_dimensions[k].height} ／ {wb.row_dimensions[k].height}")
        if wa.freeze_panes != wb.freeze_panes:
            errs.append(f"{name} 見出しの固定：{wa.freeze_panes} ／ {wb.freeze_panes}")
        if wa.auto_filter.ref != wb.auto_filter.ref:
            errs.append(f"{name} フィルター：{wa.auto_filter.ref} ／ {wb.auto_filter.ref}")
        dv = lambda ws: sorted((str(v.sqref), v.type, v.formula1, bool(v.allow_blank)) for v in ws.data_validations.dataValidation)  # noqa: E731
        if dv(wa) != dv(wb):
            errs.append(f"{name} 入力規則：{dv(wa)} ／ {dv(wb)}")
    return errs

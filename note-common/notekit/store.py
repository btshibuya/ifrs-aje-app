"""保存（SQLite）：会社・会社×年度・原資料・変更履歴。

注記アプリ共通。グループ設定の既定値はアプリから default_group で渡す。
元資料（PDF・Excel）はハッシュ値（SHA-256）の名前で保存し、取込み後の書換えがないか確かめられる"""
from __future__ import annotations

import hashlib
import json
import os
import sqlite3
import threading
from datetime import datetime
from pathlib import Path

from typing import Callable

SCHEMA = """
create table if not exists kv (key text primary key, json text not null);
create table if not exists cy (code text, year text, json text not null, updated_at text, primary key (code, year));
create table if not exists docs (
  id integer primary key autoincrement, code text, year text, filename text, sha256 text, size integer,
  kind text, uploaded_at text, extraction text
);
create table if not exists audit (
  id integer primary key autoincrement, at text, who text, target text, action text, before text, after text
);
"""


class Store:
    def __init__(self, data_dir: str | os.PathLike, default_group: Callable[[], dict] | None = None,
                 db_name: str = "notekit.db") -> None:
        self.default_group = default_group or dict
        self.dir = Path(data_dir)
        (self.dir / "files").mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.db = sqlite3.connect(self.dir / db_name, check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.executescript(SCHEMA)

    # ---- 共通 --------------------------------------------------------------
    def _now(self) -> str:
        return datetime.now().isoformat(timespec="seconds")

    def log(self, target: str, action: str, before, after, who: str = "") -> None:
        self.db.execute("insert into audit (at, who, target, action, before, after) values (?,?,?,?,?,?)",
                        (self._now(), who, target, action,
                         json.dumps(before, ensure_ascii=False) if before is not None else None,
                         json.dumps(after, ensure_ascii=False) if after is not None else None))

    def get_kv(self, key: str, default=None):
        r = self.db.execute("select json from kv where key=?", (key,)).fetchone()
        return json.loads(r[0]) if r else default

    def set_kv(self, key: str, value, who: str = "") -> None:
        with self.lock:
            before = self.get_kv(key)
            self.db.execute("insert or replace into kv (key, json) values (?, ?)", (key, json.dumps(value, ensure_ascii=False)))
            self.log(key, "update", before, value, who)
            self.db.commit()

    # ---- グループ・会社 ------------------------------------------------------
    def group(self) -> dict:
        return {**self.default_group(), **(self.get_kv("group") or {})}

    def companies(self) -> list[dict]:
        return self.get_kv("companies", [])

    # ---- 会社×年度 ---------------------------------------------------------
    def get_cy(self, code: str, year: str) -> dict | None:
        r = self.db.execute("select json from cy where code=? and year=?", (code, year)).fetchone()
        return json.loads(r[0]) if r else None

    def set_cy(self, code: str, year: str, data: dict, who: str = "", action: str = "update") -> None:
        with self.lock:
            before = self.get_cy(code, year)
            self.db.execute("insert or replace into cy (code, year, json, updated_at) values (?,?,?,?)",
                            (code, year, json.dumps(data, ensure_ascii=False), self._now()))
            self.log(f"cy:{code}:{year}", action, before, data, who)
            self.db.commit()

    def delete_cy(self, code: str) -> None:
        with self.lock:
            self.db.execute("delete from cy where code=?", (code,))
            self.db.commit()

    def all_cy(self) -> dict:
        out: dict = {}
        for r in self.db.execute("select code, year, json from cy"):
            out.setdefault(r["code"], {})[r["year"]] = json.loads(r["json"])
        return out

    def state(self) -> dict:
        """計算に渡す全データ（アプリで項目を足すときは継承して上書きする）"""
        return {"group": self.group(), "companies": self.companies(), "cy": self.all_cy()}

    # ---- 元資料 -------------------------------------------------------------
    def add_doc(self, code: str, year: str, filename: str, data: bytes, kind: str, extraction: dict | None) -> int:
        sha = hashlib.sha256(data).hexdigest()
        (self.dir / "files" / sha).write_bytes(data)
        with self.lock:
            cur = self.db.execute(
                "insert into docs (code, year, filename, sha256, size, kind, uploaded_at, extraction) values (?,?,?,?,?,?,?,?)",
                (code, year, filename, sha, len(data), kind, self._now(), json.dumps(extraction, ensure_ascii=False) if extraction else None))
            self.log(f"doc:{cur.lastrowid}", "upload", None, {"code": code, "year": year, "filename": filename, "sha256": sha})
            self.db.commit()
            return int(cur.lastrowid)

    def doc(self, doc_id: int) -> dict | None:
        r = self.db.execute("select * from docs where id=?", (doc_id,)).fetchone()
        if not r:
            return None
        d = dict(r)
        d["extraction"] = json.loads(d["extraction"]) if d["extraction"] else None
        return d

    def doc_bytes(self, doc_id: int) -> bytes:
        d = self.doc(doc_id)
        return (self.dir / "files" / d["sha256"]).read_bytes()

    def verify_doc(self, doc_id: int) -> dict:
        d = self.doc(doc_id)
        p = self.dir / "files" / d["sha256"]
        actual = hashlib.sha256(p.read_bytes()).hexdigest() if p.exists() else None
        return {"stored": d["sha256"], "actual": actual, "ok": actual == d["sha256"]}

    def remap_doc_years(self, mapping: dict, arch_keys: dict | None = None) -> None:
        """年度の繰越で、取り込んだ資料の年度を付け替える（"arch" は会社ごとの arch:<期末日>）"""
        with self.lock:
            for r in list(self.db.execute("select id, code, year from docs")):
                ny = mapping.get(r["year"])
                if not ny:
                    continue
                if ny == "arch":
                    ny = (arch_keys or {}).get(r["code"], "arch:old")
                self.db.execute("update docs set year=? where id=?", (ny, r["id"]))
            self.db.commit()

    def cy_years(self, code: str) -> list[str]:
        return sorted(r[0] for r in self.db.execute("select year from cy where code=?", (code,)))

    def docs(self, code: str | None = None) -> list[dict]:
        q = "select id, code, year, filename, sha256, size, kind, uploaded_at from docs"
        args: tuple = ()
        if code:
            q += " where code=?"
            args = (code,)
        return [dict(r) for r in self.db.execute(q + " order by id", args)]

    def audit(self, target_prefix: str | None = None, limit: int = 200) -> list[dict]:
        q = "select id, at, who, target, action, before, after from audit"
        args: tuple = ()
        if target_prefix:
            q += " where target like ?"
            args = (target_prefix + "%",)
        rows = [dict(r) for r in self.db.execute(q + " order by id desc limit ?", args + (limit,))]
        return rows

    def reset(self) -> None:
        with self.lock:
            for t in ("kv", "cy", "docs", "audit"):
                self.db.execute(f"delete from {t}")
            self.db.commit()

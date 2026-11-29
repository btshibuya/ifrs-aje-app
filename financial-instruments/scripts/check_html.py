"""単一HTML版（配布/連結金融商品注記ツール.html）をブラウザで開いて確かめる（検証用スクリプト）

使い方： python scripts/check_html.py [スクリーンショットの保存先フォルダ]
  ダブルクリックで開いたときと同じく file:// で開く。ブラウザはパソコンの Edge（なければ Chrome）を Playwright で動かす
  （準備：pip install playwright。ブラウザのダウンロードは不要）。
確かめること
  1. 初めて開いたときは空で、「デモデータを入れる」でデモが入る
  2. PC（1440×900）と iPhone（390×844）の幅で全画面を開き、JS エラーなし・横はみ出しなし
  3. Excel出力（数式つき）・収集パッケージの出力・一括出力（ZIP）・原本のダウンロードができ、
     Excel出力と収集パッケージは PC版（Python）の出力とセルごとに同じ、原本はハッシュ値（SHA-256）が取込み時と同じ
  4. 記入済みの収集パッケージ（samples/）を取り込める
  5. ページを読み込み直してもデータが残る（ブラウザの IndexedDB に保存）
  6. バックアップを書き出し → すべて消す → 読み込む で元に戻る（計算結果が同じ）
  7. 同じファイルを2つのタブで開いて両方で保存すると、後の保存は止まり、お知らせが出る（データは消えない）。
     止まった後に同じ画面のままもう一度保存しても、もう一方のタブの変更を消さない
  8. ブラウザに保存できなくなったとき（空き容量の不足を模擬）、赤いお知らせが出て、バックアップは書き出せる
"""
from __future__ import annotations

import hashlib
import json
import sys
import tempfile
import zipfile
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "scripts"))
import build_web  # noqa: E402
from xlsx_compare import compare_books  # noqa: E402

from finnote import demo  # noqa: E402
from finnote.calc import compute_all  # noqa: E402
from finnote.excel_export import export_xlsx  # noqa: E402
from finnote.models import new_cy  # noqa: E402
from finnote.package import export_package  # noqa: E402
from finnote.store import Store  # noqa: E402

HTML = build_web.DIST / build_web.STANDALONE_NAME
URL = HTML.resolve().as_uri()
CONSOL = ["#/", "#/elim", "#/notes", "#/sched", "#/supp", "#/checks", "#/settings", "#/audit"]
TABS = ["basic", "tb", "sec", "recv", "debt", "deriv", "dcf", "loans", "result"]
PROBLEMS: list[str] = []
CHECKED: list[str] = []


def ok(cond: bool, what: str) -> None:
    (CHECKED if cond else PROBLEMS).append(what)
    print(("  OK  " if cond else "  NG  ") + what)


def launch(p):
    for ch in ("msedge", "chrome"):
        try:
            return p.chromium.launch(channel=ch)
        except Exception:  # noqa: BLE001
            continue
    return p.chromium.launch()


def watch(page, label: str) -> list[str]:
    errs: list[str] = []
    page.on("pageerror", lambda e: errs.append(f"{label} JSエラー：{e}"))
    page.on("console", lambda m: errs.append(f"{label} コンソール：{m.text}") if m.type == "error" else None)
    return errs


def go(page, hash_: str) -> None:
    page.evaluate("(h) => { const a = document.createElement('a'); a.href = h; document.body.append(a); a.click(); a.remove() }", hash_)
    page.wait_for_timeout(250)
    page.wait_for_function("() => !document.querySelector('#main')?.textContent.includes('読み込んでいます')")


def confirm(page, ok_text: str) -> None:
    page.locator(".ask .ask-btns button", has_text=ok_text).click()
    page.wait_for_timeout(300)


def overflow(page) -> int:
    return page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")


def download(page, click) -> tuple[str, bytes]:
    with page.expect_download() as d:
        click()
    dl = d.value
    path = dl.path()
    return dl.suggested_filename, Path(path).read_bytes()


def api(page, method: str, url: str):
    return page.evaluate("([m, u]) => window.FINNOTE_API(m, u)", [method, url])


def demo_state() -> dict:
    tmp = Path(tempfile.mkdtemp())
    s = Store(tmp / "d")
    demo.load(s)
    st = s.state()
    s.db.close()
    return st


def open_fresh(browser, **ctx_opts):
    ctx = browser.new_context(accept_downloads=True, **ctx_opts)
    page = ctx.new_page()
    page.goto(URL)
    page.wait_for_selector("#sidebar .nav-tree, #main .alert")
    return ctx, page


def load_demo(page) -> None:
    go(page, "#/")
    page.locator("button", has_text="デモデータを入れる").first.click()
    confirm(page, "デモデータを入れる")
    page.wait_for_function("() => document.querySelector('#main')?.textContent.includes('P01')")


def all_routes(page, codes: list[str]) -> list[str]:
    routes = list(CONSOL)
    for c in codes:
        for y in ("prior", "cur"):
            routes += [f"#/co/{c}/{t}?y={y}" for t in TABS]
    return routes


def main(shots: Path | None) -> int:
    if shots:
        shots.mkdir(parents=True, exist_ok=True)
    st = demo_state()
    codes = [c["code"] for c in st["companies"]]
    with sync_playwright() as p:
        browser = launch(p)
        print(f"ブラウザ：{browser.version}　ファイル：{HTML}")
        ctx, page = open_fresh(browser, viewport={"width": 1440, "height": 900})
        errs = watch(page, "PC")
        # 1) 初めては空 → デモ
        ok("会社がありません" in page.inner_text("#main"), "初めて開いたときは空（PC版と同じ）")
        ok("単一HTML版" in page.inner_text(".web-note"), "単一HTML版のお知らせ（データの保存先とバックアップ）が出る")
        load_demo(page)
        ok(len(api(page, "GET", "/api/state")["companies"]) == 3, "「デモデータを入れる」で架空の3社が入る")
        # 2) PC の全画面
        bad = []
        for r in all_routes(page, codes):
            go(page, r)
            if overflow(page) > 1:
                bad.append(f"{r}（{overflow(page)}px）")
            if "エラー：" in page.inner_text("#main"):
                bad.append(f"{r}（エラーの表示）")
        ok(not bad, f"PC の全画面（{len(all_routes(page, codes))}画面）で横はみ出し・エラーの表示なし {bad[:5]}")
        if shots:
            for name, r in [("01_連結_会社別の状況", "#/"), ("02_連結注記", "#/notes"), ("04_返済回収予定", "#/sched"), ("05_付属明細表", "#/supp"),
                            ("06_連結消去", "#/elim"), ("07_確認事項", "#/checks"), ("08_単体_基本情報_S02", "#/co/S02/basic?y=cur"),
                            ("09_単体_債務借入金", "#/co/S02/debt?y=cur"), ("10_借入金貸付金の明細", "#/co/P01/loans?y=cur"),
                            ("12_割引計算", "#/co/S02/dcf?y=cur"), ("13_設定", "#/settings"), ("16_変更履歴", "#/audit")]:
                go(page, r)
                page.screenshot(path=str(shots / f"{name}.png"))
            go(page, "#/notes")
            page.locator("td.vcell").nth(2).click()
            page.wait_for_selector("#panel.open")
            page.screenshot(path=str(shots / "03_計算の確認欄.png"))
        go(page, "#/notes")
        page.locator("td.vcell").nth(2).click()
        page.wait_for_selector("#panel.open")
        ok("計算の確認" in page.inner_text("#panel") or len(page.inner_text("#panel")) > 50, "注記の数値を押すと計算の確認欄が開く")
        go(page, "#/sched")
        ok("不一致" not in page.inner_text("#main"), "返済・回収予定：注記の金額との照合が「一致」")
        go(page, "#/supp")
        ok("不一致" not in page.inner_text("#main"), "付属明細表：貸借対照表との照合が「一致」")

        # 3) ダウンロード
        go(page, "#/notes")
        name, data = download(page, lambda: page.locator("button", has_text="Excelに出力（数式つき）").click())
        diff = compare_books(export_xlsx(st, compute_all(st)), data)
        ok(name == "連結金融商品注記.xlsx" and not diff, f"Excel出力（数式つき）：{name}・PC版の出力とセルごとに同じ {diff[:3]}")
        go(page, "#/co/S01/basic?y=cur")
        name, data = download(page, lambda: page.locator("button", has_text="出力（今の入力内容）").click())
        co = next(c for c in st["companies"] if c["code"] == "S01")
        diff = compare_books(export_package(co, "cur", st["cy"]["S01"]["cur"], st["group"], codes), data)
        ok(name == "収集パッケージ_S01_当期.xlsx" and not diff, f"収集パッケージの出力：{name}・PC版の出力とセルごとに同じ {diff[:3]}")
        name, data = download(page, lambda: page.locator("button", has_text="出力（行だけ・金額は空欄）").click())
        cy = st["cy"]["S01"]["cur"]
        blank = {**new_cy(cy.get("fy_end"), cy.get("currency") or co.get("currency", "JPY")), "dr": cy.get("dr") or {},
                 "items": [{**it, "book": None, "fv": None, "redemption": None, "cf": []} for it in cy.get("items") or []]}
        diff = compare_books(export_package(co, "cur", blank, st["group"], codes), data)
        ok(name == "収集パッケージ_S01_当期.xlsx" and not diff, f"収集パッケージの出力（行だけ・金額は空欄）：PC版の出力とセルごとに同じ {diff[:3]}")
        docs = api(page, "GET", "/api/docs")
        mine = [x for x in docs if x["code"] == "S01" and x["year"] == "cur"]
        name, data = download(page, lambda: page.locator("table button", has_text="原本").first.click())
        newest = max(mine, key=lambda x: x["id"])
        ok(name == newest["filename"] and hashlib.sha256(data).hexdigest() == newest["sha256"], f"原本のダウンロード：{name}・ハッシュ値が取込み時と同じ")
        go(page, "#/")
        name, data = download(page, lambda: page.locator("button", has_text="子会社の収集パッケージを一括出力").click())
        zp = Path(tempfile.mkdtemp()) / "p.zip"
        zp.write_bytes(data)
        with zipfile.ZipFile(zp) as z:
            names = z.namelist()
            okzip = z.testzip() is None
        ok(name == "収集パッケージ_当期.zip" and okzip and len(names) == 2 and all(n.startswith("収集パッケージ_S0") for n in names),
           f"子会社の収集パッケージの一括出力（ZIP）：{names}")

        # 4) 記入済みの収集パッケージの取込み
        sample = ROOT / "samples" / "収集パッケージ_S01_当期（記入済み）.xlsx"
        go(page, "#/co/S01/basic?y=cur")
        page.locator("input[type=file][accept='.xlsx']").set_input_files(str(sample))
        page.wait_for_selector(".modal .alert")
        body = page.inner_text(".modal")
        page.locator(".modal button", has_text="反映する").click()
        page.wait_for_timeout(500)
        if page.locator(".ask").count():
            confirm(page, "反映する")
        page.wait_for_timeout(500)
        ok("エラーはありません" in body and page.locator(".modal").count() == 0, "記入済みの収集パッケージ（samples/）を取り込んで反映できる")

        # 5) 読み込み直してもデータが残る
        before = api(page, "GET", "/api/calc")["notes"]
        page.reload()
        page.wait_for_selector("#sidebar .nav-tree")
        after = api(page, "GET", "/api/calc")["notes"]
        ok(before == after and len(api(page, "GET", "/api/state")["companies"]) == 3, "ページを読み込み直してもデータが残る（IndexedDB）")

        # 6) バックアップ → すべて消す → 読み込む
        st_before = api(page, "GET", "/api/state")
        audit_before = len(api(page, "GET", "/api/audit?limit=5000"))
        go(page, "#/settings")
        ok(page.locator("h2", has_text="データの保存（バックアップ）").count() == 1, "設定に「データの保存（バックアップ）」がある")
        name, data = download(page, lambda: page.locator("#main button", has_text="バックアップを書き出す").click())
        bk = json.loads(data.decode("utf-8"))
        ok(name.startswith("金融商品注記_バックアップ_") and name.endswith(".json") and bk["format"] == "FINNOTE-BACKUP-1" and len(bk["db"]["companies"]) == 3,
           f"バックアップの書き出し：{name}")
        bpath = Path(tempfile.mkdtemp()) / name
        bpath.write_bytes(data)
        go(page, "#/")
        page.locator("button", has_text="すべて消す").click()
        confirm(page, "すべて消す")
        ok(len(api(page, "GET", "/api/state")["companies"]) == 0, "すべて消す")
        go(page, "#/settings")
        page.locator("input[type=file][accept^='.json']").set_input_files(str(bpath))
        page.wait_for_selector(".ask")
        msg = page.inner_text(".ask")
        confirm(page, "読み込む")
        page.wait_for_timeout(500)
        restored = api(page, "GET", "/api/calc")["notes"]
        st_after = api(page, "GET", "/api/state")
        audit_after = len(api(page, "GET", "/api/audit?limit=5000"))
        ok("P01" in msg and restored == before and st_after["docs"] == st_before["docs"] and st_after["companies"] == st_before["companies"]
           and audit_after >= audit_before + 1,
           f"バックアップを読み込むと元に戻る（計算結果・取り込んだ原本 {len(st_after['docs'])}件・変更履歴 {audit_before}→{audit_after}件）")

        # 7) 2つのタブ
        page2 = ctx.new_page()
        errs2 = watch(page2, "タブ2")
        page2.goto(URL)
        page2.wait_for_selector("#sidebar .nav-tree")
        go(page, "#/settings")
        page.locator(".form-grid input").first.fill("タブ1で保存したグループ")
        page.locator(".form-grid input").first.dispatch_event("change")
        page.locator("button", has_text="保存して再計算").first.click()
        page.wait_for_timeout(600)
        go(page2, "#/settings")
        page2.locator(".form-grid input").first.fill("タブ2で保存したグループ")
        page2.locator(".form-grid input").first.dispatch_event("change")
        page2.locator("button", has_text="保存して再計算").first.click()
        page2.wait_for_timeout(800)
        shown = page2.inner_text("body")
        reload_btn = page2.locator("#storageProblem button", has_text="ページを読み込み直す").count()
        for _ in range(2):   # 止まった後、同じ画面のまま何度保存しても、タブ1の変更を消さない
            if page2.locator(".ask").count():
                confirm(page2, "OK")
            page2.locator("button", has_text="保存して再計算").first.click()
            page2.wait_for_timeout(600)
        page.reload()
        page.wait_for_selector("#sidebar .nav-tree")
        name_now = api(page, "GET", "/api/state")["group"]["name"]
        ok("別のタブ" in shown and reload_btn == 1 and name_now == "タブ1で保存したグループ",
           f"2つのタブで保存すると、後の保存は止まり「読み込み直す」のお知らせが出る。続けて保存しても上書きしない（残った値：{name_now}）")
        page2.close()

        # 8) 保存できなくなったとき（空き容量の不足を模擬）でも、バックアップは書き出せる
        page.evaluate("() => { IDBObjectStore.prototype.put = function () { throw new DOMException('模擬：空き容量の不足', 'QuotaExceededError') } }")
        go(page, "#/settings")
        page.locator(".form-grid input").first.fill("保存できないときの変更")
        page.locator(".form-grid input").first.dispatch_event("change")
        page.locator("button", has_text="保存して再計算").first.click()
        page.wait_for_timeout(600)
        problem = page.inner_text("#storageProblem") if page.locator("#storageProblem").count() else ""
        if page.locator(".ask").count():
            confirm(page, "OK")
        name, data = download(page, lambda: page.locator("#main button", has_text="バックアップを書き出す").click())
        bk = json.loads(data.decode("utf-8"))
        ok("保存できませんでした" in problem and bk["db"]["group"]["name"] == "保存できないときの変更",
           "保存できなくなると赤いお知らせが出て、バックアップは（保存できなかった変更も含めて）書き出せる")
        ctx.close()
        ok(not errs, f"PC：JS のエラーなし {errs[:3]}")
        _ = errs2   # タブ2 は保存の失敗を意図して起こすため、エラーの表示は確かめない

        # 8) iPhone の幅
        ctx, ph = open_fresh(browser, viewport={"width": 390, "height": 844}, device_scale_factor=3, is_mobile=True, has_touch=True)
        errs = watch(ph, "iPhone")
        load_demo(ph)
        bad = []
        for r in all_routes(ph, codes):
            go(ph, r)
            if overflow(ph) > 1:
                bad.append(f"{r}（{overflow(ph)}px）")
        ok(not bad, f"iPhone の幅の全画面で横はみ出しなし {bad[:5]}")
        if shots:
            go(ph, "#/notes")
            ph.screenshot(path=str(shots / "14_iPhone_連結注記.png"))
            ph.locator("#menuBtn").click()
            ph.wait_for_timeout(300)
            ph.screenshot(path=str(shots / "15_iPhone_メニュー.png"))
        ok(not errs, f"iPhone：JS のエラーなし {errs[:3]}")
        ctx.close()
        browser.close()
    print(f"\n確かめたこと {len(CHECKED)}件・問題 {len(PROBLEMS)}件")
    for x in PROBLEMS:
        print("  問題：", x)
    return 1 if PROBLEMS else 0


if __name__ == "__main__":
    raise SystemExit(main(Path(sys.argv[1]) if len(sys.argv) > 1 else None))

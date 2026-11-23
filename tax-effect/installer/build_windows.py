"""Windows 用のインストーラー（Setup.exe）を作る。

Python 本体・必要な部品・ツールをまとめて1つの Setup.exe にする。
利用者のパソコンに Python を入れる必要はない。管理者の権限もいらない（利用者ごとに入れる）。

作る側に必要なもの：インターネット接続、Python 3.10 以上、NSIS（makensis。Linux なら apt install nsis、Windows なら nsis.sourceforge.io）
  python installer/build_windows.py
    → installer/dist/TaxEffectTool_Setup_<版>.exe

入るもの（%LOCALAPPDATA%\\Programs\\TaxEffectTool）：
  python\\      … Windows 用の Python（python-build-standalone）と部品
  app\\taxnote  … ツール本体、app\\notekit … 共通部品、app\\samples … デモの申告書PDF
データは %LOCALAPPDATA%\\TaxEffectTool\\data（入れ直し・削除しても残る）。
"""
from __future__ import annotations

import io
import shutil
import subprocess
import sys
import tarfile
import urllib.request
from pathlib import Path

VERSION = "1.0.0"
PY_URL = ("https://github.com/astral-sh/python-build-standalone/releases/download/20241016/"
          "cpython-3.12.7+20241016-x86_64-pc-windows-msvc-install_only_stripped.tar.gz")
PY_VER = "3.12"

HERE = Path(__file__).resolve().parent
TOOL = HERE.parent                      # tax-effect
COMMON = TOOL.parent / "note-common"
BUILD = HERE / "build"
DIST = HERE / "dist"
CACHE = HERE / "cache"
# 動かすのに必要な部品（試験用の pytest などは入れない）
RUNTIME_REQS = ["fastapi>=0.110", "uvicorn>=0.29", "python-multipart>=0.0.9", "pdfplumber>=0.11",
                "pypdfium2>=4.30", "Pillow>=10.0", "openpyxl>=3.1", "reportlab>=4.0", "httpx>=0.27"]


def step(msg: str) -> None:
    print("▶", msg, flush=True)


def fetch_python(dest: Path) -> None:
    CACHE.mkdir(exist_ok=True)
    tgz = CACHE / PY_URL.rsplit("/", 1)[-1]
    if not tgz.exists():
        step("Windows 用の Python をダウンロード")
        with urllib.request.urlopen(PY_URL) as r:
            tgz.write_bytes(r.read())
    step("Python を展開")
    with tarfile.open(tgz) as t:
        t.extractall(dest, filter="data")   # → dest/python/python.exe など
    assert (dest / "python" / "pythonw.exe").exists(), "pythonw.exe が見つかりません"


def install_packages(site: Path) -> None:
    step("必要な部品（Windows 用）を入れる")
    subprocess.run([sys.executable, "-m", "pip", "install", "--quiet", "--disable-pip-version-check",
                    "--target", str(site), "--platform", "win_amd64", "--python-version", PY_VER,
                    "--implementation", "cp", "--only-binary=:all:", "--upgrade", *RUNTIME_REQS], check=True)
    for p in site.rglob("__pycache__"):
        shutil.rmtree(p, ignore_errors=True)


def copy_app(app: Path) -> None:
    step("ツール本体と共通部品をコピー")
    ign = shutil.ignore_patterns("__pycache__", "*.pyc", "*.db", "tests")
    shutil.copytree(TOOL / "taxnote", app / "taxnote", ignore=ign)
    shutil.copytree(COMMON / "notekit", app / "notekit", ignore=ign)
    shutil.copytree(TOOL / "samples", app / "samples", ignore=ign)


def make_icon(path: Path) -> None:
    from PIL import Image
    logo = Image.open(COMMON / "notekit" / "static" / "bt-logo.png").convert("RGBA")
    mark = logo.crop((0, 0, 186, logo.height))           # ロゴの左のマーク
    side = max(mark.size) + 16
    sq = Image.new("RGBA", (side, side), (255, 255, 255, 0))
    sq.paste(mark, ((side - mark.width) // 2, (side - mark.height) // 2), mark)
    sq.save(path, sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])


NSI = r'''Unicode true
!include "MUI2.nsh"
!define APP "TaxEffectTool"
!define NAME "連結税効果注記ツール"
!define VER "@VER@"
Name "${NAME}"
OutFile "@OUT@"
InstallDir "$LOCALAPPDATA\Programs\${APP}"
RequestExecutionLevel user
SetCompressor /SOLID lzma
BrandingText "株式会社ビジネストラスト"
VIProductVersion "@VER@.0"
VIAddVersionKey /LANG=1041 "ProductName" "${NAME}"
VIAddVersionKey /LANG=1041 "FileDescription" "${NAME} セットアップ"
VIAddVersionKey /LANG=1041 "FileVersion" "${VER}"
VIAddVersionKey /LANG=1041 "CompanyName" "株式会社ビジネストラスト"
VIAddVersionKey /LANG=1041 "LegalCopyright" "株式会社ビジネストラスト"
!define MUI_ICON "app.ico"
!define MUI_UNICON "app.ico"
!define MUI_WELCOMEPAGE_TITLE "${NAME} のセットアップ"
!define MUI_WELCOMEPAGE_TEXT "このパソコンに ${NAME}（版 ${VER}）を入れます。$\r$\n$\r$\n管理者の権限は不要です。入力したデータは、入れ直しや削除をしても残ります。$\r$\n$\r$\nツールを起動中の場合は、画面を閉じてから「次へ」を押してください。"
!define MUI_FINISHPAGE_RUN "$INSTDIR\python\pythonw.exe"
!define MUI_FINISHPAGE_RUN_PARAMETERS "-m taxnote.desktop"
!define MUI_FINISHPAGE_RUN_TEXT "${NAME} を起動する"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Japanese"

Section "install"
  ; 起動中なら閉じてもらう（ファイルを置き換えられないため）
  RMDir /r "$INSTDIR\python"
  RMDir /r "$INSTDIR\app"
  SetOutPath "$INSTDIR"
  File /r "payload\*"
  File "app.ico"
  ; 起動するときの作業フォルダ（app）：python -m taxnote.desktop がここからツールを読む
  SetOutPath "$INSTDIR\app"
  CreateShortCut "$SMPROGRAMS\${NAME}.lnk" "$INSTDIR\python\pythonw.exe" "-m taxnote.desktop" "$INSTDIR\app.ico" 0
  CreateShortCut "$DESKTOP\${NAME}.lnk" "$INSTDIR\python\pythonw.exe" "-m taxnote.desktop" "$INSTDIR\app.ico" 0
  WriteUninstaller "$INSTDIR\uninstall.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP}" "DisplayName" "${NAME}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP}" "DisplayVersion" "${VER}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP}" "Publisher" "株式会社ビジネストラスト"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP}" "DisplayIcon" "$INSTDIR\app.ico"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP}" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  Delete "$SMPROGRAMS\${NAME}.lnk"
  Delete "$DESKTOP\${NAME}.lnk"
  RMDir /r "$INSTDIR\python"
  RMDir /r "$INSTDIR\app"
  Delete "$INSTDIR\app.ico"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP}"
  ; データ（%LOCALAPPDATA%\TaxEffectTool\data）は消さない
SectionEnd
'''


def main() -> None:
    if not shutil.which("makensis"):
        sys.exit("makensis（NSIS）が見つかりません。Linux：apt install nsis／Windows：https://nsis.sourceforge.io からインストールしてください")
    if BUILD.exists():
        shutil.rmtree(BUILD)
    payload = BUILD / "payload"
    payload.mkdir(parents=True)
    fetch_python(payload)
    install_packages(payload / "python" / "Lib" / "site-packages")
    copy_app(payload / "app")
    # python\Lib\site-packages から見て ..\..\..\app をいつも読み込み先にする（起動するフォルダに関係なく動く）
    (payload / "python" / "Lib" / "site-packages" / "taxnote_app.pth").write_text("../../../app\n", encoding="utf-8")
    make_icon(BUILD / "app.ico")
    DIST.mkdir(exist_ok=True)
    out = DIST / f"TaxEffectTool_Setup_{VERSION}.exe"
    (BUILD / "installer.nsi").write_text(NSI.replace("@VER@", VERSION).replace("@OUT@", str(out)), encoding="utf-8-sig")
    step("インストーラーを作る（makensis）")
    subprocess.run(["makensis", "-V2", "-INPUTCHARSET", "UTF8", str(BUILD / "installer.nsi")], check=True)
    print(f"できました：{out}（{out.stat().st_size / 1e6:.1f}MB）")


if __name__ == "__main__":
    main()

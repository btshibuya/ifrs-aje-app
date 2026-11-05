@echo off
rem ============================================================
rem  連結税効果注記ツールを起動します（Windows 用）
rem  このファイルをダブルクリックしてください。
rem  終了するときは、この黒い画面を閉じてください。
rem ============================================================
cd /d "%~dp0"

set PY=
where py >nul 2>nul && set PY=py
if "%PY%"=="" (
  where python >nul 2>nul && set PY=python
)
if "%PY%"=="" (
  echo.
  echo [エラー] Python が見つかりません。
  echo   1. https://www.python.org/downloads/ から Python をインストールしてください。
  echo   2. インストールの最初の画面で「Add python.exe to PATH」にチェックを入れてください。
  echo   3. インストール後、もう一度このファイルをダブルクリックしてください。
  echo.
  pause
  exit /b 1
)

if not exist ".venv\Scripts\python.exe" (
  echo 初回の準備をしています（数分かかります）...
  %PY% -m venv .venv
  if errorlevel 1 (
    echo [エラー] 準備に失敗しました。画面の内容を担当者に伝えてください。
    pause
    exit /b 1
  )
)

echo 必要な部品を確認しています...
".venv\Scripts\python.exe" -m pip install -q --disable-pip-version-check -r requirements.txt
if errorlevel 1 (
  echo.
  echo [エラー] 部品のダウンロードに失敗しました。
  echo   社内ネットワークの制限（プロキシ）が原因のことがあります。情報システムの担当者に確認してください。
  echo.
  pause
  exit /b 1
)

echo.
echo ============================================================
echo  起動しました。ブラウザで http://127.0.0.1:8000 が開きます。
echo  開かないときは、ブラウザのアドレス欄に上のアドレスを入れてください。
echo  使い終わったら、この黒い画面を閉じてください。
echo ============================================================
echo.
start "" cmd /c "timeout /t 4 >nul & start http://127.0.0.1:8000"
".venv\Scripts\python.exe" -m uvicorn taxnote.app:app --host 127.0.0.1 --port 8000
pause

@echo off
rem ============================================================
rem  FinNoteTool を起動します（Windows 用）。このファイルをダブルクリックしてください。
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

rem 部品の置き場所は短いパスにする（Windows のパスの長さの上限 260 文字を超えないように）
set VENV=%LOCALAPPDATA%\FinNoteTool\venv
set FINNOTE_DATA=%LOCALAPPDATA%\FinNoteTool\data
if not exist "%VENV%\Scripts\python.exe" (
  echo 初回の準備をしています（数分かかります）...
  %PY% -m venv "%VENV%"
  if errorlevel 1 (
    echo [エラー] 準備に失敗しました。画面の内容を担当者に伝えてください。
    pause
    exit /b 1
  )
)

echo 必要な部品を確認しています...
"%VENV%\Scripts\python.exe" -m pip install -q --no-cache-dir --disable-pip-version-check -r requirements.txt
if errorlevel 1 (
  echo.
  echo [エラー] 部品の準備に失敗しました。上に出ている英語のメッセージを担当者に伝えてください。
  echo   ・"ProxyError" "SSL" "Could not fetch" などが出ている：社内ネットワークの制限が原因です。
  echo   ・それ以外：もう一度ダブルクリックしてください。直らないときは %LOCALAPPDATA%\FinNoteTool を削除してから試してください。
  echo.
  pause
  exit /b 1
)

echo.
echo ============================================================
echo  起動しました。ブラウザで http://127.0.0.1:8001 が開きます。
echo  使い終わったら、この黒い画面を閉じてください。
echo  データの保存先：%FINNOTE_DATA%
echo ============================================================
echo.
start "" cmd /c "timeout /t 4 >nul & start http://127.0.0.1:8001"
"%VENV%\Scripts\python.exe" -m uvicorn finnote.app:app --host 127.0.0.1 --port 8001
pause

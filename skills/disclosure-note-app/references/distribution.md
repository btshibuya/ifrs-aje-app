# 配布と起動（パソコンに詳しくない利用者向け）

## Windows の起動ファイル（`起動する（Windows）.bat`）
`scripts/make_windows_launcher.py` で作る（文字コードと危ない文字を自動で確認する）。中身の要点：
1. `cd /d "%~dp0"`、`py` または `python` を探す。なければ Python の入れ方（「Add python.exe to PATH」）を表示
2. 部品（仮想環境）は **`%LOCALAPPDATA%\<ツール名>\venv`** に作る
   - ZIPを展開したフォルダは「ダウンロード\長い名前\長い名前\…」と深くなり、部品の中の深いファイルで
     **Windows のパスの長さの上限（260文字）**を超えて `No such file or directory` になる（実際に起きた）
3. `pip install -q --no-cache-dir -r requirements.txt`。失敗したら英語のメッセージを担当者に伝えるよう案内
   （"ProxyError" "SSL" などならネットワーク、それ以外はやり直し／部品のフォルダを削除）
4. データは `%LOCALAPPDATA%\<ツール名>\data`（環境変数で渡す）。ZIPを入れ替えても残る
5. 4秒後にブラウザで http://127.0.0.1:8000 を開き、uvicorn を起動。「この黒い画面を閉じると止まる」と表示

### .bat の文字の落とし穴
- **Shift_JIS（cp932）＋CRLF** で保存する（UTF-8 だと日本語の表示が崩れる）。`.gitattributes` に `*.bat -text`
- 2バイト目が `\`（0x5C）になる文字（**能・表・ソ・十・予・申** など）は、.bat の中で誤作動の原因になるので使わない
- `if ( ... )` の中の echo に半角の `( )` を書かない（全角を使う）

## Mac（`起動する（Mac）.command`）
`chmod +x`。`python3 -m venv .venv` → pip → `open http://127.0.0.1:8000`。「開発元を確認できない」は右クリック→開く。

## VS Code（`.vscode/`）
- launch.json：
  - 「起動（Windows・起動ファイルで入れた部品を使う）」：`"python": "${userHome}\\AppData\\Local\\<ツール名>\\venv\\Scripts\\python.exe"`、
    `"env": {"<TOOL>_DATA": "${userHome}\\AppData\\Local\\<ツール名>\\data"}`。
    **`${env:LOCALAPPDATA}` は空になることがあった**ので `${userHome}` を使う
  - 「起動」：選んだ Python で `uvicorn <pkg>.app:app --reload`、`serverReadyAction` でブラウザを開く
  - 「テストを実行（pytest）」
- tasks.json：部品を入れる／起動（既定のビルド＝Ctrl+Shift+B）／テスト／Excelの検証
- extensions.json：ms-python.python・ms-python.debugpy・ms-python.vscode-pylance
- ルートの .gitignore に `.vscode/*` があると無視されるので、サブフォルダの .gitignore で `!.vscode/` `!.vscode/*`

## Windows のインストーラー（Setup.exe）— 配布の本命
手本：`tax-effect/installer/build_windows.py`、`tax-effect/taxnote/desktop.py`
- Windows 用の Python（python-build-standalone の install_only_stripped）を同梱し、部品は
  `pip install --target … --platform win_amd64 --only-binary=:all:` で Windows 用を入れる（Linux からでも作れる）
- ツール本体と notekit は `app\` に置き、`site-packages\<名前>.pth` に `../../../app` と書く（起動フォルダに依存しない）
- NSIS（`makensis`）で Setup.exe。`RequestExecutionLevel user`・入れ先 `%LOCALAPPDATA%\Programs\<ツール名>`・
  スタートメニューとデスクトップにショートカット（`pythonw.exe -m <pkg>.desktop`）・アンインストール情報は HKCU。データは消さない
- 起動（desktop.py）：既に動いていれば画面を開くだけ／空いている番号で uvicorn／Edge の `--app=` 表示（専用の `--user-data-dir`）／
  画面から `/api/ping` が途絶えたら終了／pythonw は画面に何も出ないので、失敗はメッセージ箱と log.txt
- 電子署名がないと SmartScreen の警告が出る →「詳細情報」→「実行」を手順書に書く
- ロゴのマーク部分からアイコン（.ico）を作る

## 閲覧用HTML（1つのファイル）・URL で見る版
手本：`note-common/notekit/viewer.py`、`tax-effect/taxnote/viewer.py`
- 画面が API から読むものを全部保存し（collect）、`util.js` の `STATIC_FILES`（埋め込み）/`STATIC_DATA_BASE`（ファイル）で読み替える
- `bundle_js` が ES モジュールを1つにつなぐ（モジュールごとに関数で包むので名前は重ならない。import は `{ a, b as c }` の形だけ）
- 閲覧用では保存・取込み・Excel 出力のボタンを出さない（`STATIC`）。スマートフォンでは左のツリーを「☰ メニュー」から出す

## 手順書に書くこと（はじめての方へ）
1. Python のインストール（チェック1か所を強調）
2. GitHub からの ZIP（ブランチ名つきの直リンクも）→ 右クリック「すべて展開」→ フォルダを開く
3. .bat をダブルクリック（SmartScreen は「詳細情報」→「実行」）、初回は数分、黒い画面は閉じない
4. デモデータで試す操作（どこを押すと何が出るか）
5. 終わり方・次回・データの場所・バックアップ
6. 困ったとき（症状 → 対処の表）。利用者から届いたエラー画面はこの表に追記していく

## 利用者とのやりとり
- エラー画面のスクリーンショットが届いたら、原因を一言で説明し（自分の不備なら認めて謝る）、直したうえで
  「いまの画面でできる最短の手順」と「ダウンロードし直す方法」の両方を示す
- 未確認のこと（実機の Windows で .bat を動かしていない等）は正直に書く

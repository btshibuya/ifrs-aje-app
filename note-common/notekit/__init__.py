"""notekit：ビジネストラストの注記アプリの共通部品

  trace     計算過程の記録（ノード・式・参照・出典）
  store     保存（SQLite・原資料のハッシュ値・変更履歴）
  pdfkit    PDFの読み取り（様式の判定・行と列・値と座標・和暦）
  webkit    Web API の共通部分（原資料の表示・ページ画像・ハッシュ値の確認・変更履歴）と画面の共通部品の配信
  testing   検証のテスト（式の再計算・参照の存在）
  excelcheck Excel出力を LibreOffice で再計算する
  launcher  Windows・Mac の起動ファイルを作る
  static/   画面の共通部品（util.js・panel.js・sidebar.js・style.css・ロゴ）
"""
__version__ = "0.1.0"

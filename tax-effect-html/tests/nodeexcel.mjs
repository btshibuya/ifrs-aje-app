// 試験用：Node で ExcelJS を使う準備
import { createRequire } from 'node:module'
import { setExcelJS } from '../src/app/excelio.js'
const require = createRequire(import.meta.url)
const ExcelJS = require('exceljs')
setExcelJS(ExcelJS)
export default ExcelJS

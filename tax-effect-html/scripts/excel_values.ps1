# Excel のファイルを Microsoft Excel で開き、数式をすべて計算し直して、各シートの値を JSON に書き出す
#   powershell -ExecutionPolicy Bypass -File scripts/excel_values.ps1 <xlsx> <出力json>
param([string]$Path, [string]$Out)
$ErrorActionPreference = 'Stop'
$xl = New-Object -ComObject Excel.Application
$xl.Visible = $false
$xl.DisplayAlerts = $false
try {
  $wb = $xl.Workbooks.Open((Resolve-Path $Path).Path, 0, $true)
  $xl.CalculateFull()
  $result = [ordered]@{}
  foreach ($ws in $wb.Worksheets) {
    $ur = $ws.UsedRange
    $v = $ur.Value2
    $r0 = $ur.Row; $c0 = $ur.Column
    $rows = New-Object System.Collections.ArrayList
    if ($v -is [System.Array]) {
      $nr = $v.GetLength(0); $nc = $v.GetLength(1)
      for ($i = 1; $i -lt $r0; $i++) { [void]$rows.Add(@()) }
      for ($i = 1; $i -le $nr; $i++) {
        $row = New-Object System.Collections.ArrayList
        for ($j = 1; $j -lt $c0; $j++) { [void]$row.Add($null) }
        for ($j = 1; $j -le $nc; $j++) { [void]$row.Add($v.GetValue($i, $j)) }
        [void]$rows.Add($row.ToArray())
      }
    } else {
      [void]$rows.Add(@($v))
    }
    $result[$ws.Name] = $rows.ToArray()
  }
  $wb.Close($false)
  $json = $result | ConvertTo-Json -Depth 5 -Compress
  [System.IO.File]::WriteAllText($Out, $json, (New-Object System.Text.UTF8Encoding($false)))
} finally {
  $xl.Quit()
  [System.Runtime.InteropServices.Marshal]::ReleaseComObject($xl) | Out-Null
}

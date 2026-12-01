param(
  [string]$InputPath,
  [string]$OutPath,
  [string]$Lang = '',
  [switch]$Probe
)

$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Storage.StorageFile, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Storage.FileAccessMode, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Storage.Streams.IRandomAccessStream, Windows.Foundation, ContentType=WindowsRuntime]

function Await($Operation, $ResultType) {
  $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
      $_.Name -eq 'AsTask' -and
      $_.GetParameters().Count -eq 1 -and
      $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    }) | Select-Object -First 1
  if (-not $asTask) { throw 'AsTask not found' }
  $task = $asTask.MakeGenericMethod($ResultType).Invoke($null, @($Operation))
  $task.Wait(-1) | Out-Null
  $task.Result
}

function Write-Json($Object, $Path) {
  $json = $Object | ConvertTo-Json -Depth 8 -Compress
  [System.IO.File]::WriteAllText($Path, $json, (New-Object System.Text.UTF8Encoding($false)))
}

if ($Probe) {
  $langs = @([Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | ForEach-Object { $_.LanguageTag })
  Write-Json ([pscustomobject]@{ languages = @($langs) }) $OutPath
  exit 0
}

if (-not $InputPath -or -not (Test-Path -LiteralPath $InputPath)) {
  throw "input not found: $InputPath"
}
if (-not $OutPath) {
  throw 'OutPath is required'
}

$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($InputPath)) ([Windows.Storage.StorageFile])
$stream = Await ($file.OpenAsync(0)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])

if ($Lang) {
  $language = New-Object Windows.Globalization.Language($Lang)
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($language)
} else {
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
}
if (-not $engine) {
  $available = @([Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | ForEach-Object { $_.LanguageTag }) -join ', '
  throw "no OCR engine for language '$Lang'; available: $available"
}

$result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])

$lines = @()
foreach ($line in $result.Lines) {
  $words = @()
  $minX = [double]::MaxValue
  $minY = [double]::MaxValue
  $maxX = [double]::MinValue
  $maxY = [double]::MinValue
  foreach ($word in $line.Words) {
    $rect = $word.BoundingRect
    $words += [pscustomobject]@{ text = $word.Text; box = @($rect.X, $rect.Y, $rect.Width, $rect.Height) }
    if ($rect.X -lt $minX) { $minX = $rect.X }
    if ($rect.Y -lt $minY) { $minY = $rect.Y }
    if (($rect.X + $rect.Width) -gt $maxX) { $maxX = $rect.X + $rect.Width }
    if (($rect.Y + $rect.Height) -gt $maxY) { $maxY = $rect.Y + $rect.Height }
  }
  if ($words.Count -eq 0) { continue }
  $lines += [pscustomobject]@{
    text  = $line.Text
    box   = @($minX, $minY, ($maxX - $minX), ($maxY - $minY))
    words = @($words)
  }
}

$payload = [pscustomobject]@{
  lang   = $engine.RecognizerLanguage.LanguageTag
  width  = $bitmap.PixelWidth
  height = $bitmap.PixelHeight
  lines  = @($lines)
}

Write-Json $payload $OutPath

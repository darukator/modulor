# Crea dist\Modulor-Windows.zip (Modulor.exe + Library + info.txt). Da eseguire su Windows, nella cartella del progetto:
#   powershell -ExecutionPolicy Bypass -File tools\package-windows.ps1
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
npm run build:win
if ($LASTEXITCODE -ne 0) { throw 'Build non riuscita' }
$exe = 'src-tauri\target\release\Modulor.exe'
if (-not (Test-Path $exe)) { throw "Non trovo $exe" }
$out = 'dist\Modulor'
if (Test-Path 'dist') { Remove-Item 'dist' -Recurse -Force }
New-Item -ItemType Directory -Force "$out\Library\Tiles", "$out\Library\Configurations", "$out\Library\Timelines", "$out\Library\Frames" | Out-Null
Copy-Item $exe "$out\Modulor.exe"
Copy-Item 'dist-template\windows\info.txt' "$out\info.txt"
# tar di Windows 10/11 crea zip che conservano anche le cartelle vuote
Push-Location $out
tar -a -c -f '..\Modulor-Windows.zip' 'Library' 'Modulor.exe' 'info.txt'
Pop-Location
Write-Host 'Pronto: dist\Modulor-Windows.zip'

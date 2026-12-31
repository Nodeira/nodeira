$ErrorActionPreference = 'Stop'
Set-Location "$PSScriptRoot/.."
$out = 'target/windows-x64'
New-Item -ItemType Directory -Force $out | Out-Null
Copy-Item target/release/nodeira-desktop.exe "$out/Nodeira.exe"
Copy-Item ../../LICENSE "$out/LICENSE.txt"
Copy-Item packaging/windows.md "$out/README.txt"
@'
@echo off
start "" "%~dp0Nodeira.exe" --pair
'@ | Set-Content "$out/Pair Nodeira.cmd" -Encoding ascii
$hash = (Get-FileHash "$out/Nodeira.exe" -Algorithm SHA256).Hash.ToLowerInvariant()
"$hash  Nodeira.exe" | Set-Content "$out/SHA256SUMS" -Encoding ascii

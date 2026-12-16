# One command to run the studio unattended: Paperclip, web console and dispatcher as detached processes.
# Usage: powershell -File scripts\start-studio.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$repo = 'D:\WorkSpace_Indie\AI_STEAM\steam_003'
$company = '1c2671bc-bac9-4e9d-a5ad-407c89a1db82'
$env:PAPERCLIP_HOME = 'D:\Tools\paperclip'
$logs = Join-Path $root 'data\logs'
New-Item -ItemType Directory -Force $logs | Out-Null

function Test-Port($port) { [bool](Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue) }
function Start-Detached($name, $file, $arguments, $cwd) {
    Start-Process -FilePath $file -ArgumentList $arguments -WorkingDirectory $cwd -WindowStyle Hidden -RedirectStandardOutput "$logs\$name.out.log" -RedirectStandardError "$logs\$name.err.log" | Out-Null
    Write-Host "started $name"
}

if (-not (Test-Port 3100)) {
    Start-Detached 'paperclip' 'cmd.exe' '/c npx --yes --registry https://registry.npmjs.org paperclipai@2026.1207.0 run' $root
    while (-not (Test-Port 3100)) { Start-Sleep -Seconds 3 }
}
if (-not (Test-Port 3200)) {
    Start-Detached 'console' 'node' 'node_modules\tsx\dist\cli.mjs src\cli\console.ts --port 3200' "$root\packages\core"
}
$running = Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*dispatcher.mjs*' }
if (-not $running) {
    Start-Detached 'dispatcher' 'node' "scripts\dispatcher.mjs $company $repo" $root
}
Write-Host 'Board: http://localhost:3200/studio/   Log: data\dispatcher.log'

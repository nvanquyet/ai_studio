# One command to run the studio unattended: Paperclip, web console and project-specific dispatchers as detached processes.
# Usage: powershell -File scripts\start-studio.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
if (-not $env:PAPERCLIP_HOME -and (Test-Path -LiteralPath 'D:\Tools\paperclip')) { $env:PAPERCLIP_HOME = 'D:\Tools\paperclip' }
$logs = Join-Path $root 'data\logs'
New-Item -ItemType Directory -Force $logs | Out-Null

function Test-Port($port) { [bool](Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue) }
function Start-Detached($name, $file, $arguments, $cwd) {
    Start-Process -FilePath $file -ArgumentList $arguments -WorkingDirectory $cwd -WindowStyle Hidden -RedirectStandardOutput "$logs\$name.out.log" -RedirectStandardError "$logs\$name.err.log" | Out-Null
    Write-Host "started $name"
}

# Keep only the flow running: check the machine and close other applications first (graceful, never forced).
& "$PSScriptRoot\device-health.ps1" -Trim | ForEach-Object { Write-Host $_ }
if (-not (Test-Port 3100)) {
    Start-Detached 'paperclip' 'cmd.exe' '/c npx --yes --registry https://registry.npmjs.org paperclipai@2026.1207.0 run' $root
    while (-not (Test-Port 3100)) { Start-Sleep -Seconds 3 }
}
if (-not (Test-Port 3200)) {
    Start-Detached 'console' 'node' 'node_modules\tsx\dist\cli.mjs src\cli\console.ts --port 3200' "$root\packages\core"
}
Write-Host 'Client workspace: http://localhost:3200/studio/   Start or pause a project from Overview.'

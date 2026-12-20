# Append one entry to the project's change report, the page the web console shows (${DATA}\reports\<project>\CHANGES.md).
param([string]$Project = 'deck-of-fools', [Parameter(Mandatory)][string]$Area, [Parameter(Mandatory)][string]$Action, [string[]]$Detail = @(), [string]$Actor = 'Studio watchdog')
$file = Join-Path $PSScriptRoot "..\data\reports\$Project\CHANGES.md"
New-Item -ItemType Directory -Force (Split-Path $file) | Out-Null
$one = { param($t) ($t -replace '[\r\n]+', ' ').Substring(0, [Math]::Min(400, $t.Length)) }
$lines = @("## $(Get-Date -Format 'yyyy-MM-dd HH:mm') - ${Area}: $(& $one $Action)", "- Who: $Actor") + ($Detail | ForEach-Object { "- $(& $one $_)" })
Add-Content -LiteralPath $file -Value (($lines -join "`n") + "`n") -Encoding UTF8

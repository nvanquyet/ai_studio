<#
.SYNOPSIS
  Environment check for AI Studio (P0.1). Read-only: installs nothing, writes nothing.
.NOTES
  Keep this file ASCII-only: Windows PowerShell 5.1 reads BOM-less UTF-8 as ANSI.
.EXAMPLE
  powershell -File scripts\doctor.ps1
  powershell -File scripts\doctor.ps1 -Json
#>
param([switch]$Json)

$required = @(
  @{ name = 'node';   min = '24.11.0'; why = 'Paperclip server (engines >=24.11)' },
  @{ name = 'pnpm';   min = '9.15.0';  why = 'Paperclip monorepo' },
  @{ name = 'git';    min = '2.30.0';  why = 'one worktree per task' },
  @{ name = 'python'; min = '3.9.0';   why = 'Paperclip subscription CLI login' }
)
# Optional: adapter CLIs and helpers. Missing means that feature is off, nothing more.
$optional = @(
  @{ name = 'claude';   why = 'adapter claude_local' },
  @{ name = 'codex';    why = 'adapter codex_local' },
  @{ name = 'gemini';   why = 'adapter gemini_local' },
  @{ name = 'hermes';   why = 'adapter hermes_local' },
  @{ name = 'blender';  why = '3D / Animation departments (headless)' },
  @{ name = 'docker';   why = 'server phase, agent sandbox' },
  @{ name = 'gitleaks'; why = 'Security: secret scan' },
  @{ name = 'age';      why = 'backup encryption' },
  @{ name = 'gh';       why = 'GitHub CLI' }
)

function Get-ToolVersion([string]$name) {
  $cmd = Get-Command $name -ErrorAction SilentlyContinue
  if (-not $cmd) { return $null }
  $raw = ''
  try { $raw = (& $name --version 2>$null | Select-Object -First 1) } catch {}
  $m = [regex]::Match("$raw", '\d+\.\d+(\.\d+)?')
  [pscustomobject]@{ path = $cmd.Source; version = $(if ($m.Success) { $m.Value } else { "$raw" }) }
}

function Test-VersionAtLeast([string]$have, [string]$min) {
  try {
    $padded = $have
    if (($have -split '\.').Count -lt 3) { $padded = $have + '.0' }
    return ([version]$padded) -ge ([version]$min)
  } catch { return $false }
}

$rows = @()
foreach ($t in $required) {
  $v = Get-ToolVersion $t.name
  $status = 'MISSING'
  if ($v) { $status = if (Test-VersionAtLeast $v.version $t.min) { 'OK' } else { "OLD(<$($t.min))" } }
  $rows += [pscustomobject]@{ kind = 'required'; tool = $t.name; status = $status; version = $v.version; note = $t.why }
}
foreach ($t in $optional) {
  $v = Get-ToolVersion $t.name
  $rows += [pscustomobject]@{ kind = 'optional'; tool = $t.name; status = $(if ($v) { 'OK' } else { 'MISSING' }); version = $v.version; note = $t.why }
}

# Windows symlinks need Developer Mode or admin. Paperclip postinstall creates symlinks.
$devMode = $null
try { $devMode = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock' -Name AllowDevelopmentWithoutDevLicense -ErrorAction Stop).AllowDevelopmentWithoutDevLicense } catch {}
$rows += [pscustomobject]@{ kind = 'system'; tool = 'windows-developer-mode'; status = $(if ($devMode -eq 1) { 'OK' } else { 'OFF' }); version = ''; note = 'without it, pnpm install needs --ignore-scripts' }

$bad = @($rows | Where-Object { $_.kind -eq 'required' -and $_.status -ne 'OK' })
if ($Json) { $rows | ConvertTo-Json -Depth 3 } else { $rows | Format-Table kind, tool, status, version, note -AutoSize -Wrap }
if ($bad.Count -gt 0) { Write-Host "doctor: $($bad.Count) required tool(s) not satisfied" -ForegroundColor Red; exit 1 }
Write-Host 'doctor: all required tools satisfied' -ForegroundColor Green
exit 0

<#
Host jobs that must run on this machine, not as an AI agent: the encrypted backup and the audit-log export.
(Agent routines such as standup and weekly report are Paperclip routines: pnpm seed-routines.)

  .\scripts\host-jobs.ps1 -SetPassphrase     store the backup passphrase, protected by Windows (DPAPI, only this Windows user can read it)
                                              (-FromStdin reads it from standard input: used by the console)
  .\scripts\host-jobs.ps1 -Run backup        run the backup now
  .\scripts\host-jobs.ps1 -Run audit         export the audit log now (hash chained)
  .\scripts\host-jobs.ps1 -Install           register daily Windows Task Scheduler tasks (backup 02:00, audit export 02:30)
  .\scripts\host-jobs.ps1 -Uninstall         remove those tasks

The passphrase is never written in clear text and never put in a task definition.
#>
param(
  [switch]$SetPassphrase,
  [switch]$FromStdin,
  [ValidateSet('backup','audit')][string]$Run,
  [switch]$Install,
  [switch]$Uninstall
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$personal = Split-Path -Parent $root
# Runtime data of the studio lives in ai-studio\data (or STUDIO_DATA_DIR), next to the account sessions; never in the workspace.
$dataDir = if ($env:STUDIO_DATA_DIR) { $env:STUDIO_DATA_DIR } else { Join-Path $root 'data' }
$secretDir = Join-Path $dataDir 'secrets'
$secretFile = Join-Path $secretDir 'backup-passphrase.dpapi'
# One-time move from the old location (Personal\.secrets). DPAPI protection does not depend on the path.
$legacySecret = Join-Path (Join-Path $personal '.secrets') 'backup-passphrase.dpapi'
if ((Test-Path $legacySecret) -and -not (Test-Path $secretFile)) {
  New-Item -ItemType Directory -Force $secretDir | Out-Null
  Move-Item -LiteralPath $legacySecret -Destination $secretFile
  Write-Host "moved the stored passphrase to $secretFile"
}
$self = $MyInvocation.MyCommand.Path

if ($SetPassphrase) {
  New-Item -ItemType Directory -Force $secretDir | Out-Null
  if ($FromStdin) {
    $plain = [Console]::In.ReadLine()
    if ($null -eq $plain -or $plain.Length -lt 12) { throw 'passphrase must be at least 12 characters' }
    $s = ConvertTo-SecureString -String $plain -AsPlainText -Force
  } else {
    $s = Read-Host 'Backup passphrase (at least 12 characters)' -AsSecureString
    $plain = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))
    if ($plain.Length -lt 12) { throw 'passphrase must be at least 12 characters' }
  }
  $s | ConvertFrom-SecureString | Set-Content -Path $secretFile -Encoding ascii
  Write-Host "Stored (DPAPI, this Windows user only): $secretFile"
  Write-Host 'Write the passphrase down somewhere safe and separate: without it a backup cannot be restored.'
  return
}

if ($Run) {
  Set-Location $root
  if ($Run -eq 'backup') {
    if (-not (Test-Path $secretFile)) { throw 'no passphrase stored: run .\scripts\host-jobs.ps1 -SetPassphrase first' }
    $sec = Get-Content $secretFile | ConvertTo-SecureString
    $env:STUDIO_BACKUP_PASSPHRASE = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
    try { pnpm backup } finally { Remove-Item Env:\STUDIO_BACKUP_PASSPHRASE -ErrorAction SilentlyContinue }
  } else { pnpm audit-export }
  return
}

if ($Install) {
  $jobs = @(@{ Name = 'AIStudio-Backup'; Arg = 'backup'; At = '02:00' }, @{ Name = 'AIStudio-AuditExport'; Arg = 'audit'; At = '02:30' })
  foreach ($j in $jobs) {
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$self`" -Run $($j.Arg)"
    $trigger = New-ScheduledTaskTrigger -Daily -At $j.At
    Register-ScheduledTask -TaskName $j.Name -Action $action -Trigger $trigger -Description 'AI Studio host job' -Force | Out-Null
    Write-Host "registered $($j.Name) daily at $($j.At)"
  }
  return
}

if ($Uninstall) {
  foreach ($n in 'AIStudio-Backup','AIStudio-AuditExport') { Unregister-ScheduledTask -TaskName $n -Confirm:$false -ErrorAction SilentlyContinue; Write-Host "removed $n" }
  return
}
Get-Help $self | Out-Host

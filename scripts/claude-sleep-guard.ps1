# Standalone guard: when the Claude account runs out of quota, pause the project and put the PC to sleep.
# It costs no tokens: it reads the dispatcher's quota cooldowns and the rate-limit events of finished agent runs.
# Usage: powershell -File scripts\claude-sleep-guard.ps1 [-DryRun] [-Once]     Resume later with Start in the web console.
param(
    [string]$Project = 'deck-of-fools',
    [string]$Account = 'claude-main',
    [double]$Threshold = 0.97,
    [string]$Api = 'http://127.0.0.1:3100/api',
    [switch]$DryRun,
    [switch]$Once
)
$ErrorActionPreference = 'Stop'
$flow = Join-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) "projects\_flows\$Project"
if (-not (Test-Path -LiteralPath $flow)) { throw "No flow for $Project at $flow" }

function Write-Report($action, $detail = @()) { & "$PSScriptRoot\report-note.ps1" -Project $Project -Area ops -Action $action -Detail $detail -Actor 'Sleep guard' }
function Write-Log($text) { $line = "$(Get-Date -Format s) $text"; Add-Content -LiteralPath "$flow\sleep-guard.log" -Value $line -Encoding UTF8; $line }
function Read-Json($file) { Get-Content -LiteralPath $file -Raw -Encoding UTF8 | ConvertFrom-Json }

function Get-ExhaustedReason {
    $now = [DateTimeOffset]::UtcNow
    # Sleep only when no account can work: Codex or Antigravity still running means the studio keeps going on them.
    $quota = (Read-Json "$flow\state.json").quota
    foreach ($other in 'codex-main', 'antigravity-main') {
        $o = $quota.$other
        if (-not ($o -and $o -gt $now.ToUnixTimeMilliseconds())) { return $null }
    }
    $until = $quota.$Account
    if ($until -and $until -gt $now.ToUnixTimeMilliseconds()) { return "$Account is in quota cooldown" }
    foreach ($run in (Invoke-RestMethod "$Api/companies/$script:company/heartbeat-runs?limit=15")) {
        if ($run.status -eq 'queued') { continue }
        try { $content = (Invoke-RestMethod "$Api/heartbeat-runs/$($run.id)/log").content } catch { continue }   # cancelled runs have no log
        if (-not $content) { continue }
        $text = ($content -split "`n" | ForEach-Object { try { ($_ | ConvertFrom-Json).chunk } catch {} }) -join ''
        $events = [regex]::Matches($text, '"rate_limit_info":\{"status":"(\w+)","resetsAt":(\d+)')
        if ($events.Count -and $events[$events.Count - 1].Groups[1].Value -eq 'rejected' -and [long]$events[$events.Count - 1].Groups[2].Value -gt $now.ToUnixTimeSeconds()) {
            return "Claude rejected a call in run $($run.id)"
        }
        foreach ($m in [regex]::Matches($text, '"(five_hour|seven_day)":\{"utilization":([\d.]+),"resetsAt":(\d+)')) {
            if ([double]::Parse($m.Groups[2].Value, [Globalization.CultureInfo]::InvariantCulture) -ge $Threshold -and [long]$m.Groups[3].Value -gt $now.ToUnixTimeSeconds()) {
                return "Claude $($m.Groups[1].Value) window at $($m.Groups[2].Value)"
            }
        }
    }
}

function Stop-Work($reason, [switch]$NoSleep) {
    Write-Log "Pausing: $reason"
    Write-Report "Project paused: $reason" @($(if ($NoSleep) { 'The PC stays on' } else { 'The PC goes to sleep. Press Start in the web console after waking' }))
    node -e "const fs=require('fs'),f=process.argv[1],c=JSON.parse(fs.readFileSync(f,'utf8'));c.running=false;fs.writeFileSync(f+'.guard',JSON.stringify(c,null,2));fs.renameSync(f+'.guard',f)" "$flow\control.json"
    foreach ($agent in (Invoke-RestMethod "$Api/companies/$script:company/agents")) {
        if ($agent.metadata.studio.project -eq $Project -and $agent.status -notin 'paused', 'terminated') {
            try { Invoke-RestMethod "$Api/agents/$($agent.id)/pause" -Method Post -ContentType 'application/json' -Body '{}' | Out-Null } catch { Write-Log "pause failed $($agent.name): $_" }
        }
    }
    # The dispatcher leaves its loop on the next tick once running is false.
    Start-Sleep -Seconds 30
    if ($NoSleep) { Write-Log 'Paused. Free space, then press Start in the web console.'; return }
    Write-Log 'Paused. Sleeping the PC. After waking, press Start in the web console.'
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false) | Out-Null
}

$script:lastTrim = Get-Date '2000-01-01'
$script:company = (Invoke-RestMethod "$Api/companies")[0].id
Write-Log "Guard started for $Project (account $Account, threshold $Threshold, dryRun $DryRun)"
while ($true) {
    try {
        # Device health: keep only the flow running. Low RAM closes other apps; full disks pause the project.
        $health = & "$PSScriptRoot\device-health.ps1" 2>&1
        if ($LASTEXITCODE -ne 0 -and ((Get-Date) - $script:lastTrim).TotalMinutes -ge 10) {
            $script:lastTrim = Get-Date
            Write-Log ('Unhealthy device: ' + (($health | Select-String 'RAM:|Disk:') -join ' '))
            if (-not $DryRun) {
                $trim = & "$PSScriptRoot\device-health.ps1" -Trim 2>&1
                Write-Log ('Trim: ' + (($trim | Select-String 'closing|removing|After trim|still open') -join ' ; '))
                if ($trim | Select-String 'closing|removing') { Write-Report 'Low memory: closed unrelated apps and stray processes' @(($trim | Select-String 'closing|removing|After trim') | ForEach-Object { $_.ToString() }) }
                if ((Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Where-Object { $_.DeviceID -in 'C:','D:' -and $_.FreeSpace / 1GB -lt 3 })) { Stop-Work 'disk almost full' -NoSleep; break }
            }
        }
        $reason = Get-ExhaustedReason
        if ($reason) {
            if ($DryRun) { Write-Log "Would pause and sleep: $reason" } else { Stop-Work $reason; break }
        } elseif ($Once) { Write-Log 'Claude still has quota' }
    } catch { Write-Log "check failed: $_" }
    if ($Once) { break }
    Start-Sleep -Seconds 60
}


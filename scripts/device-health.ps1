# Device health for unattended studio runs. Client order 2026-12-17: check the machine and keep only the flow running.
#   -Report  print RAM, commit, disk, CPU and the biggest processes (default)
#   -Trim    also ask non-flow applications to close (graceful only: CloseMainWindow, never a forced kill)
# Exit code 0 = healthy, 1 = low RAM or disk.
# Never touched: the flow (Paperclip, console, dispatcher, agents, headless Unity/Blender jobs), Claude Code, VS Code, the browser with the console.
# Agents work headless, so an interactive Unity editor or Blender window is only a memory cost: -Trim asks them to close too.
# -Trim closes only unrelated apps and removes stray processes left behind by crashed tools.
param(
    [switch]$Report,
    [switch]$Trim,
    [double]$MinFreeRamGb = 2.0,
    [double]$MinFreeDiskGb = 3.0,
    [string[]]$Close = @('Discord', 'Spotify', 'Steam', 'steamwebhelper', 'msedge', 'Teams', 'ms-teams', 'OneDrive', 'Telegram', 'Zalo', 'Slack', 'Notion', 'blender', 'Photoshop', 'Illustrator', 'obs64'),
    [switch]$IncludeUnityEditor
)
$ErrorActionPreference = 'SilentlyContinue'
$os = Get-CimInstance Win32_OperatingSystem
$freeRam = $os.FreePhysicalMemory / 1MB
$line = '{0:N1} GB RAM free of {1:N1}; commit free {2:N1} GB' -f $freeRam, ($os.TotalVisibleMemorySize / 1MB), ($os.FreeVirtualMemory / 1MB)
$disks = Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { '{0} {1:N1} GB free' -f $_.DeviceID, ($_.FreeSpace / 1GB) }
$cpu = (Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average
"RAM: $line"
"Disk: $($disks -join ' | ')"
"CPU load: $cpu%"
Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 6 | ForEach-Object { '  {0,-22} {1:N1} GB' -f $_.ProcessName, ($_.WorkingSet64 / 1GB) }

if ($Trim) {
    $targets = @(Get-Process | Where-Object { $Close -contains $_.ProcessName -and $_.MainWindowHandle -ne 0 })
    $targets += Get-CimInstance Win32_Process -Filter "Name='Unity.exe'" | Where-Object { $_.CommandLine -notmatch '-batchmode|AssetImportWorker' } | ForEach-Object { Get-Process -Id $_.ProcessId } | Where-Object { $_.MainWindowHandle -ne 0 }
    foreach ($p in $targets) {
        "closing $($p.ProcessName) ($($p.Id)) '$($p.MainWindowTitle)'"
        [void]$p.CloseMainWindow()
    }
    if ($targets) {
        Start-Sleep -Seconds 20
        foreach ($p in $targets) { if (-not $p.HasExited) { "still open (waiting for you to save): $($p.ProcessName) '$($p.MainWindowTitle)'" } }
    }
    # Strays: crash dialogs and helpers whose parent Unity or tool is gone.
    $alive = @{}; Get-CimInstance Win32_Process | ForEach-Object { $alive[[int]$_.ProcessId] = $true }
    $helpers = 'UnityCrashHandler64', 'Unity.ILPP.Runner', 'UnityShaderCompiler', 'UnityPackageManager', 'UnityAutoQuitter', 'WerFault'
    Get-CimInstance Win32_Process | Where-Object { $helpers -contains ($_.Name -replace '\.exe$', '') -and ($_.Name -eq 'WerFault.exe' -or -not $alive[[int]$_.ParentProcessId]) } | ForEach-Object {
        "removing stray $($_.Name) ($($_.ProcessId))"; Stop-Process -Id $_.ProcessId -Force
    }
    # Duplicate watchers: keep the newest of each.
    foreach ($pattern in 'claude-sleep-guard', 'allow-firewall-prompts') {
        $dup = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -match $pattern } | Sort-Object CreationDate -Descending)
        $dup | Select-Object -Skip 1 | ForEach-Object { "removing duplicate $pattern ($($_.ProcessId))"; Stop-Process -Id $_.ProcessId -Force }
    }
    $os = Get-CimInstance Win32_OperatingSystem
    $freeRam = $os.FreePhysicalMemory / 1MB
    'After trim: {0:N1} GB RAM free' -f $freeRam
}
$diskLow = Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Where-Object { $_.DeviceID -in 'C:', 'D:' -and ($_.FreeSpace / 1GB) -lt $MinFreeDiskGb }
if ($freeRam -lt $MinFreeRamGb -or $diskLow) { 'UNHEALTHY'; exit 1 }
'HEALTHY'; exit 0

# Client order 2026-12-17: allow Windows Firewall prompts as they appear (Unity relay, MCP servers, dev tools).
# Only dialogs titled "Windows Security Alert" are touched. Every click is logged with the dialog text.
# Usage: powershell -File scripts\allow-firewall-prompts.ps1
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type @"
using System; using System.Runtime.InteropServices;
public class FwClick { [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y); [DllImport("user32.dll")] public static extern void mouse_event(uint f,uint x,uint y,uint d,UIntPtr e); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); }
"@
$log = Join-Path $PSScriptRoot '..\data\logs\firewall-allow.log'
$AE = [System.Windows.Automation.AutomationElement]
$root = $AE::RootElement
$title = New-Object System.Windows.Automation.PropertyCondition($AE::NameProperty, 'Windows Security Alert')
$allow = New-Object System.Windows.Automation.PropertyCondition($AE::NameProperty, 'Allow access')
while ($true) {
    try {
        $win = $root.FindFirst([System.Windows.Automation.TreeScope]::Children, $title)
        if ($win) {
            $btn = $win.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $allow)
            if ($btn) {
                $text = ($win.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition) | ForEach-Object { $_.Current.Name } | Where-Object { $_ -match 'blocked|Name:|Path:' } | Select-Object -First 3) -join ' | '
                [FwClick]::SetForegroundWindow([IntPtr]$win.Current.NativeWindowHandle) | Out-Null
                $r = $btn.Current.BoundingRectangle
                [FwClick]::SetCursorPos([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2)) | Out-Null
                Start-Sleep -Milliseconds 300
                [FwClick]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 80; [FwClick]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
                Add-Content -LiteralPath $log -Value "$(Get-Date -Format s) allowed: $text" -Encoding UTF8
                Start-Sleep -Seconds 3
            }
        }
    } catch { }
    Start-Sleep -Seconds 2
}

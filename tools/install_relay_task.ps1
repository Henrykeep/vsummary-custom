param([switch]$Start)
$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot))
if ($projectRoot.StartsWith('C:\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Relay data must remain outside C:' }
$python = Join-Path $projectRoot 'runtime\pythonw.exe'
$script = Join-Path $PSScriptRoot 'relay_supervisor.py'
if (-not (Test-Path -LiteralPath $python -PathType Leaf) -or -not (Test-Path -LiteralPath $script -PathType Leaf)) { throw 'Existing Python runtime or supervisor is missing' }
$taskName = 'VSummary-LocalRelay'
$taskIdentity = [Security.Principal.WindowsIdentity]::GetCurrent()
$taskUser = $taskIdentity.Name
$taskSid = $taskIdentity.User.Value
function Test-TaskUser([string]$UserId) {
    try {
        $identity = if ($UserId -match '^S-1-') {
            [Security.Principal.SecurityIdentifier]::new($UserId)
        } else {
            [Security.Principal.NTAccount]::new($UserId).Translate([Security.Principal.SecurityIdentifier])
        }
        return $identity.Value -eq $taskSid
    } catch { return $false }
}
$arguments = '"' + $script + '"'
$existing = Get-ScheduledTask -TaskPath '\' -TaskName $taskName -ErrorAction SilentlyContinue
if ($existing) {
    if ($existing.Actions.Count -ne 1 -or $existing.Actions[0].Execute -ne $python -or
        $existing.Actions[0].Arguments -ne $arguments -or $existing.Actions[0].WorkingDirectory -ne $projectRoot -or
        -not (Test-TaskUser $existing.Principal.UserId) -or $existing.Principal.LogonType -ne 'Interactive' -or
        $existing.Principal.RunLevel -ne 'Limited' -or $existing.TaskPath -ne '\' -or
        $existing.Settings.MultipleInstances -ne 'IgnoreNew' -or $existing.Settings.ExecutionTimeLimit -ne 'PT0S' -or
        $existing.Settings.DisallowStartIfOnBatteries -or $existing.Settings.StopIfGoingOnBatteries -or
        -not $existing.Settings.Hidden -or $existing.Settings.RestartCount -ne 20 -or
        $existing.Settings.RestartInterval -ne 'PT1M' -or $existing.Triggers.Count -ne 1 -or
        $existing.Triggers[0].CimClass.CimClassName -ne 'MSFT_TaskLogonTrigger' -or -not (Test-TaskUser $existing.Triggers[0].UserId)) {
        throw 'An existing task differs from the required owner, action or runtime settings; refusing to start it'
    }
} else {
    $action = New-ScheduledTaskAction -Execute $python -Argument $arguments -WorkingDirectory $projectRoot
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $taskUser
    $principal = New-ScheduledTaskPrincipal -UserId $taskUser -LogonType Interactive -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -Hidden -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) `
        -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 20 -RestartInterval (New-TimeSpan -Minutes 1)
    Register-ScheduledTask -TaskPath '\' -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings `
        -Description 'VSummary current-user relay: supervise existing backend, authenticated gateway and reverse SSH. Logs remain in the project .cache. Requires a logged-in user.' | Out-Null
}
if ($Start -and (Get-ScheduledTask -TaskPath '\' -TaskName $taskName).State -ne 'Running') {
    Start-ScheduledTask -TaskPath '\' -TaskName $taskName
}
$installed = Get-ScheduledTask -TaskPath '\' -TaskName $taskName
[pscustomobject]@{
    TaskName = $installed.TaskName
    TaskPath = $installed.TaskPath
    State = [string]$installed.State
    User = $installed.Principal.UserId
    LogonType = [string]$installed.Principal.LogonType
    RunLevel = [string]$installed.Principal.RunLevel
    Execute = $installed.Actions[0].Execute
    Arguments = $installed.Actions[0].Arguments
    WorkingDirectory = $installed.Actions[0].WorkingDirectory
} | ConvertTo-Json

"""Exercise installer validation with memory-only scheduled-task cmdlet doubles."""

import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
TEST_ROOT = ROOT / ".cache" / "quality-tests" / "relay-task-installer"


HARNESS = r'''
param([string]$InstallerPath)
$ErrorActionPreference = 'Stop'
$global:installerTestCurrentTask = $null
$global:installerTestStarts = 0
$global:installerTestUnexpectedWrites = 0

# Every scheduled-task command reachable from the actual installer is replaced
# before dot-sourcing it. No test can register, start or inspect a real task.
function global:Get-ScheduledTask {
    [CmdletBinding()]
    param([string]$TaskPath, [string]$TaskName)
    return $global:installerTestCurrentTask
}
function global:Start-ScheduledTask {
    [CmdletBinding()]
    param([string]$TaskPath, [string]$TaskName)
    $global:installerTestStarts++
}
function global:Register-ScheduledTask {
    $global:installerTestUnexpectedWrites++
    throw 'Test forbids real registration'
}
function global:New-ScheduledTaskAction {
    $global:installerTestUnexpectedWrites++
    throw 'Existing-task test must not construct an action'
}
function global:New-ScheduledTaskTrigger {
    $global:installerTestUnexpectedWrites++
    throw 'Existing-task test must not construct a trigger'
}
function global:New-ScheduledTaskPrincipal {
    $global:installerTestUnexpectedWrites++
    throw 'Existing-task test must not construct a principal'
}
function global:New-ScheduledTaskSettingsSet {
    $global:installerTestUnexpectedWrites++
    throw 'Existing-task test must not construct settings'
}

$installerTestRoot = [IO.Path]::GetFullPath((Split-Path -Parent (Split-Path -Parent $InstallerPath)))
$installerTestIdentity = [Security.Principal.WindowsIdentity]::GetCurrent()
$installerTestFullName = $installerTestIdentity.Name
$installerTestShortName = $installerTestFullName.Split([char]92)[-1]
$installerTestSid = $installerTestIdentity.User.Value
$installerTestResults = New-Object System.Collections.Generic.List[object]

function New-MemoryTask([string]$PrincipalIdentity, [string]$TriggerIdentity) {
    return [pscustomobject]@{
        TaskName = 'VSummary-LocalRelay'
        TaskPath = '\'
        State = 'Ready'
        Actions = @([pscustomobject]@{
            Execute = Join-Path $installerTestRoot 'runtime\pythonw.exe'
            Arguments = '"' + (Join-Path $installerTestRoot 'tools\relay_supervisor.py') + '"'
            WorkingDirectory = $installerTestRoot
        })
        Principal = [pscustomobject]@{UserId=$PrincipalIdentity; LogonType='Interactive'; RunLevel='Limited'}
        Settings = [pscustomobject]@{
            MultipleInstances='IgnoreNew'; ExecutionTimeLimit='PT0S';
            DisallowStartIfOnBatteries=$false; StopIfGoingOnBatteries=$false;
            Hidden=$true; RestartCount=20; RestartInterval='PT1M'
        }
        Triggers = @([pscustomobject]@{
            CimClass=[pscustomobject]@{CimClassName='MSFT_TaskLogonTrigger'}
            UserId=$TriggerIdentity
        })
    }
}

function Invoke-MemoryCase([string]$CaseName, [object]$MemoryTask, [bool]$ExpectedAccepted) {
    $global:installerTestCurrentTask = $MemoryTask
    $global:installerTestStarts = 0
    $global:installerTestUnexpectedWrites = 0
    $caseAccepted = $false
    $caseError = $null
    try {
        $null = . $InstallerPath -Start
        $caseAccepted = $true
    } catch {
        $caseError = $_.Exception.Message
    }
    $installerTestResults.Add([pscustomobject]@{
        name=$CaseName; expected_accepted=$ExpectedAccepted; accepted=$caseAccepted;
        starts=$global:installerTestStarts; unexpected_writes=$global:installerTestUnexpectedWrites;
        error=$caseError
    })
}

$installerTestEquivalentNames = @{
    short=$installerTestShortName; full=$installerTestFullName; sid=$installerTestSid
}
foreach ($principalForm in @('short','full','sid')) {
    foreach ($triggerForm in @('short','full','sid')) {
        Invoke-MemoryCase "valid-$principalForm-$triggerForm" `
            (New-MemoryTask $installerTestEquivalentNames[$principalForm] $installerTestEquivalentNames[$triggerForm]) $true
    }
}
$installerTestRunningTask = New-MemoryTask $installerTestShortName $installerTestSid
$installerTestRunningTask.State = 'Running'
Invoke-MemoryCase 'valid-running-no-restart' $installerTestRunningTask $true

$installerTestInvalidNames = @{
    other_sid='S-1-5-18'
    other_user='NT AUTHORITY\SYSTEM'
    unknown_user=($env:COMPUTERNAME + '\vsummary-test-no-such-user-8db649e8')
    malformed_sid='S-1-not-a-security-identifier'
    empty=''
}
foreach ($identityKind in @('other_sid','other_user','unknown_user','malformed_sid','empty')) {
    Invoke-MemoryCase "invalid-principal-$identityKind" `
        (New-MemoryTask $installerTestInvalidNames[$identityKind] $installerTestFullName) $false
    Invoke-MemoryCase "invalid-trigger-$identityKind" `
        (New-MemoryTask $installerTestFullName $installerTestInvalidNames[$identityKind]) $false
}

$installerTestDrifts = @{
    highest = { param($task) $task.Principal.RunLevel = 'Highest' }
    parallel = { param($task) $task.Settings.MultipleInstances = 'Parallel' }
    password_logon = { param($task) $task.Principal.LogonType = 'Password' }
    execution_limit = { param($task) $task.Settings.ExecutionTimeLimit = 'PT72H' }
    disallow_battery = { param($task) $task.Settings.DisallowStartIfOnBatteries = $true }
    stop_on_battery = { param($task) $task.Settings.StopIfGoingOnBatteries = $true }
    visible = { param($task) $task.Settings.Hidden = $false }
    restart_count = { param($task) $task.Settings.RestartCount = 0 }
    restart_interval = { param($task) $task.Settings.RestartInterval = 'PT5M' }
    other_executable = { param($task) $task.Actions[0].Execute = 'D:\other\pythonw.exe' }
    extra_argument = { param($task) $task.Actions[0].Arguments += ' --other' }
    other_directory = { param($task) $task.Actions[0].WorkingDirectory = 'D:\other' }
    extra_action = { param($task) $task.Actions = @($task.Actions[0], $task.Actions[0]) }
    extra_trigger = { param($task) $task.Triggers = @($task.Triggers[0], $task.Triggers[0]) }
    boot_trigger = { param($task) $task.Triggers[0].CimClass.CimClassName = 'MSFT_TaskBootTrigger' }
    other_task_path = { param($task) $task.TaskPath = '\Other\' }
}
foreach ($driftName in ($installerTestDrifts.Keys | Sort-Object)) {
    $driftTask = New-MemoryTask $installerTestShortName $installerTestSid
    & $installerTestDrifts[$driftName] $driftTask
    Invoke-MemoryCase "drift-$driftName" $driftTask $false
}

[pscustomobject]@{results=@($installerTestResults.ToArray())} | ConvertTo-Json -Depth 5 -Compress
'''


@unittest.skipUnless(os.name == "nt", "Windows task identity resolution")
class RelayTaskInstallerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        TEST_ROOT.mkdir(parents=True, exist_ok=True)
        cls.directory = tempfile.TemporaryDirectory(dir=TEST_ROOT, prefix="identity-")
        cls.addClassCleanup(cls.directory.cleanup)
        directory = Path(cls.directory.name).resolve()
        if not directory.is_relative_to(TEST_ROOT.resolve()) or directory.drive.casefold() == "c:":
            raise RuntimeError("Installer test artifacts must remain inside the non-system test root")
        harness_path = directory / "installer-test.ps1"
        harness_path.write_text(HARNESS, encoding="utf-8")
        shell = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32" / "WindowsPowerShell" / "v1.0" / "powershell.exe"
        result = subprocess.run(
            [str(shell), "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", str(harness_path),
             "-InstallerPath", str(ROOT / "tools" / "install_relay_task.ps1")],
            cwd=ROOT, env=dict(os.environ, TEMP=str(directory), TMP=str(directory)),
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        if result.returncode:
            raise AssertionError(f"Memory-only PowerShell harness failed ({result.returncode}): {result.stderr}")
        cls.results = {item["name"]: item for item in json.loads(result.stdout)["results"]}

    def test_current_user_short_full_and_sid_identities_are_equivalent(self):
        for principal in ("short", "full", "sid"):
            for trigger in ("short", "full", "sid"):
                with self.subTest(principal=principal, trigger=trigger):
                    result = self.results[f"valid-{principal}-{trigger}"]
                    self.assertTrue(result["accepted"], result["error"])
                    self.assertEqual(result["starts"], 1)

    def test_other_unknown_or_empty_principal_and_trigger_are_rejected(self):
        for field in ("principal", "trigger"):
            for identity in ("other_sid", "other_user", "unknown_user", "malformed_sid", "empty"):
                with self.subTest(field=field, identity=identity):
                    result = self.results[f"invalid-{field}-{identity}"]
                    self.assertFalse(result["accepted"])
                    self.assertEqual(result["starts"], 0)
                    self.assertTrue(result["error"])

    def test_running_task_is_not_started_again_but_ready_task_is_started(self):
        running = self.results["valid-running-no-restart"]
        self.assertTrue(running["accepted"], running["error"])
        self.assertEqual(running["starts"], 0)
        ready = self.results["valid-short-sid"]
        self.assertTrue(ready["accepted"], ready["error"])
        self.assertEqual(ready["starts"], 1)

    def test_matching_identity_does_not_allow_runtime_configuration_drift(self):
        drifts = [item for name, item in self.results.items() if name.startswith("drift-")]
        self.assertEqual(len(drifts), 16)
        for result in drifts:
            with self.subTest(case=result["name"]):
                self.assertFalse(result["accepted"])
                self.assertEqual(result["starts"], 0)
                self.assertIn("refusing to start", result["error"])

    def test_existing_task_checks_never_construct_or_register_a_replacement(self):
        self.assertEqual(len(self.results), 36)
        for result in self.results.values():
            with self.subTest(case=result["name"]):
                self.assertEqual(result["unexpected_writes"], 0)


if __name__ == "__main__":
    unittest.main()

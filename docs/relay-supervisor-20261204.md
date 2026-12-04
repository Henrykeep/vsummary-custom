# Local relay supervision after the December 4 outage

The domestic entry returned 502 because the local backend, authenticated gateway,
reverse SSH tunnel and prior terminal-based tunnel supervisor were all absent.
The PC had not rebooted. Runner and its terminals restarted between the last
successful request and the first recorded 502; this supports a terminal-lifetime
connection but does not identify the process that terminated the services.

Access was restored on December 4 at 19:07 Asia/Shanghai. The current-user Windows
task `\VSummary-LocalRelay` now runs `tools/relay_supervisor.py` independently of
Runner. It adopted the existing processes without restarting them:

| Service | PID at acceptance | Endpoint |
| --- | ---: | --- |
| Backend | 17260 | `127.0.0.1:4173` |
| Authenticated gateway | 35304 | `127.0.0.1:4183` |
| Reverse SSH | 5064 | VPS `127.0.0.1:14183` to local gateway |
| Scheduled supervisor | 31360 | Parent 3144, Windows Schedule service |

The old PowerShell tunnel supervisor, PID 13976, was stopped after checking its
complete command line and creation time, the SSH identity, and the scheduled
supervisor's fresh heartbeat. SSH PID 5064 retained its original creation time.
The old script's `.stop` marker was **not** used because that path kills SSH.

## Runtime behavior

- Existing project Python and `psutil` are reused; nothing was installed.
- Only the same user's exact executable and complete argument list are adopted.
  Unknown port owners, non-loopback listeners and duplicate candidates block
  startup. Unknown processes are never terminated.
- SSH startup requires the exact authenticated gateway to own loopback 4183.
- Missing services restart with 2–60 second backoff. Process snapshot failures
  fail closed. An OS file lock excludes duplicate supervisors.
- State includes a heartbeat, service identities, restart counters, observed
  child exit codes and backend health. Adopted processes have no available exit
  code. Health is diagnostic; an HTTP failure alone does not kill a process.
- Runtime state, logs, caches and temporary files remain under the D: project.

`tools/install_relay_task.ps1 -Start` creates the task if absent, validates an
existing task, and starts it only if it is not already running. Windows may
serialize a user as `zhish`, `ZHISHUI\zhish` or a SID; validation resolves the
identity to the current user's SID rather than accepting arbitrary strings.
Other configuration drift is rejected, not silently overwritten.

The task uses Interactive/Limited current-user execution, an AtLogOn trigger,
IgnoreNew, no execution time limit, no battery stop and up to 20 failure restarts
at one-minute intervals. No password or administrator privilege was requested.
Its verified ancestry is `pythonw -> svchost(Schedule) -> services -> wininit`.

## Validation

`runtime\python.exe -m unittest tests.test_relay_supervisor tests.test_relay_task_installer -q`
passed **31 tests**, including a real isolated random-loopback process exit and
restart. The installer tests execute the actual script with every task cmdlet
replaced; 36 identity/configuration cases make no scheduler changes.

After handoff, authenticated public HTML and health returned 200 and anonymous
health returned 401. Independent review also verified the HLS manifest, a
version-bound 1425-byte initialization Range response and unchanged frontend
entry. Heartbeats before and after the installer exited and old supervisor
stopped showed all three original PIDs, restart count zero and healthy backend.
No production service termination or media-playback fault injection was used.

Evidence is in `.cache/relay-supervisor/acceptance-20261204/`: task XML, task
summary, before/after heartbeats, identity-checked handoff, parent ancestry and
public status checks. An earlier repeated Start request while IgnoreNew was
already running left scheduler result `0x800710E0`; it is a refused duplicate
start, not the running supervisor's exit code. The installer now avoids it.

## Operating limits

The PC must be awake, connected and logged in as this user. This does not provide
service while the PC is off, asleep, logged out, or rebooted before login. Global
power settings were not changed. Current adopted service processes retain their
old parents until they exit; the independent supervisor will then replace them.
No intentional production restart was used to prove that recovery path.

The supervisor's own log is capped at 1 MiB with two backups. Child stdout/stderr
rotate at the next service start, so a long-running child's log can still grow.
Normal supervisor exit does not explicitly kill services; Windows task stop or
logout behavior must not be inferred from that implementation detail.

To disable automatic supervision intentionally, disable the named task and stop
it with the Windows task cmdlets. That is an operational action, not part of
normal deployment, and it does not constitute a controlled shutdown of every
adopted service. Do not use the obsolete PowerShell `.stop` marker.

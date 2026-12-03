/**
 * @domain subdomain: Agent Checks
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * Ends a command and everything it started on Windows, the parents first.
 * `taskkill /T` ends the children first: in `a & b` the shell sees `a` end and
 * starts `b` before it is ended itself, so a cancelled check ran its next
 * command.
 */

import { spawn, type ChildProcess } from 'node:child_process';

/** Process start times are coarser than the clock. */
const START_SLACK_MS = 50;

/**
 * Stops the descendants of `rootPid`, which has already ended. A process still
 * names its ended parent, but that PID may be in use again: only a process
 * started while the root ran is one of its children.
 */
function stopDescendantsScript(rootPid: number, startedAt: number, endedAt: number): string {
  const time = (at: number) =>
    `[DateTimeOffset]::FromUnixTimeMilliseconds(${Math.round(at)}).LocalDateTime`;
  return [
    `$from = ${time(startedAt - START_SLACK_MS)}; $to = ${time(endedAt)}`,
    '$all = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate',
    `$level = @($all | Where-Object { $_.ParentProcessId -eq ${rootPid} -and $_.CreationDate -ge $from -and $_.CreationDate -le $to })`,
    'while ($level.Count -gt 0) {',
    '  foreach ($p in $level) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }',
    '  $level = @(foreach ($p in $level) { $all | Where-Object { $_.ParentProcessId -eq $p.ProcessId -and $_.CreationDate -ge $p.CreationDate -and $_.ProcessId -ne $p.ProcessId } })',
    '}',
  ].join('\n');
}

/** Ends `child`, spawned at `startedAt` (epoch ms), then its descendants. Never throws. */
export function killWindowsTree(child: ChildProcess, startedAt: number): void {
  if (child.pid === undefined || child.exitCode !== null) return;
  child.kill('SIGKILL');
  spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      stopDescendantsScript(child.pid, startedAt, Date.now()),
    ],
    { stdio: 'ignore', windowsHide: true },
  ).on('error', () => {});
}

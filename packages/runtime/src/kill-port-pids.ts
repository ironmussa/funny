/**
 * Which processes kill-port may kill, read from the output of `netstat -ano`
 * (Windows) and `lsof -t` (Linux, macOS). It only parses text: kill-port runs
 * the commands, and does its work on import, so tests cannot import it.
 */

/** The distinct PIDs, without PID 0 (sockets nobody owns), unreadable ones and our own. */
function killable(pids: readonly string[], ownPid: number): number[] {
  const parsed = pids.map((pid) => parseInt(pid, 10));
  return [...new Set(parsed)].filter((pid) => pid && pid !== ownPid);
}

interface NetstatRow {
  localPort?: string;
  remotePort?: string;
  listening: boolean;
  pid: string;
}

/** The port of `127.0.0.1:3003` or `[::]:3003`. */
function portOf(address: string | undefined): string | undefined {
  return address?.split(':').pop();
}

function netstatRows(output: string): NetstatRow[] {
  return output.split('\n').map((line) => {
    const columns = line.trim().split(/\s+/);
    return {
      localPort: portOf(columns[1]),
      remotePort: portOf(columns[2]),
      listening: columns.includes('LISTENING'),
      pid: columns.at(-1) ?? '',
    };
  });
}

/** PIDs listening on exactly `port`. */
export function listeningPids(netstat: string, port: number, ownPid: number): number[] {
  const rows = netstatRows(netstat).filter(
    (row) => row.listening && row.localPort === String(port),
  );
  return killable(
    rows.map((row) => row.pid),
    ownPid,
  );
}

/** PIDs with any socket on exactly `port`, at either end: listeners and clients. */
export function connectedPids(netstat: string, port: number, ownPid: number): number[] {
  const rows = netstatRows(netstat).filter((row) =>
    [row.localPort, row.remotePort].includes(String(port)),
  );
  return killable(
    rows.map((row) => row.pid),
    ownPid,
  );
}

/** PIDs of `lsof -t`, which prints one per line. */
export function lsofPids(lsof: string, ownPid: number): number[] {
  return killable(lsof.split('\n'), ownPid);
}

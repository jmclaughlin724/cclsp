import { type ChildProcess, spawn } from 'node:child_process';
import { logger } from '../logger.js';

const GRACEFUL_REQUEST_TIMEOUT_MS = 750;
const GRACEFUL_EXIT_TIMEOUT_MS = 250;
const TERMINATE_TIMEOUT_MS = 750;
const KILL_TIMEOUT_MS = 250;
const POLL_INTERVAL_MS = 25;
const WINDOWS_PROCESS_SNAPSHOT_TIMEOUT_MS = 750;
const WINDOWS_TERMINATION_TIMEOUT_MS = 750;

interface WindowsProcessIdentity {
  processId: number;
  parentProcessId: number;
  creationTime: string;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function isPosixProcessGroupAlive(processId: number): boolean {
  try {
    process.kill(-processId, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

function isProcessTreeAlive(childProcess: ChildProcess, processId: number | undefined): boolean {
  if (processId && process.platform !== 'win32') {
    return isPosixProcessGroupAlive(processId);
  }

  return childProcess.exitCode === null && childProcess.signalCode === null;
}

async function waitForProcessTreeExit(
  childProcess: ChildProcess,
  processId: number | undefined,
  timeoutMilliseconds: number
): Promise<boolean> {
  const deadline = Date.now() + timeoutMilliseconds;

  while (isProcessTreeAlive(childProcess, processId)) {
    if (Date.now() >= deadline) {
      return false;
    }
    await delay(POLL_INTERVAL_MS);
  }

  return true;
}

async function terminateWindowsProcesses(
  processes: readonly WindowsProcessIdentity[]
): Promise<boolean> {
  if (processes.length === 0) {
    return true;
  }

  const encodedIdentities = Buffer.from(JSON.stringify([...processes].reverse())).toString(
    'base64'
  );
  const script = `
$json = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedIdentities}'))
$expectedProcesses = @($json | ConvertFrom-Json)
$succeeded = $true
foreach ($expected in $expectedProcesses) {
  $process = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $($expected.processId)"
  if ($null -eq $process) {
    continue
  }
  $creationTime = $process.CreationDate.ToUniversalTime().ToString('o')
  if ($creationTime -ne $expected.creationTime) {
    continue
  }
  $result = Invoke-CimMethod -InputObject $process -MethodName Terminate -Arguments @{ Reason = 1 }
  if ($result.ReturnValue -ne 0) {
    $succeeded = $false
  }
}
if (-not $succeeded) {
  exit 1
}
`;

  return new Promise((resolve) => {
    let settled = false;
    const termination = spawn(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
      {
        stdio: 'ignore',
        windowsHide: true,
      }
    );
    const finish = (succeeded: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      resolve(succeeded);
    };

    termination.once('error', () => finish(false));
    termination.once('close', (code) => finish(code === 0));
    const timeout = setTimeout(() => {
      termination.kill();
      finish(false);
    }, WINDOWS_TERMINATION_TIMEOUT_MS);
  });
}

async function terminateWindowsRoot(childProcess: ChildProcess): Promise<void> {
  if (childProcess.exitCode !== null || childProcess.signalCode !== null) {
    return;
  }

  try {
    childProcess.kill('SIGKILL');
  } catch (error) {
    logger.error(`[process-tree] Failed to terminate Windows root process: ${error}\n`);
  }
}

function parseWindowsProcessSnapshot(output: string): WindowsProcessIdentity[] | undefined {
  try {
    const parsed: unknown = JSON.parse(output);
    const values = Array.isArray(parsed) ? parsed : [parsed];
    const processes: WindowsProcessIdentity[] = [];

    for (const value of values) {
      if (typeof value !== 'object' || value === null) {
        continue;
      }
      const record = value as Record<string, unknown>;
      if (
        typeof record.processId === 'number' &&
        typeof record.parentProcessId === 'number' &&
        typeof record.creationTime === 'string'
      ) {
        processes.push({
          processId: record.processId,
          parentProcessId: record.parentProcessId,
          creationTime: record.creationTime,
        });
      }
    }

    return processes.length > 0 ? processes : undefined;
  } catch {
    return undefined;
  }
}

async function captureWindowsProcesses(): Promise<WindowsProcessIdentity[] | undefined> {
  const script = `
Get-CimInstance -ClassName Win32_Process -Property ProcessId,ParentProcessId,CreationDate |
  ForEach-Object {
    if ($null -ne $_.CreationDate) {
      [PSCustomObject]@{
        processId = [uint32]$_.ProcessId
        parentProcessId = [uint32]$_.ParentProcessId
        creationTime = $_.CreationDate.ToUniversalTime().ToString('o')
      }
    }
  } |
  ConvertTo-Json -Compress
`;

  return new Promise((resolve) => {
    let output = '';
    let settled = false;
    const snapshot = spawn(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
      {
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      }
    );
    const finish = (processes: WindowsProcessIdentity[] | undefined): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      resolve(processes);
    };

    snapshot.stdout?.on('data', (chunk) => {
      output += chunk.toString();
    });
    snapshot.once('error', () => finish(undefined));
    snapshot.once('close', (code) => {
      finish(code === 0 ? parseWindowsProcessSnapshot(output) : undefined);
    });
    const timeout = setTimeout(() => {
      snapshot.kill();
      finish(undefined);
    }, WINDOWS_PROCESS_SNAPSHOT_TIMEOUT_MS);
  });
}

function refreshWindowsProcessTree(
  trackedProcesses: readonly WindowsProcessIdentity[],
  currentProcesses: readonly WindowsProcessIdentity[]
): WindowsProcessIdentity[] {
  const currentById = new Map(currentProcesses.map((process) => [process.processId, process]));
  const trackedById = new Map(trackedProcesses.map((process) => [process.processId, process]));
  const childrenByParent = new Map<number, WindowsProcessIdentity[]>();
  for (const process of currentProcesses) {
    const children = childrenByParent.get(process.parentProcessId) ?? [];
    children.push(process);
    childrenByParent.set(process.parentProcessId, children);
  }

  const result = new Map<number, WindowsProcessIdentity>();
  const pending = [...trackedProcesses];
  for (const trackedProcess of trackedProcesses) {
    const currentProcess = currentById.get(trackedProcess.processId);
    if (currentProcess?.creationTime === trackedProcess.creationTime) {
      result.set(currentProcess.processId, currentProcess);
    }
  }

  while (pending.length > 0) {
    const parent = pending.shift();
    if (!parent) {
      continue;
    }
    const reusedParent = currentById.get(parent.processId);
    for (const child of childrenByParent.get(parent.processId) ?? []) {
      if (
        child.creationTime < parent.creationTime ||
        (reusedParent &&
          reusedParent.creationTime !== parent.creationTime &&
          child.creationTime >= reusedParent.creationTime)
      ) {
        continue;
      }

      const trackedChild = trackedById.get(child.processId);
      if (
        (trackedChild && trackedChild.creationTime !== child.creationTime) ||
        result.has(child.processId)
      ) {
        continue;
      }
      result.set(child.processId, child);
      pending.push(child);
    }
  }

  return [...result.values()];
}

async function signalProcessTree(
  childProcess: ChildProcess,
  processId: number | undefined,
  signal: NodeJS.Signals
): Promise<void> {
  if (!processId) {
    childProcess.kill(signal);
    return;
  }

  try {
    process.kill(-processId, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
      throw error;
    }
  }
}

async function runGracefulShutdown(shutdown: () => Promise<void>): Promise<void> {
  await Promise.race([shutdown(), delay(GRACEFUL_REQUEST_TIMEOUT_MS)]);
}

/**
 * Stops a spawned language server and every descendant created by command
 * wrappers such as npx, pnpm, or uv.
 */
export async function terminateProcessTree(
  childProcess: ChildProcess,
  gracefulShutdown: () => Promise<void>,
  gracefulExit: () => void
): Promise<void> {
  if (
    process.platform === 'win32' &&
    (childProcess.exitCode !== null || childProcess.signalCode !== null)
  ) {
    return;
  }

  const processId = childProcess.pid;
  const windowsProcessSnapshot =
    processId && process.platform === 'win32' ? await captureWindowsProcesses() : undefined;

  try {
    await runGracefulShutdown(gracefulShutdown);
  } catch {
    // A server that does not implement LSP shutdown still needs forced cleanup.
  }

  const rootProcess = windowsProcessSnapshot?.find(
    (windowsProcess) => windowsProcess.processId === processId
  );
  const trackedWindowsProcesses =
    rootProcess && windowsProcessSnapshot
      ? refreshWindowsProcessTree([rootProcess], windowsProcessSnapshot)
      : undefined;

  try {
    gracefulExit();
  } catch {
    // A closed transport must not skip process-tree cleanup.
  } finally {
    childProcess.stdin?.end();
  }

  if (processId && process.platform === 'win32') {
    await delay(GRACEFUL_EXIT_TIMEOUT_MS);
    if (
      !trackedWindowsProcesses &&
      (childProcess.exitCode !== null || childProcess.signalCode !== null)
    ) {
      return;
    }

    const currentWindowsProcesses = await captureWindowsProcesses();
    if (trackedWindowsProcesses && currentWindowsProcesses) {
      let survivingProcesses = refreshWindowsProcessTree(
        trackedWindowsProcesses,
        currentWindowsProcesses
      );
      for (const isFinalAttempt of [false, true]) {
        if (await terminateWindowsProcesses(survivingProcesses)) {
          return;
        }
        if (isFinalAttempt) {
          break;
        }

        const retrySnapshot = await captureWindowsProcesses();
        if (!retrySnapshot) {
          break;
        }
        survivingProcesses = refreshWindowsProcessTree(trackedWindowsProcesses, retrySnapshot);
      }

      const error = new Error('Identity-checked Windows process-tree termination failed');
      logger.error(`[process-tree] ${error.message}\n`);
      await terminateWindowsRoot(childProcess);
      throw error;
    }

    const error = new Error('Windows process snapshot unavailable; terminating root only');
    logger.error(`[process-tree] ${error.message}\n`);
    await terminateWindowsRoot(childProcess);
    throw error;
  }

  if (await waitForProcessTreeExit(childProcess, processId, GRACEFUL_EXIT_TIMEOUT_MS)) {
    return;
  }

  await signalProcessTree(childProcess, processId, 'SIGTERM');
  if (await waitForProcessTreeExit(childProcess, processId, TERMINATE_TIMEOUT_MS)) {
    return;
  }

  await signalProcessTree(childProcess, processId, 'SIGKILL');
  await waitForProcessTreeExit(childProcess, processId, KILL_TIMEOUT_MS);
}

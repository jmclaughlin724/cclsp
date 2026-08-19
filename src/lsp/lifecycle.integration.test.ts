import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { LSPClient } from '../lsp-client.js';

type ProcessRecord = {
  role: 'server' | 'wrapper';
  pid: number;
  childPid?: number;
  grandchildPid?: number;
};

type RpcResponse = {
  id: number;
  result?: {
    content?: Array<{ type: string; text: string }>;
  };
  error?: unknown;
};

const TEST_TIMEOUT_MS = 12_000;
const POLL_INTERVAL_MS = 25;
const repositoryRoot = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const entryPath = process.env.CCLSP_TEST_ENTRY_PATH ?? join(repositoryRoot, 'index.ts');
const mcpRuntime = process.env.CCLSP_TEST_RUNTIME ?? process.execPath;
const fixturePath = fileURLToPath(
  new URL('./test-fixtures/mock-language-server.mjs', import.meta.url)
);

let testDirectory = '';
let processLogPath = '';
let sourceFilePath = '';
let trackedChildren: ChildProcess[] = [];
let originalProcessLogPath: string | undefined;

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function waitFor(
  condition: () => boolean,
  description: string,
  timeoutMilliseconds = 5_000
): Promise<void> {
  const deadline = Date.now() + timeoutMilliseconds;
  while (!condition()) {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for ${description}`);
    }
    await delay(POLL_INTERVAL_MS);
  }
}

function readProcessRecords(): ProcessRecord[] {
  if (!existsSync(processLogPath)) {
    return [];
  }

  return readFileSync(processLogPath, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      try {
        const parsed: unknown = JSON.parse(line);
        return isProcessRecord(parsed) ? [parsed] : [];
      } catch {
        return [];
      }
    });
}

function isProcessRecord(value: unknown): value is ProcessRecord {
  return typeof value === 'object' && value !== null && 'pid' in value;
}

function processIds(records: ProcessRecord[]): number[] {
  return [
    ...new Set(
      records.flatMap(({ pid, childPid, grandchildPid }) =>
        [pid, childPid, grandchildPid].filter((value): value is number => value !== undefined)
      )
    ),
  ];
}

function isProcessAlive(processId: number): boolean {
  try {
    process.kill(processId, 0);
    if (process.platform !== 'linux') {
      return true;
    }

    const stat = readFileSync(`/proc/${processId}/stat`, 'utf8');
    const stateIndex = stat.lastIndexOf(')') + 2;
    return stat[stateIndex] !== 'Z';
  } catch (error) {
    const code = errCode(error);
    return code !== 'ESRCH' && code !== 'ENOENT';
  }
}

function errCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = error.code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

async function expectProcessesToExit(records: ProcessRecord[]): Promise<void> {
  const ids = processIds(records);
  await waitFor(
    () => ids.every((processId) => !isProcessAlive(processId)),
    `processes to exit: ${ids.join(', ')}`
  );
}

async function writeConfig(
  mode: 'server' | 'wrapper' | 'fail-initialize' | 'hang-initialize' | 'hang-shutdown',
  restartInterval?: number
): Promise<string> {
  const configPath = join(testDirectory, `cclsp-${mode}.json`);
  const command =
    mode === 'wrapper'
      ? [process.execPath, fixturePath, 'wrapper', 'server']
      : [process.execPath, fixturePath, mode];

  await writeFile(
    configPath,
    JSON.stringify({
      servers: [
        {
          extensions: ['ts'],
          command,
          rootDir: testDirectory,
          ...(restartInterval === undefined ? {} : { restartInterval }),
        },
      ],
    })
  );
  return configPath;
}

async function writeSignalHoldOpenEntry(): Promise<string> {
  const holdOpenEntryPath = join(testDirectory, 'signal-hold-open.mjs');
  await writeFile(
    holdOpenEntryPath,
    `import { pathToFileURL } from 'node:url';

await import(pathToFileURL(${JSON.stringify(entryPath)}).href);

let removalReported = false;
setInterval(() => {
  if (!removalReported && process.listenerCount('SIGTERM') === 0) {
    removalReported = true;
    process.stderr.write('CCLSP signal handlers removed\\n');
  }
}, 25);
`
  );
  return holdOpenEntryPath;
}

function waitForChildExit(
  child: ChildProcess,
  timeoutMilliseconds = 5_000
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  }

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error(`Timed out waiting for child process ${child.pid} to exit`));
    }, timeoutMilliseconds);

    child.once('exit', (code, signal) => {
      clearTimeout(timeout);
      resolve({ code, signal });
    });
  });
}

function forceKillProcess(processId: number): void {
  if (!isProcessAlive(processId)) {
    return;
  }

  try {
    process.kill(processId, 'SIGKILL');
  } catch (error) {
    if (errCode(error) !== 'ESRCH') {
      throw error;
    }
  }
}

function isRpcResponse(value: unknown): value is RpcResponse {
  return typeof value === 'object' && value !== null && 'id' in value;
}

async function cleanupTrackedProcesses(): Promise<ProcessRecord[]> {
  const recordsBeforeShutdown = readProcessRecords();

  for (const child of trackedChildren) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
    }
  }
  for (const processId of processIds(recordsBeforeShutdown).reverse()) {
    forceKillProcess(processId);
  }

  await Promise.all(trackedChildren.map((child) => waitForChildExit(child)));
  await delay(POLL_INTERVAL_MS);

  const records = [...recordsBeforeShutdown, ...readProcessRecords()];
  for (const processId of processIds(records).reverse()) {
    forceKillProcess(processId);
  }
  await expectProcessesToExit(records);
  return records;
}

function spawnMcp(
  configPath: string,
  mcpEntryPath = entryPath
): {
  child: ChildProcess;
  request: (method: string, params: unknown) => Promise<RpcResponse>;
  notify: (method: string, params: unknown) => void;
  stderr: () => string;
} {
  const child = spawn(mcpRuntime, [mcpEntryPath], {
    cwd: testDirectory,
    env: {
      ...process.env,
      CCLSP_CONFIG_PATH: configPath,
      CCLSP_TEST_PROCESS_LOG: processLogPath,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  trackedChildren.push(child);

  const responses = new Map<number, RpcResponse>();
  let nextRequestId = 1;
  let stdoutBuffer = '';
  let stderrBuffer = '';

  child.stdout?.on('data', (chunk) => {
    stdoutBuffer += chunk.toString();
    while (stdoutBuffer.includes('\n')) {
      const lineEnd = stdoutBuffer.indexOf('\n');
      const line = stdoutBuffer.slice(0, lineEnd).replace(/\r$/, '');
      stdoutBuffer = stdoutBuffer.slice(lineEnd + 1);
      if (line) {
        const parsed: unknown = JSON.parse(line);
        if (!isRpcResponse(parsed)) {
          continue;
        }
        const message = parsed;
        if (message.id !== undefined) {
          responses.set(message.id, message);
        }
      }
    }
  });
  child.stderr?.on('data', (chunk) => {
    stderrBuffer += chunk.toString();
  });

  const send = (message: Record<string, unknown>): void => {
    child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  };

  return {
    child,
    request: async (method, params) => {
      const id = nextRequestId++;
      send({ id, method, params });
      await waitFor(
        () => responses.has(id) || child.exitCode !== null || child.signalCode !== null,
        `MCP response ${id}`,
        TEST_TIMEOUT_MS
      );
      const response = responses.get(id);
      if (!response) {
        throw new Error(`MCP server exited before response ${id}. stderr: ${stderrBuffer}`);
      }
      return response;
    },
    notify: (method, params) => send({ method, params }),
    stderr: () => stderrBuffer,
  };
}

async function initializeMcp(mcp: ReturnType<typeof spawnMcp>): Promise<void> {
  const response = await mcp.request('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'cclsp-lifecycle-test', version: '1.0.0' },
  });
  expect(response.error).toBeUndefined();
  mcp.notify('notifications/initialized', {});
}

async function activateLanguageServer(mcp: ReturnType<typeof spawnMcp>): Promise<void> {
  const response = await mcp.request('tools/call', {
    name: 'get_hover',
    arguments: {
      file_path: sourceFilePath,
      line: 1,
      character: 1,
    },
  });
  expect(response.error).toBeUndefined();
  expect(response.result?.content?.[0]?.text).toContain('mock hover');
  await waitFor(
    () => readProcessRecords().some(({ role }) => role === 'server'),
    'mock language server startup'
  );
}

describe('cclsp lifecycle integration', () => {
  beforeEach(async () => {
    testDirectory = mkdtempSync(join(tmpdir(), 'cclsp-lifecycle-'));
    processLogPath = join(testDirectory, 'processes.jsonl');
    sourceFilePath = join(testDirectory, 'source.ts');
    await writeFile(sourceFilePath, 'const value = 1;\n');
    trackedChildren = [];
    originalProcessLogPath = process.env.CCLSP_TEST_PROCESS_LOG;
    process.env.CCLSP_TEST_PROCESS_LOG = processLogPath;
  });

  afterEach(async () => {
    try {
      await cleanupTrackedProcesses();
      rmSync(testDirectory, { recursive: true, force: true });
    } finally {
      if (originalProcessLogPath === undefined) {
        Reflect.deleteProperty(process.env, 'CCLSP_TEST_PROCESS_LOG');
      } else {
        process.env.CCLSP_TEST_PROCESS_LOG = originalProcessLogPath;
      }
    }
  });

  describe('LSP process lifecycle', () => {
    for (const mode of ['server', 'wrapper'] as const) {
      it(`starts ${mode} lazily and disposes its complete process tree idempotently`, async () => {
        const client = new LSPClient(await writeConfig(mode));
        expect(readProcessRecords()).toHaveLength(0);

        const hover = await client.hover(sourceFilePath, { line: 0, character: 0 });
        expect(hover?.contents).toBe('mock hover');
        await waitFor(
          () => readProcessRecords().some(({ role }) => role === 'server'),
          `${mode} startup`
        );
        const records = readProcessRecords();

        const firstDispose = client.dispose();
        const secondDispose = client.dispose();
        expect(secondDispose).toBe(firstDispose);
        await Promise.all([firstDispose, secondDispose]);
        await expectProcessesToExit(records);
      });
    }

    it('cleans up the process tree when LSP initialization fails', async () => {
      const client = new LSPClient(await writeConfig('fail-initialize'));

      await expect(client.hover(sourceFilePath, { line: 0, character: 0 })).rejects.toThrow(
        'mock initialize failure'
      );
      const records = readProcessRecords();
      expect(records.some(({ role }) => role === 'server')).toBe(true);
      await expectProcessesToExit(records);
      await client.dispose();
    });

    it(
      'uses complete tree teardown for manual restarts',
      async () => {
        const client = new LSPClient(await writeConfig('wrapper'));
        await client.hover(sourceFilePath, { line: 0, character: 0 });
        await waitFor(
          () => readProcessRecords().filter(({ role }) => role === 'server').length === 1,
          'first server generation'
        );
        const firstGeneration = readProcessRecords();

        const restart = await client.restartServers(['ts']);
        expect(restart.success).toBe(true);
        await waitFor(
          () => readProcessRecords().filter(({ role }) => role === 'server').length === 2,
          'second server generation'
        );
        await expectProcessesToExit(firstGeneration);

        const allRecords = readProcessRecords();
        const replacementIds = processIds(allRecords).filter(
          (processId) => !processIds(firstGeneration).includes(processId)
        );
        expect(replacementIds.some(isProcessAlive)).toBe(true);

        await client.dispose();
        await expectProcessesToExit(allRecords);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'uses complete tree teardown for scheduled restarts',
      async () => {
        const client = new LSPClient(await writeConfig('wrapper', 0.1));
        const serverManager = client.serverManager;
        await client.hover(sourceFilePath, { line: 0, character: 0 });
        await waitFor(
          () => readProcessRecords().filter(({ role }) => role === 'server').length === 1,
          'first scheduled server generation'
        );
        const firstGeneration = readProcessRecords();
        const firstStartTime = [...serverManager.getRunningServers().values()][0]?.startTime;
        expect(firstStartTime).toBeDefined();

        await waitFor(
          () =>
            [...serverManager.getRunningServers().values()].some(
              ({ startTime }) => startTime !== firstStartTime
            ),
          'scheduled replacement server',
          9_000
        );
        await expectProcessesToExit(firstGeneration);

        const allRecords = readProcessRecords();
        await client.dispose();
        await expectProcessesToExit(allRecords);
      },
      TEST_TIMEOUT_MS
    );
  });

  describe('MCP host lifecycle', () => {
    it(
      'starts configured servers for a cold workspace-symbol request',
      async () => {
        const mcp = spawnMcp(await writeConfig('server'));
        await initializeMcp(mcp);
        expect(readProcessRecords()).toHaveLength(0);

        const response = await mcp.request('tools/call', {
          name: 'find_workspace_symbols',
          arguments: { query: 'mock' },
        });

        expect(response.error).toBeUndefined();
        expect(response.result?.content?.[0]?.text).toContain('mockSymbol');
        const records = readProcessRecords();
        expect(records.some(({ role }) => role === 'server')).toBe(true);

        mcp.child.stdin?.end();
        const exit = await waitForChildExit(mcp.child);
        expect(exit).toEqual({ code: 0, signal: null });
        await expectProcessesToExit(records);
      },
      TEST_TIMEOUT_MS
    );

    it('stops an LSP tree that is still waiting for its initialize response', async () => {
      const mcp = spawnMcp(await writeConfig('hang-initialize'));
      await initializeMcp(mcp);

      const activation = mcp
        .request('tools/call', {
          name: 'get_hover',
          arguments: {
            file_path: sourceFilePath,
            line: 1,
            character: 1,
          },
        })
        .catch((error: unknown) => error);
      await waitFor(
        () => readProcessRecords().some(({ role }) => role === 'server'),
        'initializing language server startup'
      );
      const records = readProcessRecords();

      mcp.child.stdin?.end();
      const exit = await waitForChildExit(mcp.child, 4_000);
      expect(exit).toEqual({ code: 0, signal: null });
      await expectProcessesToExit(records);
      expect(await activation).toBeInstanceOf(Error);
    });

    it(
      'shuts down an active language-server tree when stdin reaches EOF',
      async () => {
        const mcp = spawnMcp(await writeConfig('wrapper'));
        await initializeMcp(mcp);
        await waitFor(() => mcp.stderr().includes('CCLSP Server running on stdio'), 'MCP startup');
        expect(readProcessRecords()).toHaveLength(0);

        await activateLanguageServer(mcp);
        const records = readProcessRecords();
        mcp.child.stdin?.end();

        const exit = await waitForChildExit(mcp.child);
        expect(exit).toEqual({ code: 0, signal: null });
        await expectProcessesToExit(records);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'awaits fallback cleanup for an active MCP host and detached language-server tree',
      async () => {
        const mcp = spawnMcp(await writeConfig('wrapper'));
        await initializeMcp(mcp);
        await activateLanguageServer(mcp);
        const records = readProcessRecords();

        const cleanedRecords = await cleanupTrackedProcesses();

        expect(cleanedRecords).toEqual(expect.arrayContaining(records));
        expect(mcp.child.signalCode).toBe('SIGKILL');
        await expectProcessesToExit(records);
      },
      TEST_TIMEOUT_MS
    );

    for (const signal of ['SIGHUP', 'SIGINT', 'SIGTERM'] as const) {
      it(
        `shuts down an active language-server tree on ${signal}`,
        async () => {
          const mcp = spawnMcp(await writeConfig('wrapper'));
          await initializeMcp(mcp);
          await activateLanguageServer(mcp);
          const records = readProcessRecords();

          mcp.child.kill(signal);
          const exit = await waitForChildExit(mcp.child);
          expect(exit).toEqual({ code: 0, signal: null });
          await expectProcessesToExit(records);
        },
        TEST_TIMEOUT_MS
      );
    }

    it(
      'keeps signal handling active while shutdown is in progress',
      async () => {
        const mcp = spawnMcp(await writeConfig('hang-shutdown'));
        await initializeMcp(mcp);
        await activateLanguageServer(mcp);
        const records = readProcessRecords();

        expect(mcp.child.kill('SIGTERM')).toBe(true);
        await waitFor(
          () => mcp.stderr().includes('Shutting down cclsp: SIGTERM'),
          'signal shutdown to start'
        );
        expect(mcp.child.kill('SIGTERM')).toBe(true);

        const exit = await waitForChildExit(mcp.child);
        expect(exit).toEqual({ code: 0, signal: null });
        await expectProcessesToExit(records);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'restores default signal handling after shutdown settles',
      async () => {
        const configPath = join(testDirectory, 'empty-config.json');
        await writeFile(configPath, JSON.stringify({ servers: [] }));
        const mcp = spawnMcp(configPath, await writeSignalHoldOpenEntry());
        await initializeMcp(mcp);

        expect(mcp.child.kill('SIGTERM')).toBe(true);
        await waitFor(
          () => mcp.stderr().includes('CCLSP signal handlers removed'),
          'signal handlers to be removed after shutdown'
        );
        expect(mcp.child.kill('SIGTERM')).toBe(true);

        const exit = await waitForChildExit(mcp.child);
        expect(exit).toEqual({ code: null, signal: 'SIGTERM' });
      },
      TEST_TIMEOUT_MS
    );

    it(
      'does not leave cclsp processes alive across repeated cold EOF disconnects',
      async () => {
        const configPath = join(testDirectory, 'empty-config.json');
        await writeFile(configPath, JSON.stringify({ servers: [] }));

        const cycles = Array.from({ length: 25 }, () => {
          const child = spawn(mcpRuntime, [entryPath], {
            cwd: testDirectory,
            env: { ...process.env, CCLSP_CONFIG_PATH: configPath },
            stdio: ['pipe', 'pipe', 'pipe'],
          });
          trackedChildren.push(child);
          child.stdout?.resume();
          child.stderr?.resume();
          child.stdin?.end();
          return waitForChildExit(child);
        });

        const exits = await Promise.all(cycles);
        expect(exits.every(({ code, signal }) => code === 0 && signal === null)).toBe(true);
        expect(readProcessRecords()).toHaveLength(0);
      },
      TEST_TIMEOUT_MS
    );
  });
});

import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const fixturePath = fileURLToPath(import.meta.url);
const processLogPath = process.env.CCLSP_TEST_PROCESS_LOG;
const mode = process.argv[2] ?? 'server';

function logProcess(record) {
  if (processLogPath) {
    appendFileSync(processLogPath, `${JSON.stringify(record)}\n`);
  }
}

if (mode === 'wrapper') {
  const childMode = process.argv[3] ?? 'server';
  const server = spawn(process.execPath, [fixturePath, childMode], {
    env: process.env,
    stdio: ['inherit', 'inherit', 'inherit'],
  });

  logProcess({ role: 'wrapper', pid: process.pid, childPid: server.pid });
  server.once('exit', (code) => process.exit(code ?? 0));
  process.on('SIGTERM', () => {
    if (server.exitCode === null && server.signalCode === null) {
      server.kill('SIGTERM');
    }
  });
} else {
  const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1_000)'], {
    stdio: 'ignore',
  });
  logProcess({ role: 'server', pid: process.pid, grandchildPid: grandchild.pid });

  let stopping = false;
  function stopServer() {
    if (stopping) {
      return;
    }
    stopping = true;

    if (grandchild.exitCode !== null || grandchild.signalCode !== null) {
      process.exit(0);
    }

    const forceExitTimer = setTimeout(() => grandchild.kill('SIGKILL'), 250);
    forceExitTimer.unref();
    grandchild.once('exit', () => {
      clearTimeout(forceExitTimer);
      process.exit(0);
    });
    grandchild.kill('SIGTERM');
  }

  process.on('SIGTERM', stopServer);

  let input = Buffer.alloc(0);

  function send(message) {
    const content = JSON.stringify(message);
    process.stdout.write(`Content-Length: ${Buffer.byteLength(content)}\r\n\r\n${content}`);
  }

  function handleMessage(message) {
    if (message.method === 'initialize' && message.id !== undefined) {
      if (mode === 'hang-initialize') {
        return;
      }

      if (mode === 'fail-initialize') {
        send({
          jsonrpc: '2.0',
          id: message.id,
          error: { code: -32_000, message: 'mock initialize failure' },
        });
        return;
      }

      send({
        jsonrpc: '2.0',
        id: message.id,
        result: {
          capabilities: {
            hoverProvider: true,
            textDocumentSync: 1,
            workspaceSymbolProvider: true,
            diagnosticProvider: { interFileDependencies: false, workspaceDiagnostics: false },
            codeActionProvider: { codeActionKinds: ['quickfix'] },
          },
        },
      });
      return;
    }

    if (message.method === 'initialized') {
      send({ jsonrpc: '2.0', method: 'initialized', params: {} });
      return;
    }

    if (message.method === 'shutdown' && message.id !== undefined) {
      if (mode === 'hang-shutdown') {
        return;
      }

      send({ jsonrpc: '2.0', id: message.id, result: null });
      return;
    }

    if (message.method === 'exit') {
      stopServer();
    }

    if (message.method === 'textDocument/hover' && message.id !== undefined) {
      send({
        jsonrpc: '2.0',
        id: message.id,
        result: { contents: 'mock hover' },
      });
      return;
    }

    if (message.method === 'textDocument/diagnostic' && message.id !== undefined) {
      send({
        jsonrpc: '2.0',
        id: message.id,
        result: {
          kind: 'full',
          items: [
            {
              range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
              severity: 2,
              message: `mock diagnostic (${mode})`,
              source: 'mock',
            },
          ],
        },
      });
      return;
    }

    if (message.method === 'textDocument/codeAction' && message.id !== undefined) {
      send({
        jsonrpc: '2.0',
        id: message.id,
        result: [{ title: `Mock fix (${mode})`, kind: 'quickfix', edit: { changes: {} } }],
      });
      return;
    }

    if (message.method === 'workspace/symbol' && message.id !== undefined) {
      send({
        jsonrpc: '2.0',
        id: message.id,
        result: [
          {
            name: 'mockSymbol',
            kind: 12,
            location: {
              uri: pathToFileURL(join(process.cwd(), 'source.ts')).href,
              range: {
                start: { line: 0, character: 0 },
                end: { line: 0, character: 10 },
              },
            },
          },
        ],
      });
      return;
    }

    if (message.id !== undefined) {
      send({ jsonrpc: '2.0', id: message.id, result: null });
    }
  }

  process.stdin.on('data', (chunk) => {
    input = Buffer.concat([input, chunk]);

    while (true) {
      const headerEnd = input.indexOf('\r\n\r\n');
      if (headerEnd === -1) {
        return;
      }

      const header = input.subarray(0, headerEnd).toString();
      const contentLength = Number.parseInt(header.match(/Content-Length: (\d+)/)?.[1] ?? '', 10);
      const messageStart = headerEnd + 4;
      if (!Number.isFinite(contentLength) || input.length < messageStart + contentLength) {
        return;
      }

      const body = input.subarray(messageStart, messageStart + contentLength).toString();
      input = input.subarray(messageStart + contentLength);
      handleMessage(JSON.parse(body));
    }
  });
}

import { beforeEach, describe, expect, it, jest } from 'bun:test';

import { type TransportProcess, JsonRpcTransport } from './json-rpc.js';
import type { LSPMessage } from './types.js';

class FakeStdout {
  private dataListeners: Array<(chunk: unknown) => void> = [];

  on(event: string, listener: (chunk: unknown) => void): unknown {
    if (event === 'data') this.dataListeners.push(listener);
    return this;
  }

  emit(event: string, chunk?: unknown): void {
    if (event !== 'data') return;
    const payload = chunk ?? '';
    for (const listener of this.dataListeners) listener(payload);
  }
}

function writtenAt(data: string[], index: number): string {
  const value = data[index];
  if (value === undefined) {
    throw new Error('expected a written request at index ' + index);
  }
  return value;
}

function createMockProcess() {
  const stdout = new FakeStdout();
  const stdinData: string[] = [];
  const stdin = {
    write: jest.fn((data: string) => {
      stdinData.push(data);
      return true;
    }),
  };
  const proc: TransportProcess = { stdout, stdin };

  return {
    process: proc,
    stdout,
    stdin,
    stdinData,
    /** Simulate the server sending a Content-Length framed message */
    simulateResponse(message: LSPMessage) {
      const content = JSON.stringify(message);
      const frame = `Content-Length: ${Buffer.byteLength(content)}\r\n\r\n${content}`;
      stdout.emit('data', Buffer.from(frame));
    },
  };
}

describe('JsonRpcTransport', () => {
  let mock: ReturnType<typeof createMockProcess>;
  let messageHandler: ReturnType<typeof jest.fn>;
  let transport: JsonRpcTransport;

  beforeEach(() => {
    mock = createMockProcess();
    messageHandler = jest.fn();
    transport = new JsonRpcTransport(mock.process, messageHandler);
  });

  describe('sendMessage', () => {
    it('writes Content-Length framed JSON to stdin', () => {
      const message: LSPMessage = {
        jsonrpc: '2.0',
        method: 'test',
        params: {},
      };
      transport.sendMessage(message);

      expect(mock.stdin.write).toHaveBeenCalledTimes(1);
      const written = writtenAt(mock.stdinData, 0);
      expect(written).toContain('Content-Length:');
      expect(written).toContain('"jsonrpc":"2.0"');
      expect(written).toContain('"method":"test"');
    });

    it('calculates Content-Length correctly for multi-byte characters', () => {
      const message: LSPMessage = {
        jsonrpc: '2.0',
        method: 'test',
        params: { text: '\u00e9' },
      };
      transport.sendMessage(message);

      const written = writtenAt(mock.stdinData, 0);
      const content = JSON.stringify(message);
      const expectedLength = Buffer.byteLength(content);
      expect(written).toContain(`Content-Length: ${expectedLength}`);
    });
  });

  describe('sendNotification', () => {
    it('sends JSON-RPC notification without id', () => {
      transport.sendNotification('textDocument/didOpen', {
        uri: 'file:///a.ts',
      });

      const written = writtenAt(mock.stdinData, 0);
      expect(written).toContain('"jsonrpc":"2.0"');
      expect(written).toContain('"method":"textDocument/didOpen"');
      expect(written).not.toContain('"id"');
    });
  });

  describe('sendRequest and response correlation', () => {
    it('resolves promise when matching response arrives', async () => {
      const promise = transport.sendRequest('textDocument/definition', {
        uri: 'file:///a.ts',
      });

      const written = writtenAt(mock.stdinData, 0);
      const contentStart = written.indexOf('{');
      const sent = JSON.parse(written.substring(contentStart));

      mock.simulateResponse({
        jsonrpc: '2.0',
        id: sent.id,
        result: [{ uri: 'file:///b.ts', range: {} }],
      });

      const result = await promise;
      expect(result).toEqual([{ uri: 'file:///b.ts', range: {} }]);
    });

    it('rejects promise when error response arrives', async () => {
      const promise = transport.sendRequest('textDocument/definition', {});

      const written = writtenAt(mock.stdinData, 0);
      const contentStart = written.indexOf('{');
      const sent = JSON.parse(written.substring(contentStart));

      mock.simulateResponse({
        jsonrpc: '2.0',
        id: sent.id,
        error: { code: -32600, message: 'Invalid Request' },
      });

      expect(promise).rejects.toThrow('Invalid Request');
    });

    it('rejects promise on timeout', async () => {
      const promise = transport.sendRequest('slow/method', {}, 50);

      expect(promise).rejects.toThrow('LSP request timeout: slow/method (50ms)');
    });

    it('assigns unique IDs to each request', async () => {
      const firstRequest = transport.sendRequest('method1', {});
      const secondRequest = transport.sendRequest('method2', {});

      const raw1 = writtenAt(mock.stdinData, 0);
      const raw2 = writtenAt(mock.stdinData, 1);
      const msg1 = JSON.parse(raw1.substring(raw1.indexOf('{')));
      const msg2 = JSON.parse(raw2.substring(raw2.indexOf('{')));

      expect(msg1.id).not.toBe(msg2.id);
      mock.simulateResponse({ jsonrpc: '2.0', id: msg1.id, result: null });
      mock.simulateResponse({ jsonrpc: '2.0', id: msg2.id, result: null });
      await expect(firstRequest).resolves.toBeNull();
      await expect(secondRequest).resolves.toBeNull();
    });
  });

  describe('incoming message handling', () => {
    it('delegates notifications to message handler', () => {
      mock.simulateResponse({
        jsonrpc: '2.0',
        method: 'textDocument/publishDiagnostics',
        params: { uri: 'file:///a.ts', diagnostics: [] },
      });

      expect(messageHandler).toHaveBeenCalledTimes(1);
      expect(messageHandler).toHaveBeenCalledWith(
        expect.objectContaining({
          method: 'textDocument/publishDiagnostics',
        })
      );
    });

    it('handles split messages across multiple data events', () => {
      const message: LSPMessage = {
        jsonrpc: '2.0',
        method: 'notification',
        params: {},
      };
      const content = JSON.stringify(message);
      const frame = `Content-Length: ${Buffer.byteLength(content)}\r\n\r\n${content}`;

      const mid = Math.floor(frame.length / 2);
      mock.stdout.emit('data', Buffer.from(frame.substring(0, mid)));
      mock.stdout.emit('data', Buffer.from(frame.substring(mid)));

      expect(messageHandler).toHaveBeenCalledTimes(1);
    });

    it('handles multiple messages in a single data event', () => {
      const msg1: LSPMessage = { jsonrpc: '2.0', method: 'notif1', params: {} };
      const msg2: LSPMessage = { jsonrpc: '2.0', method: 'notif2', params: {} };
      const content1 = JSON.stringify(msg1);
      const content2 = JSON.stringify(msg2);
      const frame =
        `Content-Length: ${Buffer.byteLength(content1)}\r\n\r\n${content1}` +
        `Content-Length: ${Buffer.byteLength(content2)}\r\n\r\n${content2}`;

      mock.stdout.emit('data', Buffer.from(frame));

      expect(messageHandler).toHaveBeenCalledTimes(2);
    });

    it('handles multibyte content split mid-character across data events', () => {
      const message: LSPMessage = {
        jsonrpc: '2.0',
        method: 'textDocument/publishDiagnostics',
        params: { uri: 'file:///a.ts', diagnostics: [{ message: 'héllo → wörld ✓' }] },
      };
      const content = JSON.stringify(message);
      const frame = Buffer.from(
        `Content-Length: ${Buffer.byteLength(content)}\r\n\r\n${content}`,
        'utf8'
      );

      const splitAt = frame.length - 5;
      mock.stdout.emit('data', frame.subarray(0, splitAt));
      mock.stdout.emit('data', frame.subarray(splitAt));

      expect(messageHandler).toHaveBeenCalledTimes(1);
      const received = messageHandler.mock.calls[0]?.[0];
      expect(received.params.diagnostics[0].message).toBe('héllo → wörld ✓');
    });

    it('does not resolve a pending request when a server request carries the same id', async () => {
      const promise = transport.sendRequest('textDocument/completion', {});

      const written = writtenAt(mock.stdinData, 0);
      const sent = JSON.parse(written.substring(written.indexOf('{')));

      // Server initiates its own request with the same id (id spaces are per-direction)
      const serverRequest = JSON.stringify({
        jsonrpc: '2.0',
        id: sent.id,
        method: 'window/workDoneProgress/create',
        params: {},
      });
      mock.stdout.emit(
        'data',
        Buffer.from(`Content-Length: ${Buffer.byteLength(serverRequest)}\r\n\r\n${serverRequest}`)
      );

      let resolved = false;
      void promise.then(() => {
        resolved = true;
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(resolved).toBe(false);

      mock.simulateResponse({ jsonrpc: '2.0', id: sent.id, result: [] });
      await expect(promise).resolves.toEqual([]);
    });
  });

  describe('rejectAllPending', () => {
    it('rejects all outstanding requests', async () => {
      const p1 = transport.sendRequest('method1', {}, 5000);
      const p2 = transport.sendRequest('method2', {}, 5000);

      transport.rejectAllPending('Server crashed');

      expect(p1).rejects.toThrow('Server crashed');
      expect(p2).rejects.toThrow('Server crashed');
    });

    it('does nothing when no requests are pending', () => {
      transport.rejectAllPending('No-op');
    });
  });
});

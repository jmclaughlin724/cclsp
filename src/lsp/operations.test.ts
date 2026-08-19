import { describe, expect, it, jest } from 'bun:test';
import { spawn } from 'node:child_process';

import { PglsAdapter } from './adapters/pgls.js';
import { executeCommand, parseCompletionItems } from './operations.js';
import type { ServerState } from './types.js';

describe('parseCompletionItems', () => {
  it('keeps label-keyed items from a plain array result', () => {
    const items = parseCompletionItems([{ label: 'add', kind: 3 }, { label: 'sub' }]);
    expect(items).toHaveLength(2);
    expect(items[0]?.label).toBe('add');
  });

  it('unwraps CompletionList results and keeps label-keyed items', () => {
    const items = parseCompletionItems({
      isIncomplete: false,
      items: [{ label: 'APP_ENVIRONMENTS', kind: 6 }],
    });
    expect(items.map((item) => item.label)).toEqual(['APP_ENVIRONMENTS']);
  });

  it('drops entries without a string label and returns [] for null', () => {
    expect(parseCompletionItems([{ title: 'not-a-completion' }, 42])).toEqual([]);
    expect(parseCompletionItems(null)).toEqual([]);
  });
});

function makeServerState(overrides?: Partial<ServerState>): ServerState {
  return {
    process: spawn('echo', ['mock']),
    transport: {
      sendRequest: jest.fn().mockResolvedValue(undefined),
      sendNotification: jest.fn(),
      sendMessage: jest.fn(),
      rejectAllPending: jest.fn(),
    },
    documentManager: {
      ensureOpen: jest.fn().mockResolvedValue(false),
      sendChange: jest.fn(),
      isOpen: jest.fn().mockReturnValue(false),
      getVersion: jest.fn().mockReturnValue(0),
    },
    diagnosticsCache: {
      get: jest.fn(),
      update: jest.fn(),
      waitForIdle: jest.fn().mockResolvedValue(undefined),
    },
    initialized: true,
    initializationPromise: Promise.resolve(),
    startTime: Date.now(),
    config: { extensions: ['sql'], command: ['postgres-language-server', 'lsp-proxy'] },
    ...overrides,
  };
}

describe('executeCommand', () => {
  it('rejects pgls.executeStatement on the pgls adapter', async () => {
    const sendRequest = jest.fn().mockResolvedValue({ ok: true });
    const state = makeServerState({
      adapter: new PglsAdapter(),
      transport: {
        sendRequest,
        sendNotification: jest.fn(),
        sendMessage: jest.fn(),
        rejectAllPending: jest.fn(),
      },
    });

    await expect(executeCommand(state, 'pgls.executeStatement', ['SELECT 1'])).rejects.toThrow(
      'Command "pgls.executeStatement" is not allowed for this server'
    );
    expect(sendRequest).not.toHaveBeenCalled();
  });

  it('dispatches pgls.invalidateSchemaCache on the pgls adapter', async () => {
    const sendRequest = jest.fn().mockResolvedValue({ invalidated: true });
    const state = makeServerState({
      adapter: new PglsAdapter(),
      transport: {
        sendRequest,
        sendNotification: jest.fn(),
        sendMessage: jest.fn(),
        rejectAllPending: jest.fn(),
      },
    });

    await expect(executeCommand(state, 'pgls.invalidateSchemaCache')).resolves.toEqual({
      invalidated: true,
    });
    expect(sendRequest).toHaveBeenCalledWith(
      'workspace/executeCommand',
      { command: 'pgls.invalidateSchemaCache', arguments: undefined },
      30000
    );
  });

  it('passes through commands when the adapter has no allowlist', async () => {
    const sendRequest = jest.fn().mockResolvedValue('ok');
    const state = makeServerState({
      transport: {
        sendRequest,
        sendNotification: jest.fn(),
        sendMessage: jest.fn(),
        rejectAllPending: jest.fn(),
      },
    });

    await expect(executeCommand(state, 'oxc.fixAll')).resolves.toBe('ok');
    expect(sendRequest).toHaveBeenCalled();
  });
});

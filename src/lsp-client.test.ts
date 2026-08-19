import { beforeEach, describe, expect, it, jest, spyOn } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { LSPClient } from './lsp-client.js';
import * as operations from './lsp/operations.js';
import type { ServerState } from './lsp/types.js';
import { pathToUri, uriToPath } from './utils.js';

function createMockTransport(
  overrides?: Partial<{
    sendRequest: (...args: unknown[]) => Promise<unknown>;
    sendNotification: (...args: unknown[]) => void;
    sendMessage: (...args: unknown[]) => void;
    rejectAllPending: (...args: unknown[]) => void;
  }>
) {
  return {
    sendRequest: overrides?.sendRequest ?? jest.fn().mockResolvedValue(undefined),
    sendNotification: overrides?.sendNotification ?? jest.fn(),
    sendMessage: overrides?.sendMessage ?? jest.fn(),
    rejectAllPending: overrides?.rejectAllPending ?? jest.fn(),
  };
}

function createMockDiagnosticsCache(initial?: Map<string, unknown[]>) {
  const diagnostics = initial ?? new Map();
  return {
    get: jest.fn((uri: string) => diagnostics.get(uri)),
    update: jest.fn(),
    waitForIdle: jest.fn().mockResolvedValue(undefined),
  };
}

function createMockDocumentManager() {
  return {
    ensureOpen: jest.fn().mockResolvedValue(false),
    sendChange: jest.fn(),
    isOpen: jest.fn().mockReturnValue(false),
    getVersion: jest.fn().mockReturnValue(0),
  };
}

function makeServerState(overrides?: Partial<ServerState>): ServerState {
  return {
    process: spawn('echo', ['mock']),
    transport: createMockTransport(),
    documentManager: createMockDocumentManager(),
    diagnosticsCache: createMockDiagnosticsCache(),
    initialized: true,
    initializationPromise: Promise.resolve(),
    startTime: Date.now(),
    config: { extensions: ['ts'], command: ['echo', 'mock'] },
    ...overrides,
  };
}

const TEST_DIR = join(tmpdir(), 'cclsp-test');

const TEST_CONFIG_PATH = join(TEST_DIR, 'test-config.json');

const MOCK_TEST_TS = join(tmpdir(), 'test.ts');
const MOCK_IMPL_TS = join(tmpdir(), 'impl.ts');
const MOCK_IMPL1_TS = join(tmpdir(), 'impl1.ts');
const MOCK_IMPL2_TS = join(tmpdir(), 'impl2.ts');
const MOCK_CALLER1_TS = join(tmpdir(), 'caller1.ts');
const MOCK_CALLEE1_TS = join(tmpdir(), 'callee1.ts');

describe('LSPClient', () => {
  beforeEach(async () => {
    Reflect.deleteProperty(process.env, 'CCLSP_CONFIG_PATH');

    if (existsSync(TEST_DIR)) {
      rmSync(TEST_DIR, { recursive: true, force: true });
    }

    mkdirSync(TEST_DIR, { recursive: true });

    const testConfig = {
      servers: [
        {
          extensions: ['ts', 'js', 'tsx', 'jsx'],
          command: ['npx', '--', 'typescript-language-server', '--stdio'],
          rootDir: '.',
        },
      ],
    };

    const configContent = JSON.stringify(testConfig, null, 2);

    await writeFile(TEST_CONFIG_PATH, configContent);

    await new Promise((resolve) => setTimeout(resolve, 50));

    let fileExists = existsSync(TEST_CONFIG_PATH);
    let retries = 0;
    while (!fileExists && retries < 10) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      fileExists = existsSync(TEST_CONFIG_PATH);
      retries++;
    }

    if (!fileExists) {
      throw new Error(
        `Failed to create config file at ${TEST_CONFIG_PATH} after ${retries} retries`
      );
    }
  });

  it('should fail to create LSPClient when config file does not exist', () => {
    const savedEnv = process.env.CCLSP_CONFIG_PATH;
    Reflect.deleteProperty(process.env, 'CCLSP_CONFIG_PATH');
    const badPath = join(tmpdir(), 'nonexistent', 'config.json');
    try {
      expect(() => {
        new LSPClient(badPath);
      }).toThrow(`Failed to load config from ${badPath}`);
    } finally {
      if (savedEnv !== undefined) {
        process.env.CCLSP_CONFIG_PATH = savedEnv;
      }
    }
  });

  it('should fail to create LSPClient when no configPath provided', () => {
    const savedEnv = process.env.CCLSP_CONFIG_PATH;
    Reflect.deleteProperty(process.env, 'CCLSP_CONFIG_PATH');
    try {
      expect(() => {
        new LSPClient();
      }).toThrow('configPath is required when CCLSP_CONFIG_PATH environment variable is not set');
    } finally {
      if (savedEnv !== undefined) {
        process.env.CCLSP_CONFIG_PATH = savedEnv;
      }
    }
  });

  it('should create LSPClient with valid config file', () => {
    const client = new LSPClient(TEST_CONFIG_PATH);
    expect(client).toBeDefined();
  });

  describe('initialization promise behavior', () => {
    it.skip('should wait for initialization on first call and pass through on subsequent calls', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);

      let initResolve: (() => void) | undefined;
      const initPromise = new Promise<void>((resolve) => {
        initResolve = resolve;
      });

      const mockTransport = createMockTransport({
        sendRequest: jest.fn().mockResolvedValue([]),
      });

      const mockServerState = makeServerState({
        initializationPromise: initPromise,
        transport: mockTransport,
        initialized: false,
      });

      const getServerSpy = spyOn(client, 'getServer').mockResolvedValue(mockServerState);

      const firstCallPromise = client.findDefinition('test.ts', {
        line: 0,
        character: 0,
      });

      await new Promise((resolve) => setTimeout(resolve, 10));

      initResolve?.();

      await firstCallPromise;

      expect(mockTransport.sendRequest).toHaveBeenCalled();

      getServerSpy.mockRestore();
    });

    it('should handle multiple concurrent calls waiting for initialization', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);

      let initResolve: (() => void) | undefined;
      const initPromise = new Promise<void>((resolve) => {
        initResolve = resolve;
      });

      const mockTransport = createMockTransport({
        sendRequest: jest.fn().mockResolvedValue([]),
      });

      const mockServerState = makeServerState({
        initializationPromise: initPromise,
        transport: mockTransport,
        initialized: false,
      });

      const getServerSpy = spyOn(client, 'getServer').mockResolvedValue(mockServerState);

      const promises = [
        client.findDefinition('test.ts', { line: 0, character: 0 }),
        client.findReferences('test.ts', { line: 1, character: 0 }),
        client.renameSymbol('test.ts', { line: 2, character: 0 }, 'newName'),
      ];

      await new Promise((resolve) => setTimeout(resolve, 50));

      initResolve?.();

      const results = await Promise.all(promises);
      expect(results).toHaveLength(3);

      expect(mockTransport.sendRequest).toHaveBeenCalledTimes(3);

      getServerSpy.mockRestore();
    });
  });

  describe('Symbol kind fallback functionality', () => {
    it('should return fallback results when specified symbol kind not found', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);

      const mockSymbols = [
        {
          name: 'testFunction',
          kind: 12,
          range: {
            start: { line: 0, character: 0 },
            end: { line: 2, character: 1 },
          },
          selectionRange: {
            start: { line: 0, character: 9 },
            end: { line: 0, character: 21 },
          },
        },
        {
          name: 'testVariable',
          kind: 13,
          range: {
            start: { line: 3, character: 0 },
            end: { line: 3, character: 20 },
          },
          selectionRange: {
            start: { line: 3, character: 6 },
            end: { line: 3, character: 18 },
          },
        },
      ];

      const mockServerState = makeServerState();
      const getServerSpy = spyOn(client, 'getServer').mockResolvedValue(mockServerState);
      const getDocumentSymbolsSpy = spyOn(operations, 'getDocumentSymbols').mockResolvedValue(
        mockSymbols
      );

      const result = await client.findSymbolsByName('test.ts', 'testFunction', 'class');

      expect(result.matches).toHaveLength(1);
      expect(result.matches[0]?.name).toBe('testFunction');
      expect(result.matches[0]?.kind).toBe(12);
      expect(result.warning).toContain('No symbols found with kind "class"');
      expect(result.warning).toContain(
        'Found 1 symbol(s) with name "testFunction" of other kinds: function'
      );

      getDocumentSymbolsSpy.mockRestore();
      getServerSpy.mockRestore();
    });

    it('should return multiple fallback results of different kinds', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);

      const mockSymbols = [
        {
          name: 'test',
          kind: 12,
          range: {
            start: { line: 0, character: 0 },
            end: { line: 2, character: 1 },
          },
          selectionRange: {
            start: { line: 0, character: 9 },
            end: { line: 0, character: 13 },
          },
        },
        {
          name: 'test',
          kind: 13,
          range: {
            start: { line: 3, character: 0 },
            end: { line: 3, character: 15 },
          },
          selectionRange: {
            start: { line: 3, character: 6 },
            end: { line: 3, character: 10 },
          },
        },
        {
          name: 'test',
          kind: 5,
          range: {
            start: { line: 5, character: 0 },
            end: { line: 10, character: 1 },
          },
          selectionRange: {
            start: { line: 5, character: 6 },
            end: { line: 5, character: 10 },
          },
        },
      ];

      const mockServerState = makeServerState();
      const getServerSpy = spyOn(client, 'getServer').mockResolvedValue(mockServerState);
      const getDocumentSymbolsSpy = spyOn(operations, 'getDocumentSymbols').mockResolvedValue(
        mockSymbols
      );

      const result = await client.findSymbolsByName('test.ts', 'test', 'interface');

      expect(result.matches).toHaveLength(3);
      expect(result.warning).toContain('No symbols found with kind "interface"');
      expect(result.warning).toContain(
        'Found 3 symbol(s) with name "test" of other kinds: function, variable, class'
      );

      getDocumentSymbolsSpy.mockRestore();
      getServerSpy.mockRestore();
    });

    it('should not trigger fallback when correct symbol kind is found', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);

      const mockSymbols = [
        {
          name: 'testFunction',
          kind: 12,
          range: {
            start: { line: 0, character: 0 },
            end: { line: 2, character: 1 },
          },
          selectionRange: {
            start: { line: 0, character: 9 },
            end: { line: 0, character: 21 },
          },
        },
        {
          name: 'testVariable',
          kind: 13,
          range: {
            start: { line: 3, character: 0 },
            end: { line: 3, character: 20 },
          },
          selectionRange: {
            start: { line: 3, character: 6 },
            end: { line: 3, character: 18 },
          },
        },
      ];

      const mockServerState = makeServerState();
      const getServerSpy = spyOn(client, 'getServer').mockResolvedValue(mockServerState);
      const getDocumentSymbolsSpy = spyOn(operations, 'getDocumentSymbols').mockResolvedValue(
        mockSymbols
      );

      const result = await client.findSymbolsByName('test.ts', 'testFunction', 'function');

      expect(result.matches).toHaveLength(1);
      expect(result.matches[0]?.name).toBe('testFunction');
      expect(result.warning).toBeUndefined();

      getDocumentSymbolsSpy.mockRestore();
      getServerSpy.mockRestore();
    });

    it('should return empty results when no symbols found even with fallback', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);

      const mockSymbols = [
        {
          name: 'otherFunction',
          kind: 12,
          range: {
            start: { line: 0, character: 0 },
            end: { line: 2, character: 1 },
          },
          selectionRange: {
            start: { line: 0, character: 9 },
            end: { line: 0, character: 22 },
          },
        },
      ];

      const mockServerState = makeServerState();
      const getServerSpy = spyOn(client, 'getServer').mockResolvedValue(mockServerState);
      const getDocumentSymbolsSpy = spyOn(operations, 'getDocumentSymbols').mockResolvedValue(
        mockSymbols
      );

      const result = await client.findSymbolsByName('test.ts', 'nonExistentSymbol', 'function');

      expect(result.matches).toHaveLength(0);
      expect(result.warning).toBeUndefined();

      getDocumentSymbolsSpy.mockRestore();
      getServerSpy.mockRestore();
    });
  });

  describe('Server restart functionality', () => {
    it('should setup restart timer when restartInterval is configured', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);
      const serverManager = client.serverManager;

      const realSetTimeout = globalThis.setTimeout;
      const setTimeoutSpy = spyOn(global, 'setTimeout').mockImplementation(realSetTimeout);

      const mockServerState = makeServerState({
        config: { extensions: ['ts'], command: ['echo', 'mock'], restartInterval: 0.1 },
      });

      try {
        serverManager.setupRestartTimer(mockServerState);

        expect(setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), 6000);
        if (mockServerState.restartTimer) clearTimeout(mockServerState.restartTimer);
      } finally {
        setTimeoutSpy.mockRestore();
        await client.dispose();
      }
    });

    it('should not setup restart timer when restartInterval is not configured', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);
      const serverManager = client.serverManager;

      const realSetTimeout = globalThis.setTimeout;
      const setTimeoutSpy = spyOn(global, 'setTimeout').mockImplementation(realSetTimeout);

      const mockServerState = makeServerState();

      try {
        serverManager.setupRestartTimer(mockServerState);

        expect(setTimeoutSpy).not.toHaveBeenCalled();
      } finally {
        setTimeoutSpy.mockRestore();
        await client.dispose();
      }
    });

    it('should clear restart timer when disposing client', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);
      const serverManager = client.serverManager;

      const mockTimer = setTimeout(() => {}, 1000);
      const mockTransport = createMockTransport();
      const mockServerState = makeServerState({
        transport: mockTransport,
        restartTimer: mockTimer,
      });

      const serversMap = serverManager.getRunningServers();
      serversMap.set('test-key', mockServerState);

      const clearTimeoutSpy = spyOn(global, 'clearTimeout');

      await client.dispose();

      expect(clearTimeoutSpy).toHaveBeenCalledWith(mockTimer);
      expect(mockTransport.sendRequest).toHaveBeenCalledWith('shutdown', null, 500);
      expect(mockTransport.sendNotification).toHaveBeenCalledWith('exit', null);
      expect(mockTransport.rejectAllPending).toHaveBeenCalledWith('LSP server stopped');

      clearTimeoutSpy.mockRestore();
    });
  });

  describe('restartServers', () => {
    it('should handle restart request for non-existent extensions', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);
      const result = await client.restartServers(['xyz']);

      expect(result.success).toBe(false);
      expect(result.restarted).toHaveLength(0);
      expect(result.failed).toHaveLength(0);
      expect(result.message).toContain('No LSP servers found for extensions');
    });

    it('should handle restart request when no servers are running', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);
      const result = await client.restartServers();

      expect(result.success).toBe(false);
      expect(result.restarted).toHaveLength(0);
      expect(result.failed).toHaveLength(0);
      expect(result.message).toBe('No LSP servers are currently running');
    });

    it('should restart servers for specific extensions', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);
      const serverManager = client.serverManager;

      const mockServerState = makeServerState({
        config: { extensions: ['ts'], command: ['typescript-language-server', '--stdio'] },
      });

      const serversMap = serverManager.getRunningServers();
      serversMap.set(JSON.stringify(mockServerState.config), mockServerState);

      const restartServerSpy = spyOn(serverManager, 'restartServer').mockResolvedValue(
        mockServerState
      );

      const result = await client.restartServers(['ts']);

      expect(result.success).toBe(true);
      expect(result.restarted).toHaveLength(1);
      expect(result.restarted[0]).toContain('typescript-language-server');
      expect(result.failed).toHaveLength(0);
      expect(restartServerSpy).toHaveBeenCalledWith(mockServerState);

      restartServerSpy.mockRestore();
    });

    it('should restart all servers when no extensions specified', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);
      const serverManager = client.serverManager;

      const mockServer1 = makeServerState({
        config: {
          extensions: ['ts', 'tsx'],
          command: ['typescript-language-server', '--stdio'],
        },
        restartTimer: undefined,
      });

      const mockServer2 = makeServerState({
        config: {
          extensions: ['py'],
          command: ['pylsp'],
        },
        restartTimer: undefined,
      });

      const serversMap = serverManager.getRunningServers();
      serversMap.set(JSON.stringify(mockServer1.config), mockServer1);
      serversMap.set(JSON.stringify(mockServer2.config), mockServer2);

      const restartServerSpy = spyOn(serverManager, 'restartServer').mockImplementation(
        async (serverState: ServerState) => serverState
      );

      const result = await client.restartServers();

      expect(result.success).toBe(true);
      expect(result.restarted).toHaveLength(2);
      expect(result.failed).toHaveLength(0);
      expect(restartServerSpy).toHaveBeenCalledTimes(2);

      restartServerSpy.mockRestore();
    });

    it('should handle partial restart failures', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);
      const serverManager = client.serverManager;

      const mockServer1 = makeServerState({
        config: {
          extensions: ['ts'],
          command: ['typescript-language-server', '--stdio'],
        },
        restartTimer: undefined,
      });

      const mockServer2 = makeServerState({
        config: {
          extensions: ['py'],
          command: ['pylsp'],
        },
        restartTimer: undefined,
      });

      const serversMap = serverManager.getRunningServers();
      serversMap.set(JSON.stringify(mockServer1.config), mockServer1);
      serversMap.set(JSON.stringify(mockServer2.config), mockServer2);

      let callCount = 0;
      const restartServerSpy = spyOn(serverManager, 'restartServer').mockImplementation(
        async (serverState: ServerState) => {
          callCount++;
          if (callCount === 1) {
            return serverState;
          }
          throw new Error('Failed to start server');
        }
      );

      const result = await client.restartServers();

      expect(result.success).toBe(false);
      expect(result.restarted).toHaveLength(1);
      expect(result.failed).toHaveLength(1);
      expect(result.message).toContain('Restarted 1 server(s), but 1 failed');

      restartServerSpy.mockRestore();
    });

    it('should clear restart timer before restarting', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);
      const serverManager = client.serverManager;

      const mockTimer = setTimeout(() => {}, 1000);
      const mockTransport = createMockTransport();
      const mockServerState = makeServerState({
        transport: mockTransport,
        config: { extensions: ['ts'], command: ['typescript-language-server', '--stdio'] },
        restartTimer: mockTimer,
      });

      const serversMap = serverManager.getRunningServers();
      serversMap.set(JSON.stringify(mockServerState.config), mockServerState);

      const clearTimeoutSpy = spyOn(global, 'clearTimeout');
      const getServerSpy = spyOn(serverManager, 'getServer').mockResolvedValue(
        makeServerState({ transport: mockTransport, restartTimer: mockTimer })
      );

      await client.restartServers(['ts']);

      expect(clearTimeoutSpy).toHaveBeenCalledWith(mockTimer);

      clearTimeoutSpy.mockRestore();
      getServerSpy.mockRestore();
    });
  });

  describe('getDiagnostics', () => {
    it('should return diagnostics when server supports textDocument/diagnostic', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);

      const mockDiagnostics = [
        {
          range: {
            start: { line: 0, character: 0 },
            end: { line: 0, character: 10 },
          },
          severity: 1,
          message: 'Test error message',
          source: 'test',
        },
        {
          range: {
            start: { line: 5, character: 2 },
            end: { line: 5, character: 8 },
          },
          severity: 2,
          message: 'Test warning message',
          source: 'test',
        },
      ];

      const mockTransport = createMockTransport({
        sendRequest: jest.fn().mockResolvedValue({
          kind: 'full',
          items: mockDiagnostics,
        }),
      });

      const mockServerState = makeServerState({
        transport: mockTransport,
        config: { extensions: ['ts'], command: ['typescript-language-server', '--stdio'] },
        diagnosticsCache: createMockDiagnosticsCache(),
      });

      const getServerSpy = spyOn(client, 'getServerStatesForFile').mockResolvedValue([
        mockServerState,
      ]);

      const result = await client.getDiagnostics(MOCK_TEST_TS);

      expect(result).toEqual([
        { server: 'typescript-language-server --stdio', diagnostics: mockDiagnostics },
      ]);
      expect(mockTransport.sendRequest).toHaveBeenCalledWith('textDocument/diagnostic', {
        textDocument: { uri: pathToUri(MOCK_TEST_TS) },
      });

      getServerSpy.mockRestore();
    });

    it('should return empty array for unchanged report', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);

      const mockTransport = createMockTransport({
        sendRequest: jest.fn().mockResolvedValue({
          kind: 'unchanged',
          resultId: 'test-result-id',
        }),
      });

      const mockServerState = makeServerState({ transport: mockTransport });

      const getServerSpy = spyOn(client, 'getServerStatesForFile').mockResolvedValue([
        mockServerState,
      ]);

      const result = await client.getDiagnostics(MOCK_TEST_TS);

      expect(result).toEqual([]);

      getServerSpy.mockRestore();
    });

    it('should return cached diagnostics from publishDiagnostics', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);

      const mockDiagnostics = [
        {
          range: {
            start: { line: 0, character: 0 },
            end: { line: 0, character: 10 },
          },
          severity: 1,
          message: 'Cached error',
        },
      ];

      const mockServerState = makeServerState({
        config: { extensions: ['ts'], command: ['typescript-language-server', '--stdio'] },
        diagnosticsCache: createMockDiagnosticsCache(
          new Map([[pathToUri(MOCK_TEST_TS), mockDiagnostics]])
        ),
      });

      const getServerSpy = spyOn(client, 'getServerStatesForFile').mockResolvedValue([
        mockServerState,
      ]);
      const stderrSpy = spyOn(process.stderr, 'write').mockImplementation(() => true);
      const savedLogLevel = process.env.CCLSP_LOG_LEVEL;
      process.env.CCLSP_LOG_LEVEL = 'debug';

      try {
        const result = await client.getDiagnostics(MOCK_TEST_TS);

        expect(result).toEqual([
          { server: 'typescript-language-server --stdio', diagnostics: mockDiagnostics },
        ]);
        expect(stderrSpy).toHaveBeenCalledWith(
          expect.stringContaining('Returning 1 cached diagnostics from publishDiagnostics')
        );
      } finally {
        if (savedLogLevel !== undefined) {
          process.env.CCLSP_LOG_LEVEL = savedLogLevel;
        } else {
          Reflect.deleteProperty(process.env, 'CCLSP_LOG_LEVEL');
        }
        getServerSpy.mockRestore();
        stderrSpy.mockRestore();
      }
    });

    it('should handle server not supporting textDocument/diagnostic', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);

      const mockTransport = createMockTransport({
        sendRequest: jest.fn().mockRejectedValue(new Error('Method not found')),
      });

      const mockServerState = makeServerState({ transport: mockTransport });

      const getServerSpy = spyOn(client, 'getServerStatesForFile').mockResolvedValue([
        mockServerState,
      ]);

      const stderrSpy = spyOn(process.stderr, 'write').mockImplementation(() => true);
      const savedLogLevel = process.env.CCLSP_LOG_LEVEL;
      process.env.CCLSP_LOG_LEVEL = 'debug';

      try {
        const result = await client.getDiagnostics(MOCK_TEST_TS);

        expect(result).toEqual([]);
        expect(stderrSpy).toHaveBeenCalledWith(
          expect.stringContaining('textDocument/diagnostic not supported or failed')
        );
      } finally {
        if (savedLogLevel !== undefined) {
          process.env.CCLSP_LOG_LEVEL = savedLogLevel;
        } else {
          Reflect.deleteProperty(process.env, 'CCLSP_LOG_LEVEL');
        }
        getServerSpy.mockRestore();
        stderrSpy.mockRestore();
      }
    });

    it('should handle unexpected response format', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);

      const mockTransport = createMockTransport({
        sendRequest: jest.fn().mockResolvedValue({ unexpected: 'response' }),
      });

      const mockServerState = makeServerState({ transport: mockTransport });

      const getServerSpy = spyOn(client, 'getServerStatesForFile').mockResolvedValue([
        mockServerState,
      ]);

      const result = await client.getDiagnostics(MOCK_TEST_TS);

      expect(result).toEqual([]);

      getServerSpy.mockRestore();
    });
  });

  describe('hover', () => {
    it('should return hover information when available', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);

      const mockHoverResult = {
        contents: 'function test(): void',
        range: {
          start: { line: 0, character: 0 },
          end: { line: 0, character: 10 },
        },
      };

      const mockTransport = createMockTransport({
        sendRequest: jest.fn().mockResolvedValue(mockHoverResult),
      });

      const mockServerState = makeServerState({ transport: mockTransport });

      const getServerSpy = spyOn(client, 'getServer').mockResolvedValue(mockServerState);

      const result = await client.hover(MOCK_TEST_TS, {
        line: 0,
        character: 5,
      });

      expect(result).toEqual(mockHoverResult);
      expect(mockTransport.sendRequest).toHaveBeenCalledWith(
        'textDocument/hover',
        {
          textDocument: { uri: pathToUri(MOCK_TEST_TS) },
          position: { line: 0, character: 5 },
        },
        30000
      );

      getServerSpy.mockRestore();
    });

    it('should return null when no hover information available', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);

      const mockTransport = createMockTransport({
        sendRequest: jest.fn().mockResolvedValue(null),
      });

      const mockServerState = makeServerState({ transport: mockTransport });

      const getServerSpy = spyOn(client, 'getServer').mockResolvedValue(mockServerState);

      const result = await client.hover(MOCK_TEST_TS, {
        line: 0,
        character: 5,
      });

      expect(result).toBeNull();

      getServerSpy.mockRestore();
    });
  });

  describe('workspaceSymbol', () => {
    it('should start the configured server and return matching symbols', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);

      const mockSymbols = [
        {
          name: 'testFunction',
          kind: 12,
          location: {
            uri: pathToUri(MOCK_TEST_TS),
            range: {
              start: { line: 0, character: 0 },
              end: { line: 0, character: 20 },
            },
          },
        },
        {
          name: 'testClass',
          kind: 5,
          location: {
            uri: pathToUri(MOCK_TEST_TS),
            range: {
              start: { line: 10, character: 0 },
              end: { line: 10, character: 15 },
            },
          },
        },
      ];

      const mockTransport = createMockTransport({
        sendRequest: jest.fn().mockResolvedValue(mockSymbols),
      });

      const mockServerState = makeServerState({ transport: mockTransport });

      const getServerSpy = spyOn(client.serverManager, 'getServer').mockResolvedValue(
        mockServerState
      );

      const result = await client.workspaceSymbol('test');

      expect(result).toEqual(mockSymbols);
      expect(getServerSpy).toHaveBeenCalledTimes(1);
      expect(mockTransport.sendRequest).toHaveBeenCalledWith(
        'workspace/symbol',
        { query: 'test' },
        30000
      );
      getServerSpy.mockRestore();
    });

    it('should return an empty array when the configured server fails to start', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);
      const getServerSpy = spyOn(client.serverManager, 'getServer').mockRejectedValue(
        new Error('mock startup failure')
      );

      const result = await client.workspaceSymbol('test');

      expect(result).toEqual([]);
      getServerSpy.mockRestore();
    });

    it('should return empty array when result is not an array', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);

      const mockTransport = createMockTransport({
        sendRequest: jest.fn().mockResolvedValue(null),
      });

      const mockServerState = makeServerState({ transport: mockTransport });

      const getServerSpy = spyOn(client.serverManager, 'getServer').mockResolvedValue(
        mockServerState
      );

      const result = await client.workspaceSymbol('test');

      expect(result).toEqual([]);
      getServerSpy.mockRestore();
    });

    it('should aggregate symbols from every configured server', async () => {
      const multiServerConfigPath = join(TEST_DIR, 'workspace-config.json');
      await writeFile(
        multiServerConfigPath,
        JSON.stringify({
          servers: [
            {
              extensions: ['ts'],
              command: ['typescript-language-server', '--stdio'],
              rootDir: TEST_DIR,
            },
            {
              extensions: ['py'],
              command: ['pylsp'],
              rootDir: TEST_DIR,
            },
          ],
        })
      );
      const client = new LSPClient(multiServerConfigPath);
      const typescriptSymbol = {
        name: 'typescriptSymbol',
        kind: 12,
        location: {
          uri: pathToUri(MOCK_TEST_TS),
          range: {
            start: { line: 0, character: 0 },
            end: { line: 0, character: 16 },
          },
        },
      };
      const pythonSymbol = {
        name: 'pythonSymbol',
        kind: 12,
        location: {
          uri: pathToUri(join(tmpdir(), 'test.py')),
          range: {
            start: { line: 0, character: 0 },
            end: { line: 0, character: 12 },
          },
        },
      };
      const getServerSpy = spyOn(client.serverManager, 'getServer')
        .mockResolvedValueOnce(
          makeServerState({
            transport: createMockTransport({
              sendRequest: jest.fn().mockResolvedValue([typescriptSymbol]),
            }),
          })
        )
        .mockResolvedValueOnce(
          makeServerState({
            transport: createMockTransport({
              sendRequest: jest.fn().mockResolvedValue([pythonSymbol]),
            }),
          })
        );

      const result = await client.workspaceSymbol('Symbol');

      expect(result).toEqual([typescriptSymbol, pythonSymbol]);
      expect(getServerSpy).toHaveBeenCalledTimes(2);
      getServerSpy.mockRestore();
    });

    it('should return healthy symbols when another configured server never finishes starting', async () => {
      const multiServerConfigPath = join(TEST_DIR, 'workspace-timeout-config.json');
      await writeFile(
        multiServerConfigPath,
        JSON.stringify({
          servers: [
            {
              extensions: ['ts'],
              command: ['typescript-language-server', '--stdio'],
              rootDir: TEST_DIR,
            },
            {
              extensions: ['py'],
              command: ['pylsp'],
              rootDir: TEST_DIR,
            },
          ],
        })
      );
      const client = new LSPClient(multiServerConfigPath);
      const healthySymbol = {
        name: 'healthySymbol',
        kind: 12,
        location: {
          uri: pathToUri(join(tmpdir(), 'healthy.py')),
          range: {
            start: { line: 0, character: 0 },
            end: { line: 0, character: 13 },
          },
        },
      };
      const healthyTransport = createMockTransport({
        sendRequest: jest.fn().mockResolvedValue([healthySymbol]),
      });
      const getServerSpy = spyOn(client.serverManager, 'getServer')
        .mockReturnValueOnce(new Promise<never>(() => {}))
        .mockResolvedValueOnce(
          makeServerState({
            initializationPromise: Promise.resolve(),
            transport: healthyTransport,
          })
        );

      const resultPromise = client.workspaceSymbol('healthy');
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(healthyTransport.sendRequest).toHaveBeenCalledWith(
        'workspace/symbol',
        { query: 'healthy' },
        30000
      );
      expect(await resultPromise).toEqual([healthySymbol]);
      expect(getServerSpy).toHaveBeenCalledTimes(2);
      getServerSpy.mockRestore();
    }, 7_000);
  });

  describe('findImplementation', () => {
    it('should return array of implementation locations', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);

      const mockLocations = [
        {
          uri: pathToUri(MOCK_IMPL1_TS),
          range: {
            start: { line: 5, character: 0 },
            end: { line: 5, character: 20 },
          },
        },
        {
          uri: pathToUri(MOCK_IMPL2_TS),
          range: {
            start: { line: 10, character: 0 },
            end: { line: 10, character: 25 },
          },
        },
      ];

      const mockTransport = createMockTransport({
        sendRequest: jest.fn().mockResolvedValue(mockLocations),
      });

      const mockServerState = makeServerState({ transport: mockTransport });

      const getServerSpy = spyOn(client, 'getServer').mockResolvedValue(mockServerState);

      const result = await client.findImplementation(MOCK_TEST_TS, {
        line: 0,
        character: 5,
      });

      expect(result).toEqual(mockLocations);
      expect(mockTransport.sendRequest).toHaveBeenCalledWith(
        'textDocument/implementation',
        {
          textDocument: { uri: pathToUri(MOCK_TEST_TS) },
          position: { line: 0, character: 5 },
        },
        30000
      );

      getServerSpy.mockRestore();
    });

    it('should return single location when result is object', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);

      const mockLocation = {
        uri: pathToUri(MOCK_IMPL_TS),
        range: {
          start: { line: 5, character: 0 },
          end: { line: 5, character: 20 },
        },
      };

      const mockTransport = createMockTransport({
        sendRequest: jest.fn().mockResolvedValue(mockLocation),
      });

      const mockServerState = makeServerState({ transport: mockTransport });

      const getServerSpy = spyOn(client, 'getServer').mockResolvedValue(mockServerState);

      const result = await client.findImplementation(MOCK_TEST_TS, {
        line: 0,
        character: 5,
      });

      expect(result).toEqual([mockLocation]);

      getServerSpy.mockRestore();
    });

    it('should return empty array when no implementations found', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);

      const mockTransport = createMockTransport({
        sendRequest: jest.fn().mockResolvedValue(null),
      });

      const mockServerState = makeServerState({ transport: mockTransport });

      const getServerSpy = spyOn(client, 'getServer').mockResolvedValue(mockServerState);

      const result = await client.findImplementation(MOCK_TEST_TS, {
        line: 0,
        character: 5,
      });

      expect(result).toEqual([]);

      getServerSpy.mockRestore();
    });
  });

  describe('prepareCallHierarchy', () => {
    it('should return call hierarchy items', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);

      const mockItems = [
        {
          name: 'testFunction',
          kind: 12,
          uri: pathToUri(MOCK_TEST_TS),
          range: {
            start: { line: 0, character: 0 },
            end: { line: 0, character: 20 },
          },
          selectionRange: {
            start: { line: 0, character: 0 },
            end: { line: 0, character: 12 },
          },
        },
      ];

      const mockTransport = createMockTransport({
        sendRequest: jest.fn().mockResolvedValue(mockItems),
      });

      const mockServerState = makeServerState({ transport: mockTransport });

      const getServerSpy = spyOn(client, 'getServer').mockResolvedValue(mockServerState);

      const result = await client.prepareCallHierarchy(MOCK_TEST_TS, {
        line: 0,
        character: 5,
      });

      expect(result).toEqual(mockItems);
      expect(mockTransport.sendRequest).toHaveBeenCalledWith(
        'textDocument/prepareCallHierarchy',
        {
          textDocument: { uri: pathToUri(MOCK_TEST_TS) },
          position: { line: 0, character: 5 },
        },
        30000
      );

      getServerSpy.mockRestore();
    });

    it('should return empty array when no items found', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);

      const mockTransport = createMockTransport({
        sendRequest: jest.fn().mockResolvedValue(null),
      });

      const mockServerState = makeServerState({ transport: mockTransport });

      const getServerSpy = spyOn(client, 'getServer').mockResolvedValue(mockServerState);

      const result = await client.prepareCallHierarchy(MOCK_TEST_TS, {
        line: 0,
        character: 5,
      });

      expect(result).toEqual([]);

      getServerSpy.mockRestore();
    });
  });

  describe('incomingCalls', () => {
    it('should return incoming calls using uriToPath', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);

      const mockItem = {
        name: 'testFunction',
        kind: 12,
        uri: pathToUri(MOCK_TEST_TS),
        range: {
          start: { line: 0, character: 0 },
          end: { line: 0, character: 20 },
        },
        selectionRange: {
          start: { line: 0, character: 0 },
          end: { line: 0, character: 12 },
        },
      };

      const mockIncomingCalls = [
        {
          from: {
            name: 'caller1',
            kind: 12,
            uri: pathToUri(MOCK_CALLER1_TS),
            range: {
              start: { line: 5, character: 0 },
              end: { line: 5, character: 10 },
            },
            selectionRange: {
              start: { line: 5, character: 0 },
              end: { line: 5, character: 7 },
            },
          },
          fromRanges: [
            {
              start: { line: 5, character: 0 },
              end: { line: 5, character: 10 },
            },
          ],
        },
      ];

      const mockTransport = createMockTransport({
        sendRequest: jest.fn().mockResolvedValue(mockIncomingCalls),
      });

      const mockServerState = makeServerState({ transport: mockTransport });

      const getServerSpy = spyOn(client, 'getServer').mockResolvedValue(mockServerState);

      const result = await client.incomingCalls(mockItem);

      expect(result).toEqual(mockIncomingCalls);
      expect(getServerSpy).toHaveBeenCalledWith(uriToPath(mockItem.uri));
      expect(mockTransport.sendRequest).toHaveBeenCalledWith(
        'callHierarchy/incomingCalls',
        { item: mockItem },
        30000
      );

      getServerSpy.mockRestore();
    });

    it('should return empty array when no incoming calls', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);

      const mockItem = {
        name: 'testFunction',
        kind: 12,
        uri: pathToUri(MOCK_TEST_TS),
        range: {
          start: { line: 0, character: 0 },
          end: { line: 0, character: 20 },
        },
        selectionRange: {
          start: { line: 0, character: 0 },
          end: { line: 0, character: 12 },
        },
      };

      const mockTransport = createMockTransport({
        sendRequest: jest.fn().mockResolvedValue(null),
      });

      const mockServerState = makeServerState({ transport: mockTransport });

      const getServerSpy = spyOn(client, 'getServer').mockResolvedValue(mockServerState);

      const result = await client.incomingCalls(mockItem);

      expect(result).toEqual([]);
      expect(getServerSpy).toHaveBeenCalledWith(uriToPath(mockItem.uri));

      getServerSpy.mockRestore();
    });
  });

  describe('outgoingCalls', () => {
    it('should return outgoing calls using uriToPath', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);

      const mockItem = {
        name: 'testFunction',
        kind: 12,
        uri: pathToUri(MOCK_TEST_TS),
        range: {
          start: { line: 0, character: 0 },
          end: { line: 0, character: 20 },
        },
        selectionRange: {
          start: { line: 0, character: 0 },
          end: { line: 0, character: 12 },
        },
      };

      const mockOutgoingCalls = [
        {
          to: {
            name: 'callee1',
            kind: 12,
            uri: pathToUri(MOCK_CALLEE1_TS),
            range: {
              start: { line: 10, character: 0 },
              end: { line: 10, character: 15 },
            },
            selectionRange: {
              start: { line: 10, character: 0 },
              end: { line: 10, character: 7 },
            },
          },
          fromRanges: [
            {
              start: { line: 5, character: 0 },
              end: { line: 5, character: 10 },
            },
          ],
        },
      ];

      const mockTransport = createMockTransport({
        sendRequest: jest.fn().mockResolvedValue(mockOutgoingCalls),
      });

      const mockServerState = makeServerState({ transport: mockTransport });

      const getServerSpy = spyOn(client, 'getServer').mockResolvedValue(mockServerState);

      const result = await client.outgoingCalls(mockItem);

      expect(result).toEqual(mockOutgoingCalls);
      expect(getServerSpy).toHaveBeenCalledWith(uriToPath(mockItem.uri));
      expect(mockTransport.sendRequest).toHaveBeenCalledWith(
        'callHierarchy/outgoingCalls',
        { item: mockItem },
        30000
      );

      getServerSpy.mockRestore();
    });

    it('should return empty array when no outgoing calls', async () => {
      const client = new LSPClient(TEST_CONFIG_PATH);

      const mockItem = {
        name: 'testFunction',
        kind: 12,
        uri: pathToUri(MOCK_TEST_TS),
        range: {
          start: { line: 0, character: 0 },
          end: { line: 0, character: 20 },
        },
        selectionRange: {
          start: { line: 0, character: 0 },
          end: { line: 0, character: 12 },
        },
      };

      const mockTransport = createMockTransport({
        sendRequest: jest.fn().mockResolvedValue(null),
      });

      const mockServerState = makeServerState({ transport: mockTransport });

      const getServerSpy = spyOn(client, 'getServer').mockResolvedValue(mockServerState);

      const result = await client.outgoingCalls(mockItem);

      expect(result).toEqual([]);
      expect(getServerSpy).toHaveBeenCalledWith(uriToPath(mockItem.uri));

      getServerSpy.mockRestore();
    });
  });
});

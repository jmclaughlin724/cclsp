import { beforeEach, describe, expect, it, jest } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PglsAdapter } from '../lsp/adapters/pgls.js';
import { executeCommand } from '../lsp/operations.js';
import type { ServerState } from '../lsp/types.js';
import { pathToUri } from '../utils.js';
import { getCodeActionsTool, runCodeActionTool } from './code-actions.js';
import { getCompletionsTool } from './completion.js';
import { getInlayHintsTool } from './inlay-hints.js';
import { makeToolClient } from './registry.js';
import { getSemanticTokensTool } from './semantic-tokens.js';
import { getSignatureHelpTool } from './signature-help.js';
import { getTypeHierarchyTool } from './type-hierarchy.js';

const FIXTURE_FILE = join(tmpdir(), 'cclsp-tool-fixture.ts');

await Bun.write(FIXTURE_FILE, 'export function add(a: number, b: number) {\n  return a + b;\n}\n');

function createMockClient() {
  return {
    serverSupportsCapability: jest.fn().mockResolvedValue(true),
    anyServerSupportsCapability: jest.fn().mockResolvedValue(true),
    describeServerForFile: jest.fn().mockResolvedValue('test-server --stdio'),
    getServerCapabilities: jest.fn().mockResolvedValue({}),
    getCompletions: jest.fn(),
    getSignatureHelp: jest.fn(),
    getCodeActions: jest.fn(),
    resolveCodeAction: jest.fn(),
    executeCommand: jest.fn().mockResolvedValue(undefined),
    getInlayHints: jest.fn(),
    getSemanticTokens: jest.fn(),
    prepareTypeHierarchy: jest.fn(),
    typeHierarchySupertypes: jest.fn(),
    typeHierarchySubtypes: jest.fn(),
    syncFileContent: jest.fn().mockResolvedValue(undefined),
  };
}
function resultText(result: { content: Array<{ text: string }> }): string {
  return result.content.map((c) => c.text).join('\n');
}

function makePglsCommandState(sendRequest: (...args: unknown[]) => Promise<unknown>): ServerState {
  return {
    process: spawn('echo', ['mock']),
    transport: {
      sendRequest,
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
    adapter: new PglsAdapter(),
  };
}

let mock: ReturnType<typeof createMockClient>;

beforeEach(() => {
  mock = createMockClient();
});

describe('get_completions', () => {
  it('formats completions with kind and detail', async () => {
    mock.getCompletions.mockResolvedValue([
      { label: 'add', kind: 3, detail: 'function add(a: number, b: number): number' },
      { label: 'addEventListener', kind: 2 },
    ]);
    const result = await getCompletionsTool.handler(
      { file_path: FIXTURE_FILE, line: 1, character: 10 },
      makeToolClient(mock)
    );
    const text = resultText(result);
    expect(text).toContain('1. add [function] — function add(a: number, b: number): number');
    expect(text).toContain('2. addEventListener [method]');
  });

  it('degrades when the server lacks completionProvider', async () => {
    mock.serverSupportsCapability.mockResolvedValue(false);
    const result = await getCompletionsTool.handler(
      { file_path: FIXTURE_FILE, line: 1, character: 10 },
      makeToolClient(mock)
    );
    expect(resultText(result)).toContain('does not support completion');
  });
});

describe('get_signature_help', () => {
  it('marks the active signature and parameter', async () => {
    mock.getSignatureHelp.mockResolvedValue({
      signatures: [
        {
          label: 'add(a: number, b: number): number',
          parameters: [{ label: 'a: number' }, { label: 'b: number' }],
        },
      ],
      activeSignature: 0,
      activeParameter: 1,
    });
    const result = await getSignatureHelpTool.handler(
      { file_path: FIXTURE_FILE, line: 1, character: 24 },
      makeToolClient(mock)
    );
    const text = resultText(result);
    expect(text).toContain('→ add(a: number, b: number): number');
    expect(text).toContain('Active parameter: b: number');
  });
});

describe('get_code_actions / run_code_action', () => {
  it('lists actions with their payload kind and origin server', async () => {
    mock.getCodeActions.mockResolvedValue([
      {
        server: 'test-server --stdio',
        action: { title: 'Fix all', kind: 'source.fixAll', edit: { changes: {} } },
      },
      {
        server: 'test-server --stdio',
        action: {
          title: 'Organize imports',
          command: { title: 'Organize imports', command: '_organize' },
        },
      },
    ]);
    const result = await getCodeActionsTool.handler(
      { file_path: FIXTURE_FILE, line: 1, character: 1 },
      makeToolClient(mock)
    );
    const text = resultText(result);
    expect(text).toContain('1. Fix all [source.fixAll] (edit) {test-server}');
    expect(text).toContain('2. Organize imports (command: _organize) {test-server}');
  });

  it('applies an edit action to disk', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cclsp-action-'));
    const target = join(dir, 'target.ts');
    await Bun.write(target, 'const x = 1;\n');

    mock.getCodeActions.mockResolvedValue([
      {
        server: 'test-server --stdio',
        action: {
          title: 'Rename x',
          kind: 'quickfix',
          edit: {
            changes: {
              [pathToUri(target)]: [
                {
                  range: { start: { line: 0, character: 6 }, end: { line: 0, character: 7 } },
                  newText: 'y',
                },
              ],
            },
          },
        },
      },
    ]);

    const result = await runCodeActionTool.handler(
      { file_path: target, line: 1, character: 7, title: 'Rename x' },
      makeToolClient(mock)
    );
    expect(resultText(result)).toContain('applied edits to 1 file(s)');
    expect(await Bun.file(target).text()).toBe('const y = 1;\n');
    expect(mock.syncFileContent).toHaveBeenCalled();
  });

  it('executes a bare command action on its origin server', async () => {
    mock.getCodeActions.mockResolvedValue([
      {
        server: 'test-server --stdio',
        action: { title: 'Fix all', command: 'oxc.fixAll', arguments: [{ uri: 'file:///x.ts' }] },
      },
    ]);
    const result = await runCodeActionTool.handler(
      { file_path: FIXTURE_FILE, line: 1, character: 1, title: 'Fix all' },
      makeToolClient(mock)
    );
    expect(resultText(result)).toContain('Executed command oxc.fixAll');
    expect(mock.executeCommand).toHaveBeenCalledWith(
      'test-server --stdio',
      expect.any(String),
      'oxc.fixAll',
      [{ uri: 'file:///x.ts' }]
    );
  });

  it('resolves a lazy action before applying when the server supports resolve', async () => {
    mock.getServerCapabilities.mockResolvedValue({
      codeActionProvider: { resolveProvider: true },
    });
    mock.getCodeActions.mockResolvedValue([
      {
        server: 'test-server --stdio',
        action: { title: 'Lazy fix', kind: 'quickfix', data: {} },
      },
    ]);
    mock.resolveCodeAction.mockResolvedValue({
      title: 'Lazy fix',
      kind: 'quickfix',
      command: { title: 'Lazy fix', command: 'apply.lazily' },
    });

    const result = await runCodeActionTool.handler(
      { file_path: FIXTURE_FILE, line: 1, character: 1, title: 'Lazy fix' },
      makeToolClient(mock)
    );
    expect(mock.resolveCodeAction).toHaveBeenCalled();
    expect(resultText(result)).toContain('executed command apply.lazily');
  });

  it('previews without applying on dry_run', async () => {
    mock.getCodeActions.mockResolvedValue([
      {
        server: 'test-server --stdio',
        action: { title: 'Fix', kind: 'quickfix', edit: { changes: { 'file:///a.ts': [] } } },
      },
    ]);
    const result = await runCodeActionTool.handler(
      { file_path: FIXTURE_FILE, line: 1, character: 1, title: 'Fix', dry_run: true },
      makeToolClient(mock)
    );
    expect(resultText(result)).toContain('dry run: would apply edits to 1 file(s)');
  });

  it('errors with available titles on a title mismatch', async () => {
    mock.getCodeActions.mockResolvedValue([
      { server: 'test-server --stdio', action: { title: 'Real action', edit: { changes: {} } } },
    ]);
    const result = await runCodeActionTool.handler(
      { file_path: FIXTURE_FILE, line: 1, character: 1, title: 'Nope' },
      makeToolClient(mock)
    );
    const text = resultText(result);
    expect(text).toContain('No code action titled "Nope"');
    expect(text).toContain('Real action');
  });

  it('rejects pgls.executeStatement through run_code_action', async () => {
    const sendRequest = jest.fn().mockResolvedValue({ ok: true });
    const state = makePglsCommandState(sendRequest);
    mock.getCodeActions.mockResolvedValue([
      {
        server: 'postgres-language-server lsp-proxy',
        action: {
          title: 'Execute statement',
          command: 'pgls.executeStatement',
          arguments: ['SELECT 1'],
        },
      },
    ]);
    mock.executeCommand.mockImplementation(
      async (_server: string, _filePath: string, command: string, args?: unknown[]) =>
        executeCommand(state, command, args)
    );

    const result = await runCodeActionTool.handler(
      { file_path: FIXTURE_FILE, line: 1, character: 1, title: 'Execute statement' },
      makeToolClient(mock)
    );
    expect(resultText(result)).toContain(
      'Command "pgls.executeStatement" is not allowed for this server'
    );
    expect(sendRequest).not.toHaveBeenCalled();
  });

  it('dispatches pgls.invalidateSchemaCache through run_code_action', async () => {
    const sendRequest = jest.fn().mockResolvedValue({ invalidated: true });
    const state = makePglsCommandState(sendRequest);
    mock.getCodeActions.mockResolvedValue([
      {
        server: 'postgres-language-server lsp-proxy',
        action: { title: 'Invalidate schema cache', command: 'pgls.invalidateSchemaCache' },
      },
    ]);
    mock.executeCommand.mockImplementation(
      async (_server: string, _filePath: string, command: string, args?: unknown[]) =>
        executeCommand(state, command, args)
    );

    const result = await runCodeActionTool.handler(
      { file_path: FIXTURE_FILE, line: 1, character: 1, title: 'Invalidate schema cache' },
      makeToolClient(mock)
    );
    expect(resultText(result)).toContain('Executed command pgls.invalidateSchemaCache');
    expect(sendRequest).toHaveBeenCalledWith(
      'workspace/executeCommand',
      { command: 'pgls.invalidateSchemaCache', arguments: undefined },
      30000
    );
  });
});

describe('get_inlay_hints', () => {
  it('formats hints with positions and kinds', async () => {
    mock.getInlayHints.mockResolvedValue([
      { position: { line: 0, character: 17 }, label: ': number', kind: 1 },
      {
        position: { line: 1, character: 9 },
        label: ['a', 'b'].map((value) => ({ value })),
        kind: 2,
      },
    ]);
    const result = await getInlayHintsTool.handler(
      { file_path: FIXTURE_FILE },
      makeToolClient(mock)
    );
    const text = resultText(result);
    expect(text).toContain('1:18 : number [type]');
    expect(text).toContain('2:10 ab [parameter]');
  });

  it('degrades when the server lacks inlayHintProvider', async () => {
    mock.serverSupportsCapability.mockResolvedValue(false);
    const result = await getInlayHintsTool.handler(
      { file_path: FIXTURE_FILE },
      makeToolClient(mock)
    );
    expect(resultText(result)).toContain('does not support inlay hints');
  });
});

describe('get_semantic_tokens', () => {
  it('formats decoded tokens', async () => {
    mock.getSemanticTokens.mockResolvedValue([
      { line: 0, character: 16, length: 3, type: 'function', modifiers: ['declaration'] },
    ]);
    const result = await getSemanticTokensTool.handler(
      { file_path: FIXTURE_FILE },
      makeToolClient(mock)
    );
    expect(resultText(result)).toContain('1:17 len:3 function [declaration]');
  });

  it('reports when the server returns no tokens', async () => {
    mock.getSemanticTokens.mockResolvedValue(null);
    const result = await getSemanticTokensTool.handler(
      { file_path: FIXTURE_FILE },
      makeToolClient(mock)
    );
    expect(resultText(result)).toContain('No semantic tokens');
  });
});

describe('get_type_hierarchy', () => {
  const item = {
    name: 'Animal',
    kind: 7,
    uri: pathToUri(FIXTURE_FILE),
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 10 } },
    selectionRange: { start: { line: 0, character: 7 }, end: { line: 0, character: 13 } },
  };

  it('formats supertypes and subtypes', async () => {
    mock.prepareTypeHierarchy.mockResolvedValue([item]);
    mock.typeHierarchySupertypes.mockResolvedValue([{ ...item, name: 'LivingThing' }]);
    mock.typeHierarchySubtypes.mockResolvedValue([
      { ...item, name: 'Dog' },
      { ...item, name: 'Cat' },
    ]);

    const result = await getTypeHierarchyTool.handler(
      { file_path: FIXTURE_FILE, line: 1, character: 8 },
      makeToolClient(mock)
    );
    const text = resultText(result);
    expect(text).toContain('Type hierarchy for Animal');
    expect(text).toContain('LivingThing');
    expect(text).toContain('Dog');
    expect(text).toContain('Cat');
  });

  it('degrades when the server lacks typeHierarchyProvider', async () => {
    mock.serverSupportsCapability.mockResolvedValue(false);
    const result = await getTypeHierarchyTool.handler(
      { file_path: FIXTURE_FILE, line: 1, character: 8 },
      makeToolClient(mock)
    );
    expect(resultText(result)).toContain('does not support type hierarchy');
  });
});

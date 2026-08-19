import { describe, expect, it } from 'bun:test';

import { OxcAdapter } from './oxc.js';

describe('OxcAdapter', () => {
  const adapter = new OxcAdapter();

  it('matches oxlint and oxc_language_server commands', () => {
    expect(adapter.matches({ extensions: ['ts'], command: ['oxlint', '--lsp'] })).toBe(true);
    expect(adapter.matches({ extensions: ['ts'], command: ['npx', '--', 'oxlint', '--lsp'] })).toBe(
      true
    );
    expect(
      adapter.matches({ extensions: ['ts'], command: ['oxc_language_server', '--stdio'] })
    ).toBe(true);
    expect(
      adapter.matches({ extensions: ['ts'], command: ['typescript-language-server', '--stdio'] })
    ).toBe(false);
  });

  it('wraps plain initializationOptions into the per-workspace array', () => {
    const params = adapter.customizeInitializeParams?.({
      processId: 1,
      clientInfo: { name: 'cclsp', version: '0.0.0' },
      capabilities: {},
      rootUri: 'file:///repo',
      workspaceFolders: [{ uri: 'file:///repo', name: 'workspace' }],
      initializationOptions: { typeAware: true },
    });

    expect(params?.initializationOptions).toEqual([
      { workspaceUri: 'file:///repo', options: { typeAware: true } },
    ]);
  });

  it('defaults missing initializationOptions to an empty options object', () => {
    const params = adapter.customizeInitializeParams?.({
      processId: 1,
      clientInfo: { name: 'cclsp', version: '0.0.0' },
      capabilities: {},
      rootUri: 'file:///repo',
      workspaceFolders: [{ uri: 'file:///repo', name: 'workspace' }],
    });

    expect(params?.initializationOptions).toEqual([{ workspaceUri: 'file:///repo', options: {} }]);
  });

  it('passes through options already in per-workspace array shape', () => {
    const existing = [{ workspaceUri: 'file:///custom', options: { run: 'onSave' } }];
    const params = adapter.customizeInitializeParams?.({
      processId: 1,
      clientInfo: { name: 'cclsp', version: '0.0.0' },
      capabilities: {},
      rootUri: 'file:///repo',
      workspaceFolders: [{ uri: 'file:///repo', name: 'workspace' }],
      initializationOptions: existing,
    });

    expect(params?.initializationOptions).toBe(existing);
  });

  it('answers workspace/configuration with the per-workspace options array', async () => {
    const state = {
      config: {
        extensions: ['ts'],
        command: ['oxlint', '--lsp'],
        rootDir: '/repo',
        initializationOptions: { typeAware: true },
      },
    };

    const result = await adapter.handleRequest?.(
      'workspace/configuration',
      { items: [{ scopeUri: 'file:///repo' }] },
      state
    );
    if (!Array.isArray(result)) {
      throw new Error('expected an array result');
    }

    expect(result).toEqual([{ workspaceUri: 'file:///repo', options: { typeAware: true } }]);
  });

  it('rejects unhandled requests', async () => {
    const state = {
      config: { extensions: ['ts'], command: ['oxlint', '--lsp'] },
    };
    await expect(adapter.handleRequest?.('workspace/applyEdit', {}, state)).rejects.toThrow(
      'Unhandled request'
    );
  });

  it('extends timeouts for lint runs and fixAll', () => {
    expect(adapter.getTimeout?.('textDocument/diagnostic')).toBe(60000);
    expect(adapter.getTimeout?.('workspace/executeCommand')).toBe(120000);
    expect(adapter.getTimeout?.('textDocument/hover')).toBeUndefined();
  });
});

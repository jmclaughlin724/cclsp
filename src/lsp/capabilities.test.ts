import { describe, expect, it } from 'bun:test';

import { getMergedCapabilities, serverSupports } from './capabilities.js';
import { handleReverseRequest } from './reverse-requests.js';

describe('capabilities', () => {
  it('reports statically advertised capabilities', () => {
    const state = { capabilities: { completionProvider: { resolveProvider: true } } };
    expect(serverSupports(state, 'completionProvider')).toBe(true);
  });

  it('treats false, null, and undefined static values as unsupported', () => {
    const state = {
      capabilities: {
        inlayHintProvider: false,
        semanticTokensProvider: null,
      },
    };
    expect(serverSupports(state, 'inlayHintProvider')).toBe(false);
    expect(serverSupports(state, 'semanticTokensProvider')).toBe(false);
    expect(serverSupports(state, 'typeHierarchyProvider')).toBe(false);
  });

  it('reports dynamically registered capabilities', async () => {
    const state = {
      capabilities: {},
      config: { extensions: ['ts'], command: ['test-server'] },
      dynamicCapabilities: undefined,
    };
    expect(serverSupports(state, 'semanticTokensProvider')).toBe(false);

    await handleReverseRequest(
      'client/registerCapability',
      {
        registrations: [
          { id: '1', method: 'textDocument/semanticTokens', registerOptions: { full: true } },
        ],
      },
      state
    );

    expect(serverSupports(state, 'semanticTokensProvider')).toBe(true);
  });

  it('drops capabilities on client/unregisterCapability', async () => {
    const state = {
      capabilities: {},
      config: { extensions: ['ts'], command: ['test-server'] },
      dynamicCapabilities: new Map([['textDocument/inlayHint', true]]),
    };
    expect(serverSupports(state, 'inlayHintProvider')).toBe(true);

    await handleReverseRequest(
      'client/unregisterCapability',
      { unregisterations: [{ id: '1', method: 'textDocument/inlayHint' }] },
      state
    );

    expect(serverSupports(state, 'inlayHintProvider')).toBe(false);
  });

  it('merges static and dynamic capabilities with static winning on conflict', () => {
    const state = {
      capabilities: { hoverProvider: true },
      dynamicCapabilities: new Map<string, unknown>([
        ['textDocument/hover', { overridden: true }],
        ['textDocument/prepareTypeHierarchy', true],
      ]),
    };
    const merged = getMergedCapabilities(state);
    expect(merged.hoverProvider).toBe(true);
    expect(merged.typeHierarchyProvider).toBe(true);
  });
});

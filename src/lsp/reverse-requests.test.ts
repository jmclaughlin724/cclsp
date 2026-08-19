import { describe, expect, it } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { isRecord, pathToUri } from '../utils.js';
import {
  handleReverseNotification,
  handleReverseRequest,
  type ReverseRequestState,
} from './reverse-requests.js';

function makeState(initializationOptions?: unknown): ReverseRequestState {
  return {
    config: {
      extensions: ['ts'],
      command: ['test-server', '--stdio'],
      initializationOptions,
    },
  };
}

describe('handleReverseRequest', () => {
  it('accepts client/registerCapability and records registrations', async () => {
    const state = makeState();
    const outcome = await handleReverseRequest(
      'client/registerCapability',
      {
        registrations: [
          { id: 'a', method: 'textDocument/semanticTokens', registerOptions: { full: true } },
          { id: 'b', method: 'workspace/didChangeWatchedFiles' },
        ],
      },
      state
    );

    expect(outcome).toEqual({ handled: true, result: null });
    expect(state.dynamicCapabilities?.get('textDocument/semanticTokens')).toEqual({ full: true });
    expect(state.dynamicCapabilities?.get('workspace/didChangeWatchedFiles')).toBe(true);
  });

  it('accepts client/unregisterCapability and removes registrations', async () => {
    const state = makeState();
    state.dynamicCapabilities = new Map([['textDocument/inlayHint', true]]);

    const outcome = await handleReverseRequest(
      'client/unregisterCapability',
      { unregisterations: [{ id: 'a', method: 'textDocument/inlayHint' }] },
      state
    );

    expect(outcome).toEqual({ handled: true, result: null });
    expect(state.dynamicCapabilities?.has('textDocument/inlayHint')).toBe(false);
  });

  it('answers workspace/configuration from static initializationOptions settings', async () => {
    const state = makeState({
      settings: {
        'rust-analyzer': {
          checkOnSave: { command: 'clippy' },
        },
      },
    });

    const outcome = await handleReverseRequest(
      'workspace/configuration',
      {
        items: [
          { section: 'rust-analyzer.checkOnSave' },
          { section: 'rust-analyzer.missing' },
          { section: 'unknown' },
        ],
      },
      state
    );

    expect(outcome.handled).toBe(true);
    expect(outcome.result).toEqual([{ command: 'clippy' }, null, null]);
  });

  it('declines workspace/configuration when no settings exist so adapters can answer', async () => {
    const state = makeState();
    const outcome = await handleReverseRequest(
      'workspace/configuration',
      { items: [{ section: 'anything' }, {}] },
      state
    );
    expect(outcome.handled).toBe(false);
  });

  it('accepts window/workDoneProgress/create as a no-op', async () => {
    const outcome = await handleReverseRequest(
      'window/workDoneProgress/create',
      { token: 'tok' },
      makeState()
    );
    expect(outcome).toEqual({ handled: true, result: null });
  });

  it('applies workspace/applyEdit edits to disk', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cclsp-applyedit-'));
    const filePath = join(dir, 'target.ts');

    await Bun.write(filePath, 'const oldName = 1;\n');

    const outcome = await handleReverseRequest(
      'workspace/applyEdit',
      {
        edit: {
          changes: {
            [pathToUri(filePath)]: [
              {
                range: { start: { line: 0, character: 6 }, end: { line: 0, character: 13 } },
                newText: 'newName',
              },
            ],
          },
        },
      },
      makeState()
    );

    expect(outcome).toEqual({ handled: true, result: { applied: true } });
    expect(await Bun.file(filePath).text()).toBe('const newName = 1;\n');
  });

  it('applies workspace/applyEdit documentChanges edits to disk', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cclsp-applyedit-'));
    const filePath = join(dir, 'target.ts');
    await Bun.write(filePath, 'let value = 1;\n');

    const outcome = await handleReverseRequest(
      'workspace/applyEdit',
      {
        edit: {
          documentChanges: [
            {
              textDocument: { uri: pathToUri(filePath) },
              edits: [
                {
                  range: { start: { line: 0, character: 12 }, end: { line: 0, character: 13 } },
                  newText: '42',
                },
              ],
            },
          ],
        },
      },
      makeState()
    );

    expect(outcome).toEqual({ handled: true, result: { applied: true } });
    expect(await Bun.file(filePath).text()).toBe('let value = 42;\n');
  });

  it('reports workspace/applyEdit failure without throwing', async () => {
    const outcome = await handleReverseRequest(
      'workspace/applyEdit',
      {
        edit: {
          changes: {
            [pathToUri(join(tmpdir(), 'definitely-missing-file.ts'))]: [
              {
                range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
                newText: 'x',
              },
            ],
          },
        },
      },
      makeState()
    );

    expect(outcome.handled).toBe(true);
    const result = outcome.result;
    if (!isRecord(result)) {
      throw new Error('expected a result record');
    }
    expect(result.applied).toBe(false);
    expect(result.failureReason).toBeDefined();
  });
});

describe('handleReverseNotification', () => {
  it('consumes $/cancelRequest', () => {
    expect(handleReverseNotification('$/cancelRequest')).toBe(true);
  });

  it('ignores other notifications', () => {
    expect(handleReverseNotification('textDocument/publishDiagnostics')).toBe(false);
    expect(handleReverseNotification('initialized')).toBe(false);
  });
});

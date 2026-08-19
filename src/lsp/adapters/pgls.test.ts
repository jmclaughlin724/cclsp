import { describe, expect, it } from 'bun:test';

import { PglsAdapter } from './pgls.js';

describe('PglsAdapter', () => {
  const adapter = new PglsAdapter();

  it('matches postgres-language-server commands', () => {
    expect(
      adapter.matches({ extensions: ['sql'], command: ['postgres-language-server', 'lsp-proxy'] })
    ).toBe(true);
    expect(
      adapter.matches({
        extensions: ['sql'],
        command: ['npx', '--', 'postgres-language-server', 'lsp-proxy'],
      })
    ).toBe(true);
    expect(adapter.matches({ extensions: ['ts'], command: ['typescript-language-server'] })).toBe(
      false
    );
  });

  it('allows only pgls.invalidateSchemaCache', () => {
    expect(adapter.isCommandAllowed('pgls.invalidateSchemaCache')).toBe(true);
    expect(adapter.isCommandAllowed('pgls.executeStatement')).toBe(false);
    expect(adapter.isCommandAllowed('pgls.executeQuery')).toBe(false);
  });
});

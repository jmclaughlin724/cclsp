import { describe, expect, it } from 'bun:test';

import { RustAnalyzerAdapter } from './rust-analyzer.js';

describe('RustAnalyzerAdapter', () => {
  const adapter = new RustAnalyzerAdapter();

  it('matches rust-analyzer commands', () => {
    expect(adapter.matches({ extensions: ['rs'], command: ['rust-analyzer'] })).toBe(true);
    expect(adapter.matches({ extensions: ['rs'], command: ['~/.cargo/bin/rust-analyzer'] })).toBe(
      true
    );
    expect(
      adapter.matches({ extensions: ['rs'], command: ['rustup', 'run', 'rust-analyzer'] })
    ).toBe(true);
    expect(adapter.matches({ extensions: ['ts'], command: ['typescript-language-server'] })).toBe(
      false
    );
  });

  it('scales timeouts for cargo-bound operations', () => {
    expect(adapter.getTimeout?.('textDocument/references')).toBe(120000);
    expect(adapter.getTimeout?.('textDocument/semanticTokens/full')).toBe(120000);
    expect(adapter.getTimeout?.('textDocument/hover')).toBe(60000);
    expect(adapter.getTimeout?.('textDocument/unknown')).toBeUndefined();
  });
});

import type { LSPServerConfig } from '../../types.js';
import type { ServerAdapter } from '../types.js';

export class RustAnalyzerAdapter implements ServerAdapter {
  readonly name = 'rust-analyzer';

  matches(config: LSPServerConfig): boolean {
    return config.command.some((c) => c.includes('rust-analyzer'));
  }

  getTimeout(method: string): number | undefined {
    const timeouts: Record<string, number> = {
      'textDocument/definition': 120000,
      'textDocument/references': 120000,
      'textDocument/rename': 120000,
      'textDocument/documentSymbol': 60000,
      'textDocument/completion': 60000,
      'textDocument/hover': 60000,
      'textDocument/signatureHelp': 60000,
      'textDocument/codeAction': 120000,
      'codeAction/resolve': 60000,
      'textDocument/inlayHint': 60000,
      'textDocument/semanticTokens/full': 120000,
      'textDocument/semanticTokens/range': 60000,
      'textDocument/prepareCallHierarchy': 120000,
      'callHierarchy/incomingCalls': 120000,
      'callHierarchy/outgoingCalls': 120000,
      'workspace/symbol': 120000,
    };
    return timeouts[method];
  }
}

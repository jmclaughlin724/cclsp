import type { LSPServerConfig } from '../../types.js';
import type { ServerAdapter } from '../types.js';

export class TypescriptLanguageServerAdapter implements ServerAdapter {
  readonly name = 'typescript-language-server';

  matches(config: LSPServerConfig): boolean {
    return config.command.some((c) => c.includes('typescript-language-server'));
  }

  getTimeout(method: string): number | undefined {
    const timeouts: Record<string, number> = {
      'textDocument/completion': 90000,
      'textDocument/documentSymbol': 60000,
      'textDocument/references': 60000,
      'textDocument/rename': 60000,
      'textDocument/definition': 45000,
      'textDocument/codeAction': 45000,
      'textDocument/signatureHelp': 45000,
      'workspace/symbol': 90000,
    };
    return timeouts[method];
  }
}

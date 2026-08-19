import type { LSPServerConfig } from '../../types.js';
import type { InitializeParams, ServerAdapter } from '../types.js';

export class PyrightAdapter implements ServerAdapter {
  readonly name = 'pyright';

  matches(config: LSPServerConfig): boolean {
    return config.command.some((c: string) => c.includes('pyright') || c.includes('basedpyright'));
  }

  customizeInitializeParams(params: InitializeParams): InitializeParams {
    const existingOptions =
      typeof params.initializationOptions === 'object' && params.initializationOptions !== null
        ? params.initializationOptions
        : {};

    return {
      ...params,
      initializationOptions: {
        ...existingOptions,
      },
    };
  }

  getTimeout(method: string): number | undefined {
    const timeouts: Record<string, number> = {
      'textDocument/definition': 45000,
      'textDocument/references': 60000,
      'textDocument/rename': 60000,
      'textDocument/documentSymbol': 45000,
    };
    return timeouts[method];
  }
}

import { logger } from '../../logger.js';
import type { LSPServerConfig } from '../../types.js';
import type { ServerAdapter } from '../types.js';

export class VueLanguageServerAdapter implements ServerAdapter {
  readonly name = 'vue-language-server';

  matches(config: LSPServerConfig): boolean {
    return config.command.some(
      (c: string) => c.includes('vue-language-server') || c.includes('@vue/language-server')
    );
  }

  handleRequest(method: string, params: unknown): Promise<unknown> {
    if (method === 'tsserver/request') {
      const id = Array.isArray(params) && typeof params[0] === 'number' ? params[0] : undefined;
      const requestType =
        Array.isArray(params) && typeof params[1] === 'string' ? params[1] : undefined;
      if (id === undefined || requestType === undefined) {
        return Promise.reject(new Error('Invalid tsserver/request params'));
      }

      logger.debug(`[DEBUG VueAdapter] Handling tsserver/request: ${requestType} (id: ${id})\n`);

      if (requestType === '_vue:projectInfo') {
        return Promise.resolve([
          id,
          {
            configFiles: [],
            sourceFiles: [],
          },
        ]);
      }

      return Promise.resolve([id, {}]);
    }

    return Promise.reject(new Error(`Unhandled request: ${method}`));
  }

  getTimeout(method: string): number | undefined {
    const timeouts: Record<string, number> = {
      'textDocument/documentSymbol': 60000,
      'textDocument/definition': 45000,
      'textDocument/references': 45000,
      'textDocument/rename': 45000,
    };
    return timeouts[method];
  }
}

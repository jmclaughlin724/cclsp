import type { LSPServerConfig } from '../../types.js';
import { isRecord, pathToUri } from '../../utils.js';
import type { InitializeParams, ServerAdapter, ServerState } from '../types.js';

function getWorkspaceUri(value: unknown): string | undefined {
  return isRecord(value) && typeof value.workspaceUri === 'string' ? value.workspaceUri : undefined;
}

export class OxcAdapter implements ServerAdapter {
  readonly name = 'oxc';

  matches(config: LSPServerConfig): boolean {
    return config.command.some((c) => c.includes('oxlint') || c.includes('oxc_language_server'));
  }

  customizeInitializeParams(params: InitializeParams): InitializeParams {
    if (Array.isArray(params.initializationOptions)) {
      return params;
    }
    return {
      ...params,
      initializationOptions: [
        { workspaceUri: params.rootUri, options: params.initializationOptions ?? {} },
      ],
    };
  }

  handleRequest(
    method: string,
    params: unknown,
    state: Pick<ServerState, 'config'>
  ): Promise<unknown> {
    if (method === 'workspace/configuration') {
      const items = isRecord(params) && Array.isArray(params.items) ? params.items : [];
      const staticOptions = state.config.initializationOptions;
      const fallbackUri = pathToUri(state.config.rootDir || process.cwd());

      const result = items.map((item) => {
        if (Array.isArray(staticOptions)) {
          const scopeUri =
            isRecord(item) && typeof item.scopeUri === 'string' ? item.scopeUri : undefined;
          return (
            staticOptions.find(
              (entry) => getWorkspaceUri(entry) !== undefined && getWorkspaceUri(entry) === scopeUri
            ) ??
            staticOptions[0] ??
            null
          );
        }
        return { workspaceUri: getWorkspaceUri(item) ?? fallbackUri, options: staticOptions ?? {} };
      });
      return Promise.resolve(result);
    }
    return Promise.reject(new Error(`Unhandled request: ${method}`));
  }

  getTimeout(method: string): number | undefined {
    const timeouts: Record<string, number> = {
      'textDocument/diagnostic': 60000,
      'textDocument/codeAction': 30000,
      'workspace/executeCommand': 120000,
    };
    return timeouts[method];
  }
}

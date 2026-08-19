import type { LSPServerConfig } from '../../types.js';
import type { ServerAdapter } from '../types.js';

export class PglsAdapter implements ServerAdapter {
  readonly name = 'pgls';

  matches(config: LSPServerConfig): boolean {
    return config.command.some((c) => c.includes('postgres-language-server'));
  }

  isCommandAllowed(command: string): boolean {
    return command === 'pgls.invalidateSchemaCache';
  }
}

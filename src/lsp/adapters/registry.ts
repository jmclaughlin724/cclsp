import type { LSPServerConfig } from '../../types.js';
import type { ServerAdapter } from '../types.js';
import { OxcAdapter } from './oxc.js';
import { PglsAdapter } from './pgls.js';
import { PyrightAdapter } from './pyright.js';
import { RustAnalyzerAdapter } from './rust-analyzer.js';
import { TypescriptLanguageServerAdapter } from './typescript.js';
import { VueLanguageServerAdapter } from './vue.js';

class AdapterRegistry {
  private readonly adapters: ServerAdapter[];

  constructor() {
    this.adapters = [
      new VueLanguageServerAdapter(),
      new PyrightAdapter(),
      new RustAnalyzerAdapter(),
      new OxcAdapter(),
      new PglsAdapter(),
      new TypescriptLanguageServerAdapter(),
    ];
  }

  getAdapter(config: LSPServerConfig): ServerAdapter | undefined {
    return this.adapters.find((adapter) => adapter.matches(config));
  }

  getAdapterNames(): string[] {
    return this.adapters.map((adapter) => adapter.name);
  }
}

export const adapterRegistry = new AdapterRegistry();

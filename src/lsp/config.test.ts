import { describe, expect, it } from 'bun:test';

import type { Config } from '../types.js';
import { validateServerRoles } from './config.js';

function config(servers: Config['servers']): Config {
  return { servers };
}

describe('validateServerRoles', () => {
  it('accepts a single primary per extension', () => {
    expect(() =>
      validateServerRoles(config([{ extensions: ['ts'], command: ['typescript-language-server'] }]))
    ).not.toThrow();
  });

  it('rejects two primaries claiming the same extension and rootDir', () => {
    expect(() =>
      validateServerRoles(
        config([
          { extensions: ['ts'], command: ['server-a'], rootDir: '.' },
          { extensions: ['ts'], command: ['server-b'], rootDir: '.' },
        ])
      )
    ).toThrow(/multiple primary servers/);
  });

  it('accepts primaries on the same extension with distinct rootDirs', () => {
    expect(() =>
      validateServerRoles(
        config([
          { extensions: ['ts'], command: ['server-a'], rootDir: 'packages/web' },
          { extensions: ['ts'], command: ['server-b'], rootDir: 'packages/api' },
        ])
      )
    ).not.toThrow();
  });

  it('accepts a lint server overlapping a primary', () => {
    expect(() =>
      validateServerRoles(
        config([
          { extensions: ['ts'], command: ['typescript-language-server'] },
          { extensions: ['ts'], command: ['oxlint', '--lsp'], role: 'lint' },
        ])
      )
    ).not.toThrow();
  });

  it('accepts multiple lint servers on the same extension', () => {
    expect(() =>
      validateServerRoles(
        config([
          { extensions: ['ts'], command: ['typescript-language-server'] },
          { extensions: ['ts'], command: ['oxlint', '--lsp'], role: 'lint' },
          { extensions: ['ts'], command: ['another-lint'], role: 'lint' },
        ])
      )
    ).not.toThrow();
  });
});

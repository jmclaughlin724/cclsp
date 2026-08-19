import { describe, expect, it } from 'bun:test';

import { LANGUAGE_SERVERS, generateConfig } from './language-servers.js';

describe('LANGUAGE_SERVERS entries', () => {
  it('defaults the python entry to pyright', () => {
    const python = LANGUAGE_SERVERS.find((server) => server.name === 'python');
    expect(python).toBeDefined();
    expect(python?.extensions).toEqual(['py', 'pyi']);
    expect(python?.command.join(' ')).toContain('pyright-langserver');
    expect(python?.role).toBeUndefined();
  });

  it('includes a postgres entry for SQL', () => {
    const postgres = LANGUAGE_SERVERS.find((server) => server.name === 'postgres');
    expect(postgres).toBeDefined();
    expect(postgres?.extensions).toEqual(['sql']);
    expect(postgres?.command).toEqual(['postgres-language-server', 'lsp-proxy']);
  });

  it('includes oxlint as a lint-role server for JS/TS', () => {
    const oxlint = LANGUAGE_SERVERS.find((server) => server.name === 'oxlint');
    expect(oxlint).toBeDefined();
    expect(oxlint?.role).toBe('lint');
    expect(oxlint?.command).toEqual(['oxlint', '--lsp']);
    expect(oxlint?.extensions).toContain('ts');
    expect(oxlint?.extensions).toContain('tsx');
  });

  it('keeps the typescript entry on typescript-language-server (tsserver)', () => {
    const typescript = LANGUAGE_SERVERS.find((server) => server.name === 'typescript');
    expect(typescript?.command.join(' ')).toContain('typescript-language-server');
    expect(typescript?.command).toContain('--stdio');
  });
});

describe('generateConfig', () => {
  it('emits role only for servers that declare it', () => {
    const generated = generateConfig(['typescript', 'oxlint']);
    const typescript = generated.servers.find((s) =>
      s.command.includes('typescript-language-server')
    );
    const oxlint = generated.servers.find((s) => s.command.includes('oxlint'));

    expect(typescript?.role).toBeUndefined();
    expect(oxlint?.role).toBe('lint');
  });
});

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { LSPClient } from './lsp-client.js';
import { selectServersForFile } from './lsp/server-selection.js';
import type { LSPServerConfig } from './types.js';

const FIXTURE = fileURLToPath(
  new URL('./lsp/test-fixtures/mock-language-server.mjs', import.meta.url)
);

function makeConfig(
  dir: string,
  modes: Array<{ mode: string; role?: 'lint' }>
): {
  servers: LSPServerConfig[];
} {
  return {
    servers: modes.map(({ mode, role }) => ({
      extensions: ['ts'],
      command: [process.execPath, FIXTURE, mode],
      rootDir: dir,
      ...(role ? { role } : {}),
    })),
  };
}

describe('multi-server routing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cclsp-multi-'));
  const configPath = join(dir, 'servers.json');
  const sourceFile = join(dir, 'file.ts');
  const config = makeConfig(dir, [{ mode: 'primary-mode' }, { mode: 'lint-mode', role: 'lint' }]);
  let client: LSPClient;

  beforeAll(async () => {
    await Bun.write(sourceFile, 'const x: number = 1;\n');
    await Bun.write(configPath, JSON.stringify(config));
    client = new LSPClient(configPath);
  });

  afterAll(async () => {
    await client.dispose();
  });

  it('selects only the primary for navigation while listing all servers for fan-out', () => {
    const { primary, lint } = selectServersForFile(config.servers, sourceFile);
    expect(primary?.command).toContain('primary-mode');
    expect(lint).toHaveLength(1);
    expect(lint[0]?.command).toContain('lint-mode');

    const clientPrimary = client.getServerForFile(sourceFile);
    expect(clientPrimary?.command).toContain('primary-mode');
  });

  it('merges diagnostics from primary and lint servers with source tags', async () => {
    const result = await client.getDiagnostics(sourceFile);

    expect(result).toHaveLength(2);
    const byServer = new Map(result.map((group) => [group.server, group.diagnostics]));
    const primaryKey = [...byServer.keys()].find((key) => key.includes('primary-mode'));
    const lintKey = [...byServer.keys()].find((key) => key.includes('lint-mode'));
    expect(primaryKey).toBeDefined();
    expect(lintKey).toBeDefined();

    const messages = result.flatMap((group) => group.diagnostics.map((d) => d.message));
    expect(messages).toContain('mock diagnostic (primary-mode)');
    expect(messages).toContain('mock diagnostic (lint-mode)');
  });

  it('concatenates code actions from all servers with origin tags', async () => {
    const actions = await client.getCodeActions(sourceFile, {
      start: { line: 0, character: 0 },
      end: { line: 0, character: 0 },
    });

    expect(actions).toHaveLength(2);
    for (const sourced of actions) {
      expect(sourced.action.title).toContain('Mock fix (');
      expect(['primary-mode', 'lint-mode'].some((mode) => sourced.server.includes(mode))).toBe(
        true
      );
    }
    const titles = actions.map((sourced) => sourced.action.title);
    expect(titles).toContain('Mock fix (primary-mode)');
    expect(titles).toContain('Mock fix (lint-mode)');
  });
});

describe('single-server back-compat', () => {
  it('returns only the primary when no lint servers are configured', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cclsp-single-'));
    const configPath = join(dir, 'servers.json');
    const sourceFile = join(dir, 'file.ts');
    const config = makeConfig(dir, [{ mode: 'solo-mode' }]);
    await Bun.write(sourceFile, 'const y = 2;\n');
    await Bun.write(configPath, JSON.stringify(config));

    const client = new LSPClient(configPath);
    try {
      const { primary, lint } = selectServersForFile(config.servers, sourceFile);
      expect(primary?.command).toContain('solo-mode');
      expect(lint).toHaveLength(0);

      const result = await client.getDiagnostics(sourceFile);
      expect(result).toHaveLength(1);
      expect(result[0]?.diagnostics[0]?.message).toBe('mock diagnostic (solo-mode)');
    } finally {
      await client.dispose();
    }
  });
});

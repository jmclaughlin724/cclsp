import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { LSPClient } from '../lsp-client.js';
import { getHoverTool } from './hover.js';
import { getTypeHierarchyTool } from './type-hierarchy.js';

const FIXTURE = fileURLToPath(
  new URL('../lsp/test-fixtures/mock-language-server.mjs', import.meta.url)
);

describe('capability degradation', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cclsp-degradation-'));
  const configPath = join(dir, 'servers.json');
  const sqlFile = join(dir, 'query.sql');
  let client: LSPClient;

  beforeAll(async () => {
    await Bun.write(sqlFile, 'select 1;\n');

    await Bun.write(
      configPath,
      JSON.stringify({
        servers: [
          {
            extensions: ['sql'],
            command: [process.execPath, FIXTURE, 'server'],
            rootDir: dir,
          },
        ],
      })
    );
    client = new LSPClient(configPath);
  });

  afterAll(async () => {
    await client.dispose();
  });

  it('returns an explicit refusal for type hierarchy on a server without support', async () => {
    const result = await getTypeHierarchyTool.handler(
      { file_path: sqlFile, line: 1, character: 1 },
      client
    );
    const text = result.content.map((c) => c.text).join('\n');
    expect(text).toContain('does not support type hierarchy');
    expect(text).not.toContain('Error');
  });
});

describe('missing server binary', () => {
  it('returns an error message instead of crashing or hanging', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cclsp-missing-bin-'));
    const configPath = join(dir, 'servers.json');
    const sourceFile = join(dir, 'file.ts');
    await Bun.write(sourceFile, 'const x = 1;\n');
    await Bun.write(
      configPath,
      JSON.stringify({
        servers: [
          {
            extensions: ['ts'],
            command: ['/nonexistent/cclsp-definitely-missing-server', '--stdio'],
            rootDir: dir,
          },
        ],
      })
    );

    const client = new LSPClient(configPath);
    try {
      const result = await getHoverTool.handler(
        { file_path: sourceFile, line: 1, character: 7 },
        client
      );
      const text = result.content.map((c) => c.text).join('\n');
      expect(text).toContain('Error getting hover info');
    } finally {
      await client.dispose();
    }
  });
});

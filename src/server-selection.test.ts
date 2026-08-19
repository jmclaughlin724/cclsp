import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { LSPClient } from './lsp-client.js';

const TEST_DIR = join(tmpdir(), 'cclsp-server-selection-test');

const TEST_CONFIG_PATH = join(TEST_DIR, 'test-config.json');

describe('LSPClient server selection', () => {
  let savedConfigPath: string | undefined;

  beforeEach(() => {
    savedConfigPath = process.env.CCLSP_CONFIG_PATH;
    process.env.CCLSP_CONFIG_PATH = '';

    if (existsSync(TEST_DIR)) {
      rmSync(TEST_DIR, { recursive: true, force: true });
    }
    mkdirSync(TEST_DIR, { recursive: true });
  });

  afterEach(() => {
    if (savedConfigPath !== undefined) {
      process.env.CCLSP_CONFIG_PATH = savedConfigPath;
    } else {
      process.env.CCLSP_CONFIG_PATH = '';
    }
  });

  it('should select single matching server', () => {
    const testConfig = {
      servers: [
        {
          extensions: ['ts'],
          command: ['typescript-language-server', '--stdio'],
          rootDir: '.',
        },
      ],
    };

    writeFileSync(TEST_CONFIG_PATH, JSON.stringify(testConfig));
    const client = new LSPClient(TEST_CONFIG_PATH);

    const getServerForFile = client.getServerForFile.bind(client);
    const server = getServerForFile(join(tmpdir(), 'some', 'path', 'test.ts'));
    if (!server) {
      throw new Error('expected a server entry');
    }

    expect(server).toBeTruthy();
    expect(server.extensions).toContain('ts');
  });

  it('should select most specific rootDir when multiple servers match extension', () => {
    const testConfig = {
      servers: [
        {
          extensions: ['ts'],
          command: ['server-root', '--stdio'],
          rootDir: '.',
        },
        {
          extensions: ['ts'],
          command: ['server-specific', '--stdio'],
          rootDir: 'repos/applicationserver',
        },
      ],
    };

    writeFileSync(TEST_CONFIG_PATH, JSON.stringify(testConfig));
    const client = new LSPClient(TEST_CONFIG_PATH);
    const getServerForFile = client.getServerForFile.bind(client);

    const cwd = process.cwd();
    const server = getServerForFile(join(cwd, 'repos/applicationserver/src/test.ts'));
    if (!server) {
      throw new Error('expected a server entry');
    }

    expect(server).toBeTruthy();
    expect(server.command[0]).toBe('server-specific');
  });

  it('should fall back to less specific rootDir when file is outside specific rootDir', () => {
    const testConfig = {
      servers: [
        {
          extensions: ['ts'],
          command: ['server-root', '--stdio'],
          rootDir: '.',
        },
        {
          extensions: ['ts'],
          command: ['server-specific', '--stdio'],
          rootDir: 'repos/applicationserver',
        },
      ],
    };

    writeFileSync(TEST_CONFIG_PATH, JSON.stringify(testConfig));
    const client = new LSPClient(TEST_CONFIG_PATH);
    const getServerForFile = client.getServerForFile.bind(client);

    const cwd = process.cwd();
    const server = getServerForFile(join(cwd, 'other-dir/test.ts'));
    if (!server) {
      throw new Error('expected a server entry');
    }

    expect(server).toBeTruthy();
    expect(server.command[0]).toBe('server-root');
  });

  it('should handle absolute paths in rootDir', () => {
    const absRoot = join(tmpdir(), 'abs-project');
    const testConfig = {
      servers: [
        {
          extensions: ['ts'],
          command: ['server-absolute', '--stdio'],
          rootDir: absRoot,
        },
      ],
    };

    writeFileSync(TEST_CONFIG_PATH, JSON.stringify(testConfig));
    const client = new LSPClient(TEST_CONFIG_PATH);
    const getServerForFile = client.getServerForFile.bind(client);

    const server = getServerForFile(join(absRoot, 'src', 'test.ts'));
    if (!server) {
      throw new Error('expected a server entry');
    }

    expect(server).toBeTruthy();
    expect(server.command[0]).toBe('server-absolute');
  });

  it('should return first match when no rootDir contains the file', () => {
    const testConfig = {
      servers: [
        {
          extensions: ['ts'],
          command: ['server-one', '--stdio'],
          rootDir: 'project-a',
        },
        {
          extensions: ['ts'],
          command: ['server-two', '--stdio'],
          rootDir: 'project-b',
        },
      ],
    };

    writeFileSync(TEST_CONFIG_PATH, JSON.stringify(testConfig));
    const client = new LSPClient(TEST_CONFIG_PATH);
    const getServerForFile = client.getServerForFile.bind(client);

    const server = getServerForFile(join(tmpdir(), 'completely', 'different', 'path', 'test.ts'));
    if (!server) {
      throw new Error('expected a server entry');
    }

    expect(server).toBeTruthy();
    expect(server.command[0]).toBe('server-one');
  });

  it('should return null when no server matches extension', () => {
    const testConfig = {
      servers: [
        {
          extensions: ['ts'],
          command: ['typescript-language-server', '--stdio'],
          rootDir: '.',
        },
      ],
    };

    writeFileSync(TEST_CONFIG_PATH, JSON.stringify(testConfig));
    const client = new LSPClient(TEST_CONFIG_PATH);
    const getServerForFile = client.getServerForFile.bind(client);

    const server = getServerForFile(join(tmpdir(), 'some', 'path', 'test.py'));

    expect(server).toBeNull();
  });

  it('should prefer longer matching rootDir over shorter one', () => {
    const testConfig = {
      servers: [
        {
          extensions: ['ts'],
          command: ['server-short', '--stdio'],
          rootDir: 'repos',
        },
        {
          extensions: ['ts'],
          command: ['server-long', '--stdio'],
          rootDir: 'repos/applicationserver',
        },
        {
          extensions: ['ts'],
          command: ['server-longest', '--stdio'],
          rootDir: 'repos/applicationserver/apps',
        },
      ],
    };

    writeFileSync(TEST_CONFIG_PATH, JSON.stringify(testConfig));
    const client = new LSPClient(TEST_CONFIG_PATH);
    const getServerForFile = client.getServerForFile.bind(client);

    const cwd = process.cwd();
    const server = getServerForFile(join(cwd, 'repos/applicationserver/apps/infinity/src/test.ts'));
    if (!server) {
      throw new Error('expected a server entry');
    }

    expect(server).toBeTruthy();
    expect(server.command[0]).toBe('server-longest');
  });
});

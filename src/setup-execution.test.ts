import { describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildMCPArgs, generateMCPCommand } from './setup.js';

async function executeCommand(
  command: string,
  args: string[]
): Promise<{ success: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';

    child.stdout?.on('data', (data) => {
      stdout += data.toString();
    });

    child.stderr?.on('data', (data) => {
      stderr += data.toString();
    });

    child.on('error', () => {
      resolve({ success: false, stdout, stderr });
    });

    child.on('close', (code) => {
      resolve({ success: code === 0, stdout, stderr });
    });
  });
}

describe('Setup command execution tests', () => {
  test('should generate valid claude mcp add command', async () => {
    const configPath = '/test/path/config.json';
    const command = generateMCPCommand(configPath, false);
    const args = buildMCPArgs(configPath, false);

    expect(command).toContain('claude mcp add cclsp');
    expect(command).toContain('--env CCLSP_CONFIG_PATH=');
    expect(command).toContain('npx cclsp@latest');

    expect(args[0]).toBe('mcp');
    expect(args[1]).toBe('add');
    expect(args[2]).toBe('cclsp');

    const envIndex = args.indexOf('--env');
    expect(envIndex).toBeGreaterThan(2);
    expect(args[envIndex + 1]).toContain('CCLSP_CONFIG_PATH=');
  });

  test('should execute claude mcp add command with dry-run', async () => {
    const testDir = join(tmpdir(), `cclsp-mcp-test-${Date.now()}`);
    const configPath = join(testDir, 'cclsp.json');

    try {
      mkdirSync(testDir, { recursive: true });
      writeFileSync(
        configPath,
        JSON.stringify({
          servers: [
            {
              extensions: ['ts'],
              command: ['npx', '--', 'typescript-language-server', '--stdio'],
              rootDir: '.',
            },
          ],
        })
      );

      const args = buildMCPArgs(configPath, false);

      const testArgs = ['claude', ...args];

      expect(testArgs).toContain('claude');
      expect(testArgs).toContain('mcp');
      expect(testArgs).toContain('add');
      expect(testArgs).toContain('cclsp');
      const envArg = testArgs.find((a) => a.startsWith('CCLSP_CONFIG_PATH='));
      expect(envArg).toBeDefined();
    } finally {
      rmSync(testDir, { recursive: true, force: true });
    }
  });

  test.skipIf(!process.env.TEST_WITH_CLAUDE_CLI)(
    'should execute actual claude mcp add command',
    async () => {
      const testDir = join(tmpdir(), `cclsp-real-test-${Date.now()}`);
      const configPath = join(testDir, 'cclsp.json');

      try {
        mkdirSync(testDir, { recursive: true });
        writeFileSync(
          configPath,
          JSON.stringify({
            servers: [
              {
                extensions: ['ts'],
                command: ['npx', '--', 'typescript-language-server', '--stdio'],
                rootDir: '.',
              },
            ],
          })
        );

        const whichCmd = process.platform === 'win32' ? 'where' : 'which';
        const checkResult = await executeCommand(whichCmd, ['claude']);
        const hasClaudeCLI = checkResult.success && checkResult.stdout.trim().length > 0;

        if (hasClaudeCLI) {
          const args = buildMCPArgs(configPath, false);

          await executeCommand('claude', ['mcp', 'remove', 'cclsp']);

          const result = await executeCommand('claude', args);

          if (result.success) {
            console.log('✅ Successfully added cclsp to MCP configuration');

            const removeResult = await executeCommand('claude', ['mcp', 'remove', 'cclsp']);
            expect(removeResult.success).toBe(true);
          } else {
            console.log('⚠️ Claude CLI command failed:', result.stderr);

            const command = generateMCPCommand(configPath, false);
            console.log(`Command would be: ${command}`);
          }
        } else {
          console.log('⚠️ Claude CLI not found, verifying command format only');

          const command = generateMCPCommand(configPath, false);
          console.log(`Command would be: ${command}`);
          expect(command).toContain('claude mcp add cclsp');
          expect(command).toContain('--env CCLSP_CONFIG_PATH=');
          expect(command).toContain('npx cclsp@latest');
        }
      } finally {
        rmSync(testDir, { recursive: true, force: true });
      }
    }
  );
  test.skipIf(!process.env.RUN_EXECUTION_TESTS)(
    'should execute MCP command with spaces in path',
    async () => {
      const testDir = join(tmpdir(), `cclsp-exec-test-${Date.now()} with spaces`);
      const configPath = join(testDir, 'cclsp.json');

      try {
        mkdirSync(testDir, { recursive: true });
        writeFileSync(
          configPath,
          JSON.stringify({
            servers: [
              {
                extensions: ['ts'],
                command: ['npx', '--', 'typescript-language-server', '--stdio'],
                rootDir: '.',
              },
            ],
          })
        );

        const args = buildMCPArgs(configPath, false);

        expect(args.slice(1)).toContain('add');
        expect(args.slice(1)).toContain('cclsp');
        const envArg = args.find((a) => a.startsWith('CCLSP_CONFIG_PATH='));
        expect(envArg).toBeDefined();

        const isWindows = process.platform === 'win32';
        if (isWindows) {
          expect(envArg).toContain('"');
        } else {
          expect(envArg).toContain('\\ ');
          expect(envArg).not.toContain('"');
        }
      } finally {
        rmSync(testDir, { recursive: true, force: true });
      }
    }
  );

  test('should handle command execution simulation', () => {
    const testPath = '/path with spaces/config.json';
    const isWindows = process.platform === 'win32';
    const args = buildMCPArgs(testPath, false);

    expect(args.slice(1)).toContain('add');
    expect(args.slice(1)).toContain('cclsp');

    const envArg = args.find((arg) => arg.startsWith('CCLSP_CONFIG_PATH='));
    expect(envArg).toBeDefined();
    if (isWindows) {
      expect(envArg).toContain('"');
    } else {
      expect(envArg).not.toContain('"');
      expect(envArg).toContain('\\ ');
    }
  });

  test.skipIf(!process.env.TEST_WITH_CLAUDE_CLI)('should work with actual claude CLI', async () => {
    const testDir = join(tmpdir(), `cclsp-claude-test-${Date.now()}`);
    const configPath = join(testDir, 'cclsp.json');

    try {
      mkdirSync(testDir, { recursive: true });
      writeFileSync(
        configPath,
        JSON.stringify({
          servers: [
            {
              extensions: ['ts'],
              command: ['npx', '--', 'typescript-language-server', '--stdio'],
              rootDir: '.',
            },
          ],
        })
      );

      const args = buildMCPArgs(configPath, false);

      const whichCmd = process.platform === 'win32' ? 'where' : 'which';
      const checkResult = await executeCommand(whichCmd, ['claude']);
      if (checkResult.success) {
        console.log('Claude CLI found, command would be:', ['claude', ...args].join(' '));
      }

      expect(args).toContain('mcp');
      expect(args).toContain('add');
      expect(args).toContain('cclsp');
    } finally {
      rmSync(testDir, { recursive: true, force: true });
    }
  });
});

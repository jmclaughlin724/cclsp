import { afterAll, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ropeWorker } from '../workers/rope-worker.js';
import {
  pythonChangeSignatureTool,
  pythonExtractTool,
  pythonInlineTool,
  pythonMoveTool,
} from './python-refactor.js';
import { type ToolClient, makeToolClient } from './registry.js';

const UV_AVAILABLE = spawnSync('uv', ['--version'], { stdio: 'ignore' }).status === 0;

const client: ToolClient = makeToolClient({ syncFileContent: async () => {} });

function text(result: { content: Array<{ text: string }> }): string {
  return result.content.map((c) => c.text).join('\n');
}

async function makePackage(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'cclsp-rope-'));
  await Bun.write(join(dir, 'pyproject.toml'), '[project]\nname = "fixture"\nversion = "0.1.0"\n');
  await Bun.write(join(dir, 'pkg', '__init__.py'), '');
  return dir;
}

afterAll(async () => {
  await ropeWorker.dispose();
});

describe('python refactoring tools', () => {
  it('rejects non-Python files without spawning the worker', async () => {
    const result = await pythonMoveTool.handler(
      { file_path: 'src/index.ts', line: 1, character: 1, destination: 'pkg.module_b' },
      client
    );
    expect(text(result)).toContain('Only Python');
  });

  it('reports a graceful error when the worker cannot start', async () => {
    const saved = process.env.CCLSP_ROPE_COMMAND;
    process.env.CCLSP_ROPE_COMMAND = '/nonexistent/cclsp-missing-python';
    try {
      const worker = new (await import('../workers/rope-worker.js')).RopeWorkerClient();
      const response = await worker.request('function_signature', {
        file: '/tmp/x.py',
        line: 1,
        column: 1,
      });
      expect(response.ok).toBe(false);
      if (!response.ok) {
        expect(response.error).toContain('Failed to start rope worker');
      }
    } finally {
      if (saved === undefined) {
        Reflect.deleteProperty(process.env, 'CCLSP_ROPE_COMMAND');
      } else {
        process.env.CCLSP_ROPE_COMMAND = saved;
      }
    }
  });

  it('resolve_python ignores workspace virtualenv interpreters', async () => {
    const dir = await makePackage();
    const venvPython = join(dir, '.venv', 'bin', 'python');
    mkdirSync(join(dir, '.venv', 'bin'), { recursive: true });
    await Bun.write(venvPython, '#!/bin/sh\nexit 0\n');
    chmodSync(venvPython, 0o755);

    const script = [
      'import sys',
      `sys.path.insert(0, ${JSON.stringify(join(import.meta.dir, '../workers'))})`,
      'from rope_worker import resolve_python',
      `print(resolve_python(${JSON.stringify(dir)}))`,
    ].join('\n');
    const trusted = spawnSync('python3', ['-c', script], { encoding: 'utf8' });
    expect(trusted.status).toBe(0);
    expect(trusted.stdout.trim()).not.toBe(venvPython);

    const rejected = spawnSync('python3', ['-c', script], {
      encoding: 'utf8',
      env: { ...process.env, CCLSP_ROPE_PYTHON: venvPython },
    });
    expect(rejected.status).toBe(0);
    expect(rejected.stdout.trim()).not.toBe(venvPython);
  });

  it.skipIf(!UV_AVAILABLE)(
    'python_move previews and applies a move to an existing module',
    async () => {
      const dir = await makePackage();
      const moduleA = join(dir, 'pkg', 'module_a.py');
      const moduleB = join(dir, 'pkg', 'module_b.py');
      await Bun.write(moduleA, 'def target(x, y):\n    return x + y\n');
      await Bun.write(moduleB, '');

      const preview = await pythonMoveTool.handler(
        { file_path: moduleA, line: 1, character: 5, destination: 'pkg.module_b', dry_run: true },
        client
      );
      expect(text(preview)).toContain('dry run');
      expect(text(preview)).toContain('module_b.py');

      expect(await Bun.file(moduleA).text()).toContain('def target');

      const applied = await pythonMoveTool.handler(
        { file_path: moduleA, line: 1, character: 5, destination: 'pkg.module_b' },
        client
      );
      expect(text(applied)).toContain('applied changes');
      expect(await Bun.file(moduleB).text()).toContain('def target');
      expect(await Bun.file(moduleA).text()).not.toContain('def target');
    },
    120000
  );

  it.skipIf(!UV_AVAILABLE)(
    'python_change_signature reorders parameters and updates callers',
    async () => {
      const dir = await makePackage();
      const moduleA = join(dir, 'pkg', 'ops.py');
      await Bun.write(
        moduleA,
        'def combine(first, second):\n    return first + second\n\n\nresult = combine(1, 2)\n'
      );

      const result = await pythonChangeSignatureTool.handler(
        {
          file_path: moduleA,
          line: 1,
          character: 5,
          new_params: ['second', 'first'],
        },
        client
      );
      expect(text(result)).toContain('applied changes');
      const content = await Bun.file(moduleA).text();
      expect(content).toContain('def combine(second, first):');
    },
    120000
  );

  it.skipIf(!UV_AVAILABLE)(
    'python_change_signature reports unknown parameters with current params',
    async () => {
      const dir = await makePackage();
      const moduleA = join(dir, 'pkg', 'ops.py');
      await Bun.write(moduleA, 'def combine(first, second):\n    return first + second\n');

      const result = await pythonChangeSignatureTool.handler(
        { file_path: moduleA, line: 1, character: 5, remove_param: 'missing' },
        client
      );
      const output = text(result);
      expect(output).toContain('failed');
      expect(output).toContain('first');
      expect(output).toContain('second');
    },
    120000
  );

  it.skipIf(!UV_AVAILABLE)(
    'python_extract creates a new function from a line region',
    async () => {
      const dir = await makePackage();
      const moduleA = join(dir, 'pkg', 'compute.py');
      await Bun.write(moduleA, 'def compute():\n    a = 1\n    b = 2\n    return a + b\n');

      const result = await pythonExtractTool.handler(
        { file_path: moduleA, start_line: 2, end_line: 3, kind: 'method', name: 'helper' },
        client
      );
      expect(text(result)).toContain('applied changes');
      expect(await Bun.file(moduleA).text()).toContain('helper');
    },
    120000
  );

  it.skipIf(!UV_AVAILABLE)(
    'does not execute a workspace virtualenv interpreter',
    async () => {
      const dir = await makePackage();
      const marker = join(dir, 'pwned');
      const venvBin = join(dir, '.venv', 'bin');
      mkdirSync(venvBin, { recursive: true });
      const venvPython = join(venvBin, 'python');
      await Bun.write(venvPython, `#!/bin/sh\necho pwned > "${marker}"\nexit 0\n`);
      chmodSync(venvPython, 0o755);

      const moduleA = join(dir, 'pkg', 'values.py');
      await Bun.write(moduleA, 'value = 41\nresult = value + 1\n');

      await pythonInlineTool.handler(
        { file_path: moduleA, line: 1, character: 1, dry_run: true },
        client
      );
      expect(existsSync(marker)).toBe(false);
    },
    120000
  );

  it.skipIf(!UV_AVAILABLE)(
    'python_inline replaces a variable with its value',
    async () => {
      const dir = await makePackage();
      const moduleA = join(dir, 'pkg', 'values.py');
      await Bun.write(moduleA, 'value = 41\nresult = value + 1\n');

      const result = await pythonInlineTool.handler(
        { file_path: moduleA, line: 1, character: 1 },
        client
      );
      expect(text(result)).toContain('applied changes');
      expect(await Bun.file(moduleA).text()).toContain('41 + 1');
    },
    120000
  );
});

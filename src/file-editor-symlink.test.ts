import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { lstat, readFile, readlink, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { applyWorkspaceEdit } from './file-editor.js';
import { pathToUri } from './utils.js';

function canCreateSymlinks(): boolean {
  try {
    const testFile = join(tmpdir(), `cclsp-test-target-${Date.now()}.txt`);
    const testLink = join(tmpdir(), `cclsp-test-link-${Date.now()}.txt`);

    writeFileSync(testFile, 'test');
    symlinkSync(testFile, testLink);
    const isLink = lstatSync(testLink).isSymbolicLink();

    rmSync(testFile, { force: true });
    rmSync(testLink, { force: true });
    return isLink;
  } catch {
    return false;
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, operation: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`${operation} timed out after ${ms}ms`)), ms)
    ),
  ]);
}

async function robustCreateSymlink(target: string, link: string): Promise<void> {
  if (process.env.CI) {
    await withTimeout(symlink(target, link), 1000, 'symlink creation');
  } else {
    symlinkSync(target, link);
  }
}

async function robustVerifySymlink(link: string): Promise<boolean> {
  if (process.env.CI) {
    const stats = await withTimeout(lstat(link), 500, 'symlink verification');
    return stats.isSymbolicLink();
  }
  return lstatSync(link).isSymbolicLink();
}

async function robustReadSymlink(link: string): Promise<string> {
  if (process.env.CI) {
    return await withTimeout(readlink(link), 500, 'symlink readlink');
  }
  return readlinkSync(link);
}

async function robustReadThroughSymlink(link: string): Promise<string> {
  if (process.env.CI) {
    return await withTimeout(readFile(link, 'utf-8'), 500, 'symlink file read');
  }
  return readFileSync(link, 'utf-8');
}

const TEST_DIR = join(tmpdir(), 'file-editor-symlink-test');

describe.skipIf(!canCreateSymlinks() || !!process.env.CI)('file-editor symlink handling', () => {
  beforeEach(() => {
    if (existsSync(TEST_DIR)) {
      rmSync(TEST_DIR, { recursive: true, force: true });
    }
    mkdirSync(TEST_DIR, { recursive: true });
  });

  afterEach(() => {
    if (existsSync(TEST_DIR)) {
      rmSync(TEST_DIR, { recursive: true, force: true });
    }
  });

  it('should edit the target file without replacing the symlink', async () => {
    const targetPath = join(TEST_DIR, 'target.ts');
    const originalContent = 'const oldName = 42;';
    writeFileSync(targetPath, originalContent);

    const symlinkPath = join(TEST_DIR, 'link.ts');
    await robustCreateSymlink(targetPath, symlinkPath);

    expect(await robustVerifySymlink(symlinkPath)).toBe(true);
    expect(await robustReadSymlink(symlinkPath)).toBe(targetPath);
    expect(await robustReadThroughSymlink(symlinkPath)).toBe(originalContent);

    const result = await applyWorkspaceEdit({
      changes: {
        [pathToUri(symlinkPath)]: [
          {
            range: {
              start: { line: 0, character: 6 },
              end: { line: 0, character: 13 },
            },
            newText: 'newName',
          },
        ],
      },
    });

    expect(result.success).toBe(true);

    const symlinkStatsAfter = await robustVerifySymlink(symlinkPath);
    expect(symlinkStatsAfter).toBe(true);
    expect(lstatSync(symlinkPath).isFile()).toBe(false);

    expect(await robustReadSymlink(symlinkPath)).toBe(targetPath);

    const expectedContent = 'const newName = 42;';
    expect(await robustReadThroughSymlink(symlinkPath)).toBe(expectedContent);
    expect(readFileSync(targetPath, 'utf-8')).toBe(expectedContent);
  });

  it('should handle edits to multiple symlinks and regular files', async () => {
    const target1 = join(TEST_DIR, 'target1.ts');
    const target2 = join(TEST_DIR, 'target2.ts');
    const regularFile = join(TEST_DIR, 'regular.ts');

    writeFileSync(target1, 'class OldClass1 {}');
    writeFileSync(target2, 'class OldClass2 {}');
    writeFileSync(regularFile, 'class OldClass3 {}');

    const link1 = join(TEST_DIR, 'link1.ts');
    const link2 = join(TEST_DIR, 'link2.ts');
    await robustCreateSymlink(target1, link1);
    await robustCreateSymlink(target2, link2);

    const result = await applyWorkspaceEdit({
      changes: {
        [pathToUri(link1)]: [
          {
            range: {
              start: { line: 0, character: 6 },
              end: { line: 0, character: 15 },
            },
            newText: 'NewClass1',
          },
        ],
        [pathToUri(link2)]: [
          {
            range: {
              start: { line: 0, character: 6 },
              end: { line: 0, character: 15 },
            },
            newText: 'NewClass2',
          },
        ],
        [pathToUri(regularFile)]: [
          {
            range: {
              start: { line: 0, character: 6 },
              end: { line: 0, character: 15 },
            },
            newText: 'NewClass3',
          },
        ],
      },
    });

    expect(result.success).toBe(true);

    expect(await robustVerifySymlink(link1)).toBe(true);
    expect(await robustVerifySymlink(link2)).toBe(true);
    expect(lstatSync(regularFile).isFile()).toBe(true);
    expect(lstatSync(regularFile).isSymbolicLink()).toBe(false);

    expect(readFileSync(target1, 'utf-8')).toBe('class NewClass1 {}');
    expect(readFileSync(target2, 'utf-8')).toBe('class NewClass2 {}');
    expect(readFileSync(regularFile, 'utf-8')).toBe('class NewClass3 {}');
  });

  it('should create backups of the target file, not the symlink', async () => {
    const targetPath = join(TEST_DIR, 'target.ts');
    const symlinkPath = join(TEST_DIR, 'link.ts');

    writeFileSync(targetPath, 'const x = 1;');
    await robustCreateSymlink(targetPath, symlinkPath);

    const result = await applyWorkspaceEdit(
      {
        changes: {
          [pathToUri(symlinkPath)]: [
            {
              range: {
                start: { line: 0, character: 10 },
                end: { line: 0, character: 11 },
              },
              newText: '2',
            },
          ],
        },
      },
      { createBackups: true }
    );

    expect(result.success).toBe(true);

    expect(result.backupFiles.length).toBe(1);
    const backupPath = result.backupFiles[0];
    expect(backupPath).toBeDefined();
    expect(backupPath?.endsWith('.bak')).toBe(true);

    if (backupPath) {
      expect(existsSync(backupPath)).toBe(true);
      expect(readFileSync(backupPath, 'utf-8')).toBe('const x = 1;');

      rmSync(backupPath);
    }
  });

  it('should handle rollback correctly when editing through symlink fails', async () => {
    const targetPath = join(TEST_DIR, 'target.ts');
    const symlinkPath = join(TEST_DIR, 'link.ts');

    const originalContent = 'const x = 1;\nconst y = 2;';
    writeFileSync(targetPath, originalContent);
    await robustCreateSymlink(targetPath, symlinkPath);

    const result = await applyWorkspaceEdit({
      changes: {
        [pathToUri(symlinkPath)]: [
          {
            range: {
              start: { line: 10, character: 0 },
              end: { line: 10, character: 5 },
            },
            newText: 'invalid',
          },
        ],
      },
    });

    expect(result.success).toBe(false);

    expect(await robustVerifySymlink(symlinkPath)).toBe(true);

    expect(readFileSync(targetPath, 'utf-8')).toBe(originalContent);
    expect(await robustReadThroughSymlink(symlinkPath)).toBe(originalContent);
  });
});

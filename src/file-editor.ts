import {
  copyFileSync,
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';

import { logger } from './logger.js';
import type { LSPClient } from './lsp-client.js';
import type { TextEdit, WorkspaceEdit } from './types.js';
import { uriToPath } from './utils.js';

export type { TextEdit, WorkspaceEdit } from './types.js';

function normalizeWorkspaceEdit(workspaceEdit: WorkspaceEdit): Record<string, TextEdit[]> {
  const changes: Record<string, TextEdit[]> = { ...workspaceEdit.changes };
  for (const documentChange of workspaceEdit.documentChanges ?? []) {
    if (documentChange.textDocument?.uri && documentChange.edits) {
      const uri = documentChange.textDocument.uri;
      changes[uri] = [...(changes[uri] ?? []), ...documentChange.edits];
    }
  }
  return changes;
}

export interface ApplyEditResult {
  success: boolean;
  filesModified: string[];
  backupFiles: string[];
  error?: string;
}

interface FileBackup {
  originalPath: string;
  targetPath: string;
  backupPath?: string;
  originalContent: string;
}

export async function applyWorkspaceEdit(
  workspaceEdit: WorkspaceEdit,
  options: {
    createBackups?: boolean;
    validateBeforeApply?: boolean;
    backupSuffix?: string;
    lspClient?: Pick<LSPClient, 'syncFileContent'>;
  } = {}
): Promise<ApplyEditResult> {
  const {
    createBackups = true,
    validateBeforeApply = true,
    backupSuffix = '.bak',
    lspClient,
  } = options;

  const backups: FileBackup[] = [];
  const filesModified: string[] = [];

  const changes = normalizeWorkspaceEdit(workspaceEdit);

  if (Object.keys(changes).length === 0) {
    return {
      success: true,
      filesModified: [],
      backupFiles: [],
    };
  }

  try {
    for (const [uri] of Object.entries(changes)) {
      const filePath = uriToPath(uri);

      if (!existsSync(filePath)) {
        throw new Error(`File does not exist: ${filePath}`);
      }

      const stats = lstatSync(filePath);
      if (stats.isSymbolicLink()) {
        try {
          const realPath = realpathSync(filePath);
          const targetStats = statSync(realPath);
          if (!targetStats.isFile()) {
            throw new Error(`Symlink target is not a file: ${realPath}`);
          }
        } catch (error) {
          throw new Error(`Cannot resolve symlink ${filePath}: ${error}`, { cause: error });
        }
      } else if (!stats.isFile()) {
        throw new Error(`Not a file: ${filePath}`);
      }

      try {
        readFileSync(filePath, 'utf-8');
      } catch (error) {
        throw new Error(`Cannot read file: ${filePath} - ${error}`, { cause: error });
      }
    }

    for (const [uri, edits] of Object.entries(changes)) {
      const originalPath = uriToPath(uri);

      let targetPath = originalPath;
      const originalStats = lstatSync(originalPath);
      if (originalStats.isSymbolicLink()) {
        targetPath = realpathSync(originalPath);
        logger.debug(`Editing symlink target: ${targetPath} (via ${originalPath})\n`);
      }

      const originalContent = readFileSync(targetPath, 'utf-8');

      const backup: FileBackup = {
        originalPath: originalPath,
        targetPath: targetPath,
        originalContent,
      };

      if (createBackups) {
        const backupPath = targetPath + backupSuffix;
        copyFileSync(targetPath, backupPath);
        backup.backupPath = backupPath;
      }

      backups.push(backup);

      const modifiedContent = applyEditsToContent(originalContent, edits, validateBeforeApply);

      const tempPath = `${targetPath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      writeFileSync(tempPath, modifiedContent, 'utf-8');

      try {
        renameSync(tempPath, targetPath);
      } catch (error) {
        try {
          if (existsSync(tempPath)) {
            unlinkSync(tempPath);
          }
        } catch {}
        throw error;
      }

      filesModified.push(originalPath);

      if (lspClient) {
        await lspClient.syncFileContent(originalPath);
      }
    }

    return {
      success: true,
      filesModified,
      backupFiles: backups
        .filter((b): b is FileBackup & { backupPath: string } => !!b.backupPath)
        .map((b) => b.backupPath),
    };
  } catch (error) {
    for (const backup of backups) {
      try {
        writeFileSync(backup.targetPath, backup.originalContent, 'utf-8');
      } catch (rollbackError) {
        console.error(`Failed to rollback ${backup.targetPath}:`, rollbackError);
      }
    }

    for (const backup of backups) {
      if (backup.backupPath) {
        try {
          if (existsSync(backup.backupPath)) {
            unlinkSync(backup.backupPath);
          }
        } catch (cleanupError) {
          console.error(`Failed to clean up backup ${backup.backupPath}:`, cleanupError);
        }
      }
    }

    return {
      success: false,
      filesModified: [],
      backupFiles: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function applyEditsToContent(content: string, edits: TextEdit[], validate: boolean): string {
  const lineEnding = content.includes('\r\n') ? '\r\n' : '\n';

  const lines = content.split(/\r?\n/);

  const sortedEdits = [...edits].sort((a, b) => {
    if (a.range.start.line !== b.range.start.line) {
      return b.range.start.line - a.range.start.line;
    }
    return b.range.start.character - a.range.start.character;
  });

  for (const edit of sortedEdits) {
    const { start, end } = edit.range;

    if (validate) {
      if (start.line < 0 || start.line >= lines.length) {
        throw new Error(`Invalid start line ${start.line} (file has ${lines.length} lines)`);
      }
      if (end.line < 0 || end.line >= lines.length) {
        throw new Error(`Invalid end line ${end.line} (file has ${lines.length} lines)`);
      }

      if (start.line > end.line || (start.line === end.line && start.character > end.character)) {
        throw new Error(
          `Invalid range: start (${start.line}:${start.character}) is after end (${end.line}:${end.character})`
        );
      }

      const startLine = lines[start.line];
      if (startLine !== undefined) {
        if (start.character < 0 || start.character > startLine.length) {
          throw new Error(
            `Invalid start character ${start.character} on line ${start.line} (line has ${startLine.length} characters)`
          );
        }
      }

      const endLine = lines[end.line];
      if (endLine !== undefined) {
        if (end.character < 0 || end.character > endLine.length) {
          throw new Error(
            `Invalid end character ${end.character} on line ${end.line} (line has ${endLine.length} characters)`
          );
        }
      }
    }

    if (start.line === end.line) {
      const line = lines[start.line];
      if (line !== undefined) {
        lines[start.line] =
          line.substring(0, start.character) + edit.newText + line.substring(end.character);
      }
    } else {
      const startLine = lines[start.line];
      const endLine = lines[end.line];

      if (startLine !== undefined && endLine !== undefined) {
        const newLine =
          startLine.substring(0, start.character) + edit.newText + endLine.substring(end.character);

        lines.splice(start.line, end.line - start.line + 1, newLine);
      }
    }
  }

  return lines.join(lineEnding);
}

export function cleanupBackups(backupFiles: string[]): void {
  for (const backupPath of backupFiles) {
    try {
      if (existsSync(backupPath)) {
        unlinkSync(backupPath);
      }
    } catch (error) {
      console.error(`Failed to remove backup file ${backupPath}:`, error);
    }
  }
}

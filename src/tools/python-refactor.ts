import { applyWorkspaceEdit } from '../file-editor.js';
import type { TextEdit, WorkspaceEdit } from '../lsp/types.js';
import { pathToUri } from '../utils.js';
import { isRecord } from '../utils.js';
import { type RopeEditFile, type RopeResponse, ropeWorker } from '../workers/rope-worker.js';
import {
  optionalBoolean,
  optionalNumber,
  optionalStringArray,
  requireNumber,
  requireString,
  resolvePath,
  textResult,
} from './helpers.js';
import type { ToolClient, ToolDefinition } from './registry.js';

interface PositionArgs {
  file_path: string;
  line: number;
  character: number;
  dryRun: boolean;
}

function parsePositionArgs(args: unknown): PositionArgs {
  if (!isRecord(args)) {
    throw new Error('Invalid arguments: expected an object');
  }
  return {
    file_path: requireString(args, 'file_path'),
    line: requireNumber(args, 'line'),
    character: requireNumber(args, 'character'),
    dryRun: optionalBoolean(args, 'dry_run') ?? false,
  };
}

interface MoveArgs extends PositionArgs {
  destination: string;
}

function parseMoveArgs(args: unknown): MoveArgs {
  if (!isRecord(args)) {
    throw new Error('Invalid arguments: expected an object');
  }
  return { ...parsePositionArgs(args), destination: requireString(args, 'destination') };
}

interface AddParam {
  name: string;
  default?: string;
  index?: number;
}

function parseAddParam(value: unknown): AddParam | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const name = requireString(value, 'name');
  const defaultValue = typeof value.default === 'string' ? value.default : undefined;
  const index = optionalNumber(value, 'index');
  return {
    name,
    ...(defaultValue !== undefined ? { default: defaultValue } : {}),
    ...(index !== undefined ? { index } : {}),
  };
}

interface ChangeSignatureArgs extends PositionArgs {
  new_params?: string[];
  add_param?: AddParam;
  remove_param?: string;
}

function parseChangeSignatureArgs(args: unknown): ChangeSignatureArgs {
  if (!isRecord(args)) {
    throw new Error('Invalid arguments: expected an object');
  }
  const new_params = optionalStringArray(args, 'new_params');
  const add_param = parseAddParam(args.add_param);
  const remove_param = typeof args.remove_param === 'string' ? args.remove_param : undefined;
  return {
    ...parsePositionArgs(args),
    ...(new_params !== undefined ? { new_params } : {}),
    ...(add_param !== undefined ? { add_param } : {}),
    ...(remove_param !== undefined ? { remove_param } : {}),
  };
}

interface ExtractArgs {
  file_path: string;
  start_line: number;
  end_line: number;
  kind: 'method' | 'variable';
  name: string;
  dryRun: boolean;
}

function parseExtractArgs(args: unknown): ExtractArgs {
  if (!isRecord(args)) {
    throw new Error('Invalid arguments: expected an object');
  }
  if (args.kind !== 'method' && args.kind !== 'variable') {
    throw new Error('Invalid arguments: "kind" must be "method" or "variable"');
  }
  return {
    file_path: requireString(args, 'file_path'),
    start_line: requireNumber(args, 'start_line'),
    end_line: requireNumber(args, 'end_line'),
    kind: args.kind,
    name: requireString(args, 'name'),
    dryRun: optionalBoolean(args, 'dry_run') ?? false,
  };
}

function isPythonFile(filePath: string): boolean {
  return filePath.endsWith('.py') || filePath.endsWith('.pyi');
}

function fullDocumentEdit(files: RopeEditFile[]): WorkspaceEdit {
  const changes: Record<string, TextEdit[]> = {};
  for (const file of files) {
    const lines = file.old_content.split('\n');
    changes[pathToUri(file.path)] = [
      {
        range: {
          start: { line: 0, character: 0 },
          end: {
            line: Math.max(0, lines.length - 1),
            character: lines[lines.length - 1]?.length ?? 0,
          },
        },
        newText: file.new_content,
      },
    ];
  }
  return { changes };
}

async function applyRopeResponse(
  label: string,
  response: RopeResponse,
  dryRun: boolean,
  client: ToolClient
): Promise<ReturnType<typeof textResult>> {
  if (!response.ok) {
    const currentParams = response.data?.current_params;
    const suffix = Array.isArray(currentParams)
      ? ` (current params: ${currentParams.join(', ')})`
      : '';
    return textResult(`${label} failed: ${response.error}${suffix}`);
  }

  const { files, skipped_operations: skipped = 0 } = response.result;
  if (!files || files.length === 0) {
    return textResult(
      `${label}: no file changes${skipped > 0 ? ` (${skipped} unsupported resource operation(s) skipped)` : ''}.`
    );
  }

  const fileList = files.map((file) => `  - ${file.path}`).join('\n');
  const skippedNote = skipped > 0 ? `\n(${skipped} resource operation(s) not applied)` : '';

  if (dryRun) {
    return textResult(
      `${label} (dry run): would modify ${files.length} file(s):\n${fileList}${skippedNote}`
    );
  }

  const result = await applyWorkspaceEdit(fullDocumentEdit(files), { lspClient: client });
  if (!result.success) {
    return textResult(`${label} failed while applying edits: ${result.error}`);
  }

  return textResult(
    `${label}: applied changes to ${result.filesModified.length} file(s):\n${fileList}${skippedNote}`
  );
}

const pythonOnlyNote = 'Only Python (.py/.pyi) files are supported.';

export const pythonMoveTool: ToolDefinition = {
  name: 'python_move',
  description:
    'Move a Python function or class to another module using rope. Updates imports across the project. Edits are applied with rollback safety; use dry_run to preview.',
  inputSchema: {
    type: 'object',
    properties: {
      file_path: { type: 'string', description: 'Path to the Python file containing the symbol' },
      line: { type: 'number', description: 'Line number of the symbol (1-indexed)' },
      character: { type: 'number', description: 'Column of the symbol (1-indexed)' },
      destination: {
        type: 'string',
        description:
          'Destination module, dotted ("mypackage.utils") or path ("mypackage/utils.py")',
      },
      dry_run: {
        type: 'boolean',
        description: 'Preview changed files without applying (default false)',
      },
    },
    required: ['file_path', 'line', 'character', 'destination'],
  },
  handler: async (args, client) => {
    const { file_path, line, character, destination, dryRun } = parseMoveArgs(args);
    const absolutePath = resolvePath(file_path);
    if (!isPythonFile(absolutePath)) {
      return textResult(pythonOnlyNote);
    }

    try {
      const response = await ropeWorker.request('move', {
        file: absolutePath,
        line,
        column: character,
        destination,
      });
      return await applyRopeResponse(`Move to ${destination}`, response, dryRun, client);
    } catch (error) {
      return textResult(
        `python_move error: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  },
};

export const pythonChangeSignatureTool: ToolDefinition = {
  name: 'python_change_signature',
  description:
    'Change a Python function signature using rope: reorder/rename parameters (new_params), add one (add_param), or remove one (remove_param). Updates all callers. Edits are applied with rollback safety; use dry_run to preview.',
  inputSchema: {
    type: 'object',
    properties: {
      file_path: { type: 'string', description: 'Path to the Python file' },
      line: { type: 'number', description: 'Line number of the function (1-indexed)' },
      character: { type: 'number', description: 'Column of the function name (1-indexed)' },
      new_params: {
        type: 'array',
        items: { type: 'string' },
        description: 'Complete parameter list in the new order, e.g. ["self", "b", "a"]',
      },
      add_param: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          default: { type: 'string', description: 'Default value expression, e.g. "None"' },
          index: { type: 'number', description: 'Insertion index; defaults to end' },
        },
        required: ['name'],
        description: 'Parameter to add',
      },
      remove_param: { type: 'string', description: 'Name of the parameter to remove' },
      dry_run: {
        type: 'boolean',
        description: 'Preview changed files without applying (default false)',
      },
    },
    required: ['file_path', 'line', 'character'],
  },
  handler: async (args, client) => {
    const {
      file_path,
      line,
      character,
      new_params: newParams,
      add_param: addParam,
      remove_param: removeParam,
      dryRun,
    } = parseChangeSignatureArgs(args);
    const absolutePath = resolvePath(file_path);
    if (!isPythonFile(absolutePath)) {
      return textResult(pythonOnlyNote);
    }

    try {
      const response = await ropeWorker.request('change_signature', {
        file: absolutePath,
        line,
        column: character,
        ...(newParams !== undefined ? { new_params: newParams } : {}),
        ...(addParam !== undefined ? { add_param: addParam } : {}),
        ...(removeParam !== undefined ? { remove_param: removeParam } : {}),
      });
      return await applyRopeResponse('Change signature', response, dryRun, client);
    } catch (error) {
      return textResult(
        `python_change_signature error: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  },
};

export const pythonExtractTool: ToolDefinition = {
  name: 'python_extract',
  description:
    'Extract a line range into a new method or variable using rope. Edits are applied with rollback safety; use dry_run to preview.',
  inputSchema: {
    type: 'object',
    properties: {
      file_path: { type: 'string', description: 'Path to the Python file' },
      start_line: { type: 'number', description: 'First line of the region (1-indexed)' },
      end_line: { type: 'number', description: 'Last line of the region (1-indexed)' },
      kind: { type: 'string', enum: ['method', 'variable'], description: 'What to extract' },
      name: { type: 'string', description: 'Name for the new method or variable' },
      dry_run: {
        type: 'boolean',
        description: 'Preview changed files without applying (default false)',
      },
    },
    required: ['file_path', 'start_line', 'end_line', 'kind', 'name'],
  },
  handler: async (args, client) => {
    const {
      file_path,
      start_line: startLine,
      end_line: endLine,
      kind,
      name,
      dryRun,
    } = parseExtractArgs(args);
    const absolutePath = resolvePath(file_path);
    if (!isPythonFile(absolutePath)) {
      return textResult(pythonOnlyNote);
    }

    try {
      const response = await ropeWorker.request(
        kind === 'method' ? 'extract_method' : 'extract_variable',
        { file: absolutePath, start_line: startLine, end_line: endLine, name }
      );
      return await applyRopeResponse(`Extract ${kind} "${name}"`, response, dryRun, client);
    } catch (error) {
      return textResult(
        `python_extract error: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  },
};

export const pythonInlineTool: ToolDefinition = {
  name: 'python_inline',
  description:
    'Inline a Python variable, method, or parameter using rope. Edits are applied with rollback safety; use dry_run to preview.',
  inputSchema: {
    type: 'object',
    properties: {
      file_path: { type: 'string', description: 'Path to the Python file' },
      line: { type: 'number', description: 'Line number of the symbol (1-indexed)' },
      character: { type: 'number', description: 'Column of the symbol (1-indexed)' },
      dry_run: {
        type: 'boolean',
        description: 'Preview changed files without applying (default false)',
      },
    },
    required: ['file_path', 'line', 'character'],
  },
  handler: async (args, client) => {
    const { file_path, line, character, dryRun } = parsePositionArgs(args);
    const absolutePath = resolvePath(file_path);
    if (!isPythonFile(absolutePath)) {
      return textResult(pythonOnlyNote);
    }

    try {
      const response = await ropeWorker.request('inline', {
        file: absolutePath,
        line,
        column: character,
      });
      return await applyRopeResponse('Inline', response, dryRun, client);
    } catch (error) {
      return textResult(
        `python_inline error: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  },
};

export const pythonRefactorTools: ToolDefinition[] = [
  pythonMoveTool,
  pythonChangeSignatureTool,
  pythonExtractTool,
  pythonInlineTool,
];

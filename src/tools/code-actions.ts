import { applyWorkspaceEdit } from '../file-editor.js';
import type { CodeAction, Command, Range, SourcedCodeAction } from '../lsp/types.js';
import { isRecord } from '../utils.js';
import {
  optionalNumber,
  requireNumber,
  requireString,
  resolvePath,
  textResult,
} from './helpers.js';
import type { ToolDefinition } from './registry.js';

type RangeArgs = {
  file_path: string;
  line: number;
  character: number;
  end_line?: number;
  end_character?: number;
};

type RunCodeActionArgs = {
  title: string;
  dryRun: boolean;
  rangeArgs: RangeArgs;
};

const rangeSchemaProperties = {
  file_path: { type: 'string', description: 'The path to the file' },
  line: { type: 'number', description: 'The line number (1-indexed)' },
  character: { type: 'number', description: 'The character position in the line (1-indexed)' },
  end_line: {
    type: 'number',
    description: 'Optional end line for a range (1-indexed); defaults to line',
  },
  end_character: {
    type: 'number',
    description: 'Optional end character for a range (1-indexed); defaults to character',
  },
};

function parseRangeArgs(args: unknown): RangeArgs {
  if (!isRecord(args)) {
    throw new Error('Invalid arguments: expected an object');
  }
  const end_line = optionalNumber(args, 'end_line');
  const end_character = optionalNumber(args, 'end_character');
  return {
    file_path: requireString(args, 'file_path'),
    line: requireNumber(args, 'line'),
    character: requireNumber(args, 'character'),
    ...(end_line !== undefined ? { end_line } : {}),
    ...(end_character !== undefined ? { end_character } : {}),
  };
}

function parseRunCodeActionArgs(args: unknown): RunCodeActionArgs {
  if (!isRecord(args)) {
    throw new Error('Invalid arguments: expected an object');
  }
  const dryRun = args.dry_run === true;
  const rangeArgs = parseRangeArgs(args);
  return { title: requireString(args, 'title'), dryRun, rangeArgs };
}

function toRange(args: RangeArgs): Range {
  const start = { line: args.line - 1, character: args.character - 1 };
  const end =
    args.end_line !== undefined || args.end_character !== undefined
      ? {
          line: (args.end_line ?? args.line) - 1,
          character: (args.end_character ?? args.character) - 1,
        }
      : start;
  return { start, end };
}

function isBareCommand(action: Command | CodeAction): action is Command {
  return 'command' in action && typeof action.command === 'string';
}

function shortServer(server: string): string {
  return server.split(' ')[0] ?? server;
}

function formatAction(sourced: SourcedCodeAction, index: number): string {
  const { action, server } = sourced;
  const origin = ` {${shortServer(server)}}`;
  if (isBareCommand(action)) {
    return `${index + 1}. ${action.title} (command: ${action.command})${origin}`;
  }
  const kind = action.kind ? ` [${action.kind}]` : '';
  const payload = action.edit
    ? 'edit'
    : action.command
      ? `command: ${action.command.command}`
      : 'lazy';
  return `${index + 1}. ${action.title}${kind} (${payload})${origin}`;
}

export const getCodeActionsTool: ToolDefinition = {
  name: 'get_code_actions',
  description:
    'List code actions (quick fixes, refactors, source actions) available at a position or range. Actions from lint servers are included and tagged with their source.',
  inputSchema: {
    type: 'object',
    properties: rangeSchemaProperties,
    required: ['file_path', 'line', 'character'],
  },
  handler: async (args, client) => {
    const rangeArgs = parseRangeArgs(args);
    const absolutePath = resolvePath(rangeArgs.file_path);

    try {
      if (!(await client.anyServerSupportsCapability(absolutePath, 'codeActionProvider'))) {
        const server = await client.describeServerForFile(absolutePath);
        return textResult(
          `No server for ${rangeArgs.file_path} supports code actions (missing codeActionProvider; primary: ${server}).`
        );
      }

      const actions = await client.getCodeActions(absolutePath, toRange(rangeArgs));
      if (actions.length === 0) {
        return textResult(
          `No code actions available at ${rangeArgs.file_path}:${rangeArgs.line}:${rangeArgs.character}`
        );
      }

      const lines = actions.map((action, index) => formatAction(action, index));
      return textResult(
        `Code actions at ${rangeArgs.file_path}:${rangeArgs.line}:${rangeArgs.character}:\n\n${lines.join('\n')}\n\nApply one with run_code_action using its exact title.`
      );
    } catch (error) {
      return textResult(
        `Error getting code actions: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  },
};

export const runCodeActionTool: ToolDefinition = {
  name: 'run_code_action',
  description:
    'Apply a code action identified by its exact title from get_code_actions. Resolves lazy actions, applies edits with rollback safety, or executes the action command on its originating server.',
  inputSchema: {
    type: 'object',
    properties: {
      ...rangeSchemaProperties,
      title: {
        type: 'string',
        description: 'The exact action title from get_code_actions',
      },
      dry_run: {
        type: 'boolean',
        description: 'Preview what the action would do without applying (default false)',
      },
    },
    required: ['file_path', 'line', 'character', 'title'],
  },
  handler: async (args, client) => {
    const { title, dryRun, rangeArgs } = parseRunCodeActionArgs(args);
    const absolutePath = resolvePath(rangeArgs.file_path);

    try {
      if (!(await client.anyServerSupportsCapability(absolutePath, 'codeActionProvider'))) {
        const server = await client.describeServerForFile(absolutePath);
        return textResult(
          `No server for ${rangeArgs.file_path} supports code actions (missing codeActionProvider; primary: ${server}).`
        );
      }

      const actions = await client.getCodeActions(absolutePath, toRange(rangeArgs));
      const match = actions.find((sourced) => sourced.action.title === title);
      if (!match) {
        const available = actions
          .slice(0, 10)
          .map((sourced) => `  - ${sourced.action.title} {${shortServer(sourced.server)}}`)
          .join('\n');
        return textResult(
          `No code action titled "${title}" at this position. Available:\n${available || '  (none)'}`
        );
      }

      const { server } = match;

      if (isBareCommand(match.action)) {
        if (dryRun) {
          return textResult(`Dry run: would execute command ${match.action.command} ("${title}").`);
        }
        await client.executeCommand(
          server,
          absolutePath,
          match.action.command,
          match.action.arguments
        );
        return textResult(`Executed command ${match.action.command} ("${title}").`);
      }

      let action = match.action;

      if (!action.edit && !action.command) {
        const capabilities = await client.getServerCapabilities(absolutePath);
        const provider = capabilities.codeActionProvider;
        const canResolve =
          typeof provider === 'object' &&
          provider !== null &&
          'resolveProvider' in provider &&
          provider.resolveProvider === true;
        if (canResolve) {
          action = await client.resolveCodeAction(server, absolutePath, action);
        }
      }

      const outcomes: string[] = [];

      if (action.edit) {
        if (dryRun) {
          const fileCount = Object.keys(action.edit.changes ?? {}).length;
          outcomes.push(`dry run: would apply edits to ${fileCount} file(s)`);
        } else {
          const result = await applyWorkspaceEdit(action.edit, { lspClient: client });
          if (!result.success) {
            return textResult(`Failed to apply code action "${title}": ${result.error}`);
          }
          outcomes.push(
            `applied edits to ${result.filesModified.length} file(s): ${result.filesModified.join(', ')}`
          );
        }
      }

      if (action.command) {
        if (dryRun) {
          outcomes.push(`dry run: would execute command ${action.command.command}`);
        } else {
          await client.executeCommand(
            server,
            absolutePath,
            action.command.command,
            action.command.arguments
          );
          outcomes.push(`executed command ${action.command.command}`);
        }
      }

      if (outcomes.length === 0) {
        return textResult(`Code action "${title}" has no edit or command to apply.`);
      }

      return textResult(`Code action "${title}" {${shortServer(server)}}: ${outcomes.join('; ')}.`);
    } catch (error) {
      return textResult(
        `Error running code action: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  },
};

export const codeActionTools: ToolDefinition[] = [getCodeActionsTool, runCodeActionTool];

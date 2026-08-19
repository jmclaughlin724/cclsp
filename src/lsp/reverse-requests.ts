import { applyWorkspaceEdit } from '../file-editor.js';
import { logger } from '../logger.js';
import type { LSPServerConfig, WorkspaceEdit } from '../types.js';
import { isRecord } from '../utils.js';

export interface ReverseRequestOutcome {
  handled: boolean;
  result?: unknown;
}

export interface ReverseRequestState {
  config: LSPServerConfig;
  dynamicCapabilities?: Map<string, unknown>;
}

interface Registration {
  id: string;
  method: string;
  registerOptions?: unknown;
}

interface Unregistration {
  id: string;
  method: string;
}

interface ConfigurationItem {
  scopeUri?: string;
  section?: string;
}

function parseRegistrations(params: unknown): Registration[] {
  if (!isRecord(params) || !Array.isArray(params.registrations)) {
    return [];
  }
  return params.registrations.filter(
    (entry): entry is Registration =>
      isRecord(entry) && typeof entry.method === 'string' && typeof entry.id === 'string'
  );
}

function parseUnregistrations(params: unknown): Unregistration[] {
  if (!isRecord(params) || !Array.isArray(params.unregisterations)) {
    return [];
  }
  return params.unregisterations.filter(
    (entry): entry is Unregistration =>
      isRecord(entry) && typeof entry.method === 'string' && typeof entry.id === 'string'
  );
}

function parseConfigurationItems(params: unknown): ConfigurationItem[] {
  if (!isRecord(params) || !Array.isArray(params.items)) {
    return [];
  }
  return params.items.filter((entry): entry is ConfigurationItem => isRecord(entry));
}

function parseWorkspaceEdit(params: unknown): WorkspaceEdit | null {
  if (!isRecord(params) || !isRecord(params.edit)) {
    return null;
  }
  return params.edit;
}

export async function handleReverseRequest(
  method: string,
  params: unknown,
  state: ReverseRequestState
): Promise<ReverseRequestOutcome> {
  switch (method) {
    case 'client/registerCapability': {
      if (!state.dynamicCapabilities) {
        state.dynamicCapabilities = new Map();
      }
      for (const registration of parseRegistrations(params)) {
        state.dynamicCapabilities.set(registration.method, registration.registerOptions ?? true);
        logger.debug(
          `[reverseRequest] ${state.config.command.join(' ')} dynamically registered ${registration.method}\n`
        );
      }
      return { handled: true, result: null };
    }

    case 'client/unregisterCapability': {
      for (const unregistration of parseUnregistrations(params)) {
        state.dynamicCapabilities?.delete(unregistration.method);
      }
      return { handled: true, result: null };
    }

    case 'workspace/configuration': {
      const settings = extractSettings(state.config);
      if (!settings) {
        return { handled: false };
      }
      return {
        handled: true,
        result: parseConfigurationItems(params).map((item) =>
          lookupSection(settings, item.section)
        ),
      };
    }

    case 'window/workDoneProgress/create':
      return { handled: true, result: null };

    case 'workspace/applyEdit': {
      const edit = parseWorkspaceEdit(params);
      if (!edit) {
        return {
          handled: true,
          result: { applied: false, failureReason: 'workspace/applyEdit missing edit' },
        };
      }
      try {
        const result = await applyWorkspaceEdit(edit, { createBackups: false });
        return {
          handled: true,
          result: {
            applied: result.success,
            ...(result.error ? { failureReason: result.error } : {}),
          },
        };
      } catch (error) {
        return {
          handled: true,
          result: {
            applied: false,
            failureReason: error instanceof Error ? error.message : String(error),
          },
        };
      }
    }

    default:
      return { handled: false };
  }
}

export function handleReverseNotification(method: string): boolean {
  return method === '$/cancelRequest';
}

function extractSettings(config: LSPServerConfig): Record<string, unknown> | undefined {
  const options = config.initializationOptions;
  if (isRecord(options) && isRecord(options.settings)) {
    return options.settings;
  }
  return undefined;
}

function lookupSection(settings: Record<string, unknown>, section: string | undefined): unknown {
  if (!section) {
    return settings;
  }
  let current: unknown = settings;
  for (const key of section.split('.')) {
    if (!isRecord(current)) {
      return null;
    }
    current = current[key];
  }
  return current ?? null;
}

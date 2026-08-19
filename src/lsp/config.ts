import { existsSync, readFileSync } from 'node:fs';

import { logger } from '../logger.js';
import type { Config } from './types.js';

export function loadConfig(configPath?: string): Config {
  if (process.env.CCLSP_CONFIG_PATH) {
    logger.info(`Loading config from CCLSP_CONFIG_PATH: ${process.env.CCLSP_CONFIG_PATH}\n`);

    if (!existsSync(process.env.CCLSP_CONFIG_PATH)) {
      throw new Error(
        `Config file specified in CCLSP_CONFIG_PATH does not exist: ${process.env.CCLSP_CONFIG_PATH}`
      );
    }

    try {
      const configData = readFileSync(process.env.CCLSP_CONFIG_PATH, 'utf-8');
      const config: Config = JSON.parse(configData);
      validateServerRoles(config);
      logger.info(`Loaded ${config.servers.length} server configurations from env\n`);
      return config;
    } catch (error) {
      throw new Error(`Failed to load config from CCLSP_CONFIG_PATH: ${error}`, { cause: error });
    }
  }

  if (!configPath) {
    throw new Error(
      'configPath is required when CCLSP_CONFIG_PATH environment variable is not set'
    );
  }

  try {
    logger.info(`Loading config from file: ${configPath}\n`);
    const configData = readFileSync(configPath, 'utf-8');
    const config: Config = JSON.parse(configData);
    validateServerRoles(config);
    logger.info(`Loaded ${config.servers.length} server configurations\n`);
    return config;
  } catch (error) {
    throw new Error(`Failed to load config from ${configPath}: ${error}`, { cause: error });
  }
}

export function validateServerRoles(config: Config): void {
  const primaryClaims = new Map<string, string>();

  for (const server of config.servers) {
    if ((server.role ?? 'primary') !== 'primary') {
      continue;
    }
    const rootDir = server.rootDir ?? '.';
    for (const extension of server.extensions) {
      const key = `${extension}::${rootDir}`;
      const existing = primaryClaims.get(key);
      if (existing) {
        throw new Error(
          `Invalid config: extension "${extension}" is claimed by multiple primary servers for rootDir "${rootDir}": "${existing}" and "${server.command.join(' ')}". Give them distinct rootDirs or mark the secondary one "role": "lint".`
        );
      }
      primaryClaims.set(key, server.command.join(' '));
    }
  }
}

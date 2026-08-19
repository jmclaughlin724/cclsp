import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

function readVersion(value: unknown): string {
  if (typeof value === 'object' && value !== null && 'version' in value) {
    const version = value.version;
    if (typeof version === 'string') {
      return version;
    }
  }
  throw new Error('package.json is missing a string "version" field');
}

export const VERSION = readVersion(require('../package.json'));

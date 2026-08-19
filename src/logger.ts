const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 } as const;
type LogLevel = keyof typeof LEVELS;

function toLogLevel(value: string): LogLevel | undefined {
  return value === 'error' || value === 'warn' || value === 'info' || value === 'debug'
    ? value
    : undefined;
}

function currentLevel(): number {
  const env = (process.env.CCLSP_LOG_LEVEL ?? 'info').toLowerCase();
  const level = toLogLevel(env);
  return level === undefined ? LEVELS.info : LEVELS[level];
}

function write(level: LogLevel, message: string): void {
  if (LEVELS[level] <= currentLevel()) {
    process.stderr.write(message);
  }
}

export const logger = {
  error: (message: string) => write('error', message),
  warn: (message: string) => write('warn', message),
  info: (message: string) => write('info', message),
  debug: (message: string) => write('debug', message),
};

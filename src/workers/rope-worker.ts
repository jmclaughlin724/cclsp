import { type ChildProcess, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { logger } from '../logger.js';

const WORKER_PATH = fileURLToPath(new URL('./rope_worker.py', import.meta.url));
const REQUEST_TIMEOUT_MS = 120_000;

export interface RopeEditFile {
  path: string;
  old_content: string;
  new_content: string;
}

export interface RopeSuccess {
  files: RopeEditFile[];
  skipped_operations?: number;
  [key: string]: unknown;
}

export type RopeResponse =
  | { ok: true; result: RopeSuccess }
  | { ok: false; error: string; data?: Record<string, unknown> };

interface PendingRequest {
  resolve: (value: RopeResponse) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class RopeWorkerClient {
  private child: ChildProcess | null = null;
  private readonly pending = new Map<number, PendingRequest>();
  private nextId = 0;
  private stderrTail: string[] = [];

  async request(method: string, params: Record<string, unknown>): Promise<RopeResponse> {
    this.ensureStarted();
    const id = this.nextId++;

    return new Promise<RopeResponse>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({
          ok: false,
          error: `rope worker request "${method}" timed out after ${REQUEST_TIMEOUT_MS}ms`,
        });
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve, timer });

      const stdin = this.child?.stdin;
      if (!stdin) {
        this.pending.delete(id);
        clearTimeout(timer);
        resolve({ ok: false, error: 'rope worker is not running' });
        return;
      }
      try {
        stdin.write(`${JSON.stringify({ id, method, params })}\n`);
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        resolve({
          ok: false,
          error: `failed to write to rope worker: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
    });
  }

  private ensureStarted(): void {
    if (this.child && this.child.exitCode === null) {
      return;
    }

    const command = process.env.CCLSP_ROPE_COMMAND || 'uv';
    const args =
      command === 'uv' ? ['run', '--with', 'rope', 'python', WORKER_PATH] : [WORKER_PATH];

    logger.debug(`[ropeWorker] Starting worker: ${command} ${args.join(' ')}\n`);

    let child: ChildProcess;
    try {
      child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (error) {
      throw new Error(
        `Failed to start rope worker with "${command}": ${error instanceof Error ? error.message : String(error)}. Install uv (https://docs.astral.sh/uv/) or set CCLSP_ROPE_COMMAND to a python with rope installed.`,
        { cause: error }
      );
    }
    this.child = child;
    this.stderrTail = [];

    const rl = createInterface({ input: child.stdout! });
    rl.on('line', (line) => {
      let message: {
        id?: number;
        result?: RopeSuccess;
        error?: string;
        data?: Record<string, unknown>;
      };
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      const pendingRequest = message.id !== undefined ? this.pending.get(message.id) : undefined;
      if (message.id === undefined || !pendingRequest) {
        return;
      }
      this.pending.delete(message.id);
      clearTimeout(pendingRequest.timer);
      if (message.error !== undefined) {
        pendingRequest.resolve({ ok: false, error: message.error, data: message.data });
      } else {
        pendingRequest.resolve({ ok: true, result: message.result ?? { files: [] } });
      }
    });

    child.stderr?.on('data', (data: Buffer) => {
      const text = data.toString();
      process.stderr.write(data);
      this.stderrTail.push(text);
      if (this.stderrTail.length > 20) {
        this.stderrTail.shift();
      }
    });

    const failAll = (reason: string) => {
      for (const [id, pendingRequest] of this.pending) {
        clearTimeout(pendingRequest.timer);
        pendingRequest.resolve({ ok: false, error: reason });
        this.pending.delete(id);
      }
    };

    child.on('error', (error) => {
      logger.error(`[ropeWorker] Failed to start: ${error.message}\n`);
      failAll(
        `Failed to start rope worker with "${command}": ${error.message}. Install uv (https://docs.astral.sh/uv/) or set CCLSP_ROPE_COMMAND to a python with rope installed.`
      );
      this.child = null;
    });

    child.on('exit', (code, signal) => {
      if (this.child === child) {
        this.child = null;
      }
      const tail = this.stderrTail.join('').trim().split('\n').slice(-3).join('\n');
      failAll(`rope worker exited (code: ${code}, signal: ${signal})${tail ? `: ${tail}` : ''}`);
    });
  }

  async dispose(): Promise<void> {
    const child = this.child;
    if (!child || child.exitCode !== null) {
      return;
    }
    try {
      child.stdin?.write(`${JSON.stringify({ id: -1, method: 'shutdown', params: {} })}\n`);
    } catch {}
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolve();
      }, 1000);
      timer.unref();
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    this.child = null;
  }
}

export const ropeWorker = new RopeWorkerClient();
